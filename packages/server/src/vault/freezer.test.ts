import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";
import type { Artifact, RouteStateVariant } from "@myon/shared";
import {
  createSerialQueue,
  enqueueFreezeTask,
  findBrowser,
  freezeRoute,
  serializeSnapshot,
  type SnapshotFrame,
} from "./freezer.js";

test("reports a missing browser before attempting a capture", async () => {
  await assert.rejects(freezeRoute("", {} as Artifact, ""), /未找到本机浏览器/);
});

test("freezes runtime variants and responsive assets into an offline HTML file", {
  skip: !findBrowser(), timeout: 45_000,
}, async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-freeze-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    if (req.url === "/sprite.svg") {
      res.setHeader("Content-Type", "image/svg+xml");
      return res.end('<svg xmlns="http://www.w3.org/2000/svg"><symbol id="circle"><circle cx="4" cy="4" r="4"/></symbol></svg>');
    }
    if (req.url === "/dot.svg") {
      res.setHeader("Content-Type", "image/svg+xml");
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle cx="4" cy="4" r="4"/></svg>');
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><style>
      :root { --surface: white }
      html[data-theme="dark"] { --surface: rgb(27, 30, 37) }
      body { background: var(--surface) }
      main {font-size:22px;background-image:url('/dot.svg')}
      .empty { color: red }
      .unused {color:purple}
      @media(max-width:600px){main{font-size:12px}}
    </style><div data-myon-debug>调参条</div>
    <main></main><img src="/dot.svg"><canvas></canvas><svg><use href="/sprite.svg#circle"/></svg><input><script>
      window.__MYON_STATES__ = [
        {id:"one",label:"One",query:"?one"},
        {id:"two",label:"Two",query:"?two"},
        {id:"three",label:"Three",query:"?two",hash:"#three"}
      ];
      document.querySelector("main").textContent = location.hash || location.search;
      document.documentElement.dataset.theme = location.hash ? "dark" : "light";
      document.querySelector("input").value = "edited";
      if (location.search === "?two") document.querySelector("main").className = "empty";
    </script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const routeUrl = "http://127.0.0.1:" + address.port + "/demo";
  const originalUpdatedAt = "2026-12-20T08:30:00.000Z";
  const artifact = await freezeRoute(tmp, {
    projectId: "demo", folder: "card", track: "card", kind: "route", title: "Card",
    version: "v1", stage: "iterating", starred: true, updatedAt: originalUpdatedAt,
    seriesKey: "demo::card", localUrl: routeUrl, routeUrl, routePort: address.port,
  } as Artifact);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(artifact.vaultRelDir, "demo/card/v1");
  assert.equal(artifact.version, "v1");
  assert.equal(artifact.stage, "iterating");
  assert.equal(artifact.starred, true);
  assert.equal(artifact.updatedAt, originalUpdatedAt);
  assert.equal(artifact.states?.length, 3);
  const html = readFileSync(artifact.vaultPath, "utf8");
  assert.doesNotMatch(html, /data-myon-debug|调参条/);
  assert.doesNotMatch(html, /__MYON_STATES__|unused|\/dot.svg/);
  assert.equal(html.match(/font-size: 22px/g)?.length, 1);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3000);
  await page.goto(pathToFileURL(artifact.vaultPath).href);
  const main = page.locator("main");
  assert.equal(await main.innerText(), "?one");
  assert.equal(await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
  assert.equal(await page.locator("input").inputValue(), "edited");
  assert.equal(await page.locator("img").count(), 2);
  assert.equal(await page.locator("img").first().evaluate((e: HTMLImageElement) => e.naturalWidth), 8);
  assert.equal(await main.evaluate((e) => getComputedStyle(e).fontSize), "22px");
  await page.getByText("Two", { exact: true }).click();
  assert.equal(await main.innerText(), "?two");
  assert.equal(await main.evaluate((e) => getComputedStyle(e).color), "rgb(255, 0, 0)");
  assert.equal(await page.locator("use").evaluate((e: SVGUseElement) => e.getBBox().width), 8);
  await page.getByText("Three", { exact: true }).click();
  assert.equal(await main.innerText(), "#three");
  assert.equal(await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(27, 30, 37)");
  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await main.evaluate((e) => getComputedStyle(e).fontSize), "12px");
});

test("SSE, cross-origin styles, tainted canvas and broken assets preserve an offline multi-state preview", {
  timeout: 40_000,
}, async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-resources-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const listen = async (server: ReturnType<typeof createServer>) => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return "http://127.0.0.1:" + address.port;
  };

  const retries = new Set<string>();
  const cdn = await listen(createServer((req, res) => {
    if (req.headers.range) retries.add(req.url!);
    // Deliberately omit Access-Control-Allow-Origin, including for the @import.
    if (req.url === "/styles/base.css") {
      res.setHeader("Content-Type", "text/css");
      return res.end('main { color: rgb(12, 34, 56); background-image: url("../dot.svg") }');
    }
    if (req.url === "/theme.css") {
      res.setHeader("Content-Type", "text/css");
      return res.end("main { padding-left: 17px }");
    }
    if (req.url === "/dot.svg") {
      res.setHeader("Content-Type", "image/svg+xml");
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><circle r="4"/></svg>');
    }
    if (req.url === "/font.woff2") {
      res.setHeader("Content-Type", "font/woff2");
      return res.end("font fixture");
    }
    if (req.url === "/large.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(Buffer.alloc(10 * 1024 * 1024 + 1));
    }
    res.writeHead(404).end();
  }));

  let connections = 0;
  const base = await listen(createServer((req, res) => {
    if (req.url === "/hmr" || req.url === "/stream") {
      connections++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: connected\n\n");
      return;
    }
    if (!req.url?.startsWith("/demo")) return res.writeHead(404).end();
    const variant = req.url === "/demo?other";
    res.setHeader("Content-Type", "text/html");
    res.setHeader("Content-Security-Policy", "connect-src 'self'");
    res.end(`<!doctype html><link rel="stylesheet" href="${cdn}/styles/base.css">
      <style>@import url("${cdn}/theme.css");</style>
      ${variant ? `<style>
        @font-face {font-family: Demo; src:url("${cdn}/font.woff2"),local(Arial)}
        @keyframes pulse { from { opacity: 0 } to { opacity: 1 } }
        main { font-family: Demo; font-size: 26px }
      </style>` : ""}
      <main></main><img id="dot" src="${cdn}/dot.svg"><img id="broken" src="/missing.png">
      <img id="large" src="${cdn}/large.png">
      <canvas></canvas><svg><use href="/missing.svg#icon"/></svg>
      <script>
        window.events = new EventSource("/hmr");
        fetch("/stream").then(response => response.text());
        document.querySelector("main").textContent = location.search + location.hash;
        window.addEventListener("load", () => {
          document.querySelector("canvas").getContext("2d").drawImage(document.querySelector("#dot"), 0, 0);
        });
      </script>`);
  }));
  const routeUrl = base + "/demo";
  const artifact = await freezeRoute(tmp, {
    projectId: "demo", track: "sse", folder: "sse", kind: "route", title: "Dev",
    routeUrl, routePort: Number(new URL(base).port), localUrl: routeUrl + "#old",
    states: [{ id: "one", label: "One", hash: "#one" }, { id: "two", label: "Two", query: "?other" }],
  } as Artifact);
  assert.ok(connections >= 4);
  for (const asset of ["/styles/base.css", "/theme.css", "/font.woff2", "/dot.svg", "/large.png"]) {
    assert.ok(retries.has(asset), "Expected a Node fallback request for " + asset);
  }
  const html = readFileSync(artifact.vaultPath, "utf8");
  assert.doesNotMatch(html, /missing\.png|missing\.svg|#old|EventSource/);
  assert.match(html, /data:font\/woff2;base64,/);

  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3000);
  await page.goto(pathToFileURL(artifact.vaultPath).href);
  const main = page.locator("main");
  assert.equal(await main.innerText(), "#one");
  assert.equal(await page.locator("canvas").count(), 1);
  assert.equal(await page.locator("#large").getAttribute("src"), null);
  assert.equal(await page.locator("#dot").evaluate((img: HTMLImageElement) => img.naturalWidth), 9);
  assert.equal(await main.evaluate((el) => getComputedStyle(el).color), "rgb(12, 34, 56)");
  assert.equal(await main.evaluate((el) => getComputedStyle(el).paddingLeft), "17px");
  assert.match(await main.evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/svg\+xml/);
  const topLevel = await page.evaluate(() => [...document.styleSheets[0].cssRules].map((r) => r.constructor.name));
  assert.ok(topLevel.includes("CSSFontFaceRule"));
  assert.ok(topLevel.includes("CSSKeyframesRule"));
  await page.getByText("Two", { exact: true }).click();
  assert.equal(await main.innerText(), "?other");
  assert.equal(await main.evaluate((el) => getComputedStyle(el).fontSize), "26px");
});

test("findBrowser prioritizes MYON_BROWSER_PATH when it exists and falls back otherwise", (t) => {
  const prev = process.env.MYON_BROWSER_PATH;
  t.after(() => {
    if (prev === undefined) delete process.env.MYON_BROWSER_PATH;
    else process.env.MYON_BROWSER_PATH = prev;
  });

  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-browser-env-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const fakeBrowser = path.join(tmp, "custom-chromium");
  writeFileSync(fakeBrowser, "#!/bin/sh\n");

  process.env.MYON_BROWSER_PATH = `  ${fakeBrowser}  `;
  assert.equal(findBrowser(), fakeBrowser);

  process.env.MYON_BROWSER_PATH = path.join(tmp, "does-not-exist-browser");
  assert.notEqual(findBrowser(), process.env.MYON_BROWSER_PATH);
});

test("freezeRoute rejects non-local routes before loading playwright or launching a browser", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-route-check-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const fakeBrowser = path.join(tmp, "fake-browser");
  writeFileSync(fakeBrowser, "");

  await assert.rejects(
    freezeRoute(
      tmp,
      {
        kind: "route",
        routePort: 3000,
        localUrl: "http://example.com/demo",
      } as Artifact,
      fakeBrowser,
    ),
    /仅支持冻结本机临时路由/,
  );
});

test("serializeSnapshot deduplicates repeated large data URIs across states with safe escaping", () => {
  const imgA = "data:image/png;base64," + "A".repeat(4096);
  const imgB = "data:image/svg+xml;base64," + "B".repeat(4096);
  const smallImg = "data:image/png;base64," + "C".repeat(64);
  const states: RouteStateVariant[] = [
    { id: "s1", label: "State 1", query: "?s=1" },
    { id: "s2", label: "State </script><div>", query: "?s=2" },
    { id: "s3", label: "State 3", query: "?s=3" },
    { id: "s4", label: "State 4", query: "?s=4" },
  ];
  const frames: SnapshotFrame[] = states.map((state, idx) => ({
    rules: [
      {
        css: `.bg-${idx}{background-image:url("${imgB}")}`,
        position: idx + 1,
        global: false,
      },
    ],
    html: [["data-state-label", state.label]],
    body: [["style", `background-image:url("${imgA}")`]],
    content: `<main data-idx="${idx}"><img class="a" src="${imgA}"><img class="b" src="${imgB}"><img class="small" src="${smallImg}"></main>`,
  }));

  const html = serializeSnapshot(frames, states);

  // Each 4KB data URI appears exactly once (inside the assets array), not repeated across 4 states.
  assert.equal(html.split(imgA).length - 1, 1);
  assert.equal(html.split(imgB).length - 1, 1);
  // Small (<512B) data URIs stay inline and are not extracted into assets.
  assert.equal(html.split(smallImg).length - 1, 4);

  // Significantly smaller than un-deduplicated payload (4 states * (2*4KB in content + 4KB in body + 4KB in style) ~= 64KB).
  const rawPayloadSize = frames.reduce(
    (sum, f) =>
      sum +
      Buffer.byteLength(f.content) +
      Buffer.byteLength(f.rules.map((r) => r.css).join("\n")) +
      Buffer.byteLength(JSON.stringify(f.body)),
    0,
  );
  const outputSize = Buffer.byteLength(html);
  assert.ok(
    outputSize < rawPayloadSize * 0.5,
    `Expected deduped size (${outputSize}) to be < 50% of raw size (${rawPayloadSize})`,
  );

  // Preserves strict offline CSP and state switcher bar.
  assert.match(
    html,
    /Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'"/,
  );
  assert.match(html, /myon-states/);

  // Safely escapes "<" in serialized JSON inside <script> so </script> cannot break HTML structure.
  const scriptMatch = html.match(/<script>([\s\S]*)<\/script><\/body><\/html>$/);
  assert.ok(scriptMatch, "Expected intact trailing <script> block");
  assert.doesNotMatch(scriptMatch[1], /<\/script/i);
  assert.match(scriptMatch[1], /\\u003c\/script>/);
});

test("serializeSnapshot omits asset table overhead when no data URIs repeat and avoids prefix collisions", () => {
  const uniqueImg = "data:image/png;base64," + "D".repeat(2048);
  const singleFrame: SnapshotFrame[] = [
    {
      rules: [],
      html: [],
      body: [],
      content: `<main><img src="${uniqueImg}"></main>`,
    },
  ];
  const singleHtml = serializeSnapshot(singleFrame, []);
  assert.equal(singleHtml.split(uniqueImg).length - 1, 1);
  assert.doesNotMatch(singleHtml, /const assets=/);
  assert.doesNotMatch(singleHtml, /__MYON_ASSET_/);

  // Prefix collision avoidance: when input already contains __MYON_ASSET_0__, choose another prefix.
  const repeatedImg = "data:image/png;base64," + "E".repeat(1024);
  const collidingFrames: SnapshotFrame[] = [
    {
      rules: [],
      html: [],
      body: [],
      content: `<p>literal __MYON_ASSET_0__</p><img src="${repeatedImg}">`,
    },
    {
      rules: [],
      html: [],
      body: [],
      content: `<p>second</p><img src="${repeatedImg}">`,
    },
  ];
  const collisionHtml = serializeSnapshot(collidingFrames, [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  assert.equal(collisionHtml.split(repeatedImg).length - 1, 1);
  assert.match(collisionHtml, /literal __MYON_ASSET_0__/);
  assert.match(collisionHtml, /__MYON_ASSET_1_0__/);
});

test("serial freeze queue runs concurrent tasks strictly one at a time and recovers after errors", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  let active = 0;
  let maxActive = 0;

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const t1 = queue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push("start-1");
    await sleep(30);
    events.push("end-1");
    active--;
    return "ok-1";
  });

  const t2 = queue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push("start-2");
    await sleep(15);
    events.push("fail-2");
    active--;
    throw new Error("boom-2");
  });

  const t3 = queue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push("start-3");
    await sleep(10);
    events.push("end-3");
    active--;
    return "ok-3";
  });

  const [r1, r2, r3] = await Promise.allSettled([t1, t2, t3]);
  assert.equal(maxActive, 1);
  assert.deepEqual(events, ["start-1", "end-1", "start-2", "fail-2", "start-3", "end-3"]);
  assert.deepEqual(r1, { status: "fulfilled", value: "ok-1" });
  assert.equal(r2.status, "rejected");
  assert.match(String(r2.reason), /boom-2/);
  assert.deepEqual(r3, { status: "fulfilled", value: "ok-3" });

  // Also smoke-test module-level enqueueFreezeTask recovery.
  const m1 = enqueueFreezeTask(async () => {
    throw new Error("module-fail");
  });
  const m2 = enqueueFreezeTask(async () => "module-ok");
  await assert.rejects(m1, /module-fail/);
  assert.equal(await m2, "module-ok");
});

test("deduplicated multi-state snapshot hydrates images and CSS offline under CSP", {
  skip: !findBrowser(),
  timeout: 30_000,
}, async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-dedup-offline-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const padComment = "<!--" + "x".repeat(600) + "-->";
  const svgA = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12">${padComment}<rect width="12" height="12" fill="red"/></svg>`;
  const svgB = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">${padComment}<circle cx="8" cy="8" r="8" fill="blue"/></svg>`;
  const uriA = "data:image/svg+xml;base64," + Buffer.from(svgA).toString("base64");
  const uriB = "data:image/svg+xml;base64," + Buffer.from(svgB).toString("base64");
  assert.ok(uriA.length >= 512 && uriB.length >= 512);

  const states: RouteStateVariant[] = [
    { id: "first", label: "First" },
    { id: "second", label: "Second" },
  ];
  const frames: SnapshotFrame[] = [
    {
      rules: [{ css: `.hero { background-image: url("${uriB}") }`, position: 1, global: false }],
      html: [["data-mode", "first"]],
      body: [],
      content: `<div class="hero">One</div><img id="pic" src="${uriA}">`,
    },
    {
      rules: [{ css: `.hero { background-image: url("${uriB}") }`, position: 1, global: false }],
      html: [["data-mode", "second"]],
      body: [],
      content: `<div class="hero" style="background-image: url(&quot;${uriB}&quot;)">Two</div><img id="pic" src="${uriA}">`,
    },
  ];

  const html = serializeSnapshot(frames, states);
  assert.equal(html.split(uriA).length - 1, 1);
  assert.equal(html.split(uriB).length - 1, 1);

  const filePath = path.join(tmp, "snapshot.html");
  writeFileSync(filePath, html, "utf8");

  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto(pathToFileURL(filePath).href);
  assert.equal(await page.locator("#pic").evaluate((img: HTMLImageElement) => img.naturalWidth), 12);
  assert.match(
    await page.locator(".hero").evaluate((el) => getComputedStyle(el).backgroundImage),
    /data:image\/svg\+xml;base64,/,
  );

  await page.getByText("Second", { exact: true }).click();
  assert.equal(await page.locator(".hero").innerText(), "Two");
  assert.equal(await page.locator("#pic").evaluate((img: HTMLImageElement) => img.naturalWidth), 12);
  assert.match(
    await page.locator(".hero").evaluate((el) => getComputedStyle(el).backgroundImage),
    /data:image\/svg\+xml;base64,/,
  );
  assert.deepEqual(pageErrors, []);
});

test("duplicate CSS within a single state stays scoped while shared CSS is emitted once", () => {
  const local = { css: ".demo{color:red}", position: 1, global: false };
  const common = { css: "main{margin:0}", position: 2, global: false };
  const html = serializeSnapshot([
    { rules: [local, local, common], html: [], body: [], content: "One" },
    { rules: [common], html: [], body: [], content: "Two" },
  ], [{ id: "a", label: "A" }, { id: "b", label: "B" }]);
  assert.ok(html.includes('@scope (html[data-myon-state="0"]){.demo{color:red}}'));
  assert.equal(html.split(local.css).length, 2);
  assert.equal(html.split(common.css).length, 2);
});

test("Linux browser discovery checks executable files in PATH before system defaults", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "myon-path-"));
  const previous = { PATH: process.env.PATH, MYON_BROWSER_PATH: process.env.MYON_BROWSER_PATH };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.MYON_BROWSER_PATH;
  process.env.PATH = ["", path.join(dir, "absent"), dir].join(path.delimiter);
  for (const name of ["brave-browser", "microsoft-edge", "chromium", "google-chrome"]) {
    const file = path.join(dir, name);
    writeFileSync(file, "", { mode: 0o755 });
    assert.equal(findBrowser("linux"), file);
    rmSync(file);
  }
});

test("freezing reports a missing body after debug elements are removed", {
  skip: !findBrowser(), timeout: 20_000,
}, async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-missing-body-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><body data-myon-debug>debug only</body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const routeUrl = `http://127.0.0.1:${address.port}/`;
  await assert.rejects(freezeRoute(tmp, {
    kind: "route", routeUrl, localUrl: routeUrl, routePort: address.port,
  } as Artifact), /页面缺少 body/);
});
