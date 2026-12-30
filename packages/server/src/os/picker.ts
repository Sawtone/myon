import childProcess, { execFile, type ExecFileOptions } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isSafeHttpUrl } from "../security.js";

export type DesktopRunner = (file: string, args: string[], options: ExecFileOptions) => Promise<unknown>;
const execFileAsync = promisify(execFile);

export async function pickNativePath(kind: "file" | "folder"): Promise<string | null> {
  if (process.platform !== "darwin") {
    throw new Error("原生系统目录选择器当前仅支持 macOS，请直接粘贴路径或拖放文件。");
  }

  const script =
    kind === "folder"
      ? `POSIX path of (choose folder with prompt "选择要导入 Myon 的外部目录")`
      : `POSIX path of (choose file of type {"public.html", "html", "htm"} with prompt "选择要导入 Myon 的 HTML 文件")`;

  try {
    const { stdout } = await execFileAsync("osascript", ["-e", script], { timeout: 120_000 });
    const picked = stdout.trim().replace(/\/+$/, "");
    return picked || null;
  } catch (err) {
    const msg = (err as Error).message || "";
    // User clicked Cancel (-128)
    if (msg.includes("-128") || msg.includes("User canceled")) return null;
    throw new Error(`无法打开系统选择器：${msg}`);
  }
}

// A newly launched browser can keep xdg-open's pipes open for its entire lifetime.
const runDesktop: DesktopRunner = (file, args, options) => {
  if (file !== "xdg-open") return execFileAsync(file, args, options);
  return new Promise<void>((resolve, reject) => {
    const child = childProcess.spawn(file, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
};

export async function revealInFinder(targetPath: string, run: DesktopRunner = runDesktop): Promise<void> {
  const target = path.resolve(targetPath);
  if (process.platform === "darwin") {
    await run("open", ["-R", "--", target], { timeout: 4000 });
    return;
  }

  const isDirectory = (await stat(target)).isDirectory();
  if (process.platform === "win32") {
    try {
      // Explorer expects the /select, prefix outside the quoted path.
      await run("explorer.exe", [isDirectory ? `"${target}"` : `/select,"${target}"`], {
        windowsVerbatimArguments: true,
        timeout: 4000,
      });
    } catch (err) {
      // Explorer also returns 1 when reusing an existing shell window.
      if ((err as { code?: number }).code !== 1) throw err;
    }
    return;
  }
  await run("xdg-open", [isDirectory ? target : path.dirname(target)], {});
}

export async function openExternalUrl(url: string, run: DesktopRunner = runDesktop): Promise<void> {
  if (!isSafeHttpUrl(url)) throw new Error("仅支持打开 http 或 https 链接");
  if (process.platform === "win32") {
    // cmd parses even execFile arguments. Expand the URL once inside fixed quotes,
    // with AutoRun and delayed expansion disabled, so &, %...% and ! stay data.
    await run("cmd.exe", ["/d", "/v:off", "/c", "start", '""', '"%MYON_OPEN_URL%"'], {
      env: { ...process.env, MYON_OPEN_URL: url.replaceAll('"', "%22") },
      windowsVerbatimArguments: true,
      windowsHide: true,
      timeout: 4000,
    });
    return;
  }
  if (process.platform === "darwin") await run("open", [url], { timeout: 4000 });
  else await run("xdg-open", [url], {});
}
