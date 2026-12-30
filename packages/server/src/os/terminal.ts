import childProcess, { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  TERMINALS_BY_PLATFORM,
  getDefaultTerminalForPlatform,
  type LaunchMode,
  type LaunchServiceResult,
  type ServiceConfig,
  type TerminalApp,
} from "@myon/shared";
import type { DesktopRunner } from "./picker.js";

const execFileAsync = promisify(execFile);

function escapeAppleScript(str: string): string {
  return str.replace(/[\r\n]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeShellSingle(str: string): string {
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

function writeClipboard(file: string, args: string[], text: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const proc = childProcess.spawn(file, args, {
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    // spawn's built-in timeout can outlive ENOENT (no exit event on spawn failure).
    const timer = setTimeout(() => proc.kill("SIGKILL"), 4000);
    timer.unref?.();
    let failed = false;
    proc.once("error", () => { failed = true; });
    proc.stdin.once("error", () => { failed = true; });
    proc.once("close", (code) => {
      clearTimeout(timer);
      resolve(!failed && code === 0);
    });
    proc.stdin.end(text, "utf8");
  }).catch(() => false);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (process.platform === "darwin") return writeClipboard("pbcopy", [], text);
  if (process.platform === "win32") {
    const script = "[Console]::InputEncoding = [Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())";
    return await writeClipboard("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], text)
      || writeClipboard("clip.exe", [], text);
  }
  return await writeClipboard("wl-copy", [], text)
    || await writeClipboard("xclip", ["-selection", "clipboard"], text)
    || writeClipboard("xsel", ["--clipboard", "--input"], text);
}

interface TerminalInvocation {
  file: string;
  args: string[];
  cwd: string;
  windowsVerbatimArguments?: boolean;
}

const SYSTEM_TERMINALS = [
  "System", "GNOME Terminal", "Konsole", "Kitty", "Alacritty", "Ghostty", "xterm",
] as const;

export function buildLinuxTerminalInvocation(
  terminal: TerminalApp | "xterm",
  cwd: string,
  cmd: string,
  mode: LaunchMode
): TerminalInvocation {
  // Pass the runbook as one positional argument. Even an explicit exit in it
  // should leave the user with an interactive shell.
  const shell = mode === "auto" && cmd
    ? ["sh", "-c", '"${SHELL:-sh}" -lc "$1"; exec "${SHELL:-sh}"', "myon", cmd]
    : [];
  const execute = shell.length ? ["-e", ...shell] : [];
  const afterOptions = shell.length ? ["--", ...shell] : [];
  switch (terminal) {
    case "Kitty":
      return { file: "kitty", args: ["--directory", cwd, ...shell], cwd };
    case "Alacritty":
      return { file: "alacritty", args: ["--working-directory", cwd, ...execute], cwd };
    case "WezTerm":
      return { file: "wezterm", args: ["start", "--cwd", cwd, ...afterOptions], cwd };
    case "Ghostty":
      return { file: "ghostty", args: [`--working-directory=${cwd}`, ...execute], cwd };
    case "GNOME Terminal":
      return { file: "gnome-terminal", args: [`--working-directory=${cwd}`, ...afterOptions], cwd };
    case "Konsole":
      return { file: "konsole", args: ["--workdir", cwd, ...execute], cwd };
    case "xterm":
      return { file: "xterm", args: execute, cwd };
    default:
      return { file: "x-terminal-emulator", args: execute, cwd };
  }
}

export function buildWindowsTerminalInvocation(
  terminal: TerminalApp,
  cwd: string,
  cmd: string,
  mode: LaunchMode
): TerminalInvocation {
  // cwd goes directly to CreateProcess. Only the explicit runbook is shell code.
  const auto = mode === "auto" && cmd;
  if (terminal === "CMD") {
    // /s strips just the outer pair of quotes, preserving quoted arguments in cmd.
    const args = ["/d", "/v:off", "/s", "/k"];
    if (auto) args.push(`"${cmd}"`);
    return { file: "cmd.exe", args, cwd, windowsVerbatimArguments: true };
  }

  const args = ["-NoExit"];
  if (auto) args.push("-EncodedCommand", Buffer.from(cmd, "utf16le").toString("base64"));
  if (terminal === "PowerShell") return { file: "powershell.exe", args, cwd };

  // wt treats semicolons as tab separators, even in quoted arguments.
  return {
    file: "wt.exe",
    args: ["-d", cwd.replaceAll(";", "\\;"), "powershell.exe", ...args],
    cwd,
  };
}

function startTerminal(invocation: TerminalInvocation): Promise<void> {
  const { file, args, cwd, windowsVerbatimArguments } = invocation;
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(file, args, {
      cwd, windowsVerbatimArguments, detached: true, stdio: "ignore",
    });
    // A missing display or invalid flags may fail just after a successful spawn.
    // Don't wait for the terminal session itself to finish.
    const timer = setTimeout(finish, 250);
    function finish(error?: Error) {
      clearTimeout(timer);
      child.off("error", finish);
      child.off("exit", onExit);
      child.unref();
      if (error) reject(error);
      else resolve();
    }
    function onExit(code: number | null, signal: NodeJS.Signals | null) {
      finish(code === 0 ? undefined : new Error(`${file} 退出（${signal ?? code}）`));
    }
    child.once("error", finish);
    child.once("exit", onExit);
  });
}

async function launchLinux(terminal: TerminalApp, cwd: string, cmd: string, mode: LaunchMode) {
  const candidates = terminal === "System" ? SYSTEM_TERMINALS : [terminal];
  for (const candidate of candidates) {
    try {
      await startTerminal(buildLinuxTerminalInvocation(candidate, cwd, cmd, mode));
      return;
    } catch (err) {
      if (candidate === candidates.at(-1)) throw err;
    }
  }
}

export async function launchServiceInTerminal(
  service: ServiceConfig,
  saved: TerminalApp,
  mode: LaunchMode,
  run: DesktopRunner = execFileAsync
): Promise<LaunchServiceResult> {
  const platform = process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux";
  const options: readonly TerminalApp[] = TERMINALS_BY_PLATFORM[platform];
  let terminal = options.includes(saved) ? saved : getDefaultTerminalForPlatform(platform);
  const cwd = service.cwd || process.cwd();
  // Invalid Windows paths must never break out of a pasted cd /d "..." command.
  if (platform === "win32" && /["\x00-\x1f]/.test(cwd)) {
    return { ok: false, mode, terminal, command: "", cwd, message: "工作目录包含 Windows 不支持的字符，请检查路径。" };
  }
  const steps = service.steps.map((s) => s.cmd.trim()).filter(Boolean);
  const powershell = platform === "win32" && terminal !== "CMD";
  // Windows PowerShell 5.1 doesn't implement &&.
  const cmd = powershell && steps.length > 1
    ? `& { ${steps.join("; if (!$?) { return }; ")} }`
    : steps.join(" && ");
  let cdLine = `cd ${escapeShellSingle(cwd)}`;
  if (platform === "win32") {
    cdLine = powershell
      ? `Set-Location -LiteralPath '${cwd.replace(/['\u2018-\u201b]/g, "$&$&")}'`
      : `cd /d "${cwd}"`;
  }
  const fullOneLiner = !cmd ? cdLine : powershell
    ? `if (${cdLine} -PassThru) { ${cmd} }`
    : `${cdLine} && ${cmd}`;

  let copied = mode === "assist" && cmd ? await copyToClipboard(cmd) : false;
  try {
    if (platform === "win32") {
      try {
        await startTerminal(buildWindowsTerminalInvocation(terminal, cwd, cmd, mode));
      } catch (err) {
        if (terminal !== "Windows Terminal" || (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        terminal = "PowerShell";
        try {
          await startTerminal(buildWindowsTerminalInvocation(terminal, cwd, cmd, mode));
        } catch (fallbackError) {
          if ((fallbackError as NodeJS.ErrnoException).code !== "ENOENT") throw fallbackError;
          // Rebuild the runbook with CMD quoting and step separators.
          return launchServiceInTerminal(service, "CMD", mode, run);
        }
      }
    } else if (platform === "linux") {
      await launchLinux(terminal, cwd, cmd, mode);
    } else if (terminal === "iTerm2") {
      // iTerm2 AppleScript supports `newline NO` — literally pre-fills the command at the cursor
      // and waits for the developer to visually verify and hit Enter!
      const script =
        mode === "assist"
          ? `
tell application "iTerm"
  activate
  if (count of windows) = 0 then
    create window with default profile
  else
    tell current window
      create tab with default profile
    end tell
  end if
  tell current session of current window
    write text "${escapeAppleScript(cdLine)}"
    ${cmd ? `write text "${escapeAppleScript(cmd)}" newline NO` : ""}
  end tell
end tell`
          : `
tell application "iTerm"
  activate
  if (count of windows) = 0 then
    create window with default profile
  else
    tell current window
      create tab with default profile
    end tell
  end if
  tell current session of current window
    write text "${escapeAppleScript(fullOneLiner)}"
  end tell
end tell`;
      try {
        await run("osascript", ["-e", script], { timeout: 6000 });
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        // Fall back gracefully to macOS built-in Terminal.app when iTerm2 isn't installed.
        if (!/unable to find application|can.?t get application|not found|-2700/i.test(errText)) throw err;
        terminal = "Terminal";
        const fallbackText = mode === "assist" ? cdLine : fullOneLiner;
        const fallbackScript = `
tell application "Terminal"
  activate
  do script "${escapeAppleScript(fallbackText)}"
end tell`;
        await run("osascript", ["-e", fallbackScript], { timeout: 6000 });
      }
    } else if (terminal === "Terminal") {
      const textToRun = mode === "assist" ? cdLine : fullOneLiner;
      const script = `
tell application "Terminal"
  activate
  do script "${escapeAppleScript(textToRun)}"
end tell`;
      await run("osascript", ["-e", script], { timeout: 6000 });
    } else {
      const macAppName: Record<string, string> = {
        Ghostty: "Ghostty",
        Warp: "Warp",
        WezTerm: "WezTerm",
        Kitty: "kitty",
        Alacritty: "Alacritty",
      };
      const appName = macAppName[terminal] ?? terminal;
      if (mode === "auto" || !cmd) copied = await copyToClipboard(fullOneLiner);
      await run("open", ["-a", appName, cwd], { timeout: 5000 });
    }

    let message = `已通过 ${terminal} 自动执行启动命令，正在等待 :${service.port} 上线…`;
    const copyOnly = platform === "darwin" && terminal !== "iTerm2" && terminal !== "Terminal";
    if (mode === "assist" || copyOnly) {
      if (terminal === "iTerm2") {
        message = "已打开 iTerm2 并切入目录，命令已预填至光标处，核对后按回车即可启动。";
      } else if (copied) {
        message = `已打开 ${terminal} 并复制启动命令，粘贴回车即可启动。`;
      } else {
        message = `已打开 ${terminal}，${cmd ? "剪贴板不可用，请手动复制启动命令。" : "已切入目录。"}`;
      }
    }
    return { ok: true, mode, terminal, command: cmd || cdLine, cwd, message };
  } catch (err) {
    const fallback = await copyToClipboard(fullOneLiner)
      ? "已将完整命令复制到剪贴板。"
      : "剪贴板不可用，请手动复制完整命令。";
    return {
      ok: false,
      mode,
      terminal,
      command: fullOneLiner,
      cwd,
      message: `未能直接唤起 ${terminal}（${(err as Error).message}），${fallback}`,
    };
  }
}
