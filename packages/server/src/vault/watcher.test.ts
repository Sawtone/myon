import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { ManifestStore } from "../store/manifest.js";
import {
  computeSeriesKey,
  HEAD_READ_BYTES,
  readHeadAsync,
  scanWatchRootsAsync,
  shouldTriggerWatchRefresh,
  VaultWatcher,
} from "./watcher.js";

function withTempWatchEnv<T>(fn: (ctx: { tmp: string; devDir: string; vaultDir: string }) => T): T {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-watch-"));
  const prevEnv = process.env.MYON_WATCH_ROOTS;
  const prevRegistry = process.env.MYON_REGISTRY_PATH;
  process.env.MYON_REGISTRY_PATH = "";
  const devDir = path.join(tmp, "dev");
  const vaultDir = path.join(tmp, "vault");
  mkdirSync(devDir, { recursive: true });
  process.env.MYON_WATCH_ROOTS = devDir;

  const cleanup = () => {
    if (prevRegistry === undefined) delete process.env.MYON_REGISTRY_PATH;
    else process.env.MYON_REGISTRY_PATH = prevRegistry;
    if (prevEnv === undefined) delete process.env.MYON_WATCH_ROOTS;
    else process.env.MYON_WATCH_ROOTS = prevEnv;
    rmSync(tmp, { recursive: true, force: true });
  };

  try {
    const res = fn({ tmp, devDir, vaultDir });
    if (res instanceof Promise) {
      return res.finally(cleanup) as T;
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test("computeSeriesKey groups sibling versioned HTML files together", () => {
  const k1 = computeSeriesKey("demo-app", "output", "1.4.5.html", false);
  const k2 = computeSeriesKey("demo-app", "output", "1.4.6.html", false);
  assert.equal(k1, k2);

  const l1 = computeSeriesKey("docs-kit", "experiments", "composer-studio-dock-v5.html", false);
  const l2 = computeSeriesKey("docs-kit", "experiments", "composer-studio-dock-final.html", false);
  assert.equal(l1, l2);
});

test("legacy lab, numbered, branch and final drafts share a series without truncating names", () => {
  const key = (name: string) => computeSeriesKey("demo", "drafts", name + ".html", false);
  for (const suffix of ["lab", "1", "2.0-v1", "final"]) {
    assert.equal(key("foo-" + suffix), "demo::drafts::foo");
  }
  assert.equal(key("foo-label-v3"), "demo::drafts::foo-label");
  assert.equal(key("foo-3d-lab"), "demo::drafts::foo-3d");
  assert.equal(key("foo-lab-notes"), "demo::drafts::foo-lab-notes");
});

test("scanWatchRootsAsync discovers prototypes, filters SPA shells, applies overrides and ignore rules", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const demoOut = path.join(devDir, "Demo App", "output");
    const spaDir = path.join(devDir, "vite-app");
    mkdirSync(demoOut, { recursive: true });
    mkdirSync(spaDir, { recursive: true });

    const html145 = path.join(demoOut, "1.4.5.html");
    const html146 = path.join(demoOut, "1.4.6.html");
    writeFileSync(html145, `<!doctype html><title>Demo App 1.4.5</title><style>body{}</style><main>${"x".repeat(600)}</main>`);
    writeFileSync(html146, `<!doctype html><title>Demo App 1.4.6</title><style>body{}</style><main>${"y".repeat(600)}</main>`);
    writeFileSync(
      path.join(spaDir, "index.html"),
      `<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>`
    );

    const store = new ManifestStore(vaultDir);
    store.setArtifactOverride(html146, { title: "自定义标题", defaultHash: "#top", starred: true });

    const first = await scanWatchRootsAsync(store);
    assert.equal(first.artifacts.length, 2);
    const a146 = first.artifacts.find((a) => a.fileName === "1.4.6.html")!;
    const a145 = first.artifacts.find((a) => a.fileName === "1.4.5.html")!;
    assert.equal(a146.mode, "live");
    assert.equal(a146.title, "自定义标题");
    assert.equal(a146.starred, true);
    assert.ok(a146.localUrl.startsWith("/live/root-env-0/"));
    assert.ok(a146.localUrl.endsWith("#top"));
    assert.equal(a146.seriesKey, a145.seriesKey);

    // Add ignore rule for 1.4.5
    store.addIgnoreRule("file", html145);
    const second = await scanWatchRootsAsync(store);
    assert.equal(second.artifacts.length, 1);
    assert.equal(second.artifacts[0].fileName, "1.4.6.html");

    // Add dir ignore rule for demoOut
    store.addIgnoreRule("dir", demoOut);
    const third = await scanWatchRootsAsync(store);
    assert.equal(third.artifacts.length, 0);
  });
});

test("standalone and watcher scans produce identical artifacts and projects", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    // 1. Git repo with standalone HTMLs and .myon routes + convention html
    const repoA = path.join(devDir, "alpha-app");
    const repoAMyonHtml = path.join(repoA, ".myon", "html");
    const repoADrafts = path.join(repoA, "drafts");
    mkdirSync(path.join(repoA, ".git"), { recursive: true });
    mkdirSync(repoAMyonHtml, { recursive: true });
    mkdirSync(repoADrafts, { recursive: true });

    writeFileSync(
      path.join(repoA, ".myon", "project.json"),
      JSON.stringify({ name: "Alpha App", description: "Myon test project" })
    );
    writeFileSync(
      path.join(repoA, ".myon", "routes.json"),
      JSON.stringify({
        routes: [
          {
            id: "checkout-v1",
            track: "checkout",
            title: "Checkout Flow",
            port: 3100,
            routePath: "/__myon/checkout",
            stage: "iterating",
          },
        ],
      })
    );
    writeFileSync(
      path.join(repoAMyonHtml, "card-v2.html"),
      `<!doctype html><head><meta name="myon:title" content="Card V2"><meta name="myon:track" content="cards"></head><body>${"a".repeat(600)}</body>`
    );
    writeFileSync(
      path.join(repoADrafts, "landing-v1.html"),
      `<!doctype html><title>Landing V1</title><style>body{}</style><script src="../shared.js"></script><main>${"b".repeat(600)}</main>`
    );

    // 2. Package.json repo with a bundle directory (1 HTML + local CSS) and SPA noise
    const repoB = path.join(devDir, "beta-kit");
    const bundleDir = path.join(repoB, "showcase", "v2.0");
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(path.join(repoB, "package.json"), JSON.stringify({ name: "beta-kit" }));
    writeFileSync(path.join(bundleDir, "styles.css"), "body { color: #111; }");
    writeFileSync(
      path.join(bundleDir, "index.html"),
      `<!doctype html><head><title>Beta Bundle</title><link rel="stylesheet" href="./styles.css"></head><body>${"c".repeat(600)}</body>`
    );
    writeFileSync(
      path.join(repoB, "index.html"),
      `<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>`
    );

    const store = new ManifestStore(vaultDir);
    store.setArtifactOverride(path.join(repoADrafts, "landing-v1.html"), { starred: true });

    const watcherResult = await new VaultWatcher(store).refreshAsync();
    const asyncRes = await scanWatchRootsAsync(store);

    assert.equal(watcherResult.artifacts.length, 4);
    assert.deepEqual(asyncRes.artifacts, watcherResult.artifacts);
    assert.deepEqual(
      asyncRes.projects.map(({ createdAt: _c, ...rest }) => rest),
      watcherResult.projects.map(({ createdAt: _c, ...rest }) => rest)
    );

    // Verify bundle detection worked identically
    const bundle = asyncRes.artifacts.find((a) => a.title === "Beta Bundle");
    assert.ok(bundle);
    assert.equal(bundle.bundleType, "bundle");
    assert.equal(bundle.fileCount, 2);
  });
});

test("incremental scan cache hits on unchanged files, invalidates modified file, and prunes deleted entries", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const outDir = path.join(devDir, "cache-proj", "pages");
    mkdirSync(outDir, { recursive: true });

    const fileA = path.join(outDir, "a.html");
    const fileB = path.join(outDir, "b.html");
    const fileC = path.join(outDir, "c.html");
    const bodyPad = "z".repeat(600);
    const fixedTime = new Date("2026-01-15T10:00:00.000Z");

    writeFileSync(fileA, `<!doctype html><title>Title A1</title><main>${bodyPad}</main>`);
    writeFileSync(fileB, `<!doctype html><title>Title B1</title><main>${bodyPad}</main>`);
    writeFileSync(fileC, `<!doctype html><title>Title C1</title><main>${bodyPad}</main>`);
    utimesSync(fileA, fixedTime, fixedTime);
    utimesSync(fileB, fixedTime, fixedTime);
    utimesSync(fileC, fixedTime, fixedTime);

    const store = new ManifestStore(vaultDir);

    const watcher = new VaultWatcher(store);
    // 1. Cold scan: 3 misses, 0 hits
    const scan1 = await watcher.refreshAsync();
    assert.equal(scan1.artifacts.length, 3);
    let stats = watcher.getScanCacheStats();
    assert.equal(stats.misses, 3);
    assert.equal(stats.hits, 0);
    assert.equal(stats.size, 3);

    // 2. Warm scan with no changes: all 3 hit cache
    const scan2 = await watcher.refreshAsync();
    assert.equal(scan2.artifacts.length, 3);
    stats = watcher.getScanCacheStats();
    assert.equal(stats.misses, 3);
    assert.equal(stats.hits, 3);

    // 3. Prove disk read is genuinely skipped on (mtimeMs, size) match:
    //    Write same byte length to fileA and restore identical mtime.
    writeFileSync(fileA, `<!doctype html><title>Title A2</title><main>${bodyPad}</main>`);
    utimesSync(fileA, fixedTime, fixedTime);

    //    Modify fileB with new title & newer mtime -> must invalidate only fileB
    const newerTime = new Date("2026-01-15T10:05:00.000Z");
    writeFileSync(fileB, `<!doctype html><title>Title B2 Updated</title><main>${bodyPad}</main>`);
    utimesSync(fileB, newerTime, newerTime);

    const scan3 = await watcher.refreshAsync();
    stats = watcher.getScanCacheStats();
    assert.equal(stats.misses, 4); // only fileB missed
    assert.equal(stats.hits, 5); // fileA and fileC hit cache
    assert.equal(scan3.artifacts.find((a) => a.fileName === "b.html")?.title, "Title B2 Updated");
    assert.equal(scan3.artifacts.find((a) => a.fileName === "a.html")?.title, "Title A1");

    const other = new VaultWatcher(store);
    const independent = await other.refreshAsync();
    assert.equal(independent.artifacts.find((a) => a.fileName === "a.html")?.title, "Title A2");
    assert.deepEqual(other.getScanCacheStats(), { size: 3, hits: 0, misses: 3 });
    assert.deepEqual(watcher.getScanCacheStats(), stats);

    // 4. Bump fileA's mtime -> cache invalidates and picks up Title A2
    const newestTime = new Date("2026-01-15T10:10:00.000Z");
    utimesSync(fileA, newestTime, newestTime);
    const scan4 = await watcher.refreshAsync();
    assert.equal(scan4.artifacts.find((a) => a.fileName === "a.html")?.title, "Title A2");

    // 5. Delete fileC -> stale entry pruned from cache after scan
    unlinkSync(fileC);
    const scan5 = await watcher.refreshAsync();
    assert.equal(scan5.artifacts.length, 2);
    assert.equal(watcher.getScanCacheStats().size, 2);
  });
});

test("head-read handles 3MB HTML rapidly, preserves upwardRefs <= 2MB, and survives 64KB mid-tag truncation", async (t) => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const dir = path.join(devDir, "head-read-proj", "decks");
    mkdirSync(dir, { recursive: true });

    // 1. 3MB+ HTML with metadata in head and massive base64 comment payload in body
    const giantFile = path.join(dir, "giant-3mb.html");
    const giantHead =
      `<!doctype html><html><head>` +
      `<meta name="myon:title" content="Giant 3MB Deck">` +
      `<meta name="myon:track" content="keynote">` +
      `<meta name="myon:stage" content="final">` +
      `</head><body><main>Hello</main><!-- `;
    const base64Block = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5".repeat(66000); // ~3.16MB
    const giantTail = ` --><script src="../tail-beyond-2mb.js"></script></body></html>`;
    writeFileSync(giantFile, giantHead + base64Block + giantTail);
    assert.ok(statSync(giantFile).size > 3 * 1024 * 1024);

    // 2. ~80KB HTML (> 64KB, <= 2MB) with an upward ref past 64KB
    const mediumFile = path.join(dir, "medium-80kb.html");
    const mediumContent =
      `<!doctype html><html><head><title>Medium 80KB</title></head><body>` +
      `<div>${"m".repeat(HEAD_READ_BYTES + 10000)}</div>` +
      `<script src="../shared-widget.js"></script></body></html>`;
    writeFileSync(mediumFile, mediumContent);

    // 3. File whose 64KB boundary cuts straight through a <meta ...> tag and multi-byte Chinese UTF-8
    const truncatedFile = path.join(dir, "truncated-tag.html");
    const prefix = `<!doctype html><html><head><meta name="myon:title" content="Safe Before Cut">`;
    const padLen = HEAD_READ_BYTES - Buffer.byteLength(prefix) - 25;
    const filler = "<!-- " + "x".repeat(Math.max(0, padLen - 10)) + " -->";
    const cutTag = `<meta name="myon:note" content="中文截断测试边界标签内容很长很长">`;
    writeFileSync(truncatedFile, prefix + filler + cutTag + `</head><body><p>ok</p></body></html>`);

    const asyncHead = await readHeadAsync(giantFile);
    assert.ok(Buffer.byteLength(asyncHead, "utf8") <= HEAD_READ_BYTES);

    const store = new ManifestStore(vaultDir);

    const opens = t.mock.method(fsp, "open");
    const reads = t.mock.method(fsp, "readFile");
    const t0 = performance.now();
    const res = await scanWatchRootsAsync(store);
    const elapsedMs = performance.now() - t0;

    assert.equal(res.artifacts.length, 3);
    const giant = res.artifacts.find((a) => a.fileName === "giant-3mb.html")!;
    assert.equal(giant.title, "Giant 3MB Deck");
    assert.equal(giant.track, "keynote");
    assert.equal(giant.stage, "final");
    assert.ok(giant.sizeBytes > 3 * 1024 * 1024);
    assert.deepEqual(giant.upwardRefs, []); // >2MB does not scan full body
    assert.ok(elapsedMs < 200, `Expected 3MB head-read scan to be fast, took ${elapsedMs.toFixed(2)}ms`);

    const medium = res.artifacts.find((a) => a.fileName === "medium-80kb.html")!;
    assert.equal(opens.mock.calls.filter(({ arguments: [file] }) => file === mediumFile).length, 0);
    assert.equal(reads.mock.calls.filter(({ arguments: [file] }) => file === mediumFile).length, 1);
    assert.equal(medium.title, "Medium 80KB");
    assert.deepEqual(medium.upwardRefs, ["../shared-widget.js"]);

    const truncated = res.artifacts.find((a) => a.fileName === "truncated-tag.html")!;
    assert.equal(truncated.title, "Safe Before Cut");
  });
});

test("benchmark: 300+ HTML files async cold scan vs warm incremental scan (< 80ms)", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const repoCount = 16;
    const filesPerRepo = 20; // 320 HTML files total
    const totalFiles = repoCount * filesPerRepo;
    const payload = "p".repeat(1200);

    for (let r = 0; r < repoCount; r++) {
      const repoDir = path.join(devDir, `proj-${String(r).padStart(2, "0")}`);
      const pagesDir = path.join(repoDir, "prototypes");
      mkdirSync(path.join(repoDir, ".git"), { recursive: true });
      mkdirSync(pagesDir, { recursive: true });
      for (let f = 0; f < filesPerRepo; f++) {
        const filePath = path.join(pagesDir, `screen-${String(f).padStart(2, "0")}-v1.html`);
        writeFileSync(
          filePath,
          `<!doctype html><head><title>Project ${r} Screen ${f}</title></head><body><main>${payload}</main></body>`
        );
      }
    }

    const store = new ManifestStore(vaultDir);

    const watcher = new VaultWatcher(store);
    const tCold0 = performance.now();
    const cold = await watcher.refreshAsync();
    const coldMs = performance.now() - tCold0;

    assert.equal(cold.artifacts.length, totalFiles);
    const coldStats = watcher.getScanCacheStats();
    assert.equal(coldStats.misses, totalFiles);
    assert.equal(coldStats.hits, 0);

    const tWarm0 = performance.now();
    const warm = await watcher.refreshAsync();
    const warmMs = performance.now() - tWarm0;

    assert.equal(warm.artifacts.length, totalFiles);
    const warmStats = watcher.getScanCacheStats();
    assert.equal(warmStats.misses, totalFiles);
    assert.equal(warmStats.hits, totalFiles);

    console.log(
      `[T04 benchmark] ${totalFiles} HTML files: cold=${coldMs.toFixed(2)}ms, warm=${warmMs.toFixed(2)}ms`
    );
    assert.ok(warmMs < 80, `Expected warm incremental scan of ${totalFiles} files < 80ms, got ${warmMs.toFixed(2)}ms`);
  });
});

test("VaultWatcher.refreshAsync serializes overlapping refreshes without losing trailing updates", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const dir = path.join(devDir, "serial-proj", "views");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "one.html"), `<!doctype html><title>One</title><main>${"a".repeat(600)}</main>`);

    const store = new ManifestStore(vaultDir);
    const watcher = new VaultWatcher(store);
    const emittedCounts: number[] = [];
    const unsub = watcher.subscribe((p) => emittedCounts.push(p.artifacts.length));

    try {
      const firstPromise = watcher.refreshAsync(false);
      // Immediately create a second file and trigger an overlapping refreshAsync
      writeFileSync(path.join(dir, "two.html"), `<!doctype html><title>Two</title><main>${"b".repeat(600)}</main>`);
      const secondPromise = watcher.refreshAsync(false);

      const [r1, r2] = await Promise.all([firstPromise, secondPromise]);
      assert.equal(r2.artifacts.length, 2);
      assert.equal(watcher.getLatest().artifacts.length, 2);
      assert.ok(r1.artifacts.length >= 1);
      assert.ok(emittedCounts.includes(2));
    } finally {
      unsub();
      watcher.stop();
    }
  });
});

test("shouldTriggerWatchRefresh tightens fs.watch filtering and drops extensionless change noise", () => {
  // Relevant HTML and .myon events
  assert.equal(shouldTriggerWatchRefresh("change", "app/index.html"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "app\\nested\\draft.HTM"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.myon"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.myon/routes.json"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.myon/project.json"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.myon/html/demo.html"), true);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.claude/proto.html"), true);

  for (const file of ["src/app.ts", "notes.md", "other.json", ".myon/html/file.ts", ".myon/html/site.css"]) {
    assert.equal(shouldTriggerWatchRefresh("rename", file), false, file);
  }
  for (const file of [null, "", undefined, ".myon", "draft.HTM", "routes.json", ".myon/project.json", ".myon/html/drafts"]) {
    assert.equal(shouldTriggerWatchRefresh("rename", file), true, String(file));
  }
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/new-folder"), true);

  // Extensionless and non-HTML change events must NOT trigger (previous `!s.includes(".")` removed)
  assert.equal(shouldTriggerWatchRefresh("change", "proj/Makefile"), false);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/some-dir"), false);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/src/app.ts"), false);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.myon/unrelated.txt"), false);

  // PRUNE_DIRS must be ignored regardless of event or extension
  assert.equal(shouldTriggerWatchRefresh("change", "node_modules/pkg/index.html"), false);
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/dist/index.html"), false);
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/.next/server/app.html"), false);
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/.git/index.lock"), false);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/coverage/lcov-report/index.html"), false);
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/build/tmp"), false);

  // Disallowed hidden dirs/files must be ignored even on rename
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/.DS_Store"), false);
  assert.equal(shouldTriggerWatchRefresh("rename", "proj/.vscode/settings.json"), false);
  assert.equal(shouldTriggerWatchRefresh("change", "proj/.idea/preview.html"), false);
  assert.equal(shouldTriggerWatchRefresh("change", ""), false);
  assert.equal(shouldTriggerWatchRefresh("change", null), false);
});

test("stop invalidates in-flight scans before applying project defaults or broadcasting", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const dir = path.join(devDir, "demo", ".myon");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "project.json"), '{"name":"Initial"}');
    const store = new ManifestStore(vaultDir);
    const watcher = new VaultWatcher(store);
    const initial = watcher.getLatest();
    let emitted = 0;
    watcher.subscribe(() => emitted++);
    const inFlight = watcher.refreshAsync(true);
    watcher.stop();
    assert.equal(await inFlight, initial);
    assert.equal(watcher.getLatest(), initial);
    assert.equal(emitted, 0);
    assert.deepEqual(store.getManifest().projects, []);

    try {
      await watcher.restartWatchers();
      assert.equal(watcher.getLatest().projects[0].name, "Initial");
      writeFileSync(path.join(dir, "project.json"), '{"name":"Updated"}');
      await watcher.refreshAsync();
      assert.equal(new ManifestStore(vaultDir).getManifest().projects[0].name, "Updated");
    } finally {
      watcher.stop();
    }
  });
});

test("scanWatchRootsAsync merges discovered repo into existing serviceOnly project without duplication", async () => {
  await withTempWatchEnv(async ({ devDir, vaultDir }) => {
    const repoRoot = path.join(devDir, "acme-api");
    const htmlDir = path.join(repoRoot, ".myon", "html");
    mkdirSync(htmlDir, { recursive: true });
    writeFileSync(
      path.join(htmlDir, "dashboard-v1.html"),
      `<!doctype html><head><meta name="myon:title" content="Dashboard"><meta name="myon:track" content="dashboard"></head><body>${"x".repeat(400)}</body>`
    );

    const store = new ManifestStore(vaultDir);
    store.update((d) => {
      d.projects.push({
        id: "acme-api",
        name: "acme-api",
        icon: "bolt",
        color: "#168052",
        tintLight: "#f1f8f4",
        tintDark: "#17231e",
        glow: "rgba(22, 128, 82, 0.10)",
        repo: path.join(repoRoot, "apps", "api"),
        description: "Adopted from nested API service",
        folders: [],
        createdAt: new Date().toISOString(),
        serviceOnly: true,
        manualFields: ["name", "icon", "color", "description"],
      });
    });

    const res = await scanWatchRootsAsync(store);
    assert.equal(res.projects.length, 1);
    const merged = res.projects[0];
    assert.equal(merged.id, "acme-api");
    assert.equal(merged.icon, "bolt");
    assert.equal(merged.color, "#168052");
    assert.equal(merged.description, "Adopted from nested API service");
    assert.equal(merged.repo, repoRoot);
    assert.deepEqual(merged.folders, ["dashboard"]);
    assert.equal(res.artifacts.length, 1);
    assert.equal(res.artifacts[0].projectId, "acme-api");
  });
});
