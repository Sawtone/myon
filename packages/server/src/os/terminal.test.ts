import assert from "node:assert/strict";
import childProcess, { type ExecFileOptions, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { TERMINALS_BY_PLATFORM, getDefaultTerminalForPlatform, type ServiceConfig } from "@myon/shared";
import { openExternalUrl, pickNativePath, revealInFinder } from "./picker.js";
import {
  buildLinuxTerminalInvocation,
  buildWindowsTerminalInvocation,
  copyToClipboard,
  launchServiceInTerminal,
} from "./terminal.js";

const service: ServiceConfig = {
  id: "dev", name: "dev", projectId: "demo", port: 5173, host: "localhost",
  path: "/", extraPaths: [], stack: "", notes: "", cwd: "/tmp/O'Brien & Co",
  steps: [{ title: "start", cmd: 'npm run dev -- "a & b"' }],
};
const cmd = service.steps[0].cmd;
const winDir = String.raw`C:\My App\O'Brien & Co`;
const thisFile = fileURLToPath(import.meta.url);

function desktop(t: TestContext, platform: NodeJS.Platform, outcomes: Record<string, number | "ENOENT" | "EPIPE" | "running"> = {}) {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  t.after(() => { Object.defineProperty(process, "platform", original); });

  const spawned: { file: string; args: string[]; options: SpawnOptions; input: Buffer; unref: boolean }[] = [];
  t.mock.method(childProcess, "spawn", (file: string, args: string[], options: SpawnOptions) => {
    const call = { file, args, options, input: Buffer.alloc(0), unref: false };
    spawned.push(call);
    const stdin = new PassThrough();
    stdin.on("data", (data) => { call.input = data; });
    const child = Object.assign(new EventEmitter(), { stdin, unref() { call.unref = true; } });
    queueMicrotask(() => {
      const result = outcomes[file] ?? 0;
      if (result !== "ENOENT") child.emit("spawn");
      if (result === "running") return;
      if (result === "ENOENT") {
        child.emit("error", Object.assign(new Error(file), { code: result }));
      } else {
        if (result === "EPIPE") stdin.emit("error", new Error("EPIPE"));
        child.emit("exit", result, null);
      }
      child.emit("close", result, null);
    });
    return child;
  });

  const executed: { file: string; args: string[]; options: ExecFileOptions }[] = [];
  const run = async (file: string, args: string[], options: ExecFileOptions) => {
    executed.push({ file, args, options });
    if (outcomes[file]) throw Object.assign(new Error(file), { code: outcomes[file] });
  };
  return { spawned, executed, run };
}

test("platform lists retain macOS order and provide defaults for old preferences", () => {
  assert.deepEqual(TERMINALS_BY_PLATFORM.darwin, ["Terminal", "iTerm2", "Ghostty", "Warp", "WezTerm", "Kitty", "Alacritty"]);
  assert.equal(getDefaultTerminalForPlatform("darwin"), "Terminal");
  assert.equal(getDefaultTerminalForPlatform("linux"), "System");
  assert.equal(getDefaultTerminalForPlatform("win32"), "Windows Terminal");
});

test("iTerm2 assist changes directory and pre-fills escaped text with newline NO", async (t) => {
  const { spawned, executed, run } = desktop(t, "darwin");
  const steps = [{ title: "", cmd: String.raw`echo "a\b"` }, ...service.steps];
  const result = await launchServiceInTerminal({ ...service, steps }, "iTerm2", "assist", run);
  assert.equal(result.ok, true);
  assert.equal(spawned[0].file, "pbcopy");
  assert.equal(spawned[0].input.toString(), String.raw`echo "a\b" && npm run dev -- "a & b"`);
  assert.equal(executed[0].file, "osascript");
  const script = executed[0].args[1];
  assert.match(script, /create tab with default profile/);
  assert.deepEqual(script.trim().split("\n").map(s => s.trim()).filter(s => s.startsWith("write text")), [
    String.raw`write text "cd '/tmp/O'\\''Brien & Co'"`,
    String.raw`write text "echo \"a\\b\" && npm run dev -- \"a & b\"" newline NO`,
  ]);
});

test("iTerm2 assist folds CR and LF inside the single prefilled command", async (t) => {
  const { executed, run } = desktop(t, "darwin");
  const steps = [{ title: "run", cmd: "echo first\r\npwd\rwhoami\nls" }];
  const result = await launchServiceInTerminal({ ...service, steps }, "iTerm2", "assist", run);
  assert.equal(result.ok, true);
  assert.match(executed[0].args[1], /write text "echo first pwd whoami ls" newline NO/);
});

test("iTerm2 auto runs one escaped line and Terminal assist only changes directory", async (t) => {
  const { executed, spawned, run } = desktop(t, "darwin");
  await launchServiceInTerminal(service, "iTerm2", "auto", run);
  assert.equal(spawned.length, 0);
  assert.ok(executed[0].args[1].includes(String.raw`write text "cd '/tmp/O'\\''Brien & Co' && npm run dev -- \"a & b\""`));
  assert.doesNotMatch(executed[0].args[1], /newline NO/);
  await launchServiceInTerminal(service, "Terminal", "assist", run);
  assert.match(executed[1].args[1], /tell application "Terminal"[\s\S]+do script "cd /);
  assert.doesNotMatch(executed[1].args[1], /npm/);
  assert.equal(spawned[0].input.toString(), cmd);
});

test("macOS Ghostty, Warp, WezTerm, Kitty and Alacritty keep open -a and pbcopy behavior", async (t) => {
  const { executed, spawned, run } = desktop(t, "darwin");
  await launchServiceInTerminal(service, "Ghostty", "assist", run);
  const result = await launchServiceInTerminal(service, "Warp", "auto", run);
  await launchServiceInTerminal(service, "WezTerm", "assist", run);
  await launchServiceInTerminal(service, "Kitty", "assist", run);
  await launchServiceInTerminal(service, "Alacritty", "assist", run);
  assert.match(result.message, /已打开 Warp.*复制.*粘贴/);
  assert.doesNotMatch(result.message, /自动执行/);
  assert.deepEqual(executed.map(({ file, args }) => [file, ...args]), [
    ["open", "-a", "Ghostty", service.cwd],
    ["open", "-a", "Warp", service.cwd],
    ["open", "-a", "WezTerm", service.cwd],
    ["open", "-a", "kitty", service.cwd],
    ["open", "-a", "Alacritty", service.cwd],
  ]);
  assert.deepEqual(spawned.slice(0, 2).map(s => [s.file, s.input.toString()]), [
    ["pbcopy", cmd], ["pbcopy", String.raw`cd '/tmp/O'\''Brien & Co' && npm run dev -- "a & b"`],
  ]);
});

test("macOS iTerm2 automatically falls back to Terminal.app when iTerm2 is not installed", async (t) => {
  desktop(t, "darwin");
  const scripts: string[] = [];
  const run = async (_file: string, args: string[]) => {
    scripts.push(args[1]);
    if (scripts.length === 1) {
      throw new Error('execution error: Unable to find application named "iTerm" (-2700)');
    }
  };
  const result = await launchServiceInTerminal(service, "iTerm2", "assist", run);
  assert.equal(result.ok, true);
  assert.equal(result.terminal, "Terminal");
  assert.equal(scripts.length, 2);
  assert.match(scripts[0], /tell application "iTerm"/);
  assert.match(scripts[1], /tell application "Terminal"/);
});

test("Ghostty auto reports clipboard failure without claiming execution", async (t) => {
  const { run } = desktop(t, "darwin", { pbcopy: 1 });
  const result = await launchServiceInTerminal(service, "Ghostty", "auto", run);
  assert.match(result.message, /已打开 Ghostty.*剪贴板不可用/);
  assert.doesNotMatch(result.message, /自动执行/);
});

test("Linux terminal flags separate cwd, assist and the login shell runbook", () => {
  const { cwd } = service;
  const cases = [
    ["Kitty", "kitty", ["--directory", cwd], []],
    ["Alacritty", "alacritty", ["--working-directory", cwd], ["-e"]],
    ["WezTerm", "wezterm", ["start", "--cwd", cwd], ["--"]],
    ["Ghostty", "ghostty", [`--working-directory=${cwd}`], ["-e"]],
    ["GNOME Terminal", "gnome-terminal", [`--working-directory=${cwd}`], ["--"]],
    ["Konsole", "konsole", ["--workdir", cwd], ["-e"]],
    ["System", "x-terminal-emulator", [], ["-e"]],
    ["xterm", "xterm", [], ["-e"]],
  ] as const;
  for (const [terminal, file, args, separator] of cases) {
    assert.deepEqual(buildLinuxTerminalInvocation(terminal, cwd, cmd, "assist"), { file, args, cwd });
    const auto = buildLinuxTerminalInvocation(terminal, cwd, cmd, "auto");
    assert.deepEqual(auto, { file, cwd, args: [
      ...args, ...separator, "sh", "-c", '"${SHELL:-sh}" -lc "$1"; exec "${SHELL:-sh}"', "myon", cmd,
    ] });
  }
});

test("Linux assist copies first and probes System terminals in order for stale iTerm2", async (t) => {
  const { spawned } = desktop(t, "linux", {
    "x-terminal-emulator": "ENOENT", "gnome-terminal": 1, konsole: "ENOENT",
    kitty: 2, alacritty: "ENOENT", ghostty: "ENOENT",
  });
  const result = await launchServiceInTerminal(service, "iTerm2", "assist");
  assert.equal(result.ok, true);
  assert.equal(result.terminal, "System");
  assert.deepEqual(spawned.map(s => s.file), [
    "wl-copy", "x-terminal-emulator", "gnome-terminal", "konsole", "kitty", "alacritty", "ghostty", "xterm",
  ]);
  assert.equal(spawned[0].input.toString(), cmd);
  assert.ok(spawned.slice(1).every(s => s.options.detached && s.options.stdio === "ignore" && s.unref));
  assert.deepEqual(spawned.at(-1)?.args, []);
  assert.equal(spawned.at(-1)?.options.cwd, service.cwd);
});

test("Linux clipboard falls through ENOENT and EPIPE to xsel with UTF-8 input", async (t) => {
  const { spawned } = desktop(t, "linux", { "wl-copy": "ENOENT", xclip: "EPIPE" });
  assert.equal(await copyToClipboard("中文 & abc"), true);
  assert.deepEqual(spawned.map(s => [s.file, ...s.args]), [
    ["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"],
  ]);
  assert.equal(spawned[2].input.toString(), "中文 & abc");
});

test("failed launch returns the quoted one-liner even when every clipboard tool fails", async (t) => {
  const { spawned } = desktop(t, "linux", { kitty: 1, "wl-copy": 1, xclip: "ENOENT", xsel: "ENOENT" });
  const result = await launchServiceInTerminal(service, "Kitty", "auto");
  assert.equal(result.ok, false);
  assert.match(result.message, /剪贴板不可用/);
  assert.equal(result.command, String.raw`cd '/tmp/O'\''Brien & Co' && npm run dev -- "a & b"`);
  assert.equal(spawned.at(-1)?.input.toString(), result.command);
});

test("Windows builders keep paths separate, preserve quotes and keep shells open", () => {
  for (const terminal of TERMINALS_BY_PLATFORM.win32) {
    const assist = buildWindowsTerminalInvocation(terminal, winDir, cmd, "assist");
    const auto = buildWindowsTerminalInvocation(terminal, winDir, cmd, "auto");
    assert.equal(assist.cwd, winDir);
    assert.equal(auto.cwd, winDir);
    if (terminal === "CMD") {
      assert.equal(assist.file, "cmd.exe");
      assert.deepEqual(assist.args, ["/d", "/v:off", "/s", "/k"]);
      assert.equal(auto.windowsVerbatimArguments, true);
      assert.deepEqual(auto.args, [...assist.args, '"npm run dev -- "a & b""']);
    } else {
      assert.equal(assist.file, terminal === "Windows Terminal" ? "wt.exe" : "powershell.exe");
      assert.deepEqual(assist.args, terminal === "Windows Terminal"
        ? ["-d", winDir, "powershell.exe", "-NoExit"] : ["-NoExit"]);
      assert.deepEqual(auto.args.slice(0, -1), [...assist.args, "-EncodedCommand"]);
      assert.equal(Buffer.from(auto.args.at(-1)!, "base64").toString("utf16le"), cmd);
    }
  }
});

test("Windows assist falls back from iTerm2 and writes UTF-8 to both PowerShell and clip", async (t) => {
  const { spawned } = desktop(t, "win32", { "powershell.exe": 1 });
  const steps = [{ title: "", cmd: "echo 你好" }, ...service.steps];
  const result = await launchServiceInTerminal({ ...service, cwd: winDir, steps }, "iTerm2", "assist");
  assert.equal(result.terminal, "Windows Terminal");
  assert.deepEqual(spawned.map(s => s.file), ["powershell.exe", "clip.exe", "wt.exe"]);
  assert.deepEqual(spawned[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.match(spawned[0].args[3], /InputEncoding.*UTF8.*Set-Clipboard -Value \(\[Console\]::In.ReadToEnd\(\)\)/);
  assert.match(result.command, /echo 你好; if \(!\$\?\) \{ return \}; npm run dev/);
  assert.equal(spawned[0].input.toString(), result.command);
  assert.equal(spawned[1].input.toString("utf8"), result.command);
  assert.equal(spawned[2].options.cwd, winDir);
});

test("Windows clip.exe fallback writes an entire ASCII command with no embedded NUL", async (t) => {
  const { spawned } = desktop(t, "win32", { "powershell.exe": "ENOENT" });
  assert.equal(await copyToClipboard("npm run dev"), true);
  assert.equal(spawned[1].file, "clip.exe");
  assert.deepEqual(spawned[1].input, Buffer.from("npm run dev"));
});

test("missing wt.exe falls back to PowerShell, then rebuilds CMD commands if needed", async (t) => {
  const outcomes: Record<string, "ENOENT"> = { "wt.exe": "ENOENT" };
  const { spawned } = desktop(t, "win32", outcomes);
  const config = { ...service, cwd: winDir, steps: [{ title: "", cmd: "echo ok" }, ...service.steps] };
  const ps = await launchServiceInTerminal(config, "Windows Terminal", "auto");
  assert.equal(ps.ok, true);
  assert.equal(ps.terminal, "PowerShell");
  assert.deepEqual(spawned.map((s) => s.file), ["wt.exe", "powershell.exe"]);
  assert.match(ps.command, /if \(!\$\?\)/);
  outcomes["powershell.exe"] = "ENOENT";
  const result = await launchServiceInTerminal(config, "Windows Terminal", "auto");
  assert.equal(result.ok, true);
  assert.equal(result.terminal, "CMD");
  assert.equal(result.command, "echo ok && " + cmd);
  assert.equal(spawned.at(-1)?.file, "cmd.exe");
});

test("Windows launch failures copy a shell-specific one-liner with a literal directory", async (t) => {
  const { spawned } = desktop(t, "win32", { "wt.exe": 1, "cmd.exe": 1 });
  for (const terminal of ["Windows Terminal", "CMD"] as const) {
    const result = await launchServiceInTerminal({ ...service, cwd: winDir }, terminal, "auto");
    assert.equal(result.ok, false);
    assert.equal(result.command, terminal === "CMD"
      ? `cd /d "${winDir}" && ${cmd}`
      : String.raw`if (Set-Location -LiteralPath 'C:\My App\O''Brien & Co' -PassThru) { ${cmd} }`);
    assert.equal(spawned.at(-1)?.input.toString(), result.command);
    assert.match(result.message, /已将完整命令复制/);
  }
});

test("openExternalUrl rejects non-HTTP schemes and control characters before dispatch", async (t) => {
  const { run, executed } = desktop(t, "win32");
  for (const url of ["file:///etc/hosts", "javascript:alert(1)", "https://example.com/\nstart"]) {
    await assert.rejects(openExternalUrl(url, run), /http 或 https/);
  }
  assert.equal(executed.length, 0);
});

test("Windows start keeps URL metacharacters out of the command line", async (t) => {
  const { run, executed } = desktop(t, "win32");
  const url = 'https://example.com/?a=1&b=%PATH%!x!"&c=3';
  await openExternalUrl(url, run);
  const { file, args, options } = executed[0];
  assert.equal(file, "cmd.exe");
  assert.deepEqual(args, ["/d", "/v:off", "/c", "start", '""', '"%MYON_OPEN_URL%"']);
  assert.equal(options.windowsVerbatimArguments, true);
  assert.equal(options.env?.MYON_OPEN_URL, url.replace('"', "%22"));
});

test("Explorer selects files, opens directories and tolerates only exit code 1", async (t) => {
  const outcomes = { "explorer.exe": 1 };
  const { run, executed } = desktop(t, "win32", outcomes);
  await revealInFinder(thisFile, run);
  await revealInFinder(path.dirname(thisFile), run);
  assert.deepEqual(executed.map(e => [e.file, ...e.args]), [
    ["explorer.exe", `/select,"${thisFile}"`], ["explorer.exe", `"${path.dirname(thisFile)}"`],
  ]);
  outcomes["explorer.exe"] = 2;
  await assert.rejects(revealInFinder(thisFile, run), { code: 2 });
});

test("Linux xdg-open receives the containing directory or URL, with manual path selection", async (t) => {
  const { run, executed } = desktop(t, "linux");
  const dir = path.dirname(thisFile);
  const url = "http://localhost:4820/?a=1&b=2";
  await revealInFinder(thisFile, run);
  await revealInFinder(dir, run);
  await openExternalUrl(url, run);
  assert.deepEqual(executed.map(e => [e.file, ...e.args]), [
    ["xdg-open", dir], ["xdg-open", dir], ["xdg-open", url],
  ]);
  await assert.rejects(pickNativePath("folder"), /粘贴路径或拖放文件/);
});

test("Linux xdg-open resolves on spawn without waiting for exit and propagates ENOENT", async (t) => {
  const outcomes: Record<string, "running" | "ENOENT"> = { "xdg-open": "running" };
  const { spawned } = desktop(t, "linux", outcomes);
  await revealInFinder(thisFile);
  await openExternalUrl("https://example.org");
  assert.equal(spawned.length, 2);
  assert.ok(spawned.every((s) =>
    s.file === "xdg-open" && s.unref && s.options.detached && s.options.stdio === "ignore"));
  outcomes["xdg-open"] = "ENOENT";
  await assert.rejects(openExternalUrl("https://example.org"), { code: "ENOENT" });
});

test("Finder and external links retain macOS open arguments", async (t) => {
  const { run, executed } = desktop(t, "darwin");
  await revealInFinder("-relative", run);
  await openExternalUrl("https://example.org", run);
  assert.deepEqual(executed.map(e => [e.file, ...e.args]), [
    ["open", "-R", "--", path.resolve("-relative")], ["open", "https://example.org"],
  ]);
});

test("a running terminal detaches after startup without waiting for the shell to exit", async (t) => {
  const { spawned } = desktop(t, "linux", { "x-terminal-emulator": "running" });
  const result = await launchServiceInTerminal(service, "System", "auto");
  assert.equal(result.ok, true);
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0].unref);
});

test("Windows Terminal escapes tab separators and CMD rejects invalid directory quotes", async (t) => {
  const { spawned } = desktop(t, "win32");
  const wt = buildWindowsTerminalInvocation("Windows Terminal", winDir + ";extra", cmd, "auto");
  assert.equal(wt.args[1], winDir + "\\;extra");
  const result = await launchServiceInTerminal({ ...service, cwd: winDir + '" & echo x' }, "CMD", "auto");
  assert.equal(result.ok, false);
  assert.equal(spawned.length, 0);
});

test("failed iTerm2 assist replaces the clipboard with the complete quoted command", async (t) => {
  const { spawned, run } = desktop(t, "darwin", { osascript: 1 });
  const result = await launchServiceInTerminal(service, "iTerm2", "assist", run);
  assert.equal(result.ok, false);
  assert.deepEqual(spawned.map(s => s.input.toString()), [
    cmd, String.raw`cd '/tmp/O'\''Brien & Co' && npm run dev -- "a & b"`,
  ]);
});
