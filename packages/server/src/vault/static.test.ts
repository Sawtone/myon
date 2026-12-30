import assert from "node:assert/strict";
import { type FileHandle, mkdir, mkdtemp, open, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { serveVaultFile, type ServeVaultOptions } from "./static.js";

async function setup(t: TestContext, opts?: ServeVaultOptions) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "myon-static-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  await mkdir(root);
  const app = new Hono();
  app.get("/vault/*", (c) => serveVaultFile(c, root, c.req.path.slice("/vault/".length), opts));
  const request = (name: string, init?: RequestInit) => app.request("/vault/" + name, init);
  const write = (name: string, data: string | Buffer) => writeFile(path.join(root, name), data);
  return { root, request, write };
}

test("serves decoded files and directory indexes, with safe errors for invalid paths", async (t) => {
  const { root, request, write } = await setup(t);
  await write("hello world.txt", "hello");
  await mkdir(path.join(root, "pages"));
  await write("pages/index.html", "<p>home</p>");
  await mkdir(path.join(root, "empty"));

  const file = await request("hello%20world.txt");
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("Content-Type"), "text/plain; charset=utf-8");
  assert.equal(file.headers.get("X-Myon-Vault"), "1");
  assert.equal(await file.text(), "hello");
  const index = await request("pages/");
  assert.equal(index.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(await index.text(), "<p>home</p>");
  assert.equal((await request("empty/")).status, 404);
  assert.equal((await request("missing")).status, 404);
  assert.equal((await request("bad%zz")).status, 400);
  assert.equal((await request("hello%00.txt")).status, 400);
  // Encoding the slash keeps the URL parser from removing the ".." segment.
  assert.equal((await request("..%2Fvault-other%2Fsecret")).status, 403);
});

test("realpath rejects external files, directories and index symlinks but allows internal links", async (t) => {
  const { root, request, write } = await setup(t);
  const outside = path.join(root, "..", "vault-other");
  await mkdir(outside);
  const secret = path.join(outside, "secret");
  await writeFile(secret, "private");
  await write("local.txt", "public");
  await symlink(path.join(root, "local.txt"), path.join(root, "ok.txt"), "file");
  await symlink(secret, path.join(root, "escape.txt"), "file");
  await symlink(outside, path.join(root, "escape"), "junction");
  await symlink(secret, path.join(root, "index.html"), "file");

  for (const name of ["escape.txt", "escape/", "escape/secret", ""]) {
    const res = await request(name);
    assert.equal(res.status, 403, name);
    assert.equal(await res.text(), "Forbidden");
  }
  const allowed = await request("ok.txt");
  assert.equal(allowed.status, 200);
  assert.equal(await allowed.text(), "public");
});

test("revalidates weak, strong, list and wildcard ETags and detects a same-size edit", async (t) => {
  const { root, request, write } = await setup(t);
  await write("data.json", "123");
  const first = await request("data.json");
  const etag = first.headers.get("ETag")!;
  assert.match(etag, /^W\/".+"$/);
  assert.equal(first.headers.get("Cache-Control"), "no-cache");
  assert.equal(await first.text(), "123");

  for (const value of [etag, `"old", ${etag.slice(2)}`, "*"]) {
    const res = await request("data.json", { headers: { "If-None-Match": value, Range: "bytes=0-1" } });
    assert.equal(res.status, 304);
    assert.equal(res.body, null);
    assert.equal(res.headers.get("ETag"), etag);
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("X-Myon-Vault"), "1");
  }
  await write("data.json", "456");
  await utimes(path.join(root, "data.json"), 1_600_000_000, 1_600_000_000);
  const changed = await request("data.json", { headers: { "If-None-Match": etag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("ETag"), etag);
  assert.equal(await changed.text(), "456");
});

test("HEAD returns immutable metadata and the exact byte length without a body", async (t) => {
  const { write, request } = await setup(t, { immutable: true });
  const content = "样式".repeat(300);
  await write("theme.css", content);
  const res = await request("theme.css", { method: "HEAD", headers: { "Accept-Encoding": "gzip" } });
  assert.equal(res.status, 200);
  assert.equal(res.body, null);
  assert.equal(res.headers.get("Content-Type"), "text/css; charset=utf-8");
  assert.equal(res.headers.get("Content-Length"), String(Buffer.byteLength(content)));
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.ok(res.headers.get("ETag"));
  const cached = await request("theme.css", { headers: { "If-None-Match": res.headers.get("ETag")! } });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get("Cache-Control"), res.headers.get("Cache-Control"));
});

test("serves exact closed, open, suffix and clamped byte ranges without gzip", async (t) => {
  const { request, write } = await setup(t);
  const data = Buffer.from("一二三四".repeat(100));
  await write("text.txt", data);
  for (const [spec, start, end] of [
    ["1-5", 1, 5], ["1190-", 1190, 1199], ["-4", 1196, 1199],
    ["1199-1400", 1199, 1199], ["-2000", 0, 1199],
  ] as const) {
    const res = await request("text.txt", { headers: { Range: "bytes=" + spec, "Accept-Encoding": "gzip" } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("Content-Range"), `bytes ${start}-${end}/${data.length}`);
    assert.equal(res.headers.get("Content-Length"), String(end - start + 1));
    assert.equal(res.headers.get("Content-Encoding"), null);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), data.subarray(start, end + 1));
  }
});

test("rejects unsatisfiable ranges, including empty files, with 416", async (t) => {
  const { request, write } = await setup(t);
  await write("movie.mp4", "012345");
  await write("empty.mp4", "");
  for (const spec of ["6-", "7-8", "4-2", "-0", "-"]) {
    const res = await request("movie.mp4", { headers: { Range: "bytes=" + spec } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("Content-Range"), "bytes */6");
    assert.equal(res.body, null);
  }
  const empty = await request("empty.mp4", { headers: { Range: "bytes=0-" } });
  assert.equal(empty.status, 416);
  assert.equal(empty.headers.get("Content-Range"), "bytes */0");
});

test("streams large HTML and JS through gzip and respects q=0 and the size threshold", async (t) => {
  const { request, write } = await setup(t);
  const content = "const demo = 'Myon';\n".repeat(4096);
  for (const name of ["large.html", "large.js"]) {
    await write(name, content);
    const res = await request(name, { headers: { "Accept-Encoding": "br, GZip;q=0.8" } });
    assert.equal(res.headers.get("Content-Encoding"), "gzip");
    assert.equal(res.headers.get("Vary"), "Accept-Encoding");
    assert.equal(res.headers.get("Content-Length"), null);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(gunzipSync(bytes).toString(), content);
    assert.ok(bytes.length < content.length);
    t.diagnostic(`${name}: ${content.length} -> ${bytes.length} bytes`);
  }
  await write("small.txt", "s".repeat(1024));
  for (const [name, encoding] of [["small.txt", "gzip"], ["large.js", "gzip;q=0, br"]]) {
    const res = await request(name, { headers: { "Accept-Encoding": encoding } });
    assert.equal(res.headers.get("Content-Encoding"), null);
    assert.equal(await res.text(), name === "small.txt" ? "s".repeat(1024) : content);
  }
});

test("preserves media types and serves binary data uncompressed", async (t) => {
  const { request, write } = await setup(t);
  const data = Buffer.alloc(4096, 0xff);
  const types = {
    png: "image/png", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg",
    wav: "audio/wav", ogg: "audio/ogg", avif: "image/avif", pdf: "application/pdf",
  };
  for (const [ext, mime] of Object.entries(types)) {
    const name = "asset." + ext;
    await write(name, data);
    const res = await request(name, { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(res.headers.get("Content-Type"), mime);
    assert.equal(res.headers.get("Content-Encoding"), null);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  }
});

test("HTML injection uses the last body tag, ignores Range and varies ETags by suffix", async (t) => {
  const opts = { injectHtmlSuffix: "" };
  const { request, write } = await setup(t, opts);
  const prefix = "<body>示例</body><body>预览";
  const end = "</BoDy></HTML>";
  await write("index.html", prefix + end);
  const original = await request("");
  assert.equal(await original.text(), prefix + end);

  opts.injectHtmlSuffix = "<script>/*桥*/</script>";
  const expected = prefix + opts.injectHtmlSuffix + end;
  const res = await request("", { headers: { Range: "bytes=0-2", "If-None-Match": original.headers.get("ETag")! } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Range"), null);
  assert.equal(res.headers.get("Accept-Ranges"), null);
  assert.equal(res.headers.get("Content-Length"), String(Buffer.byteLength(expected)));
  assert.notEqual(res.headers.get("ETag"), original.headers.get("ETag"));
  assert.equal(await res.text(), expected);
  const head = await request("", { method: "HEAD" });
  assert.equal(head.headers.get("Content-Length"), res.headers.get("Content-Length"));
  assert.equal(head.headers.get("ETag"), res.headers.get("ETag"));
  opts.injectHtmlSuffix = "<script>/*新*/</script>";
  const other = await request("", { method: "HEAD" });
  assert.notEqual(other.headers.get("ETag"), res.headers.get("ETag"));
  await write("code.js", "example");
  const js = await request("code.js", { headers: { Range: "bytes=0-1" } });
  assert.equal(js.status, 206);
  assert.equal(await js.text(), "ex");
});

test("injects across block boundaries before gzip and falls back to html or EOF", async (t) => {
  const suffix = "<script>bridge()</script>";
  const { request, write } = await setup(t, { injectHtmlSuffix: suffix });
  const prefix = "页".repeat(25000);
  const tail = "</body>" + " ".repeat(65532);
  await write("large.htm", prefix + tail);
  const res = await request("large.htm", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(res.headers.get("Content-Encoding"), "gzip");
  assert.equal(gunzipSync(await res.arrayBuffer()).toString(), prefix + suffix + tail);
  for (const [source, expected] of [
    ["<HTML>ok</HTML>", "<HTML>ok" + suffix + "</HTML>"], ["text", "text" + suffix], ["", suffix],
  ]) {
    await write("fallback.HTM", source);
    assert.equal(await (await request("fallback.HTM")).text(), expected);
  }
});

test("large files arrive in chunks and readers can cancel plain and compressed streams", async (t) => {
  const { request, write } = await setup(t, { injectHtmlSuffix: "<script></script>" });
  const data = Buffer.alloc(2 * 1024 * 1024, 0x61);
  for (const name of ["large.bin", "large.html"]) {
    await write(name, data);
    const res = await request(name, { headers: { "Accept-Encoding": "gzip" } });
    const reader = res.body!.getReader();
    const first = await reader.read();
    assert.ok(first.value && first.value.length > 0 && first.value.length < data.length);
    await reader.cancel();
    assert.equal((await reader.read()).done, true);
  }
});

test("aborting a request stops the file, HTML injection and gzip pipeline", async (t) => {
  const { request, write } = await setup(t, { injectHtmlSuffix: "<script></script>" });
  await write("page.html", "a".repeat(2 * 1024 * 1024) + "</body>");
  const controller = new AbortController();
  const res = await request("page.html", {
    signal: controller.signal,
    headers: { "Accept-Encoding": "gzip" },
  });
  const reader = res.body!.getReader();
  assert.equal((await reader.read()).done, false);
  controller.abort();
  await assert.rejects(reader.closed, { name: "AbortError" });
});

test("extensionless internal links use the real HTML MIME type and disable ranges for injection", async (t) => {
  const { root, request, write } = await setup(t, { injectHtmlSuffix: "<script>bridge()</script>" });
  await write("demo.HTML", "<body>ok</body>");
  await symlink(path.join(root, "demo.HTML"), path.join(root, "demo"), "file");
  for (const method of ["GET", "HEAD"]) {
    const res = await request("demo", { method, headers: { Range: "bytes=1-2" } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Content-Type")!, /^text\/html/);
    assert.equal(res.headers.get("Accept-Ranges"), null);
    if (method === "GET") assert.equal(await res.text(), "<body>ok<script>bridge()</script></body>");
  }
});

test("a concurrent truncation between stat and open cannot send a stale content length", async (t) => {
  const { root, request, write } = await setup(t);
  const target = path.join(root, "changing.txt");
  await write("changing.txt", "before truncation");
  const probe = await open(target, "r");
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const original = prototype.stat;
  t.mock.method(prototype, "stat", async function (this: FileHandle) {
    await truncate(target, 1);
    return original.call(this);
  }, { times: 1 });
  const res = await request("changing.txt");
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "Forbidden");
});
