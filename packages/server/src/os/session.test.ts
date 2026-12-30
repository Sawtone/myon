import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  cleanSummaryText,
  clearSessionContextCache,
  detectHarnessPath,
  inspectProcessContextAsync,
} from "./session.js";

test("cleanSummaryText strips agent XML blocks and extracts user requests cleanly", () => {
  const raw = `<system-reminder>internal stuff</system-reminder>
<USER_REQUEST>
  # 优化游离进程列表
  加上启动时间与 session 摘要
</USER_REQUEST>
<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>`;
  assert.equal(cleanSummaryText(raw), "优化游离进程列表 加上启动时间与 session 摘要");

  const longText = "a".repeat(120);
  const clipped = cleanSummaryText(longText, 30);
  assert.equal(clipped.length, 30);
  assert.ok(clipped.endsWith("…"));
});

test("detectHarnessPath recognizes common agent worktrees and temp directories", () => {
  assert.equal(detectHarnessPath("/Users/dev/.codex/worktrees/ab12/Myon").harness, "Codex");
  assert.equal(detectHarnessPath("/Users/dev/proj/.claude/worktrees/fix-nav").harness, "Claude Code");
  assert.equal(detectHarnessPath("/Users/dev/.cursor/worktrees/app/wt-1").harness, "Cursor");
  assert.equal(detectHarnessPath("/Users/dev/.gemini/antigravity/brain/conv-123/scratch").harness, "Antigravity");
  assert.equal(detectHarnessPath("/tmp/harness-991a/app").harness, "Harness");
  assert.equal(detectHarnessPath("/private/tmp/demo-run").harness, "临时目录");
  assert.equal(detectHarnessPath("/Users/dev/Myon").isTemporary, false);
});

test("detectHarnessPath recognizes Windows worktrees and Temp with mixed separators", () => {
  assert.deepEqual(detectHarnessPath("C:\\Users\\alice\\.codex\\worktrees\\abc123\\app"), {
    harness: "Codex", isTemporary: true, harnessRoot: "C:/Users/alice/.codex/worktrees/abc123", sessionIdHint: "abc123",
  });
  assert.deepEqual(detectHarnessPath("C:\\Users\\alice\\.claude\\worktrees\\feat-1"), {
    harness: "Claude Code", isTemporary: true, harnessRoot: "C:/Users/alice/.claude/worktrees/feat-1", sessionIdHint: "feat-1",
  });
  const temp = { harness: "临时目录", isTemporary: true, harnessRoot: "C:/Users/alice/AppData/Local/Temp/my-demo" };
  assert.deepEqual(detectHarnessPath("C:\\Users\\alice\\AppData\\Local\\Temp\\my-demo"), temp);
  assert.deepEqual(detectHarnessPath("C:/Users/alice/AppData\\Local\\Temp/my-demo\\src\\"), temp);
  assert.equal(detectHarnessPath("C:/Users/alice/AppData/Local/Template/my-demo").isTemporary, false);
});

test("detectHarnessPath honors a custom system temp root on a directory boundary", (t) => {
  t.mock.method(os, "tmpdir", () => "D:\\Custom Temp\\");
  assert.deepEqual(detectHarnessPath("d:/custom temp/Session A\\src"), {
    harness: "临时目录", isTemporary: true, harnessRoot: "d:/custom temp/Session A",
  });
  assert.equal(detectHarnessPath("D:/Custom Temp2/Session A").isTemporary, false);
  assert.equal(detectHarnessPath("D:/Custom Temp/").isTemporary, false);
});

test("inspectProcessContextAsync reads Claude Code session summary and git worktree branch", async (t) => {
  clearSessionContextCache();
  const home = mkdtempSync(path.join(os.tmpdir(), "myon-sess-claude-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const wt = path.join(home, "repo", ".claude", "worktrees", "fix-radar");
  const gitTarget = path.join(home, "repo", ".git", "worktrees", "fix-radar");
  mkdirSync(wt, { recursive: true });
  mkdirSync(path.join(gitTarget, "logs"), { recursive: true });
  writeFileSync(path.join(wt, ".git"), `gitdir: ${gitTarget}\n`);
  writeFileSync(path.join(gitTarget, "HEAD"), "ref: refs/heads/feat/fix-radar\n");
  writeFileSync(
    path.join(gitTarget, "logs", "HEAD"),
    "0000 1111 Dev <d@e.co> 1700000000 +0800\tcommit: refine port radar refresh\n"
  );

  const encoded = wt.replace(/[^a-zA-Z0-9-]/g, "-");
  const claudeProj = path.join(home, ".claude", "projects", encoded);
  mkdirSync(claudeProj, { recursive: true });
  writeFileSync(
    path.join(claudeProj, "sessions-index.json"),
    JSON.stringify({
      entries: [
        {
          sessionId: "abcdef12-3456-7890",
          summary: "修复游离进程删除后不动态刷新问题",
          gitBranch: "feat/fix-radar",
          modified: "2026-12-25T10:00:00.000Z",
        },
      ],
    })
  );

  const ctx = await inspectProcessContextAsync(wt, undefined, { homeDir: home, bypassCache: true });
  assert.ok(ctx);
  assert.equal(ctx.harness, "Claude Code");
  assert.equal(ctx.isTemporary, true);
  assert.equal(ctx.gitBranch, "feat/fix-radar");
  assert.equal(ctx.sessionTitle, "修复游离进程删除后不动态刷新问题");
  assert.equal(ctx.sessionId, "abcdef12");
  assert.equal(ctx.detail, "refine port radar refresh");
});

test("inspectProcessContextAsync reads Codex worktree rollout session and thread index", async (t) => {
  clearSessionContextCache();
  const home = mkdtempSync(path.join(os.tmpdir(), "myon-sess-codex-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const wt = path.join(home, ".codex", "worktrees", "f8a1", "Myon");
  mkdirSync(wt, { recursive: true });

  const sessDir = path.join(home, ".codex", "sessions", "2026", "12", "25");
  mkdirSync(sessDir, { recursive: true });
  const rollout = path.join(sessDir, "rollout-2026-12-25T10-00-00-id123.jsonl");
  writeFileSync(
    rollout,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { id: "codex-99887766", cwd: wt, git: { branch: "feat/port-ui" } },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "把端口雷达的游离进程卡片做得更清晰" },
      }),
    ].join("\n") + "\n"
  );

  const ctx = await inspectProcessContextAsync(wt, undefined, { homeDir: home, bypassCache: true });
  assert.ok(ctx);
  assert.equal(ctx.harness, "Codex");
  assert.equal(ctx.isTemporary, true);
  assert.equal(ctx.gitBranch, "feat/port-ui");
  assert.equal(ctx.sessionTitle, "把端口雷达的游离进程卡片做得更清晰");
  assert.equal(ctx.sessionId, "codex-99");
});

test("inspectProcessContextAsync reads local harness session.json and task.md in temp dirs", async (t) => {
  clearSessionContextCache();
  const root = mkdtempSync(path.join(os.tmpdir(), "harness-temp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const sub = path.join(root, "app");
  mkdirSync(sub, { recursive: true });
  writeFileSync(
    path.join(root, "session.json"),
    JSON.stringify({
      sessionId: "sess_42a",
      title: "验证登录流临时沙盒",
      branch: "exp/login-flow",
    })
  );
  writeFileSync(path.join(sub, "package.json"), JSON.stringify({ name: "login-demo" }));

  const ctx = await inspectProcessContextAsync(sub, undefined, { homeDir: root, bypassCache: true });
  assert.ok(ctx);
  assert.equal(ctx.isTemporary, true);
  assert.equal(ctx.sessionTitle, "验证登录流临时沙盒");
  assert.equal(ctx.sessionId, "sess_42a");
  assert.equal(ctx.gitBranch, "exp/login-flow");
  assert.equal(ctx.detail, "pkg: login-demo");
});

function sessionHome(t: TestContext) {
  clearSessionContextCache();
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "myon-session-"));
  t.after(() => {
    clearSessionContextCache();
    rmSync(homeDir, { recursive: true, force: true });
  });
  return homeDir;
}

function writeFixture(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function rollout(homeDir: string, cwd: string, id: string, message: string, day = "25") {
  const file = path.join(homeDir, ".codex", "sessions", "2026", "12", day, id + ".jsonl");
  const meta = { type: "session_meta", payload: { id, cwd, git: { branch: "feat/" + id } } };
  const event = { type: "event_msg", payload: { type: "user_message", message } };
  writeFixture(file, JSON.stringify(meta) + "\n" + JSON.stringify(event) + "\n");
  return file;
}

test("async probes resolve backslash gitdir links and parent metadata", async (t) => {
  const homeDir = sessionHome(t);
  const repo = path.join(homeDir, "harness-checkout");
  const cwd = path.join(repo, "src");
  mkdirSync(cwd, { recursive: true });
  writeFixture(path.join(repo, ".git"), "gitdir: ..\\repo\\.git\\worktrees\\demo\r\n");
  writeFixture(path.join(homeDir, "repo", ".git", "worktrees", "demo", "HEAD"), "ref: refs/heads/feat/demo\r\n");
  writeFixture(path.join(repo, "session.json"), '{"title":"parent metadata"}');
  const expected = { harness: "Harness", sessionId: "checkout", gitBranch: "feat/demo", isTemporary: true, sessionTitle: "parent metadata" };
  assert.deepEqual(await inspectProcessContextAsync(cwd, undefined, { homeDir }), expected);
});

test("async Codex and Claude probes compare Windows paths at directory boundaries", async (t) => {
  const homeDir = sessionHome(t);
  rollout(homeDir, "c:\\Projects\\Demo\\", "demo-id", "Windows rollout");
  writeFixture(path.join(homeDir, ".claude", "projects", "C--Projects-Claude", "sessions-index.json"),
    '{"entries":[{"summary":"Windows project"}]}');
  assert.equal((await inspectProcessContextAsync("C:/projects/DEMO/src", "codex", { homeDir }))?.sessionTitle, "Windows rollout");
  assert.equal((await inspectProcessContextAsync("C:/projects/demo-sibling", "codex", { homeDir }))?.sessionTitle, undefined);
  assert.equal((await inspectProcessContextAsync("C:\\Projects\\Claude\\", "claude", { homeDir }))?.sessionTitle, "Windows project");
});

test("Codex sessions at Unix or drive roots cannot claim unrelated project paths", async (t) => {
  const homeDir = sessionHome(t);
  rollout(homeDir, "/", "unix-root", "unrelated Unix shell");
  rollout(homeDir, "C:\\", "drive-root", "unrelated Windows shell");
  for (const cwd of ["/work/acme/app", "C:/work/acme/app"]) {
    assert.equal((await inspectProcessContextAsync(cwd, "codex", { homeDir }))?.sessionTitle, undefined);
  }
  rollout(homeDir, "/work/acme", "project", "right project");
  const ctx = await inspectProcessContextAsync("/work/acme/app", "codex", { homeDir, bypassCache: true });
  assert.equal(ctx?.sessionTitle, "right project");
});

test("session discovery uses os.homedir over a shell HOME and honors explicit overrides", async (t) => {
  const homeDir = sessionHome(t);
  const other = path.join(homeDir, "other");
  const cwd = "C:/work/demo";
  rollout(homeDir, cwd, "default", "native home");
  rollout(other, cwd, "override", "explicit home");
  const previous = process.env.HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  });
  process.env.HOME = "/c/Users/demo";
  t.mock.method(os, "homedir", () => homeDir);
  assert.equal((await inspectProcessContextAsync(cwd, "codex"))?.sessionTitle, "native home");
  assert.equal((await inspectProcessContextAsync(cwd, "codex", { homeDir: other }))?.sessionTitle, "explicit home");
});

test("generic JSON metadata is only probed in temporary directories", async (t) => {
  const homeDir = sessionHome(t);
  const project = path.resolve("/projects/example");
  const files = ["meta.json", "metadata.json", "task.json", "context.json"];
  const stat = t.mock.method(fs, "stat", async () => { throw new Error("ENOENT"); });
  assert.equal(await inspectProcessContextAsync(project, undefined, { homeDir }), undefined);
  const paths = stat.mock.calls.map((call) => call.arguments[0]);
  assert.ok(paths.includes(path.join(project, "session.json")));
  for (const file of files) assert.ok(!paths.includes(path.join(project, file)));
  stat.mock.restore();
  for (const file of files) {
    const cwd = path.join(homeDir, "harness-" + file);
    writeFixture(path.join(cwd, file), JSON.stringify({ title: file }));
    assert.equal((await inspectProcessContextAsync(cwd, undefined, { homeDir }))?.sessionTitle, file);
  }
});

test("async Claude prefers the bounded index and preserves Git worktree precedence", async (t) => {
  const homeDir = sessionHome(t);
  const repo = path.join(homeDir, ".claude", "worktrees", "review");
  const cwd = path.join(repo, "src");
  const git = path.join(homeDir, "repo", ".git", "worktrees", "review");
  mkdirSync(cwd, { recursive: true });
  writeFixture(path.join(repo, ".git"), "gitdir: " + path.relative(repo, git) + "\n");
  writeFixture(path.join(git, "HEAD"), "ref: refs/heads/feat/review\n");
  writeFixture(path.join(git, "logs", "HEAD"), "000 111 Dev\tcommit (amend): fix search\n");
  const project = path.join(homeDir, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9-]/g, "-"));
  const index = JSON.stringify({ entries: [
    { summary: "older", fileMtime: 1 },
    { firstPrompt: "review search", gitBranch: "old", sessionId: "12345678-90", fileMtime: 2 },
  ] });
  writeFixture(path.join(project, "sessions-index.json"), index.padEnd(512 * 1024));
  writeFixture(path.join(project, "other.jsonl"), '{"type":"summary","summary":"fallback"}');
  const expected = {
    harness: "Claude Code", isTemporary: true, gitBranch: "feat/review",
    sessionId: "12345678", sessionTitle: "review search", detail: "fix search",
  };
  assert.deepEqual(await inspectProcessContextAsync(cwd, "claude", { homeDir }), expected);
});

test("oversized Claude index is skipped and only the three newest main logs are sampled", async (t) => {
  const homeDir = sessionHome(t);
  const cwd = path.join(homeDir, ".claude", "worktrees", "large");
  const dir = path.join(homeDir, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9-]/g, "-"));
  const index = path.join(dir, "sessions-index.json");
  writeFixture(index, '{"entries":[{"summary":"oversized"}]}'.padEnd(512 * 1024 + 1));
  const oldest = path.join(dir, "old.jsonl");
  const subagent = path.join(dir, "agent-1.jsonl");
  writeFixture(subagent, '{"type":"summary","summary":"subagent"}');
  writeFixture(oldest, '{"type":"summary","summary":"old"}');
  utimesSync(oldest, 10, 10);
  const third = path.join(dir, "abcdefgh-3.jsonl");
  writeFixture(third, '{"type":"user","message":{"content":"from head"}}\n' + "x".repeat(50 * 1024));
  utimesSync(third, 20, 20);
  for (const name of ["first.jsonl", "second.jsonl"]) writeFixture(path.join(dir, name), "{broken");
  const opened = t.mock.method(fs, "open");
  const ctx = await inspectProcessContextAsync(cwd, "claude", { homeDir });
  assert.equal(ctx?.sessionTitle, "from head");
  assert.equal(ctx.sessionId, "abcdefgh");
  const files = opened.mock.calls.map((call) => call.arguments[0]);
  for (const file of [index, oldest, subagent]) assert.ok(!files.includes(file));
  writeFixture(third, '{"type":"summary","summary":"old head"}\n' + "x".repeat(50 * 1024) +
    '\n{"type":"summary","summary":"from tail"}');
  writeFixture(index, "{");
  const fresh = await inspectProcessContextAsync(cwd, "claude", { homeDir, bypassCache: true });
  assert.equal(fresh?.sessionTitle, "from tail");
});

test("async local harness reads parent metadata, task, package and transcript in order", async (t) => {
  const homeDir = sessionHome(t);
  const root = path.join(homeDir, "harness-scratch");
  const cwd = path.join(root, "app");
  const meta = path.join(root, "session.json");
  writeFixture(path.join(cwd, "package.json"), '{"name":"preview"}');
  writeFixture(meta, '{"title":"local session","branch":"feat/demo","id":"abc"}');
  writeFixture(path.join(root, "task.md"), "# Local task");
  const probe = () => inspectProcessContextAsync(cwd, undefined, { homeDir });
  assert.deepEqual(await probe(), {
    harness: "Harness", sessionTitle: "local session", isTemporary: true,
    sessionId: "abc", gitBranch: "feat/demo", detail: "pkg: preview",
  });
  writeFixture(meta, "{");
  assert.equal((await probe())?.sessionTitle, "local session");
  clearSessionContextCache();
  assert.equal((await probe())?.sessionTitle, "Local task");
  writeFixture(path.join(root, "session.jsonl"), '{"role":"user","content":"transcript title"}');
  assert.equal((await inspectProcessContextAsync(cwd, undefined, { homeDir, bypassCache: true }))?.sessionTitle,
    "transcript title");
  assert.equal(await inspectProcessContextAsync("/", "codex", { homeDir }), undefined);
});

test("async Antigravity follows a worktree hint to brain task and transcript", async (t) => {
  const homeDir = sessionHome(t);
  const base = path.join(homeDir, ".gemini", "antigravity");
  const cwd = path.join(base, "worktrees", "conv-123456", "src");
  const brain = path.join(base, "brain", "conv-123456");
  writeFixture(path.join(brain, "task.md"), "# Brain task");
  const probe = () => inspectProcessContextAsync(cwd, undefined, { homeDir, bypassCache: true });
  assert.deepEqual(await probe(), {
    harness: "Antigravity", isTemporary: true, sessionId: "conv-123", sessionTitle: "Brain task",
  });
  writeFixture(path.join(brain, "task.md"), "");
  writeFixture(path.join(brain, ".system_generated", "logs", "transcript.jsonl"),
    '{"role":"user","content":"brain transcript"}');
  assert.equal((await probe())?.sessionTitle, "brain transcript");
});

test("concurrent Codex probes share one scan, 24 heads and one title tail per home", async (t) => {
  const homeDir = sessionHome(t);
  const root = path.join(homeDir, ".codex", "sessions");
  const index = path.join(homeDir, ".codex", "session_index.jsonl");
  const dirs = Array.from({ length: 10 }, (_, i) => path.join(homeDir, ".codex", "worktrees", "wt-" + i, "repo"));
  const titles = ['{"id":"id-1","thread_name":"stale"}'];
  for (let i = 0; i < 25; i++) {
    const file = rollout(homeDir, dirs[i] ?? "/other/" + i, "id-" + i, "message " + i);
    if (i === 24) utimesSync(file, 1, 1);
    if (i % 2) titles.push(JSON.stringify({ id: "id-" + i, thread_name: "thread " + i }));
  }
  writeFixture(index, "x".repeat(40 * 1024) + "\n" + titles.join("\n"));
  const stats = t.mock.method(fs, "stat");
  const listed = t.mock.method(fs, "readdir");
  const opened = t.mock.method(fs, "open");
  const probe = (cwd: string) => inspectProcessContextAsync(cwd, "codex", { homeDir });
  const results = await Promise.all([...dirs, ...dirs].map(probe));
  for (const [i, cwd] of dirs.entries()) {
    assert.deepEqual(results[i], {
      harness: "Codex", isTemporary: true, sessionId: "id-" + i, gitBranch: "feat/id-" + i,
      sessionTitle: (i % 2 ? "thread " : "message ") + i,
    });
    assert.deepEqual(results[i + dirs.length], results[i]);
    assert.deepEqual(await probe(cwd), results[i]);
    const meta = path.join(cwd, "session.json");
    assert.equal(stats.mock.calls.filter((call) => call.arguments[0] === meta).length, 1);
    assert.deepEqual(await probe(path.join(cwd, "sub")), results[i]);
  }
  assert.equal(listed.mock.calls.filter((call) => call.arguments[0] === root).length, 1);
  const files = opened.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(files.filter((file) => file.startsWith(root + path.sep)).length, 24);
  assert.equal(files.filter((file) => file === index).length, 1);
});

test("Codex validates root, day, rollover and 15s TTL even for a cached cwd", async (t) => {
  const homeDir = sessionHome(t);
  const cwd = path.join(homeDir, ".codex", "worktrees", "clock", "repo");
  const root = path.join(homeDir, ".codex", "sessions");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const probe = async () => (await inspectProcessContextAsync(cwd, "codex", { homeDir }))?.sessionTitle;
  const first = rollout(homeDir, cwd, "first", "initial");
  assert.equal(await probe(), "initial");
  rollout(homeDir, cwd, "first", "rewritten");
  now += 14_999;
  assert.equal(await probe(), "initial");
  now += 1;
  assert.equal(await probe(), "rewritten");
  rollout(homeDir, cwd, "first", "root changed");
  utimesSync(root, 1, 1);
  assert.equal(await probe(), "root changed");
  utimesSync(first, 1, 1);
  const next = rollout(homeDir, cwd, "next", "new file");
  utimesSync(path.dirname(next), 2, 2);
  assert.equal(await probe(), "new file");
  utimesSync(next, 2, 2);
  rollout(homeDir, cwd, "tomorrow", "new day", "26");
  utimesSync(path.dirname(path.dirname(next)), 3, 3);
  assert.equal(await probe(), "new day");
});

test("Codex isolates homes and refreshes thread titles on either mtime or size", async (t) => {
  const homeDir = sessionHome(t);
  const other = path.join(homeDir, "other");
  const cwd = path.join(homeDir, ".codex", "worktrees", "shared", "repo");
  const index = path.join(homeDir, ".codex", "session_index.jsonl");
  const title = (thread_name: string) => JSON.stringify({ id: "same-id", thread_name });
  rollout(homeDir, cwd, "same-id", "first rollout");
  rollout(other, cwd, "same-id", "other rollout");
  writeFixture(index, title("first"));
  utimesSync(index, 1, 1);
  writeFixture(path.join(other, ".codex", "session_index.jsonl"), title("other"));
  const probe = async (home: string) =>
    (await inspectProcessContextAsync(cwd, "codex", { homeDir: home }))?.sessionTitle;
  assert.deepEqual(await Promise.all([probe(homeDir), probe(other)]), ["first", "other"]);
  writeFixture(index, title("fresh"));
  utimesSync(index, 2, 2);
  assert.equal(await probe(homeDir), "fresh");
  writeFixture(index, title("longer title"));
  utimesSync(index, 2, 2);
  assert.equal(await probe(homeDir), "longer title");
  writeFixture(index, title("after clear!"));
  utimesSync(index, 2, 2);
  assert.equal(await probe(homeDir), "longer title");
  clearSessionContextCache();
  assert.equal(await probe(homeDir), "after clear!");
});

test("clearing during a Codex read detaches pending probes and their late writes", async (t) => {
  const homeDir = sessionHome(t);
  const cwd = path.join(homeDir, ".codex", "worktrees", "reset", "repo");
  const file = rollout(homeDir, cwd, "id", "before");
  const probe = () => inspectProcessContextAsync(cwd, "codex", { homeDir });
  const open = fs.open;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reading!: () => void;
  const started = new Promise<void>((resolve) => { reading = resolve; });
  let paused = false;
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === file && !paused) {
      paused = true;
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        reading();
        await gate;
      };
    }
    return handle;
  });
  const pending = probe();
  await started;
  clearSessionContextCache();
  rollout(homeDir, cwd, "id", "after");
  try {
    assert.equal((await probe())?.sessionTitle, "after");
  } finally {
    release();
  }
  assert.equal((await pending)?.sessionTitle, "before");
  assert.equal((await probe())?.sessionTitle, "after");
});

test("async probe closes handles on both failed and successful reads", async (t) => {
  const homeDir = sessionHome(t);
  const cwd = path.join(homeDir, "harness-io");
  const file = path.join(cwd, "session.json");
  writeFixture(file, '{"title":"unreadable"}');
  writeFixture(path.join(cwd, "task.md"), "# Recovered");
  const open = fs.open;
  const handles: fs.FileHandle[] = [];
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    handles.push(handle);
    if (args[0] === file) t.mock.method(handle, "read", async () => { throw new Error("read failed"); });
    return handle;
  });
  const ctx = await inspectProcessContextAsync(cwd, undefined, { homeDir });
  assert.equal(ctx?.sessionTitle, "Recovered");
  assert.equal(handles.length, 2);
  assert.ok(handles.every((handle) => handle.fd === -1));
});
