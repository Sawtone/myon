import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import type { Artifact, RouteStateVariant } from "@myon/shared";
import { allocateVersion, sanitizeSegment } from "./importer.js";
import { variants } from "./protocol.js";

export function findBrowser(platform = process.platform): string | undefined {
  const custom = process.env.MYON_BROWSER_PATH?.trim();
  if (custom && existsSync(custom)) return custom;
  const linuxNames = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];
  if (platform === "linux") {
    const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir));
    for (const dir of new Set([...dirs, "/usr/bin"])) {
      for (const name of linuxNames) {
        const file = path.join(dir, name);
        try {
          accessSync(file, constants.X_OK);
          if (statSync(file).isFile()) return file;
        } catch { /* Try the next executable. */ }
      }
    }
    return;
  }
  const apps = ["Google Chrome", "Microsoft Edge", "Arc", "Brave Browser", "Chromium"];
  const candidates = [
    ...["/Applications", path.join(os.homedir(), "Applications")].flatMap((dir) =>
      apps.map((app) => path.join(dir, app + ".app", "Contents/MacOS", app))),
    ...[process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
      .filter((base): base is string => !!base)
      .flatMap((base) => ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe",
        "BraveSoftware/Brave-Browser/Application/brave.exe"].map((file) => path.join(base, file))),
  ];
  return candidates.find((file) => existsSync(file));
}

export function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(() => task());
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

const freezeQueue = createSerialQueue();

export function enqueueFreezeTask<T>(task: () => Promise<T>): Promise<T> {
  return freezeQueue(task);
}

const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const RESOURCE_TIMEOUT = 5_000;
const DATA_URI_MIN_BYTES = 512;
const DATA_URI_PATTERN = /data:[a-zA-Z0-9.+/-]+;base64,[A-Za-z0-9+/=]+/g;

type PlaywrightErrors = typeof import("playwright-core").errors;

async function navigate(page: Page, url: string, TimeoutError: PlaywrightErrors["TimeoutError"]) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch((error) => {
    if (String(error).includes("ERR_CONNECTION_REFUSED")) throw new Error("临时路由所在服务未启动，请先启动后再冻结");
    throw error;
  });
  if (response && !response.ok()) throw new Error("临时路由返回 HTTP " + response.status());
  // An open EventSource or a polling dev client can keep an otherwise ready page busy.
  try {
    await page.waitForLoadState("networkidle", { timeout: 1_500 });
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;
  }
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 3000))]);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  if (new URL(page.url()).origin !== new URL(url).origin) throw new Error("临时路由跳转到了其他服务");
}

// Only retry assets that Chromium requested for this page. Do not expose a general
// request proxy or forward arbitrary headers/redirects from the inspected page.
async function installResourceFallback(page: Page) {
  const assets = new Set<string>();
  const cache = new Map<string, Promise<string>>();
  page.on("request", (request) => {
    if (["image", "font", "stylesheet"].includes(request.resourceType())) assets.add(request.url().split("#")[0]);
  });
  const load = async (href: string) => {
    const response = await page.request.get(href, {
      timeout: RESOURCE_TIMEOUT, maxRedirects: 0, headers: { Range: "bytes=0-" + MAX_RESOURCE_BYTES },
    });
    try {
      const headers = response.headers();
      if (!response.ok() || Number(headers["content-length"]) > MAX_RESOURCE_BYTES) return "";
      const total = headers["content-range"]?.split("/").pop();
      if (total && Number(total) > MAX_RESOURCE_BYTES) return "";
      const body = await response.body();
      if (body.length > MAX_RESOURCE_BYTES) return "";
      const mime = headers["content-type"]?.split(";")[0].trim() || "application/octet-stream";
      if (!/^(?:text\/css|image\/[\w.+-]+|font\/[\w.+-]+|application\/(?:octet-stream|(?:x-)?font-[\w-]+))$/i.test(mime)) return "";
      return "data:" + mime + ";base64," + body.toString("base64");
    } finally {
      await response.dispose();
    }
  };
  await page.exposeBinding("__myonAsset", ({ frame }, href: string) => {
    if (frame !== page.mainFrame() || !assets.has(href) || !/^https?:\/\//i.test(href)) return "";
    if (!cache.has(href)) cache.set(href, load(href).catch(() => ""));
    return cache.get(href)!;
  });
}

// Runs inside Chromium. Resolve every resource against its original stylesheet or document.
async function capture(limit: number, timeout: number) {
  const resources = new Map<string, Promise<string>>();
  const fallback = (window as Window & { __myonAsset?: (href: string) => Promise<string> }).__myonAsset!;
  const load = async (href: string) => {
    try {
      const response = await fetch(href, { signal: AbortSignal.timeout(timeout) });
      if (!response.ok || Number(response.headers.get("content-length")) > limit) return "";
      const blob = await response.blob();
      if (blob.size > limit) return "";
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      return fallback(href).catch(() => "");
    }
  };
  const inline = async (raw: string, base = document.baseURI) => {
    if (!raw || raw.startsWith("#") || raw.startsWith("data:")) return raw;
    try {
      const url = new URL(raw, base);
      if (!["https:", "http:", "blob:"].includes(url.protocol)) return "";
      const fragment = url.hash;
      url.hash = "";
      const href = url.href;
      if (!resources.has(href)) resources.set(href, load(href));
      const data = await resources.get(href);
      return data ? data + fragment : "";
    } catch {
      return "";
    }
  };
  const textResource = async (href: string) => {
    const data = await inline(href);
    if (!data) return "";
    const bytes = atob(data.slice(data.indexOf(",") + 1).split("#")[0]);
    return new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
  };
  const cssUrls = async (text: string, base: string) => {
    const pattern = /url\(\s*(["']?)(.*?)\1\s*\)/gi;
    const pending = new Map<string, string>();
    for (const [token, , raw] of text.matchAll(pattern)) {
      if (!raw.startsWith("#") && !raw.startsWith("data:") && !pending.has(token)) {
        pending.set(token, raw);
      }
    }
    if (!pending.size) return text;
    const replacements = new Map(
      await Promise.all(
        [...pending.entries()].map(async ([token, raw]) => [token, 'url("' + await inline(raw, base) + '")'] as const),
      ),
    );
    return text.replace(pattern, (token) => replacements.get(token) ?? token);
  };
  const rules: { css: string; position: number; global: boolean }[] = [];
  let position = 0;
  const usedFamilies = new Set([...document.fonts]
    .filter((font) => font.status !== "unloaded").map((font) => font.family.replace(/["']/g, "")));
  const collectSheet = async (sheet: CSSStyleSheet, base: string, wrappers: string[]) => {
    if (sheet.disabled) return;
    const href = sheet.href || base;
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      if (!sheet.href) return;
      try {
        const external = new CSSStyleSheet();
        external.replaceSync(await textResource(sheet.href));
        list = external.cssRules;
      } catch {
        return;
      }
    }
    const media = sheet.media.mediaText;
    await collect(list, href, media ? [...wrappers, "@media " + media] : wrappers);
  };
  const collect = async (list: CSSRuleList, base: string, wrappers: string[]) => {
    for (const rule of list) {
      if (rule instanceof CSSImportRule) {
        if (rule.styleSheet) await collectSheet(rule.styleSheet, base, wrappers);
        continue;
      }
      const global = rule instanceof CSSFontFaceRule || rule instanceof CSSKeyframesRule;
      position++;
      if (rule instanceof CSSStyleRule) {
        // Keep shared theme rules across states. Inside @scope (html), an
        // implicit descendant selector cannot match the html element itself.
        const selectors = rule.selectorText.replace(/::[\w-]+(?:\([^)]*\))?/g, "");
        if (!/(?:^|,)\s*html\b|:(?:root|hover|focus|active|visited|target|checked|before|after)/i.test(selectors)) {
          try { if (!document.querySelector(selectors)) continue; } catch { /* keep nested selectors */ }
        }
      } else if (!global && rule instanceof CSSGroupingRule) {
        await collect(rule.cssRules, base, [...wrappers, rule.cssText.split("{")[0].trim()]);
        continue;
      } else if (rule instanceof CSSFontFaceRule &&
          !usedFamilies.has(rule.style.getPropertyValue("font-family").replace(/["']/g, ""))) continue;
      const css = await cssUrls(rule.cssText, base);
      rules.push({ position, global, css: global ? css :
        wrappers.reduceRight((text, wrapper) => wrapper + "{" + text + "}", css) });
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    await collectSheet(sheet, document.baseURI, []);
  }

  const root = document.documentElement.cloneNode(true) as HTMLElement;
  const symbols = new Map<string, string>();
  const originals = document.documentElement.querySelectorAll("*");
  const copies = root.querySelectorAll("*");
  for (let i = 0; i < originals.length; i++) {
    const source = originals[i];
    const copy = copies[i];
    if (source instanceof HTMLInputElement) {
      if (!["file", "password"].includes(source.type)) copy.setAttribute("value", source.value);
      else copy.removeAttribute("value");
      copy.toggleAttribute("checked", source.checked);
    } else if (source instanceof HTMLTextAreaElement) copy.textContent = source.value;
    else if (source instanceof HTMLOptionElement) copy.toggleAttribute("selected", source.selected);
    else if (source instanceof HTMLCanvasElement) {
      const image = document.createElement("img");
      for (const { name, value } of copy.attributes) image.setAttribute(name, value);
      try { image.src = source.toDataURL(); }
      catch { continue; } // A tainted canvas cannot be exported. Keep its layout.
      copy.replaceWith(image);
    } else if (source instanceof HTMLImageElement) {
      copy.removeAttribute("srcset");
      copy.removeAttribute("loading");
      const data = await inline(source.currentSrc || source.src);
      if (data) copy.setAttribute("src", data);
      else copy.removeAttribute("src");
    } else if (source instanceof SVGImageElement || source instanceof SVGUseElement) {
      const ref = source.href.baseVal;
      if (!ref || ref.startsWith("#")) continue;
      copy.removeAttribute("xlink:href");
      if (source instanceof SVGImageElement) {
        copy.setAttribute("href", await inline(ref));
        continue;
      }
      // Chromium blocks data: URLs on <use>. Import its symbol into the SVG instead.
      copy.removeAttribute("href");
      if (!symbols.has(ref)) {
        try {
          const url = new URL(ref, document.baseURI);
          const svg = new DOMParser().parseFromString(await textResource(url.href), "image/svg+xml");
          const symbol = url.hash ? svg.getElementById(decodeURIComponent(url.hash.slice(1))) : svg.documentElement;
          if (!symbol || svg.querySelector("parsererror")) continue;
          symbol.id = "myon-icon-" + symbols.size;
          const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
          defs.append(symbol);
          copy.closest("svg")?.prepend(defs);
          symbols.set(ref, "#" + symbol.id);
        } catch { continue; }
      }
      copy.setAttribute("href", symbols.get(ref)!);
    }
  }
  root.querySelectorAll("script,style,link,base,noscript,iframe,object,embed,source,meta,template,[data-myon-debug]").forEach((el) => el.remove());
  for (const el of [root, ...root.querySelectorAll("*")]) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || /^javascript:/i.test(value.trim())) el.removeAttribute(name);
      else if (value.includes("url(")) el.setAttribute(name, await cssUrls(value, document.baseURI));
      else if (name === "poster") el.setAttribute(name, await inline(value));
    }
  }
  const body = root.querySelector("body");
  if (!body) throw new Error("页面缺少 body，无法冻结快照");
  const attrs = (el: Element): [string, string][] => [...el.attributes].map(({ name, value }) => [name, value]);
  return { rules, html: attrs(root), body: attrs(body), content: body.innerHTML };
}

export interface SnapshotFrame {
  rules: { css: string; position: number; global: boolean }[];
  html: [string, string][];
  body: [string, string][];
  content: string;
}

type Frame = SnapshotFrame;

function pickAssetPrefix(texts: string[]): string {
  let prefix = "__MYON_ASSET_";
  let suffix = 0;
  while (texts.some((text) => text.includes(prefix))) {
    suffix++;
    prefix = `__MYON_ASSET_${suffix}_`;
  }
  return prefix;
}

export function serializeSnapshot(frames: SnapshotFrame[], states: RouteStateVariant[]): string {
  // Match by source position as well as text. A selector first used in a later
  // state must retain its place in the original cascade.
  const rules = new Map<string, { css: string; position: number; global: boolean; indexes: Set<number> }>();
  frames.forEach((frame, i) => {
    for (const { css, position, global } of frame.rules) {
      const key = global ? css : position + ":" + css;
      if (!rules.has(key)) rules.set(key, { css, position, global, indexes: new Set<number>() });
      rules.get(key)!.indexes.add(i);
    }
  });
  let styles = [...rules.values()].sort((a, b) => a.position - b.position)
    .map(({ css, indexes, global }) => {
      if (global || indexes.size === frames.length) return css;
      const scope = [...indexes].map((i) => 'html[data-myon-state="' + i + '"]').join(",");
      return "@scope (" + scope + "){" + css + "}";
    }).join("\n").replace(/<\/style/gi, "<\\/style");

  const counts = new Map<string, number>();
  const countIn = (text: string) => {
    if (!text.includes("data:")) return;
    for (const match of text.matchAll(DATA_URI_PATTERN)) {
      const uri = match[0];
      if (uri.length >= DATA_URI_MIN_BYTES) {
        counts.set(uri, (counts.get(uri) ?? 0) + 1);
      }
    }
  };
  countIn(styles);
  for (const frame of frames) {
    countIn(frame.content);
    for (const [, value] of frame.html) countIn(value);
    for (const [, value] of frame.body) countIn(value);
  }

  const repeated: string[] = [];
  for (const [uri, count] of counts) {
    if (count >= 2) repeated.push(uri);
  }

  const assets: string[] = [];
  let assetPrefix = "";
  let contents = frames.map((frame) => frame.content);
  let info = frames.map(({ html, body }, i) => ({ html, body, label: states[i]?.label }));

  if (repeated.length > 0) {
    const allTexts = [
      styles,
      ...contents,
      ...frames.flatMap((frame) => [
        ...frame.html.map(([, value]) => value),
        ...frame.body.map(([, value]) => value),
      ]),
    ];
    assetPrefix = pickAssetPrefix(allTexts);
    const assetTokens = new Map<string, string>();
    for (const uri of repeated) {
      const index = assets.length;
      assets.push(uri);
      assetTokens.set(uri, assetPrefix + index + "__");
    }
    const replaceIn = (text: string) => {
      if (!text.includes("data:")) return text;
      return text.replace(DATA_URI_PATTERN, (uri) => assetTokens.get(uri) ?? uri);
    };
    styles = replaceIn(styles);
    contents = contents.map(replaceIn);
    info = frames.map(({ html, body }, i) => ({
      html: html.map(([name, value]): [string, string] => [name, replaceIn(value)]),
      body: body.map(([name, value]): [string, string] => [name, replaceIn(value)]),
      label: states[i]?.label,
    }));
  }

  const data = JSON.stringify(info).replaceAll("<", "\\u003c");
  const hasAssets = assets.length > 0;
  const assetBootstrap = hasAssets
    ? "const assets=" + JSON.stringify(assets).replaceAll("<", "\\u003c") +
      ",prefix=" + JSON.stringify(assetPrefix) +
      ",assetRe=new RegExp(prefix+\"(\\\\d+)__\",\"g\");" + String.raw`
const resolveAsset=v=>v.includes(prefix)?v.replace(assetRe,(_,idx)=>assets[idx]):v;
const styleEl=document.querySelector("style");
if(styleEl&&styleEl.textContent&&styleEl.textContent.includes(prefix))styleEl.textContent=resolveAsset(styleEl.textContent);
const hydrated=new Set();
function hydrateTemplate(i){
  if(hydrated.has(i))return;
  hydrated.add(i);
  const frag=templates[i].content;
  for(const el of frag.querySelectorAll("*")){
    for(const a of el.attributes){
      if(a.value.includes(prefix))a.value=resolveAsset(a.value);
    }
  }
  if(frag.textContent&&frag.textContent.includes(prefix)){
    const w=document.createTreeWalker(frag,4);
    for(let n;(n=w.nextNode());){
      if(n.nodeValue&&n.nodeValue.includes(prefix))n.nodeValue=resolveAsset(n.nodeValue);
    }
  }
}
`
    : "";
  const attrSetter = hasAssets
    ? "for(const [name,value] of pairs) el.setAttribute(name,resolveAsset(value));"
    : "for(const [name,value] of pairs) el.setAttribute(name,value);";
  const hydrateCall = hasAssets ? "hydrateTemplate(i);\n  " : "";

  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; form-action \'none\'">' +
    "<style>" + styles + "</style></head><body>" +
    contents.map((content) => "<template>" + content + "</template>").join("") +
    "<script>(()=>{const frames=" + data + ";" + String.raw`
const templates=[...document.querySelectorAll("template")], root=document.documentElement, body=document.body;
` + assetBootstrap + String.raw`const bar=document.createElement("myon-states"), shadow=bar.attachShadow({mode:"open"});
const buttons=frames.map((f,i)=>{
  const b=document.createElement("button");
  b.textContent=f.label;
  b.style="border:0;border-radius:99px;padding:6px 10px;font:12px system-ui;cursor:pointer";
  b.onclick=()=>show(i);
  shadow.append(b);
  return b;
});
bar.style="all:initial;position:fixed;top:12px;right:12px;max-width:90vw;overflow:auto;display:flex;padding:4px;background:#20232be6;border-radius:99px;z-index:2147483647";
function attrs(el,pairs){
  for(const a of [...el.attributes]) el.removeAttribute(a.name);
  ` + attrSetter + `
}
function show(i){
  attrs(root,frames[i].html);
  attrs(body,frames[i].body);
  root.dataset.myonState=i;
  ` + hydrateCall + `body.replaceChildren(templates[i].content.cloneNode(true));
  if(frames.length>1) {
    buttons.forEach((b,j)=>{
      b.style.background=i===j?"white":"transparent";
      b.style.color=i===j?"#20232b":"white";
      b.setAttribute("aria-pressed",i===j);
    });
    body.append(bar);
  }
}
show(0);
})();</script></body></html>`;
}

async function render(page: Page, route: Artifact, TimeoutError: PlaywrightErrors["TimeoutError"]) {
  await installResourceFallback(page);
  if (!route.states?.length) await navigate(page, route.localUrl, TimeoutError);
  const states = route.states?.length ? route.states : variants.parse(
    await page.evaluate(() => (window as Window & { __MYON_STATES__?: unknown }).__MYON_STATES__ ?? [])
  );
  const base = states.length ? route.routeUrl || route.localUrl : route.localUrl;
  // tsx injects a name helper for local functions in development. Keep it in the evaluation scope.
  const script = "((__name) => (" + capture.toString() + ")(" + MAX_RESOURCE_BYTES + "," + RESOURCE_TIMEOUT + "))(fn => fn)";
  const frames: Frame[] = [];
  for (const state of states.length ? states : [{} as Partial<RouteStateVariant>]) {
    const url = new URL(base);
    if (state.query !== undefined) url.search = state.query;
    if (state.hash !== undefined) url.hash = state.hash;
    if (url.href !== page.url()) {
      // A hash-only change must also re-run the route's initialization code.
      await page.goto("about:blank");
      await navigate(page, url.href, TimeoutError);
    }
    frames.push(await page.evaluate<Frame>(script));
  }
  return { html: serializeSnapshot(frames, states), states };
}

export async function freezeRoute(vault: string, route: Artifact, executablePath = findBrowser()): Promise<Artifact> {
  if (!executablePath || !existsSync(executablePath)) {
    throw new Error("未找到本机浏览器，请安装 Chrome、Edge、Arc 或 Brave 后重试。");
  }
  const origin = new URL("http://127.0.0.1:" + route.routePort).origin;
  if (route.kind !== "route" || new URL(route.localUrl).origin !== origin ||
      (route.routeUrl && new URL(route.routeUrl).origin !== origin)) {
    throw new Error("仅支持冻结本机临时路由");
  }
  return freezeQueue(async () => {
    const { chromium, errors } = await import("playwright-core");
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let timeout: NodeJS.Timeout | undefined;
    try {
      browser = await chromium.launch({ executablePath, headless: true, timeout: 30_000 });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { html, states } = await Promise.race([
        render(page, route, errors.TimeoutError),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("冻结超时，请检查路由与页面资源")), 90_000);
        }),
      ]);
      const track = route.track || route.folder;
      const project = sanitizeSegment(route.projectId);
      const folder = sanitizeSegment(track);
      const version = route.version?.trim() || "v1";
      const dirSegment = allocateVersion(vault, project, folder, sanitizeSegment(version, "v1"));
      const vaultRelDir = [project, folder, dirSegment].join("/");
      const fileName = "snapshot.html";
      const vaultPath = path.join(vault, vaultRelDir, fileName);
      writeFileSync(vaultPath, html, { flag: "wx" });
      return {
        id: "snapshot-" + randomUUID(), kind: "snapshot", mode: "frozen", track,
        projectId: route.projectId, seriesKey: route.seriesKey, folder: route.folder,
        title: route.title, fileName, entryRelPath: fileName, version,
        stage: route.stage || "iterating",
        bundleType: "single", fileCount: 1, sizeBytes: Buffer.byteLength(html), upwardRefs: [],
        defaultHash: "", description: route.description, tags: route.tags,
        starred: route.starred ?? false,
        states, frozenFromRoute: route.routeUrl, routeSourceFiles: route.routeSourceFiles,
        sourcePath: route.sourcePath, sourceDir: route.sourceDir, vaultRelDir, vaultPath,
        localUrl: "/vault/" + vaultRelDir.split("/").map(encodeURIComponent).join("/") + "/" + fileName,
        updatedAt: route.updatedAt || new Date().toISOString(),
      };
    } finally {
      clearTimeout(timeout);
      if (browser) await browser.close().catch(() => undefined);
    }
  });
}
