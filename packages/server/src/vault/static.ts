import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { type FileHandle, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline, Readable, Transform } from "node:stream";
import { createGzip } from "node:zlib";
import type { Context } from "hono";

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml|wasm)\b|image\/svg\+xml\b)/;

export interface ServeVaultOptions {
  immutable?: boolean;
  injectHtmlSuffix?: string;
}

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function parseRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || !size) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

function acceptsGzip(header: string): boolean {
  return header.split(",").some((item) => {
    const match = /^gzip(?:\s*;\s*q\s*=\s*([01](?:\.\d+)?))?$/i.exec(item.trim());
    return match && (!match[1] || Number(match[1]) > 0);
  });
}

// Search backwards in bounded blocks. Latin-1 keeps string indices equal to byte
// offsets even for UTF-8 documents, and the overlap covers a split closing tag.
async function insertionPoint(file: FileHandle, size: number, signal: AbortSignal): Promise<number> {
  const block = 64 * 1024;
  const overlap = "</body>".length - 1;
  const buffer = Buffer.allocUnsafe(Math.min(size, block + overlap));
  let fallback = size;
  for (let end = size; end > 0; end -= block) {
    signal.throwIfAborted();
    const start = Math.max(0, end - block);
    const length = Math.min(size, end + overlap) - start;
    const { bytesRead } = await file.read(buffer, 0, length, start);
    const text = buffer.toString("latin1", 0, bytesRead).toLowerCase();
    const body = text.lastIndexOf("</body>");
    if (body !== -1) return start + body;
    const html = text.lastIndexOf("</html>");
    if (html !== -1 && fallback === size) fallback = start + html;
  }
  return fallback;
}

function insertAt(offset: number, suffix: string): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (offset >= 0 && offset < chunk.length) {
        this.push(chunk.subarray(0, offset));
        this.push(suffix);
        this.push(chunk.subarray(offset));
      } else {
        this.push(chunk);
      }
      offset -= chunk.length;
      done();
    },
    flush(done) {
      if (offset === 0) this.push(suffix);
      done();
    },
  });
}

export async function serveVaultFile(
  c: Context,
  vaultDir: string,
  rawSubPath: string,
  opts?: ServeVaultOptions
): Promise<Response> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubPath);
  } catch {
    return c.text("Bad Request", 400);
  }
  if (decoded.includes("\0")) return c.text("Bad Request", 400);

  const root = path.resolve(vaultDir);
  const target = path.resolve(root, decoded);
  if (!inside(root, target)) return c.text("Forbidden", 403);

  let file: FileHandle | undefined;
  try {
    const rootReal = await realpath(root);
    let targetReal = await realpath(target);
    if (!inside(rootReal, targetReal)) return c.text("Forbidden", 403);

    let info = await stat(targetReal);
    let ext = (path.extname(target) || path.extname(targetReal)).toLowerCase();
    if (info.isDirectory()) {
      targetReal = await realpath(path.join(targetReal, "index.html"));
      if (!inside(rootReal, targetReal)) return c.text("Forbidden", 403);
      info = await stat(targetReal);
      ext = ".html";
    }
    if (!info.isFile()) return c.text("Not Found", 404);

    const { size, mtimeMs } = info;
    const mime = MIME_MAP[ext] ?? "application/octet-stream";
    const suffix = ext === ".html" || ext === ".htm" ? opts?.injectHtmlSuffix ?? "" : "";
    const length = size + Buffer.byteLength(suffix);
    const hash = suffix ? "-" + createHash("sha256").update(suffix).digest("hex").slice(0, 16) : "";
    const tag = `"${size}-${Math.trunc(mtimeMs)}${hash}"`;
    const headers = new Headers({
      "Content-Type": mime,
      "Cache-Control": opts?.immutable ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Myon-Vault": "1",
      "ETag": "W/" + tag,
    });
    if (!suffix) headers.set("Accept-Ranges", "bytes");
    const compressible = length > 1024 && COMPRESSIBLE.test(mime);
    if (compressible) headers.set("Vary", "Accept-Encoding");

    const validators = c.req.header("If-None-Match");
    if (validators === "*" || validators?.split(",").some((v) => v.trim().replace(/^W\//, "") === tag)) {
      return new Response(null, { status: 304, headers });
    }

    headers.set("Content-Length", String(length));
    if (c.req.method === "HEAD") return new Response(null, { headers });

    const requested = c.req.header("Range");
    let range;
    if (requested && !suffix && /^bytes=/i.test(requested)) {
      range = parseRange(requested, size);
      if (!range) {
        headers.set("Content-Range", `bytes */${size}`);
        headers.set("Content-Length", "0");
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
    }

    // Pin the checked file for both the suffix search and the response.
    file = await open(targetReal, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const [opened, confirmed] = await Promise.all([file.stat(), realpath(targetReal)]);
    if (confirmed !== targetReal || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== size) {
      return c.text("Forbidden", 403);
    }

    const signal = c.req.raw.signal;
    const transforms: Transform[] = [];
    if (suffix) transforms.push(insertAt(await insertionPoint(file, size, signal), suffix));
    if (!requested && compressible && acceptsGzip(c.req.header("Accept-Encoding") ?? "")) {
      headers.set("Content-Encoding", "gzip");
      headers.delete("Content-Length");
      transforms.push(createGzip());
    }

    const source = createReadStream(targetReal, {
      fd: file,
      signal,
      start: range?.start ?? 0,
      end: range?.end ?? (size > 0 ? size - 1 : undefined),
    });
    file = undefined; // The read stream now owns the descriptor, including on cancellation.
    const output = transforms.at(-1) ?? source;
    // Limit the web queue by chunks; the Node stream's default water mark is in bytes.
    const body = Readable.toWeb(output, { strategy: { highWaterMark: 1 } });
    if (transforms.length) {
      // pipeline destroys all stages on error or cancellation. toWeb forwards the error.
      pipeline([source, ...transforms], () => {});
    }
    return new Response(body as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
  } catch (err) {
    switch ((err as NodeJS.ErrnoException).code) {
      case "ENOENT":
      case "ENOTDIR":
        return c.text("Not Found", 404);
      case "EACCES":
      case "EPERM":
      case "ELOOP":
        return c.text("Forbidden", 403);
      default:
        return c.text("Internal Server Error", 500);
    }
  } finally {
    if (file) await file.close();
  }
}
