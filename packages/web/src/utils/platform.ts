import { getDefaultTerminalForPlatform, TERMINALS_BY_PLATFORM, type TerminalApp } from "@myon/shared";
import { translate, type ResolvedLocale } from "../i18n";

export function shortenHomePath(p: string): string {
  return p
    .replace(/^\/(?:Users|home)\/[^/]+/, "~")
    .replace(/^[a-z]:[\\/]Users[\\/][^\\/]+/i, "~");
}

// Keep the original /Users/ substitution in macOS command lines, including paths inside flags.
export function shortenCommandPaths(command: string, platform: string): string {
  if (platform === "darwin") return command.replace(/\/Users\/[^/\s]+/g, "~");
  return command.replace(/(["'])(.*?)\1|(?:[a-z]:[\\/]|\/)[^\s"']+/gi, (part, quote, path) =>
    quote ? quote + shortenHomePath(path) + quote : shortenHomePath(part)
  );
}

function platformTerminals(platform: string): readonly TerminalApp[] {
  return TERMINALS_BY_PLATFORM[platform === "darwin" || platform === "win32" ? platform : "linux"];
}

export function getTerminalOptions(platform: string): TerminalApp[] {
  return [...platformTerminals(platform)];
}

export function resolvePlatformTerminal(saved: TerminalApp, platform: string): TerminalApp {
  return platformTerminals(platform).includes(saved) ? saved : getDefaultTerminalForPlatform(platform);
}

export function formatShortcut(
  platform: string,
  { meta, shift, key }: { meta?: boolean; shift?: boolean; key: string }
): string {
  if (platform === "darwin") return (meta ? "⌘" : "") + (shift ? "⇧" : "") + key;
  return (meta ? "Ctrl+" : "") + (shift ? "Shift+" : "") + key;
}

export function getFileManagerLabel(
  platform: string,
  locale: ResolvedLocale = "zh-CN"
): { short: string; reveal: string; revealDir: string } {
  if (platform === "darwin") {
    return {
      short: translate(locale, "platform.finder.short"),
      reveal: translate(locale, "platform.finder.reveal"),
      revealDir: translate(locale, "platform.finder.revealDir"),
    };
  }
  if (platform === "win32") {
    const reveal = translate(locale, "platform.explorer.reveal");
    return {
      short: translate(locale, "platform.explorer.short"),
      reveal,
      revealDir: reveal,
    };
  }
  const reveal = translate(locale, "platform.fileManager.reveal");
  return {
    short: translate(locale, "platform.fileManager.short"),
    reveal,
    revealDir: reveal,
  };
}

export function formatCdCommand(dir: string, platform: string, terminal?: TerminalApp): string {
  if (platform === "win32") {
    if (terminal === "CMD") {
      return `cd /d "${dir.replaceAll('"', "")}"`;
    }
    return `cd "${dir.replace(/([`"$])/g, "`$1")}"`;
  }
  return "cd '" + dir.replaceAll("'", "'\\''") + "'";
}
