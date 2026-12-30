import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import {
  buildPreviewKeyBridgeScript,
  createCsrfGuard,
  createHostGuard,
  isSafeHttpUrl,
} from "./security.js";

function createHostTestApp(allowedPorts?: number[]): Hono {
  const app = new Hono();
  app.use("*", createHostGuard(allowedPorts));
  app.get("/api/ping", (c) => c.json({ ok: true }));
  return app;
}

function createCsrfTestApp(allowedOrigins: string[]): Hono {
  const app = new Hono();
  app.use("/api/*", createCsrfGuard(allowedOrigins));
  app.get("/api/items", (c) => c.json({ ok: true }));
  app.on("HEAD", "/api/items", (c) => c.body(null, 200));
  app.options("/api/items", (c) => c.body(null, 204));
  app.post("/api/items", (c) => c.json({ created: true }, 201));
  app.patch("/api/items/1", (c) => c.json({ updated: true }));
  app.put("/api/items/1", (c) => c.json({ replaced: true }));
  app.delete("/api/items/1", (c) => c.json({ deleted: true }));
  return app;
}

function extractScriptBody(scriptTag: string): string {
  const match = scriptTag.match(/^<script\b[^>]*>([\s\S]*)<\/script>$/);
  assert.ok(match, "Expected output to be wrapped in a single <script>...</script> tag");
  return match[1];
}

test("createHostGuard allows valid loopback hosts and ports", async () => {
  const app = createHostTestApp([4820, 5180]);

  const validHosts = [
    "127.0.0.1:4820",
    "localhost:4820",
    "LOCALHOST:4820",
    "[::1]:4820",
    "127.0.0.1:5180",
    "localhost:5180",
  ];

  for (const host of validHosts) {
    const res = await app.request("/api/ping", { headers: { Host: host } });
    assert.equal(res.status, 200, `Expected Host "${host}" to be allowed`);
  }
});

test("createHostGuard checks implicit HTTP port 80 including URL fallback", async () => {
  for (const host of [undefined, "127.0.0.1", "localhost", "[::1]", "localhost:80"]) {
    const init = { headers: host ? { Host: host } : undefined };
    assert.equal((await createHostTestApp([4820]).request("/api/ping", init)).status, 403);
    assert.equal((await createHostTestApp([80]).request("/api/ping", init)).status, 200);
  }
});

test("createHostGuard allows any valid port when allowedPorts is omitted", async () => {
  const app = createHostTestApp();
  const res = await app.request("/api/ping", { headers: { Host: "127.0.0.1:9999" } });
  assert.equal(res.status, 200);
});

test("createHostGuard blocks DNS rebinding, external hosts, malformed hosts, and disallowed ports", async () => {
  const app = createHostTestApp([4820, 5180]);

  const forbiddenHosts = [
    "evil.com:4820",
    "myon.attacker.io",
    "127.0.0.1.evil.com",
    "127.0.0.1.evil.com:4820",
    "localhost.evil.com:4820",
    "0.0.0.0:4820",
    "192.168.1.10:4820",
    "10.0.0.1:4820",
    "127.0.0.2:4820",
    "127.0.0.1:4821",
    "localhost:9999",
    "[::1]:8080",
    "::1:4820",
    "[::1]extra",
    "localhost:",
    "localhost:0",
    "localhost:65536",
    "localhost:abc",
    "localhost:04820",
    "evil.com@127.0.0.1:4820",
    "127.0.0.1:4820/path",
    "127.0.0.1:4820, evil.com",
    "",
  ];

  for (const host of forbiddenHosts) {
    const res = await app.request("/api/ping", { headers: { Host: host } });
    assert.equal(res.status, 403, `Expected Host "${host}" to be rejected with 403`);
    assert.deepEqual(await res.json(), { error: "Forbidden host" });
  }

  // Missing Host header with a non-loopback request URL must also be blocked
  const externalUrlRes = await app.request("http://evil.com:4820/api/ping");
  assert.equal(externalUrlRes.status, 403);
  assert.deepEqual(await externalUrlRes.json(), { error: "Forbidden host" });

  // Missing Host header with disallowed port in request URL must be blocked
  const wrongPortUrlRes = await app.request("http://127.0.0.1:4821/api/ping");
  assert.equal(wrongPortUrlRes.status, 403);
});

test("createCsrfGuard allows safe HTTP methods unconditionally", async () => {
  const app = createCsrfTestApp(["http://127.0.0.1:4820"]);

  const getRes = await app.request("/api/items", {
    method: "GET",
    headers: { Origin: "https://evil.com", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(getRes.status, 200);

  const headRes = await app.request("/api/items", {
    method: "HEAD",
    headers: { Origin: "https://evil.com", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(headRes.status, 200);

  const optionsRes = await app.request("/api/items", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.com", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(optionsRes.status, 204);
});

test("createCsrfGuard allows same-origin writes, allowed dev origins, valid referers, and local CLI scripts", async () => {
  const app = createCsrfTestApp([
    "http://127.0.0.1:4820",
    "http://localhost:4820",
    "http://127.0.0.1:5180/",
  ]);

  // Same-origin POST
  assert.equal(
    (await app.request("/api/items", {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:4820", "Sec-Fetch-Site": "same-origin" },
    })).status,
    201
  );

  // Case-insensitive Origin normalization
  assert.equal(
    (await app.request("/api/items", {
      method: "POST",
      headers: { Origin: "HTTP://LOCALHOST:4820" },
    })).status,
    201
  );

  // Allowed dev origin (Vite) with Sec-Fetch-Site: same-site
  assert.equal(
    (await app.request("/api/items/1", {
      method: "PATCH",
      headers: { Origin: "http://127.0.0.1:5180", "Sec-Fetch-Site": "same-site" },
    })).status,
    200
  );

  // Missing Origin with valid Referer
  assert.equal(
    (await app.request("/api/items/1", {
      method: "PUT",
      headers: { Referer: "http://127.0.0.1:4820/projects/demo?tab=1" },
    })).status,
    200
  );

  // Local CLI / curl script without Origin, Referer, or Sec-Fetch-Site
  assert.equal(
    (await app.request("/api/items", { method: "POST" })).status,
    201
  );
  assert.equal(
    (await app.request("/api/items/1", { method: "DELETE" })).status,
    200
  );

  // Browser same-origin without Origin/Referer
  assert.equal(
    (await app.request("/api/items", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "same-origin" },
    })).status,
    201
  );
});

test("createCsrfGuard blocks cross-site, sandbox null, preview-origin, and malicious referer writes", async () => {
  const app = createCsrfTestApp([
    "http://127.0.0.1:4820",
    "http://localhost:4820",
  ]);

  const blockedCases: Array<{ label: string; method: string; path: string; headers: Record<string, string> }> = [
    {
      label: "cross-site Origin",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "https://evil.com" },
    },
    {
      label: "sandbox iframe / file:// Origin: null",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "null" },
    },
    {
      label: "Sec-Fetch-Site: cross-site without Origin",
      method: "POST",
      path: "/api/items",
      headers: { "Sec-Fetch-Site": "cross-site" },
    },
    {
      label: "Sec-Fetch-Site: cross-site even with matching Origin",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "http://127.0.0.1:4820", "Sec-Fetch-Site": "cross-site" },
    },
    {
      label: "isolated preview port Origin (4821)",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "http://127.0.0.1:4821", "Sec-Fetch-Site": "same-site" },
    },
    {
      label: "isolated preview port PATCH",
      method: "PATCH",
      path: "/api/items/1",
      headers: { Origin: "http://127.0.0.1:4821" },
    },
    {
      label: "isolated preview port DELETE",
      method: "DELETE",
      path: "/api/items/1",
      headers: { Origin: "http://localhost:4821" },
    },
    {
      label: "malicious Referer without Origin",
      method: "POST",
      path: "/api/items",
      headers: { Referer: "https://evil.com/attack.html" },
    },
    {
      label: "preview port Referer without Origin",
      method: "POST",
      path: "/api/items",
      headers: { Referer: "http://127.0.0.1:4821/live/r1/index.html" },
    },
    {
      label: "Origin with path suffix injection",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "http://127.0.0.1:4820/extra" },
    },
    {
      label: "empty Origin header",
      method: "POST",
      path: "/api/items",
      headers: { Origin: "" },
    },
    {
      label: "same-site without Origin or Referer",
      method: "POST",
      path: "/api/items",
      headers: { "Sec-Fetch-Site": "same-site" },
    },
  ];

  for (const tc of blockedCases) {
    const res = await app.request(tc.path, { method: tc.method, headers: tc.headers });
    assert.equal(res.status, 403, `Expected "${tc.label}" to be blocked with 403`);
    assert.deepEqual(await res.json(), { error: "Cross-origin request blocked" });
  }
});

test("isSafeHttpUrl accepts only well-formed http and https URLs", () => {
  const safeUrls = [
    "http://127.0.0.1:4820",
    "http://localhost:5173/demo?foo=bar#section",
    "https://example.com",
    "https://github.com/myon/myon/issues/1",
    "HTTP://LOCALHOST:3000/test",
    "http://[::1]:4820/live",
  ];
  for (const url of safeUrls) {
    assert.equal(isSafeHttpUrl(url), true, `Expected "${url}" to be accepted`);
  }

  const unsafeUrls = [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "smb://192.168.1.5/share",
    "ssh://user@127.0.0.1",
    "ftp://example.com/file.txt",
    "mailto:test@example.com",
    "http:example.com",
    "https:example.com",
    "http://example.com/path\nHeader: injected",
    "http://example.com/path\r\nfoo",
    "http://example.com/path\tfoo",
    "http://example.com/\x00foo",
    " https://example.com",
    "https://example.com ",
    "",
    "   ",
    "not-a-url",
    "//example.com/protocol-relative",
  ];
  for (const url of unsafeUrls) {
    assert.equal(isSafeHttpUrl(url), false, `Expected "${JSON.stringify(url)}" to be rejected`);
  }
});

test("buildPreviewKeyBridgeScript validates mainOrigin, avoids wildcard target, and emits valid JS", () => {
  const script = buildPreviewKeyBridgeScript("http://127.0.0.1:4820");
  assert.match(script, /^<script\b[^>]*>[\s\S]*<\/script>$/);
  assert.ok(script.includes('"http://127.0.0.1:4820"'));
  assert.equal(script.includes('"*"'), false);
  assert.equal(script.includes("'*'"), false);

  const body = extractScriptBody(script);
  assert.doesNotThrow(() => new Function(body));

  const localhostScript = buildPreviewKeyBridgeScript("http://localhost:4820");
  assert.ok(localhostScript.includes('"http://localhost:4820"'));
  assert.doesNotThrow(() => new Function(extractScriptBody(localhostScript)));

  const ipv6Script = buildPreviewKeyBridgeScript("http://[::1]:4820");
  assert.ok(ipv6Script.includes('"http://[::1]:4820"'));
  assert.doesNotThrow(() => new Function(extractScriptBody(ipv6Script)));

  const invalidOrigins = [
    "",
    "*",
    "https://127.0.0.1:4820",
    "https://evil.com",
    "http://evil.com:4820",
    "http://127.0.0.1.evil.com:4820",
    "http://127.0.0.1:4820/path",
    "http://127.0.0.1:4820?x=1",
    "http://127.0.0.1:4820#hash",
    "http://127.0.0.1:4820</script><script>alert(1)</script>",
    "javascript:alert(1)",
    "http://0.0.0.0:4820",
    "http://127.0.0.1:99999",
    " http://127.0.0.1:4820",
  ];
  for (const bad of invalidOrigins) {
    assert.throws(
      () => buildPreviewKeyBridgeScript(bad),
      /mainOrigin/i,
      `Expected invalid mainOrigin "${bad}" to throw`
    );
  }
});

test("buildPreviewKeyBridgeScript forwards only stage navigation keys and ignores editable inputs", () => {
  const script = buildPreviewKeyBridgeScript("http://127.0.0.1:4820");
  const body = extractScriptBody(script);

  type KeyHandler = (event: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    target?: { nodeType?: number; tagName?: string; isContentEditable?: boolean; parentElement?: { tagName?: string; isContentEditable?: boolean } } | null;
    preventDefault: () => void;
  }) => void;

  // 1. Top-level window (window.parent === window): must not attach listener
  let topListenerCount = 0;
  const topWin: Record<string, unknown> = {
    addEventListener: () => {
      topListenerCount += 1;
    },
  };
  topWin.parent = topWin;
  new Function("window", body)(topWin);
  assert.equal(topListenerCount, 0);

  // 2. Embedded iframe (window.parent !== window): test key forwarding rules
  const posted: Array<{ payload: unknown; targetOrigin: string }> = [];
  let keydownHandler: KeyHandler | null = null;
  const fakeWin = {
    parent: {
      postMessage(payload: unknown, targetOrigin: string) {
        posted.push({ payload, targetOrigin });
      },
    },
    addEventListener(type: string, fn: KeyHandler) {
      if (type === "keydown") keydownHandler = fn;
    },
  };

  new Function("window", body)(fakeWin);
  assert.ok(keydownHandler, "Expected keydown listener to be registered in iframe mode");
  const dispatch = keydownHandler as KeyHandler;

  const fire = (opts: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    target?: { nodeType?: number; tagName?: string; isContentEditable?: boolean; parentElement?: { tagName?: string; isContentEditable?: boolean } } | null;
  }) => {
    let prevented = false;
    dispatch({
      ...opts,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };

  // Escape on normal element -> forwarded without preventDefault
  assert.equal(fire({ key: "Escape", target: { nodeType: 1, tagName: "DIV" } }), false);
  // Cmd+[ -> forwarded with preventDefault
  assert.equal(fire({ key: "[", metaKey: true, target: { nodeType: 1, tagName: "BODY" } }), true);
  // Ctrl+] -> forwarded with preventDefault
  assert.equal(fire({ key: "]", ctrlKey: true, target: { nodeType: 1, tagName: "BODY" } }), true);
  // Bare [ without meta/ctrl -> ignored
  assert.equal(fire({ key: "[", target: { nodeType: 1, tagName: "BODY" } }), false);
  // Unrelated key with meta -> ignored
  assert.equal(fire({ key: "k", metaKey: true, target: { nodeType: 1, tagName: "BODY" } }), false);
  // Editable targets -> ignored
  assert.equal(fire({ key: "Escape", target: { nodeType: 1, tagName: "INPUT" } }), false);
  assert.equal(fire({ key: "[", metaKey: true, target: { nodeType: 1, tagName: "TEXTAREA" } }), false);
  assert.equal(fire({ key: "]", ctrlKey: true, target: { nodeType: 1, tagName: "SELECT" } }), false);
  assert.equal(fire({ key: "Escape", target: { nodeType: 1, tagName: "DIV", isContentEditable: true } }), false);
  assert.equal(
    fire({
      key: "Escape",
      target: { nodeType: 3, parentElement: { tagName: "DIV", isContentEditable: true } },
    }),
    false
  );

  assert.deepEqual(posted, [
    {
      payload: { type: "myon:stage-key", key: "Escape", metaOrCtrl: false },
      targetOrigin: "http://127.0.0.1:4820",
    },
    {
      payload: { type: "myon:stage-key", key: "[", metaOrCtrl: true },
      targetOrigin: "http://127.0.0.1:4820",
    },
    {
      payload: { type: "myon:stage-key", key: "]", metaOrCtrl: true },
      targetOrigin: "http://127.0.0.1:4820",
    },
  ]);
});

test("preview bridge selects only an exact trusted referrer and rejects invalid target lists", () => {
  const origins = ["http://127.0.0.1:4820", "http://localhost:4820", "http://[::1]:4820", "http://dev.local:5180"];
  const body = extractScriptBody(buildPreviewKeyBridgeScript(origins));
  assert.ok(!body.includes("*"));
  const run = new Function("window", "document", body);
  const target = (referrer: string) => {
    let sent: string | undefined;
    run({
      parent: { postMessage: (_payload: unknown, origin: string) => { sent = origin; } },
      addEventListener: (_name: string, fn: (event: { key: string }) => void) => fn({ key: "Escape" }),
    }, { referrer });
    return sent;
  };
  for (const origin of origins) assert.equal(target(origin + "/demo?test"), origin);
  for (const unknown of ["", "invalid", "http://localhost:4821", "http://dev.local.evil:5180"]) {
    assert.equal(target(unknown), origins[0]);
  }
  assert.throws(() => buildPreviewKeyBridgeScript([]), /mainOrigin/);
  for (const invalid of ["*", "http://*", "https://localhost", "http://user@localhost", "http://a/path", "http://a:99999"]) {
    assert.throws(() => buildPreviewKeyBridgeScript([...origins, invalid]), /mainOrigin/);
  }
});
