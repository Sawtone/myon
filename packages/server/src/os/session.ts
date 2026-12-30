import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ProcessSessionContext } from "@myon/shared";

const MAX_READ_HEAD = 24 * 1024;
const MAX_READ_TAIL = 24 * 1024;
const MAX_CLAUDE_INDEX = 512 * 1024;
const CACHE_TTL_MS = 20_000;
const CODEX_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 200;
const MAX_CACHED_HOMES = 16;

interface CacheEntry {
  expiresAt: number;
  value?: ProcessSessionContext;
  antigravity?: ProcessSessionContext | null;
}

interface CodexSessionEntry {
  fullPath: string;
  mtimeMs: number;
  cwd: string;
  id: string;
  branch?: string;
  headText: string;
}

interface CodexIndex {
  expiresAt: number;
  rootMtimeMs: number;
  dateMtimes: Map<string, number>;
  entries: CodexSessionEntry[];
}

interface CodexTitles {
  mtimeMs: number;
  size: number;
  titles: Map<string, string>;
}

function createCaches() {
  return {
    contextCache: new Map<string, CacheEntry>(),
    contextInFlight: new Map<string, Promise<ProcessSessionContext | undefined>>(),
    codexIndexCache: new Map<string, CodexIndex>(),
    codexInFlight: new Map<string, Promise<CodexSessionEntry[]>>(),
    titleCache: new Map<string, CodexTitles>(),
    titlesInFlight: new Map<string, Promise<Map<string, string>>>(),
  };
}

type SessionCaches = ReturnType<typeof createCaches>;
let caches = createCaches();

export function clearSessionContextCache(): void {
  // Pending probes retain only the old maps and cannot repopulate the new caches.
  caches = createCaches();
}

function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  if (cache.size >= limit) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

function share<T>(pending: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const existing = pending.get(key);
  if (existing) return existing;
  const promise = load().finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

async function readSliceAsync(filePath: string, length: number, offset: number): Promise<string> {
  if (!length) return "";
  try {
    const fh = await fs.open(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return "";
  }
}

async function readFileHeadAsync(filePath: string, maxBytes = MAX_READ_HEAD): Promise<string> {
  const st = await fs.stat(filePath).catch(() => null);
  if (!st?.isFile()) return "";
  return readSliceAsync(filePath, Math.min(st.size, maxBytes), 0);
}

async function readFileTailAsync(filePath: string, maxBytes = MAX_READ_TAIL): Promise<string> {
  const st = await fs.stat(filePath).catch(() => null);
  if (!st?.isFile()) return "";
  const length = Math.min(st.size, maxBytes);
  return readSliceAsync(filePath, length, st.size - length);
}

export function cleanSummaryText(raw: string, maxLen = 88): string {
  if (!raw) return "";
  let text = raw;

  // Extract content from <USER_REQUEST>...</USER_REQUEST> when present
  const userReq = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReq?.[1]) {
    text = userReq[1];
  }

  // Strip common agent system/context XML wrapper blocks
  text = text
    .replace(
      /<(system-reminder|environment_context|ide_opened_file|ide_selection|local-command-caveat|command-name|command-message|command-args|user_information|ADDITIONAL_METADATA|INSTRUCTIONS|permissions|collaboration_mode|turn_aborted)[^>]*>[\s\S]*?<\/\1>/gi,
      " "
    )
    .replace(/<[^>]{1,80}>/g, " ");

  // Pick the first substantive non-boilerplate line
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^#{1,6}\s*(AGENTS\.md|CLAUDE\.md|System|Environment)/i.test(line)) return false;
      if (/^(Warmup|Caveat:|This session is being continued)/i.test(line)) return false;
      if (/^[-*_`]{3,}$/.test(line)) return false;
      return true;
    });

  let joined = lines.join(" ").trim();
  // Strip leading markdown markers
  joined = joined
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|>\s*|\d+[.)])\s+/, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (!joined || joined.length < 2) return "";
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trimEnd()}…`;
}

export interface HarnessPathMatch {
  harness?: string;
  isTemporary: boolean;
  harnessRoot?: string;
  sessionIdHint?: string;
}

function normalizedPath(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  if (/^\/+$/.test(normalized)) return "/";
  return normalized.replace(/\/+$/, "");
}

function pathKey(value: string): string {
  const norm = normalizedPath(value);
  return /^(?:[a-z]:|\/\/)/i.test(norm) ? norm.toLowerCase() : norm;
}

export function detectHarnessPath(cwd: string): HarnessPathMatch {
  if (!cwd) return { isTemporary: false };
  const norm = normalizedPath(cwd);

  const codexWt = norm.match(/^(.*\/\.codex\/worktrees\/([^/]+))(?:\/.*)?$/i);
  if (codexWt) {
    return { harness: "Codex", isTemporary: true, harnessRoot: codexWt[1], sessionIdHint: codexWt[2] };
  }

  const claudeWt = norm.match(/^(.*\/\.claude\/worktrees\/([^/]+))(?:\/.*)?$/i);
  if (claudeWt) {
    return { harness: "Claude Code", isTemporary: true, harnessRoot: claudeWt[1], sessionIdHint: claudeWt[2] };
  }

  const cursorWt = norm.match(/^(.*\/\.cursor\/worktrees\/[^/]+\/([^/]+))(?:\/.*)?$/i);
  if (cursorWt) {
    return { harness: "Cursor", isTemporary: true, harnessRoot: cursorWt[1], sessionIdHint: cursorWt[2] };
  }

  const agyBrain = norm.match(/^(.*\/\.gemini\/antigravity\/brain\/([^/]+))(?:\/.*)?$/i);
  if (agyBrain) {
    return { harness: "Antigravity", isTemporary: true, harnessRoot: agyBrain[1], sessionIdHint: agyBrain[2] };
  }

  const agyWt = norm.match(/^(.*\/\.gemini\/(?:antigravity\/)?(?:worktrees|tmp)\/([^/]+))(?:\/.*)?$/i);
  if (agyWt) {
    return { harness: "Antigravity", isTemporary: true, harnessRoot: agyWt[1], sessionIdHint: agyWt[2] };
  }

  const openCode = norm.match(/^(.*\/\.opencode\/[^/]+)(?:\/.*)?$/i);
  if (openCode) {
    return { harness: "OpenCode", isTemporary: true, harnessRoot: openCode[1] };
  }

  const conductor = norm.match(/^(.*\/conductor\/workspaces\/[^/]+\/([^/]+))(?:\/.*)?$/i);
  if (conductor) {
    return { harness: "Conductor", isTemporary: true, harnessRoot: conductor[1], sessionIdHint: conductor[2] };
  }

  const harnessNamed = norm.match(/^(.*\/(?:\.?harness|agent-harness)[-_]([^/]+))(?:\/.*)?$/i);
  if (harnessNamed) {
    return {
      harness: "Harness",
      isTemporary: true,
      harnessRoot: harnessNamed[1],
      sessionIdHint: harnessNamed[2],
    };
  }

  const harnessDir = norm.match(/^(.*\/(?:\.?harness|agent-harness)(?:\/([^/]+))?)(?:\/.*)?$/i);
  if (harnessDir) {
    return {
      harness: "Harness",
      isTemporary: true,
      harnessRoot: harnessDir[1],
      sessionIdHint: harnessDir[2],
    };
  }

  const genericWt = norm.match(/^(.*\/(?:\.?worktrees)\/([^/]+))(?:\/.*)?$/i);
  if (genericWt) {
    return { harness: "Worktree", isTemporary: true, harnessRoot: genericWt[1], sessionIdHint: genericWt[2] };
  }

  if (/(?:^|\/)[^/]*-wt-[^/]+(?:\/|$)/i.test(norm)) {
    return { harness: "Worktree", isTemporary: true, harnessRoot: norm };
  }

  const temp = normalizedPath(os.tmpdir());
  if (temp && pathKey(norm).startsWith(pathKey(temp) + "/")) {
    const end = norm.indexOf("/", temp.length + 1);
    return { harness: "临时目录", isTemporary: true, harnessRoot: end < 0 ? norm : norm.slice(0, end) };
  }
  const tmpDir = norm.match(/^[a-z]:\/users\/[^/]+\/appdata\/local\/temp\/[^/]+/i)
    ?? norm.match(/^(?:\/private)?\/tmp\/[^/]+|^\/var\/folders\/[^/]+\/[^/]+\/T\/[^/]+/);
  if (tmpDir) {
    return { harness: "临时目录", isTemporary: true, harnessRoot: tmpDir[0] };
  }

  return { isTemporary: false };
}

interface GitInfo {
  gitBranch?: string;
  isWorktree: boolean;
  lastCommit?: string;
}

function* gitParents(cwd: string) {
  let dir = cwd;
  for (let depth = 0; depth < 3 && dir && path.dirname(dir) !== dir; depth++) {
    yield path.join(dir, ".git");
    dir = path.dirname(dir);
  }
}

function resolveGitDir(dotGit: string, content: string) {
  const target = content.trim().match(/^gitdir:\s*(.+)$/m)?.[1];
  const gitDir = target ? path.resolve(path.dirname(dotGit), target.trim().replaceAll("\\", "/")) : dotGit;
  return { gitDir, isWorktree: !!target && /\/worktrees\//i.test(normalizedPath(gitDir)) };
}

function parseGitInfo(isWorktree: boolean, head: string, logTail: string): GitInfo {
  const headRaw = head.trim();
  let gitBranch: string | undefined;
  const refMatch = headRaw.match(/^ref:\s*refs\/heads\/(.+)$/);
  if (refMatch?.[1]) {
    gitBranch = refMatch[1].trim();
  } else if (/^[0-9a-f]{7,40}$/i.test(headRaw)) {
    gitBranch = headRaw.slice(0, 7);
  }

  let lastCommit: string | undefined;
  if (logTail) {
    const lines = logTail.trim().split("\n").reverse();
    for (const line of lines) {
      const tabIdx = line.indexOf("\t");
      if (tabIdx < 0) continue;
      const msg = line.slice(tabIdx + 1).trim();
      const commitMatch = msg.match(/^commit(?:\s*\([^)]+\))?:\s*(.+)$/);
      if (commitMatch?.[1]) {
        lastCommit = cleanSummaryText(commitMatch[1], 64);
        break;
      }
    }
  }

  return { gitBranch, isWorktree, lastCommit };
}

async function readGitInfoAsync(cwd: string): Promise<GitInfo> {
  for (const dotGit of gitParents(cwd)) {
    const st = await fs.stat(dotGit).catch(() => null);
    if (!st) continue;
    const { gitDir, isWorktree } = resolveGitDir(dotGit, st.isFile() ? await readFileHeadAsync(dotGit, 1024) : "");
    const [head, logTail] = await Promise.all([
      readFileHeadAsync(path.join(gitDir, "HEAD"), 512),
      readFileTailAsync(path.join(gitDir, "logs", "HEAD"), 2048),
    ]);
    return parseGitInfo(isWorktree, head, logTail);
  }
  return { isWorktree: false };
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        if ((rec.type === "text" || rec.type === "input_text") && typeof rec.text === "string") {
          parts.push(rec.text);
        }
      }
    }
    return parts.join("\n");
  }
  return "";
}

function extractFromJsonlText(content: string): { summary?: string; branch?: string; sessionId?: string } {
  let summary: string | undefined;
  let firstUser: string | undefined;
  let branch: string | undefined;
  let sessionId: string | undefined;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line[0] !== "{") continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (!branch && typeof obj.gitBranch === "string" && obj.gitBranch) branch = obj.gitBranch;
    if (!sessionId && typeof obj.slug === "string" && obj.slug) sessionId = obj.slug;
    if (!sessionId && typeof obj.sessionId === "string" && obj.sessionId) sessionId = obj.sessionId.slice(0, 8);

    // Claude / generic summary entry
    if (obj.type === "summary" && typeof obj.summary === "string") {
      const cleaned = cleanSummaryText(obj.summary);
      if (cleaned) summary = cleaned;
    }

    // Generic title / task field
    if (!summary && typeof obj.title === "string") {
      const cleaned = cleanSummaryText(obj.title);
      if (cleaned) summary = cleaned;
    }

    // Codex session_meta
    if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
      const payload = obj.payload as Record<string, unknown>;
      if (!sessionId && typeof payload.id === "string") sessionId = payload.id.slice(0, 8);
      if (!branch && payload.git && typeof payload.git === "object") {
        const git = payload.git as Record<string, unknown>;
        if (typeof git.branch === "string") branch = git.branch;
      }
    }

    // Codex event_msg user_message
    if (!firstUser && obj.type === "event_msg" && obj.payload && typeof obj.payload === "object") {
      const payload = obj.payload as Record<string, unknown>;
      if (payload.type === "user_message" && typeof payload.message === "string") {
        const cleaned = cleanSummaryText(payload.message);
        if (cleaned) firstUser = cleaned;
      }
    }

    // Codex response_item user message
    if (!firstUser && obj.type === "response_item" && obj.payload && typeof obj.payload === "object") {
      const payload = obj.payload as Record<string, unknown>;
      if (payload.role === "user") {
        const cleaned = cleanSummaryText(extractTextFromMessageContent(payload.content));
        if (cleaned) firstUser = cleaned;
      }
    }

    // Claude Code user entry or generic transcript user message
    if (!firstUser && obj.type === "user" && !obj.isMeta) {
      const msg = obj.message as Record<string, unknown> | undefined;
      const raw = msg ? extractTextFromMessageContent(msg.content) : extractTextFromMessageContent(obj.content);
      const cleaned = cleanSummaryText(raw);
      if (cleaned) firstUser = cleaned;
    }

    if (!firstUser && obj.role === "user") {
      const cleaned = cleanSummaryText(extractTextFromMessageContent(obj.content));
      if (cleaned) firstUser = cleaned;
    }
  }

  return { summary: summary || firstUser, branch, sessionId };
}

function parseLocalJson(raw: string): ProcessSessionContext | undefined {
  if (!raw) return;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const titleField =
      data.summary ??
      data.title ??
      data.thread_name ??
      data.task ??
      data.prompt ??
      data.goal ??
      data.objective ??
      data.description;
    const sessionTitle = typeof titleField === "string" ? cleanSummaryText(titleField) : undefined;
    const idField = data.sessionId ?? data.session_id ?? data.id ?? data.slug;
    const sessionId = typeof idField === "string" && idField.trim() ? idField.trim().slice(0, 12) : undefined;
    const branchField = data.gitBranch ?? data.branch;
    const gitBranch = typeof branchField === "string" && branchField.trim() ? branchField.trim() : undefined;
    const harnessField = data.harness ?? data.agent ?? data.source;
    const harness = typeof harnessField === "string" && harnessField.trim() ? harnessField.trim() : undefined;
    if (sessionTitle || sessionId || gitBranch) {
      return { sessionTitle, sessionId, gitBranch, ...(harness ? { harness } : {}) };
    }
  } catch {
    // Ignore malformed local metadata.
  }
}

function parseTranscript(raw: string): ProcessSessionContext | undefined {
  const { summary, sessionId, branch } = extractFromJsonlText(raw);
  if (summary || sessionId) return { sessionTitle: summary, sessionId, gitBranch: branch };
}

function parseTask(raw: string): ProcessSessionContext | undefined {
  const sessionTitle = cleanSummaryText(raw);
  if (sessionTitle) return { sessionTitle };
}

function* localFiles(cwd: string, harnessRoot: string | undefined, isTemporary: boolean) {
  const dirs: string[] = [cwd];
  const root = harnessRoot && pathKey(harnessRoot);
  if (root && pathKey(cwd).startsWith(root + "/")) {
    let cur = path.dirname(cwd);
    for (let i = 0; i < 3 && cur; i++) {
      const key = pathKey(cur);
      if (key !== root && !key.startsWith(root + "/")) break;
      if (!dirs.includes(cur)) dirs.push(cur);
      if (key === root) break;
      cur = path.dirname(cur);
    }
  }

  const jsonCandidates = [
    "session.json",
    ".session.json",
    "harness.json",
    ...(isTemporary ? ["meta.json", "metadata.json", "task.json", "context.json"] : []),
    ".harness/session.json",
    ".harness/meta.json",
    ".agent/session.json",
    ".claude/session.json",
  ];

  for (const dir of dirs) {
    for (const rel of jsonCandidates) {
      yield { file: path.join(dir, rel), limit: 16 * 1024, parse: parseLocalJson };
    }
    if (!isTemporary) continue;
    for (const rel of ["session.jsonl", "transcript.jsonl", "events.jsonl", ".harness/session.jsonl"]) {
      yield { file: path.join(dir, rel), limit: MAX_READ_HEAD, parse: parseTranscript };
    }
    for (const rel of ["task.md", "TASK.md", "prompt.md", "prompt.txt", "SESSION.md", "implementation_plan.md"]) {
      yield { file: path.join(dir, rel), limit: 4096, parse: parseTask };
    }
  }
}

async function readLocalHarnessMetaAsync(cwd: string, harnessRoot: string | undefined, isTemporary: boolean) {
  for (const { file, limit, parse } of localFiles(cwd, harnessRoot, isTemporary)) {
    const meta = parse(await readFileHeadAsync(file, limit));
    if (meta) return meta;
  }
}

function claudeProjectDirs(cwd: string, homeDir: string) {
  const projectsDir = path.join(homeDir, ".claude", "projects");
  const norm = normalizedPath(cwd);
  const alternate = norm.replace(/^([a-z]):\//i, "$1-/").replace(/[/.]/g, "-");
  const candidates = [...new Set([norm.replace(/[^a-zA-Z0-9-]/g, "-"), alternate])];
  return candidates.map((name) => path.join(projectsDir, name));
}

function parseClaudeIndex(raw: string): ProcessSessionContext | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      entries?: Array<{
        sessionId?: string;
        summary?: string;
        firstPrompt?: string;
        gitBranch?: string;
        modified?: string;
        fileMtime?: number;
      }>;
    };
    const entries = (parsed.entries || []).slice().sort((a, b) => {
      const ta = a.fileMtime ?? (a.modified ? Date.parse(a.modified) : 0);
      const tb = b.fileMtime ?? (b.modified ? Date.parse(b.modified) : 0);
      return tb - ta;
    });
    for (const entry of entries) {
      const title = cleanSummaryText(entry.summary || entry.firstPrompt || "");
      if (title) {
        return {
          harness: "Claude Code",
          sessionTitle: title,
          gitBranch: entry.gitBranch || undefined,
          sessionId: entry.sessionId?.slice(0, 8),
        };
      }
    }
  } catch {
    // Fall through to JSONL on a partial or invalid index.
  }
  return null;
}

interface SessionFile {
  fullPath: string;
  mtimeMs: number;
}

function recentClaudeFiles(files: SessionFile[]) {
  return files.sort((a, b) => {
    // Prefer main sessions over agent-* subagent logs.
    const aSub = Number(path.basename(a.fullPath).startsWith("agent-"));
    const bSub = Number(path.basename(b.fullPath).startsWith("agent-"));
    return aSub - bSub || b.mtimeMs - a.mtimeMs;
  }).slice(0, 3);
}

function claudeFromSlices(fullPath: string, tail: ReturnType<typeof extractFromJsonlText>, head: string) {
  const parsed = extractFromJsonlText(head);
  const summary = tail.summary || parsed.summary;
  const branch = tail.branch || parsed.branch;
  const sessionId = tail.sessionId || parsed.sessionId || path.basename(fullPath, ".jsonl").slice(0, 8);
  if (summary || branch) return { harness: "Claude Code", sessionTitle: summary, gitBranch: branch, sessionId };
}

async function jsonlFilesAsync(dir: string): Promise<SessionFile[]> {
  const names = (await fs.readdir(dir).catch(() => [])).filter((name) => name.endsWith(".jsonl"));
  const files: SessionFile[] = [];
  for (let i = 0; i < names.length; i += 32) {
    const batch = await Promise.all(names.slice(i, i + 32).map(async (name) => {
      const fullPath = path.join(dir, name);
      const st = await fs.stat(fullPath).catch(() => null);
      if (st?.isFile()) return { fullPath, mtimeMs: st.mtimeMs };
    }));
    for (const file of batch) if (file) files.push(file);
  }
  return files;
}

async function readClaudeSessionAsync(cwd: string, homeDir: string) {
  for (const dir of claudeProjectDirs(cwd, homeDir)) {
    const project = await fs.stat(dir).catch(() => null);
    if (!project?.isDirectory()) continue;
    const indexPath = path.join(dir, "sessions-index.json");
    const st = await fs.stat(indexPath).catch(() => null);
    if (st?.isFile() && st.size > 0 && st.size <= MAX_CLAUDE_INDEX) {
      const session = parseClaudeIndex(await readSliceAsync(indexPath, st.size, 0));
      if (session) return session;
    }
    for (const { fullPath } of recentClaudeFiles(await jsonlFilesAsync(dir))) {
      const tail = extractFromJsonlText(await readFileTailAsync(fullPath));
      const session = claudeFromSlices(fullPath, tail, tail.summary ? "" : await readFileHeadAsync(fullPath));
      if (session) return session;
    }
    break;
  }
}

function parseCodexTitles(tail: string) {
  const titles = new Map<string, string>();
  for (const raw of tail.split("\n")) {
    if (!raw.trimStart().startsWith("{")) continue;
    try {
      const obj = JSON.parse(raw) as { id?: string; thread_name?: string };
      if (typeof obj.id !== "string" || typeof obj.thread_name !== "string") continue;
      const title = cleanSummaryText(obj.thread_name);
      if (title) titles.set(obj.id, title);
    } catch {
      // The first line of a tail slice may be incomplete.
    }
  }
  return titles;
}

function parseCodexEntry(file: SessionFile, headText: string): CodexSessionEntry | undefined {
  try {
    const meta = JSON.parse(headText.split("\n", 1)[0]) as {
      type?: string;
      payload?: { id?: string; cwd?: string; git?: { branch?: string } };
    };
    const payload = meta.payload;
    if (meta.type !== "session_meta" || typeof payload?.cwd !== "string" || !payload.cwd) return;
    return {
      ...file,
      cwd: pathKey(payload.cwd),
      id: typeof payload.id === "string" ? payload.id : "",
      branch: typeof payload.git?.branch === "string" ? payload.git.branch : undefined,
      headText,
    };
  } catch {
    // Ignore invalid or truncated session metadata.
  }
}

function matchesCodexCwd(entry: CodexSessionEntry, cwd: string) {
  const norm = pathKey(cwd);
  if (entry.cwd === norm) return true;
  // A shell opened at a filesystem root is unrelated to projects below it.
  const root = /^(?:\/|[a-z]:)$/i;
  if (root.test(entry.cwd) || root.test(norm)) return false;
  return norm.startsWith(entry.cwd + "/") || entry.cwd.startsWith(norm + "/");
}

function codexContext(entry: CodexSessionEntry, title?: string): ProcessSessionContext {
  const parsed = title ? {} : extractFromJsonlText(entry.headText);
  return {
    harness: "Codex",
    sessionTitle: title || parsed.summary,
    gitBranch: entry.branch || parsed.branch,
    sessionId: entry.id ? entry.id.slice(0, 8) : parsed.sessionId,
  };
}

function recentDates(names: string[], depth: number) {
  const pattern = depth === 0 ? /^\d{4}$/ : /^\d{2}$/;
  return names.filter((name) => pattern.test(name)).sort().reverse().slice(0, depth === 2 ? 4 : 2);
}

function recentRollouts(files: SessionFile[]) {
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 24);
}

async function directoryMtime(dir: string) {
  const st = await fs.stat(dir).catch(() => null);
  return st?.isDirectory() ? st.mtimeMs : undefined;
}

async function loadCodexEntries(homeDir: string, state: SessionCaches, bypass: boolean) {
  const root = path.join(homeDir, ".codex", "sessions");
  const cached = !bypass && state.codexIndexCache.get(homeDir);
  if (cached && cached.expiresAt > Date.now()) {
    const dirs = new Map(cached.dateMtimes).set(root, cached.rootMtimeMs);
    const valid = await Promise.all(Array.from(dirs, async ([dir, mtime]) =>
      (await directoryMtime(dir)) === mtime
    ));
    if (valid.every(Boolean)) return cached.entries;
  }

  return share(state.codexInFlight, homeDir, async () => {
    const rootMtimeMs = await directoryMtime(root);
    if (rootMtimeMs === undefined) {
      if (!bypass) state.codexIndexCache.delete(homeDir);
      return [];
    }

    // Watch the newest year, month and day. Creating a sibling only changes its parent.
    const dateMtimes = new Map<string, number>();
    const files: SessionFile[] = [];
    async function visit(dir: string, depth: number) {
      if (depth > dateMtimes.size) {
        const mtime = await directoryMtime(dir);
        if (mtime === undefined) return;
        dateMtimes.set(dir, mtime);
      }
      if (depth === 3) {
        for (const file of await jsonlFilesAsync(dir)) files.push(file);
        return;
      }
      const names = await fs.readdir(dir).catch(() => []);
      for (const date of recentDates(names, depth)) await visit(path.join(dir, date), depth + 1);
    }
    await visit(root, 0);
    const heads = await Promise.all(recentRollouts(files).map(async (file) =>
      parseCodexEntry(file, await readSliceAsync(file.fullPath, 20 * 1024, 0))
    ));
    const entries = heads.filter((entry): entry is CodexSessionEntry => !!entry);
    if (!bypass) {
      remember(state.codexIndexCache, homeDir, {
        expiresAt: Date.now() + CODEX_TTL_MS, rootMtimeMs, dateMtimes, entries,
      }, MAX_CACHED_HOMES);
    }
    return entries;
  });
}

async function loadCodexTitles(homeDir: string, state: SessionCaches, bypass: boolean) {
  const file = path.join(homeDir, ".codex", "session_index.jsonl");
  const st = await fs.stat(file).catch(() => null);
  if (!st?.isFile()) {
    if (!bypass) state.titleCache.delete(homeDir);
    return new Map<string, string>();
  }
  const cached = !bypass && state.titleCache.get(homeDir);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.titles;
  return share(state.titlesInFlight, homeDir, async () => {
    const length = Math.min(st.size, 32 * 1024);
    const tail = await readSliceAsync(file, length, st.size - length);
    const titles = parseCodexTitles(tail);
    if (!bypass && (tail || !length)) {
      remember(state.titleCache, homeDir, { mtimeMs: st.mtimeMs, size: st.size, titles }, MAX_CACHED_HOMES);
    }
    return titles;
  });
}

async function readCodexSessionAsync(cwd: string, homeDir: string, state: SessionCaches, bypass: boolean) {
  const entries = await loadCodexEntries(homeDir, state, bypass);
  const entry = entries.find((candidate) => matchesCodexCwd(candidate, cwd));
  if (!entry) return;
  if (!entry.id) return codexContext(entry);
  const titles = await loadCodexTitles(homeDir, state, bypass);
  return codexContext(entry, titles.get(entry.id));
}

function* brainFiles(homeDir: string, hint: string) {
  const dir = path.join(homeDir, ".gemini", "antigravity", "brain", hint);
  for (const name of ["task.md", "implementation_plan.md"]) {
    yield { file: path.join(dir, name), limit: 4096, parse: parseTask };
  }
  yield {
    file: path.join(dir, ".system_generated", "logs", "transcript.jsonl"),
    limit: 16 * 1024,
    parse: parseTranscript,
  };
}

async function readAntigravitySessionAsync(homeDir: string, hint: string) {
  for (const { file, limit, parse } of brainFiles(homeDir, hint)) {
    const sessionTitle = parse(await readFileHeadAsync(file, limit))?.sessionTitle;
    if (sessionTitle) return { sessionTitle, sessionId: hint.slice(0, 8) };
  }
  return null;
}

function parsePackageName(raw: string) {
  try {
    const pkg = JSON.parse(raw) as { name?: string };
    if (typeof pkg.name === "string" && pkg.name.trim()) return pkg.name.trim();
  } catch {
    // A package file may be truncated or absent.
  }
}

async function readPackageNameAsync(cwd: string) {
  return parsePackageName(await readFileHeadAsync(path.join(cwd, "package.json"), 4096));
}

function initialContext(match: HarnessPathMatch, git: GitInfo): ProcessSessionContext {
  return {
    harness: match.harness || (git.isWorktree ? "Worktree" : undefined),
    isTemporary: match.isTemporary || git.isWorktree,
    sessionId: match.sessionIdHint?.slice(0, 12),
    gitBranch: git.gitBranch,
    detail: git.lastCommit,
  };
}

function mergeSession(ctx: ProcessSessionContext, session?: ProcessSessionContext | null) {
  if (!session) return;
  if (session.harness && (!ctx.harness || ctx.harness === "临时目录" || ctx.harness === "Worktree")) {
    ctx.harness = session.harness;
  }
  if (session.sessionTitle) ctx.sessionTitle = session.sessionTitle;
  if (session.sessionId) ctx.sessionId = session.sessionId;
  if (!ctx.gitBranch && session.gitBranch) ctx.gitBranch = session.gitBranch;
}

function shouldProbe(ctx: ProcessSessionContext, agent: string, harness: "Claude Code" | "Codex" | "Antigravity") {
  if (ctx.sessionTitle) return false;
  if (ctx.harness === harness) return true;
  if (harness === "Antigravity") return agent === "antigravity";
  return ctx.isTemporary || agent === (harness === "Codex" ? "codex" : "claude");
}

function resultContext(ctx: ProcessSessionContext): ProcessSessionContext | undefined {
  const { harness, isTemporary, sessionId, gitBranch, sessionTitle, detail } = ctx;
  if (!(harness || isTemporary || gitBranch || sessionTitle || detail)) return;
  return {
    ...(harness ? { harness } : {}),
    ...(isTemporary ? { isTemporary: true } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(detail && detail !== sessionTitle ? { detail } : {}),
  };
}

export async function inspectProcessContextAsync(
  cwd: string,
  agentName?: string,
  opts?: { homeDir?: string; bypassCache?: boolean }
): Promise<ProcessSessionContext | undefined> {
  if (!cwd || path.dirname(cwd) === cwd) return undefined;
  const homeDir = opts?.homeDir ?? os.homedir();
  const agent = (agentName || "").toLowerCase();
  const bypass = !!opts?.bypassCache;
  const cacheKey = JSON.stringify([homeDir, cwd, agent, bypass]);
  const state = caches;
  return share(state.contextInFlight, cacheKey, async () => {
    const match = detectHarnessPath(cwd);
    let cached = bypass ? undefined : state.contextCache.get(cacheKey);
    if (!cached || cached.expiresAt <= Date.now()) {
      const ctx = initialContext(match, await readGitInfoAsync(cwd));
      mergeSession(ctx, await readLocalHarnessMetaAsync(cwd, match.harnessRoot, !!ctx.isTemporary));
      if (shouldProbe(ctx, agent, "Claude Code")) mergeSession(ctx, await readClaudeSessionAsync(cwd, homeDir));
      if (ctx.isTemporary && !ctx.detail) {
        const name = await readPackageNameAsync(cwd);
        if (name) ctx.detail = `pkg: ${name}`;
      }
      cached = { expiresAt: Date.now() + CACHE_TTL_MS, value: ctx };
      if (!bypass) remember(state.contextCache, cacheKey, cached, MAX_CACHE_ENTRIES);
    }

    // Cache the local probe separately so its 20s TTL cannot hide a Codex index change.
    const ctx = { ...cached.value };
    if (shouldProbe(ctx, agent, "Codex")) {
      mergeSession(ctx, await readCodexSessionAsync(cwd, homeDir, state, bypass));
    }
    if (match.sessionIdHint && shouldProbe(ctx, agent, "Antigravity")) {
      if (cached.antigravity === undefined) {
        cached.antigravity = await readAntigravitySessionAsync(homeDir, match.sessionIdHint);
      }
      mergeSession(ctx, cached.antigravity);
    }
    return resultContext(ctx);
  });
}
