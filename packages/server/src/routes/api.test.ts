import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createMyonApp, createPreviewApp } from "../app.js";
import { PortMonitor, classifyPort } from "../os/ports.js";
import { createEventsHub } from "./events.js";
import { ManifestStore } from "../store/manifest.js";
import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES, MAX_UPLOAD_TOTAL_BYTES } from "../vault/importer.js";
import { VaultWatcher } from "../vault/watcher.js";

function setup(
  t: TestContext,
  appOverrides?: {
    previewOrigin?: string;
    webDistDir?: string;
    devOrigins?: string[];
    serverPort?: number;
  },
  env: Record<string, string> = {}
) {
  const home = mkdtempSync(path.join(os.tmpdir(), "myon-api-"));
  const overrides = {
    HOME: home, USERPROFILE: home,
    MYON_REGISTRY_PATH: path.join(home, ".myon/registry.json"),
    MYON_WATCH_ROOTS: "", MYON_SEED_DEMO: "", MYON_DEV_ORIGINS: "", ...env,
  };
  const previous = Object.keys(overrides).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, overrides);
  const store = new ManifestStore(path.join(home, "vault"));
  const watcher = new VaultWatcher(store);
  const serverPort = appOverrides?.serverPort ?? 4820;
  const monitor = new PortMonitor(() => store.getManifest().services, serverPort, () => watcher.getLatest().projects);
  const eventsHub = createEventsHub(monitor, watcher);
  const app = createMyonApp({
    store,
    monitor,
    watcher,
    serverPort,
    eventsHub,
    ...appOverrides,
  });
  t.after(() => {
    eventsHub.closeAll();
    watcher.stop();
    monitor.stop();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const request = (url: string, body = {}, method = "POST") =>
    app.request(`http://localhost:${serverPort}/api/` + url, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { home, store, watcher, monitor, eventsHub, app, request };
}

test("empty defaults, offline + online registration, metadata, track stacking and manual edits", async (t) => {
  const { home, store, watcher, request } = setup(t);
  assert.deepEqual(store.getManifest().projects, []);
  assert.deepEqual(store.getManifest().services, []);
  const projectRoot = path.join(home, "Demo");
  const dir = path.join(projectRoot, ".myon");
  mkdirSync(path.join(dir, "html"), { recursive: true });
  writeFileSync(path.join(dir, "html", "demo-v2.html"), `<head><title>Fallback</title>
    <meta content="Dock" name="myon:title"><meta name="myon:track" content="studio">
    <meta name="myon:stage" content="explore"><meta name="myon:note" content="note"></head>`);
  const routes = path.join(dir, "routes.json");
  writeFileSync(routes, JSON.stringify({ routes: [
    { id: "one", title: "Tab", port: 5173, routePath: "/__myon/studio", track: "studio", sourceFiles: ["src/temp.tsx"] },
    { id: "two", title: "Other", port: 5173, routePath: "/other", track: "other" },
  ] }));
  const config = path.join(dir, "project.json");
  const writeConfig = (description: string) => writeFileSync(config, JSON.stringify({
    name: "Test", description, services: [{ name: "Vite", port: 5173, steps: [{ title: "开发", cmd: "pnpm dev" }] }],
  }));
  writeConfig("Initial");
  const script = fileURLToPath(new URL("../../../../.agents/skills/myon/scripts/register-myon.mjs", import.meta.url));
  execFileSync(process.execPath, [script, "--project", projectRoot], {
    env: { ...process.env, MYON_URL: "http://127.0.0.1:1" },
  });
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, ".myon/registry.json"), "utf8")).projects, [projectRoot]);
  assert.equal((await request("registry/register", { projectRoot })).status, 200);
  assert.equal(store.getManifest().watchRoots.length, 1);
  const { artifacts, projects } = watcher.getLatest();
  assert.equal(artifacts.length, 3);
  const html = artifacts.find((a) => a.kind === "html")!;
  const tab = artifacts.find((a) => a.title === "Tab")!;
  assert.equal(html.version, "v2");
  assert.equal(html.title, "Dock");
  assert.equal(html.stage, "explore");
  assert.equal(html.description, "note");
  assert.equal(html.seriesKey, "demo::studio");
  assert.equal(html.seriesKey, tab.seriesKey);
  assert.equal(tab.routeUrl, "http://127.0.0.1:5173/__myon/studio");
  assert.deepEqual(tab.routeSourceFiles, ["src/temp.tsx"]);
  assert.equal(projects[0].description, "Initial");
  const service = store.getManifest().services[0];
  assert.equal(service.cwd, projectRoot);
  await request("artifacts/" + html.id, { title: "Manual" }, "PATCH");
  await request("artifacts/" + tab.id, { starred: true, defaultHash: "preview" }, "PATCH");
  const overridden = watcher.getLatest().artifacts.find((a) => a.id === tab.id)!;
  assert.equal(overridden.defaultHash, "#preview");
  assert.equal(overridden.localUrl, tab.routeUrl + "#preview");
  await request("artifacts/" + tab.id, { defaultHash: "?theme=dark" }, "PATCH");
  assert.equal(watcher.getLatest().artifacts.find((a) => a.id === tab.id)?.localUrl, tab.routeUrl + "?theme=dark");
  await request("projects/demo", { description: "Edited", repo: home }, "PATCH");
  await request("services/" + service.id, { name: "My recipe" }, "PATCH");
  writeConfig("Changed");
  const next = await watcher.refreshAsync(true);
  assert.equal(next.artifacts.find((a) => a.id === html.id)?.title, "Manual");
  assert.equal(next.artifacts.filter((a) => a.starred).length, 1);
  assert.equal(next.projects.length, 1);
  assert.equal(next.projects[0].repo, home);
  assert.equal(next.projects[0].description, "Edited");
  assert.equal(store.getManifest().services[0].name, "My recipe");
  await request("services/" + service.id, {}, "DELETE");
  writeFileSync(routes, '{"routes":[]}');
  assert.equal((await watcher.refreshAsync(true)).artifacts.length, 1);
  assert.equal(store.getManifest().services.length, 0);
  const reloaded = new ManifestStore(store.vaultDir);
  assert.equal(reloaded.getManifest().projects[0].description, "Edited");
  assert.equal(reloaded.getManifest().watchRoots.length, 1);
});

test("route version/note parsing and series tracking color persistence", async (t) => {
  const { home, store, watcher, request } = setup(t);
  const projectRoot = path.join(home, "TrackDemo");
  const dir = path.join(projectRoot, ".myon");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "routes.json"), JSON.stringify({
    routes: [
      { id: "dock-v2", title: "Dock Route", port: 5180, routePath: "/__myon/dock", track: "dock", note: "实时组件调试" },
      { id: "plain", title: "Plain Route", port: 5180, routePath: "/__myon/plain", track: "plain", states: [{ id: "a", label: "A" }] },
    ],
  }));
  await request("registry/register", { projectRoot });
  const { artifacts } = watcher.getLatest();
  const dock = artifacts.find((a) => a.track === "dock")!;
  const plain = artifacts.find((a) => a.track === "plain")!;
  assert.equal(dock.version, "v2");
  assert.equal(dock.description, "实时组件调试");
  assert.equal(plain.version, "live");
  assert.equal(plain.description, "实时开发路由 · 1 个状态");

  const projPatch = await request("projects/trackdemo", { icon: "sparkles", color: "#168052" }, "PATCH");
  assert.equal(projPatch.status, 200);
  const patchedProj = (await projPatch.json()).project;
  assert.equal(patchedProj.icon, "sparkles");
  assert.equal(patchedProj.color, "#168052");

  const setRes = await request("series/color", { seriesKey: dock.seriesKey, color: "amber" }, "PATCH");
  assert.equal(setRes.status, 200);
  assert.equal((await setRes.json()).seriesColors[dock.seriesKey], "amber");

  const reloaded = new ManifestStore(store.vaultDir);
  assert.equal(reloaded.getManifest().seriesColors?.[dock.seriesKey], "amber");

  const clearRes = await request("series/color", { seriesKey: dock.seriesKey, color: null }, "PATCH");
  assert.equal(clearRes.status, 200);
  assert.equal((await clearRes.json()).seriesColors[dock.seriesKey], undefined);

  const customRes = await request("series/colors", { hex: "#0f766e" }, "POST");
  assert.equal(customRes.status, 201);
  const { slot, customColors } = await customRes.json();
  assert.equal(slot.hex, "#0f766e");
  assert.equal(customColors.length, 1);

  await request("series/color", { seriesKey: dock.seriesKey, color: slot.id }, "PATCH");
  const delRes = await request("series/colors/" + encodeURIComponent(slot.id), {}, "DELETE");
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.customColors.length, 0);
  assert.equal(delBody.seriesColors[dock.seriesKey], undefined);
});

test("an offline route fails before launch without registering a snapshot", async (t) => {
  const { home, store, monitor, request, watcher } = setup(t);
  const projectRoot = path.join(home, "offline");
  mkdirSync(path.join(projectRoot, ".myon"), { recursive: true });
  writeFileSync(path.join(projectRoot, ".myon/routes.json"), JSON.stringify({
    routes: [{ id: "tab", title: "Demo", port: 5173, routePath: "/demo", track: "draft" }],
  }));
  monitor.refreshNow = async () => ({ services: [], unmanagedPorts: [], timestamp: Date.now() });
  await request("registry/register", { projectRoot });
  const [tab] = watcher.getLatest().artifacts;
  const res = await request("routes/" + tab.id + "/freeze");
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /服务未启动/);
  assert.equal(store.getManifest().artifacts.length, 0);
});

test("a damaged registry cannot prevent deleting a manual watch root", async (t) => {
  const { home, store, request } = setup(t);
  const dir = path.join(home, "manual");
  mkdirSync(dir);
  await request("watch-roots", { path: dir });
  const [root] = store.getManifest().watchRoots;
  mkdirSync(path.join(home, ".myon"));
  const registry = path.join(home, ".myon/registry.json");
  writeFileSync(registry, "{broken");
  const unregister = t.mock.method(store, "setRegistered");
  t.mock.method(console, "warn", () => {});
  assert.equal((await request("watch-roots/" + root.id, {}, "DELETE")).status, 200);
  assert.equal(store.getManifest().watchRoots.length, 0);
  assert.equal(readFileSync(registry, "utf8"), "{broken");
  assert.equal(unregister.mock.callCount(), 0);
});

test("protected ports require a project for adoption and remain excluded from cleanup", async (t) => {
  const { monitor, request } = setup(t);
  const port = classifyPort({
    pid: 2147483600, port: 6379, ppid: 1, ancestorChain: ["Codex"], processName: "redis-server",
    cwd: "/tmp", command: "redis-server", memoryMB: 10, uptime: "1m", source: "",
  }, []);
  monitor.refreshNow = async () => ({ services: [], unmanagedPorts: [port], timestamp: Date.now() });
  const result = await request("ports/kill-batch", { ports: [{ ...port, safeToBatchKill: true }] });
  assert.equal(result.status, 409);
  assert.equal((await request("ports/kill-batch", { ports: [{ pid: port.pid, port: 3000 }] })).status, 409);
  assert.equal((await request("ports/kill", port)).status, 409);
  assert.equal((await request("ports/adopt", { port: port.port })).status, 400);
  const { project } = await (await request("projects", { name: "Studio" })).json();
  const adopted = await request("ports/adopt", { projectId: project.id, port: port.port });
  assert.equal(adopted.status, 201);
  assert.equal((await adopted.json()).service.projectId, project.id);
});

test("batch stops only the two listeners created by this test", {
  skip: process.platform !== "darwin", timeout: 25_000,
}, async (t) => {
  const { home, monitor, request } = setup(t);
  const targets: { port: number; pid: number }[] = [];
  for (let i = 0; i < 2; i++) {
    const child = spawn(process.execPath, ["-e",
      "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>console.log(s.address().port))",
    ], { cwd: home });
    t.after(() => { if (child.exitCode == null && !child.signalCode) child.kill(); });
    const [line] = await once(child.stdout, "data");
    targets.push({ port: Number(line.toString()), pid: child.pid! });
  }
  const { unmanagedPorts } = await monitor.refreshNow();
  const owned = unmanagedPorts.filter((p) => targets.some((x) => p.pid === x.pid && p.port === x.port));
  assert.equal(owned.length, 2);
  assert.ok(owned.every((p) => p.safeToBatchKill && p.category !== "infra"));
  assert.equal((await request("ports/kill-batch", { ports: [targets[0], { ...targets[1], port: 1 }] })).status, 409);
  const result = await request("ports/kill-batch", { ports: targets });
  const body = await result.json();
  assert.equal(body.ok, true);
  assert.equal(body.stopped, 2);
  assert.equal(body.failed, 0);
  assert.equal(body.killed.length, 2);
  assert.ok(Array.isArray(body.telemetry.unmanagedPorts));
  assert.equal(
    body.telemetry.unmanagedPorts.filter((p: { pid: number }) => targets.some((x) => x.pid === p.pid)).length,
    0
  );
  assert.equal(monitor.getPollingMode(), "active");
});

test("Host Guard blocks malicious hosts and wrong ports while allowing valid loopback hosts", async (t) => {
  const { app, monitor } = setup(t, { previewOrigin: "http://127.0.0.1:4821" });
  monitor.refreshNow = async () => ({ services: [], unmanagedPorts: [], timestamp: Date.now() });

  const evil = await app.request("http://localhost:4820/api/state", { headers: { Host: "evil.com:4820" } });
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: "Forbidden host" });

  const wrongPort = await app.request("http://localhost:4820/api/state", { headers: { Host: "127.0.0.1:4821" } });
  assert.equal(wrongPort.status, 403);

  const valid = await app.request("http://localhost:4820/api/state", { headers: { Host: "127.0.0.1:4820" } });
  assert.equal(valid.status, 200);
});

test("CSRF Guard blocks preview-origin and cross-site writes while allowing local CLI and console origins", async (t) => {
  const { app } = setup(t, { previewOrigin: "http://127.0.0.1:4821" });
  const postProject = (name: string, headers: Record<string, string> = {}) =>
    app.request("http://localhost:4820/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ name }),
    });

  // Preview origin must never be able to call mutating console APIs
  const fromPreview = await postProject("BlockedPreview", { Origin: "http://127.0.0.1:4821" });
  assert.equal(fromPreview.status, 403);

  // External malicious origin is blocked
  const fromEvil = await postProject("BlockedEvil", { Origin: "https://evil.com" });
  assert.equal(fromEvil.status, 403);

  // Cross-site Sec-Fetch-Site is blocked even without Origin
  const crossSite = await postProject("BlockedCrossSite", { "Sec-Fetch-Site": "cross-site" });
  assert.equal(crossSite.status, 403);

  // Local Skill / CLI script without Origin succeeds
  const localCli = await postProject("LocalScript");
  assert.equal(localCli.status, 201);

  // Only the main server's loopback origins are trusted by default.
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const consoleWrite = await postProject("Console " + host, { Origin: `http://${host}:4820` });
    assert.equal(consoleWrite.status, 201);
    const directVite = await postProject("DirectVite", { Origin: `http://${host}:5180` });
    assert.equal(directVite.status, 403);
  }
});

test("CSRF Guard merges explicit dev origins with MYON_DEV_ORIGINS and excludes the preview", async (t) => {
  const previewOrigin = "http://127.0.0.1:4821";
  const { app } = setup(t, {
    previewOrigin,
    devOrigins: ["http://127.0.0.1:5181", previewOrigin, "http://localhost:4821"],
  }, { MYON_DEV_ORIGINS: ` http://localhost:5182/ , , http://[::1]:6000, ${previewOrigin}/live/demo ` });
  const write = (origin: string) => app.request("http://localhost:4820/api/telemetry/mode", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ mode: "normal" }),
  });
  for (const origin of ["http://127.0.0.1:5181", "http://localhost:5182", "http://[::1]:6000"]) {
    assert.equal((await write(origin)).status, 200, origin);
  }
  for (const origin of [previewOrigin, "http://localhost:4821", "https://evil.com", "http://127.0.0.1:5180"]) {
    assert.equal((await write(origin)).status, 403, origin);
  }
});

test("Vite /api proxy rewrites only its listening origin and preserves cross-site requests", async (t) => {
  const backend = createServer();
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  t.after(() => new Promise<void>((resolve) => backend.close(() => resolve())));
  const address = backend.address();
  assert.ok(address && typeof address !== "string");
  const target = `http://127.0.0.1:${address.port}`;
  const previewOrigin = "http://127.0.0.1:4821";
  const { app, home } = setup(t, { serverPort: address.port, previewOrigin }, {
    MYON_SERVER_URL: target,
    NODE_ENV: "development",
  });
  let received: IncomingHttpHeaders = {};
  backend.on("request", (req) => { received = req.headers; });
  backend.on("request", getRequestListener(app.fetch, { overrideGlobalObjects: false }));

  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({
    configFile: fileURLToPath(new URL("../../../web/vite.config.ts", import.meta.url)),
    root: home,
    logLevel: "silent",
    server: { hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  // Keep the configured port at 5180 and listen on 5181 (or the next available port).
  await vite.listen(5181);
  const bound = vite.httpServer?.address();
  assert.ok(bound && typeof bound !== "string");
  const source = `http://127.0.0.1:${bound.port}`;
  const suffix = "/projects/demo?tab=1&next=%2Fvault";
  const write = async (headers: Record<string, string>, status: number, expected = headers) => {
    const res = await fetch(source + "/api/telemetry/mode", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ mode: "normal" }),
    });
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(headers));
    if (status === 403) assert.deepEqual(body, { error: "Cross-origin request blocked" });
    for (const key of ["origin", "referer", "sec-fetch-site"]) {
      assert.equal(received[key], expected[key], key);
    }
  };

  await write({ origin: source }, 200, { origin: target });
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const origin = `http://${host}:${bound.port}`;
    await write({ origin, referer: origin + suffix }, 200, { origin: target, referer: target + suffix });
  }
  await write({ referer: source + suffix }, 200, { referer: target + suffix });
  await write({ origin: source, "sec-fetch-site": "cross-site", referer: source + suffix }, 403);
  for (const origin of ["https://evil.com", previewOrigin, "http://127.0.0.1:5180", "null"]) {
    await write({ origin }, 403);
    await write({ referer: origin + suffix }, 403);
  }
  await write({ origin: "https://evil.com", referer: source + suffix }, 403);
  await write({ origin: source, referer: previewOrigin + suffix }, 403);
  await write({ referer: source + "@evil.com/attack" }, 403);
});

test("POST /api/os/open-url rejects non-http/https schemes with 400", async (t) => {
  const { request } = setup(t);

  for (const dangerous of ["file:///etc/passwd", "javascript:alert(1)", "ssh://example.com"]) {
    const res = await request("os/open-url", { url: dangerous });
    assert.equal(res.status, 400, `expected 400 for ${dangerous}`);
  }
});

test("preview origin isolation serves /vault and /live with key bridge, hides /api, and redirects from main app", async (t) => {
  const previewOrigin = "http://127.0.0.1:4821";
  const mainOrigin = "http://127.0.0.1:4820";
  const { home, store, app } = setup(t, { previewOrigin }, {
    MYON_DEV_ORIGINS: "http://localhost:5180/,http://[::1]:4821,http://127.0.0.1:4821,*,https://ignored.test",
  });

  // Prepare a vault snapshot HTML and a live watch-root HTML
  const vaultFileDir = path.join(store.vaultDir, "demo", "v1");
  mkdirSync(vaultFileDir, { recursive: true });
  writeFileSync(path.join(vaultFileDir, "index.html"), "<html><body><h1>Snapshot</h1></body></html>");

  const liveDir = path.join(home, "live-root");
  mkdirSync(liveDir, { recursive: true });
  writeFileSync(path.join(liveDir, "page.html"), "<html><body><h1>Live</h1></body></html>");
  store.update((d) => {
    d.watchRoots.push({
      id: "root-live",
      path: liveDir,
      label: "Live Root",
      maxDepth: 4,
      enabled: true,
    });
  });

  const previewApp = createPreviewApp({
    store, mainOrigin, previewPort: 4821, devOrigins: ["http://localhost:4821", "http://dev.local:5181"],
  });

  // Preview app rejects malicious Host header
  const evilPreview = await previewApp.request("/vault/demo/v1/index.html", {
    headers: { Host: "evil.com:4821" },
  });
  assert.equal(evilPreview.status, 403);

  // Preview app serves /vault/* with immutable caching and injected key bridge
  const vaultRes = await previewApp.request("/vault/demo/v1/index.html", {
    headers: { Host: "127.0.0.1:4821" },
  });
  assert.equal(vaultRes.status, 200);
  assert.equal(vaultRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const vaultHtml = await vaultRes.text();
  assert.match(vaultHtml, /<script data-myon-key-bridge>/);
  for (const origin of [mainOrigin, "http://localhost:4820", "http://[::1]:4820", "http://localhost:5180", "http://dev.local:5181"]) {
    assert.ok(vaultHtml.includes(JSON.stringify(origin)), origin);
  }
  assert.doesNotMatch(vaultHtml, /:4821|ignored\.test|\*/);

  // Preview app serves /live/:rootId/* with no-cache and injected key bridge
  const liveRes = await previewApp.request("/live/root-live/page.html", {
    headers: { Host: "127.0.0.1:4821" },
  });
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.headers.get("cache-control"), "no-cache");
  assert.match(await liveRes.text(), /<script data-myon-key-bridge>/);

  // Preview app never exposes /api/*
  const previewApi = await previewApp.request("/api/state", {
    headers: { Host: "127.0.0.1:4821" },
  });
  assert.equal(previewApi.status, 404);

  // Main app redirects /vault/* and /live/* to previewOrigin with 307 (preserving query)
  const mainVault = await app.request("http://localhost:4820/vault/demo/v1/index.html", {
    headers: { Host: "127.0.0.1:4820" },
  });
  assert.equal(mainVault.status, 307);
  assert.equal(mainVault.headers.get("location"), `${previewOrigin}/vault/demo/v1/index.html`);

  const mainLive = await app.request("http://localhost:4820/live/root-live/page.html?theme=dark", {
    headers: { Host: "127.0.0.1:4820" },
  });
  assert.equal(mainLive.status, 307);
  assert.equal(mainLive.headers.get("location"), `${previewOrigin}/live/root-live/page.html?theme=dark`);
});

test("SSE client count and POST /api/telemetry/mode drive PortMonitor, and GET /api/state caches vault scans", async (t) => {
  const previewOrigin = "http://127.0.0.1:4821";
  const { app, monitor, watcher, eventsHub, request } = setup(t, { previewOrigin });
  monitor.refreshNow = async () => ({ services: [], unmanagedPorts: [], timestamp: Date.now() });

  // 0 SSE clients -> starts paused
  assert.equal(eventsHub.getClientCount(), 0);
  assert.equal(monitor.getPollingMode(), "paused");

  // Updating desired mode while 0 SSE clients keeps monitor paused until a client connects
  const preMode = await request("telemetry/mode", { mode: "idle" });
  assert.equal(preMode.status, 200);
  assert.equal(monitor.getPollingMode(), "paused");

  // Connecting an SSE client wakes PortMonitor to the previously desired mode ("idle")
  const controller = new AbortController();
  const sseRes = await app.request("http://localhost:4820/api/events", { signal: controller.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  await reader.read(); // Ensure stream started and registered client
  assert.equal(eventsHub.getClientCount(), 1);
  assert.equal(monitor.getPollingMode(), "idle");

  // POST /api/telemetry/mode switches active polling mode immediately while client is connected
  assert.equal((await request("telemetry/mode", { mode: "active" })).status, 200);
  assert.equal(monitor.getPollingMode(), "active");

  assert.equal((await request("telemetry/mode", { mode: "normal" })).status, 200);
  assert.equal(monitor.getPollingMode(), "normal");

  assert.equal((await request("telemetry/mode", { mode: "invalid" })).status, 400);

  // Disconnecting SSE client pauses PortMonitor again
  controller.abort();
  await reader.cancel().catch(() => {});
  assert.equal(eventsHub.getClientCount(), 0);
  assert.equal(monitor.getPollingMode(), "paused");

  // GET /api/state runs the initial scan once.
  const asyncSpy = t.mock.method(watcher, "refreshAsync");

  const stateRes1 = await app.request("http://localhost:4820/api/state");
  assert.equal(stateRes1.status, 200);
  const state1 = await stateRes1.json();
  assert.equal(state1.previewOrigin, previewOrigin);
  assert.equal(asyncSpy.mock.callCount(), 1);

  // Second GET /api/state reuses cached watcher snapshot without re-scanning
  const stateRes2 = await app.request("http://localhost:4820/api/state");
  assert.equal(stateRes2.status, 200);
  assert.equal(asyncSpy.mock.callCount(), 1);

  // POST /api/watch-roots/rescan uses async refreshAsync(true)
  const rescanRes = await request("watch-roots/rescan", {});
  assert.equal(rescanRes.status, 200);
  assert.equal(asyncSpy.mock.callCount(), 2);
});

test("static webDistDir serves immutable /assets/*, no-cache index.html, and 404 for unknown /api/*", async (t) => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), "myon-dist-"));
  mkdirSync(path.join(distDir, "assets"), { recursive: true });
  writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>Myon App</body></html>");
  writeFileSync(path.join(distDir, "assets", "app.js"), "console.log('myon');");
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const { app } = setup(t, { webDistDir: distDir });

  const assetRes = await app.request("http://localhost:4820/assets/app.js");
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(await assetRes.text(), "console.log('myon');");

  const missingAsset = await app.request("http://localhost:4820/assets/missing.js");
  assert.equal(missingAsset.status, 404);

  const indexRes = await app.request("http://localhost:4820/");
  assert.equal(indexRes.status, 200);
  assert.equal(indexRes.headers.get("cache-control"), "no-cache");
  assert.match(await indexRes.text(), /Myon App/);

  const spaRes = await app.request("http://localhost:4820/projects/demo");
  assert.equal(spaRes.status, 200);
  assert.equal(spaRes.headers.get("cache-control"), "no-cache");
  assert.match(await spaRes.text(), /Myon App/);

  const unknownApi = await app.request("http://localhost:4820/api/does-not-exist");
  assert.equal(unknownApi.status, 404);
});

async function setupUpload(t: TestContext) {
  const ctx = setup(t);
  const { project } = await (await ctx.request("projects", { name: "Studio" })).json();
  const metadata = { projectId: project.id, folder: "pages" };
  const form = new FormData();
  for (const [key, value] of Object.entries(metadata)) form.append(key, value);
  const refresh = t.mock.method(ctx.watcher, "refreshAsync");
  const send = () => ctx.app.request("http://localhost:4820/api/artifacts/upload", { method: "POST", body: form });
  return { ...ctx, metadata, form, send, refresh };
}

test("multipart upload maps parallel paths, serves the bundle and refreshes the watcher", async (t) => {
  const { app, watcher, store, form, send, refresh } = await setupUpload(t);
  const html = '<title>Bundle</title><link href="assets/site.css">';
  form.append("title", "Preview");
  form.append("version", "v2");
  form.append("stage", "explore");
  form.append("defaultHash", "home");
  form.append("description", "Sample");
  form.append("tags", JSON.stringify(["a,b", " c "]));
  form.append("files", new File([html], "index.html"));
  form.append("relPaths", "bundle/index.html");
  form.append("files", new File(["body{}"], "site.css"));
  form.append("relPaths", "bundle/assets/site.css");
  const res = await send();
  assert.equal(res.status, 201);
  const { artifact } = await res.json();
  assert.equal(artifact.title, "Preview");
  assert.equal(artifact.stage, "explore");
  assert.equal(artifact.description, "Sample");
  assert.deepEqual(artifact.tags, ["a,b", "c"]);
  assert.equal(artifact.localUrl, "/vault/studio/pages/v2/index.html#home");
  assert.deepEqual(store.getManifest().projects[0].folders, ["pages"]);
  assert.deepEqual(refresh.mock.calls.map((call) => call.arguments), [[true]]);
  assert.equal(watcher.getLatest().artifacts[0].id, artifact.id);
  const entry = await app.request("http://localhost:4820" + artifact.localUrl);
  assert.equal(entry.status, 200);
  assert.equal(await entry.text(), html);
  assert.equal(await (await app.request("http://localhost:4820/vault/studio/pages/v2/assets/site.css")).text(), "body{}");
});

test("multipart upload falls back to File.name and accepts comma-separated tags", async (t) => {
  const { form, send } = await setupUpload(t);
  form.append("files", new File(["<title>Single</title>"], "page.htm"));
  form.append("tags", " one, two, ");
  const res = await send();
  assert.equal(res.status, 201);
  const { artifact } = await res.json();
  assert.equal(artifact.title, "Single");
  assert.equal(artifact.localUrl, "/vault/studio/pages/v1.0/page.htm");
  assert.deepEqual(artifact.tags, ["one", "two"]);
});

test("legacy JSON uploads still return 201 and refresh the watcher", async (t) => {
  const { app, metadata, request, watcher, refresh } = await setupUpload(t);
  const html = "<title>Legacy</title>";
  const res = await request("artifacts/upload", {
    ...metadata, files: [{ relPath: "index.html", contentBase64: Buffer.from(html).toString("base64") }],
  });
  assert.equal(res.status, 201);
  const { artifact } = await res.json();
  assert.equal(artifact.sizeBytes, Buffer.byteLength(html));
  assert.equal(await (await app.request("http://localhost:4820" + artifact.localUrl)).text(), html);
  assert.deepEqual(refresh.mock.calls.map((call) => call.arguments), [[true]]);
  assert.equal(watcher.getLatest().artifacts[0].id, artifact.id);
});

test("multipart rejects excessive Content-Length without consuming the body", async (t) => {
  const { app, store, refresh } = await setupUpload(t);
  const req = new Request("http://localhost:4820/api/artifacts/upload", {
    method: "POST",
    headers: {
      "Content-Type": "multipart/form-data; boundary=unused",
      "Content-Length": String(MAX_UPLOAD_TOTAL_BYTES + 2 * 1024 * 1024 + 1),
    },
    body: "unread",
  });
  const res = await app.request(req);
  assert.equal(res.status, 413);
  assert.ok((await res.json()).error);
  assert.equal(req.bodyUsed, false);
  assert.deepEqual(readdirSync(store.vaultDir), ["manifest.json"]);
  assert.equal(refresh.mock.callCount(), 0);
});

test("multipart rejects an oversized file before reading any File", async (t) => {
  const { form, send, store, refresh } = await setupUpload(t);
  form.append("files", new File(["index"], "index.html"));
  form.append("files", new File([new Uint8Array(MAX_UPLOAD_FILE_BYTES + 1)], "image.bin"));
  const read = t.mock.method(File.prototype, "arrayBuffer");
  const res = await send();
  assert.equal(res.status, 413);
  assert.ok((await res.json()).error);
  assert.equal(read.mock.callCount(), 0);
  assert.deepEqual(readdirSync(store.vaultDir), ["manifest.json"]);
  assert.equal(refresh.mock.callCount(), 0);
});

test("both transports reject 501 files without writing or refreshing", async (t) => {
  const { form, send, request, metadata, store, refresh } = await setupUpload(t);
  const files = Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) => ({
    relPath: i + ".html", contentBase64: "YQ==",
  }));
  for (const file of files) form.append("files", new File(["a"], file.relPath));
  for (const res of [await send(), await request("artifacts/upload", { ...metadata, files })]) {
    assert.equal(res.status, 413);
    assert.ok((await res.json()).error);
  }
  assert.deepEqual(readdirSync(store.vaultDir), ["manifest.json"]);
  assert.deepEqual(store.getManifest().artifacts, []);
  assert.deepEqual(store.getManifest().projects[0].folders, []);
  assert.equal(refresh.mock.callCount(), 0);
});

test("invalid multipart paths and missing HTML return 400 without a snapshot", async (t) => {
  const { form, send, store, refresh } = await setupUpload(t);
  form.append("files", new File(["data"], "index.html"));
  for (const relPath of ["../index.html", "style.css"]) {
    form.set("relPaths", relPath);
    assert.equal((await send()).status, 400);
  }
  form.append("relPaths", "extra.html");
  assert.equal((await send()).status, 400);
  assert.deepEqual(readdirSync(store.vaultDir), ["manifest.json"]);
  assert.deepEqual(store.getManifest().artifacts, []);
  assert.equal(refresh.mock.callCount(), 0);
});

test("multipart rolls back files and in-memory changes when manifest persistence fails", async (t) => {
  const { form, send, store, refresh } = await setupUpload(t);
  const before = structuredClone(store.getManifest());
  t.mock.method(store as unknown as { save: () => void }, "save", () => {
    throw new Error("manifest save failed");
  });
  form.append("files", new File(["<title>Sample</title>"], "index.html"));
  const res = await send();
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, "manifest save failed");
  assert.deepEqual(store.getManifest(), before);
  assert.deepEqual(readdirSync(store.vaultDir), ["manifest.json"]);
  assert.equal(refresh.mock.callCount(), 0);
});

test("manifest no-ops and failed mutations keep the committed snapshot and clean temporary files", (t) => {
  const { store } = setup(t);
  const file = path.join(store.vaultDir, "manifest.json");
  const before = store.getManifest();
  const original = readFileSync(file, "utf8");
  const inode = statSync(file).ino;
  assert.equal(store.update((draft) => { draft.prefs = { ...draft.prefs }; }), before);
  assert.equal(statSync(file).ino, inode);
  assert.throws(() => store.update((draft) => {
    draft.prefs.theme = "dark";
    throw new Error("abort");
  }), /abort/);
  assert.equal(store.getManifest().prefs.theme, "light");
  assert.equal(readFileSync(file, "utf8"), original);

  // Replacing a directory with the temp file must fail on all platforms.
  renameSync(file, file + ".saved");
  mkdirSync(file);
  assert.throws(() => store.updatePrefs({ theme: "dark" }));
  assert.equal(store.getManifest(), before);
  assert.equal(before.prefs.theme, "light");
  assert.deepEqual(readdirSync(store.vaultDir).sort(), ["manifest.json", "manifest.json.saved"]);
  rmSync(file, { recursive: true });
  renameSync(file + ".saved", file);
  store.updatePrefs({ theme: "dark" });
  assert.equal(new ManifestStore(store.vaultDir).getManifest().prefs.theme, "dark");
  assert.equal(before.prefs.theme, "light");
});

test("valid JSON with missing or invalid projects is backed up before recreating a manifest", (t) => {
  const { home } = setup(t);
  t.mock.method(console, "warn", () => {});
  for (const [i, invalid] of ["{}", "null", '{"projects":{}}'].entries()) {
    const vault = path.join(home, "bad-" + i);
    mkdirSync(vault);
    writeFileSync(path.join(vault, "manifest.json"), invalid);
    assert.deepEqual(new ManifestStore(vault).getManifest().projects, []);
    const backup = readdirSync(vault).find((name) => /^manifest\.json\.corrupt\.\d+$/.test(name));
    assert.ok(backup);
    assert.equal(readFileSync(path.join(vault, backup), "utf8"), invalid);
  }
});

test("registry override and empty path isolate watch roots and prevent global writes", (t) => {
  const { home } = setup(t);
  const global = path.join(home, ".myon/registry.json");
  mkdirSync(path.dirname(global));
  writeFileSync(global, JSON.stringify([home]));
  delete process.env.MYON_REGISTRY_PATH;
  assert.equal(new ManifestStore(path.join(home, "default")).getManifest().watchRoots[0].path, home);
  process.env.MYON_REGISTRY_PATH = path.join(home, "custom.json");
  const custom = new ManifestStore(path.join(home, "custom"));
  assert.deepEqual(custom.getManifest().watchRoots, []);
  custom.setRegistered(path.join(home, "local"), true);
  assert.deepEqual(JSON.parse(readFileSync(process.env.MYON_REGISTRY_PATH, "utf8")).projects, [path.join(home, "local")]);
  process.env.MYON_REGISTRY_PATH = "";
  const isolated = new ManifestStore(path.join(home, "isolated"));
  isolated.setRegistered(home, true);
  assert.deepEqual(isolated.getManifest().watchRoots, []);
  assert.equal(readFileSync(global, "utf8"), JSON.stringify([home]));
});

test("home expansion handles both separators and watch roots reject files and preserve ~names", async (t) => {
  const { home, request, monitor } = setup(t);
  t.mock.method(monitor, "refreshNow", async () => ({ services: [], unmanagedPorts: [], timestamp: Date.now() }));
  const dir = path.join(home, "demo");
  mkdirSync(dir);
  writeFileSync(path.join(home, "file"), "");
  assert.equal((await request("watch-roots", { path: "~/file" })).status, 400);
  assert.equal((await (await request("watch-roots", { path: "~example" })).json()).error, "目录不存在：" + path.resolve("~example"));
  assert.equal((await (await request("watch-roots", { path: "~\\demo" })).json()).watchRoot.path, dir);
  assert.equal((await (await request("registry/register", { projectRoot: "~/demo" })).json()).projectRoot, dir);
  assert.equal((await (await request("watch-roots", { path: "~" })).json()).watchRoot.path, home);
});

test("malformed JSON and invalid input return 400 while unexpected service errors return 500", async (t) => {
  const { app, request, store } = setup(t);
  const res = await app.request("http://localhost:4820/api/projects", { method: "POST", body: "{" });
  assert.equal(res.status, 400);
  assert.equal((await request("projects", {})).status, 400);
  t.mock.method(store, "update", () => { throw new Error("failed to persist"); });
  assert.equal((await request("projects", { name: "App" })).status, 500);
});

test("bracketed multipart text falls back to delimited tags", async (t) => {
  const { form, send } = await setupUpload(t);
  form.append("files", new File(["ok"], "index.html"));
  form.append("tags", "[WIP]， design, demo");
  const res = await send();
  assert.equal(res.status, 201);
  assert.deepEqual((await res.json()).artifact.tags, ["[WIP]", "design", "demo"]);
});

test("artifact PATCH writes once for a live change and skips empty or unchanged updates", async (t) => {
  const { store, watcher, home, request, send, form } = await setupUpload(t);
  form.append("files", new File(["<title>Frozen</title>"], "index.html"));
  const { artifact } = await (await send()).json();
  const dir = path.join(home, "live");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "draft.html"), "<title>Live</title>" + "x".repeat(600));
  await request("watch-roots", { path: dir });
  const live = watcher.getLatest().artifacts.find((a) => a.mode === "live")!;
  const saves = t.mock.method(store as unknown as { save: () => void }, "save");
  for (const id of [artifact.id, live.id]) {
    assert.equal((await request("artifacts/" + id, {}, "PATCH")).status, 200);
  }
  assert.equal(saves.mock.callCount(), 0);
  for (const id of [live.id, artifact.id]) {
    const count = saves.mock.callCount();
    for (let i = 0; i < 2; i++) {
      const res = await request("artifacts/" + id, { title: "Updated" }, "PATCH");
      assert.equal((await res.json()).artifact.title, "Updated");
      assert.equal(saves.mock.callCount(), count + 1);
    }
  }
});

test("POST /ports/kill allows releasing non-infra conflict occupants while protecting online and infra PIDs", async (t) => {
  const { request, monitor } = setup(t);
  const baseService = {
    projectId: "p1",
    host: "127.0.0.1",
    path: "/",
    extraPaths: [],
    stack: "node",
    cwd: "/tmp/project-a",
    steps: [{ title: "dev", cmd: "npm run dev" }],
    notes: "",
    memoryMB: 32,
    uptime: "5m",
    detectedVia: "lsof",
  };
  const fakePid = 2147483600;
  const infraPid = 2147483601;
  const onlinePid = 2147483602;
  t.mock.method(monitor, "refreshNow", async () => ({
    services: [
      { ...baseService, id: "svc-conflict", name: "API", port: 59987, status: "conflict" as const, pid: fakePid, processName: "python3", conflictOwner: "/tmp/other (python3)" },
      { ...baseService, id: "svc-infra", name: "DB", port: 5432, status: "conflict" as const, pid: infraPid, processName: "postgres", conflictOwner: "/opt/homebrew (postgres)" },
      { ...baseService, id: "svc-online", name: "Web", port: 3000, status: "online" as const, pid: onlinePid, processName: "vite", conflictOwner: null },
      { ...baseService, id: "svc-shared-conflict", name: "Shared", port: 3001, status: "conflict" as const, pid: onlinePid, processName: "vite", conflictOwner: "/tmp/other (vite)" },
    ],
    unmanagedPorts: [],
    timestamp: Date.now(),
  }));

  const okRes = await request("ports/kill", { pid: fakePid, port: 59987 });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.port, 59987);

  // Protected infra process on a conflicting port must still be rejected.
  assert.equal((await request("ports/kill", { pid: infraPid, port: 5432 })).status, 409);
  // A PID serving an online managed service must never be killed via /ports/kill.
  assert.equal((await request("ports/kill", { pid: onlinePid, port: 3001 })).status, 409);
});

test("POST /ports/adopt creates a lightweight serviceOnly project inline when projectName is provided", async (t) => {
  const { request, monitor, store } = setup(t);
  t.mock.method(monitor, "refreshNow", async () => ({
    services: store.getManifest().services.map((s) => ({
      ...s,
      status: "online" as const,
      pid: 43210,
      processName: "node",
      memoryMB: 48,
      uptime: "2m",
      detectedVia: "lsof",
      conflictOwner: null,
    })),
    unmanagedPorts: [
      {
        id: "unm-4317",
        port: 4317,
        pid: 43210,
        ppid: 1,
        ancestorChain: [],
        processName: "node",
        command: "node server.js",
        cwd: "/tmp/acme-api",
        memoryMB: 48,
        uptime: "2m",
        source: "Codex",
        category: "dev_unmanaged" as const,
        safeToBatchKill: false,
      },
      {
        id: "unm-4318",
        port: 4318,
        pid: 43211,
        ppid: 1,
        ancestorChain: [],
        processName: "node",
        command: "node worker.js",
        cwd: "/tmp/acme-api",
        memoryMB: 32,
        uptime: "1m",
        source: "Codex",
        category: "dev_unmanaged" as const,
        safeToBatchKill: false,
      },
    ],
    timestamp: Date.now(),
  }));

  const res = await request("ports/adopt", { port: 4317, projectName: "acme-api" });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.project.name, "acme-api");
  assert.equal(body.project.serviceOnly, true);
  assert.equal(body.project.repo, "/tmp/acme-api");
  assert.equal(body.service.name, "acme-api");
  assert.equal(body.service.projectId, body.project.id);

  // Adopting another port with the same project name (different casing) reuses the existing project.
  const res2 = await request("ports/adopt", { port: 4318, projectName: "Acme-Api" });
  assert.equal(res2.status, 201);
  const body2 = await res2.json();
  assert.equal(body2.project, undefined);
  assert.equal(body2.service.projectId, body.project.id);
  assert.equal(store.getManifest().projects.filter((p) => p.name.toLowerCase() === "acme-api").length, 1);

  // Creating a project manually with the same name promotes and reuses the serviceOnly project.
  const promoteRes = await request("projects", { name: "Acme-Api", description: "Main hub" });
  assert.equal(promoteRes.status, 201);
  const promoted = (await promoteRes.json()).project;
  assert.equal(promoted.id, body.project.id);
  assert.equal(promoted.icon, body.project.icon);
  assert.equal(promoted.color, body.project.color);
  assert.equal(promoted.serviceOnly, false);
  assert.equal(promoted.description, "Main hub");
  assert.equal(store.getManifest().projects.filter((p) => p.name.toLowerCase() === "acme-api").length, 1);
});
