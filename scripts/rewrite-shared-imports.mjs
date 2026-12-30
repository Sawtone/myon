#!/usr/bin/env node
/**
 * Post-build step for @myon/server:
 * Rewrites bare `@myon/shared` ESM specifiers inside `packages/server/dist/**`
 * into POSIX relative paths pointing to `packages/shared/dist/index.js` so the
 * published single-package tarball (`npx myon` / `npm i -g myon`) runs cleanly
 * without npm workspace symlinks.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverDistDir = path.join(repoRoot, "packages", "server", "dist");
const sharedDistDir = path.join(repoRoot, "packages", "shared", "dist");
const sharedEntryFile = path.join(sharedDistDir, "index.js");

if (!existsSync(serverDistDir)) {
  console.error(`[myon] Missing server build output directory: ${serverDistDir}`);
  process.exit(1);
}

if (!existsSync(sharedEntryFile)) {
  console.error(
    `[myon] Missing @myon/shared build output: ${sharedEntryFile}. Build @myon/shared first.`
  );
  process.exit(1);
}

function collectJsFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))) {
      out.push(full);
    }
  }
  return out;
}

function resolveRelativeSharedSpecifier(fromFile, subpath) {
  const target = subpath ? path.join(sharedDistDir, subpath) : sharedEntryFile;
  const rel = path.relative(path.dirname(fromFile), target).split(path.sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

const FROM_SPECIFIER_RE = /(\bfrom\s*)(["'])@myon\/shared(?:\/([^"']+))?\2/g;
const SIDE_EFFECT_IMPORT_RE = /(\bimport\s*)(["'])@myon\/shared(?:\/([^"']+))?\2/g;
const DYNAMIC_IMPORT_RE = /(\bimport\s*\(\s*)(["'])@myon\/shared(?:\/([^"']+))?\2(\s*\))/g;
const REMAINING_BARE_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])@myon\/shared(?:\/[^"']+)?\1/;

const files = collectJsFiles(serverDistDir).sort((a, b) => a.localeCompare(b, "en"));
let rewrittenCount = 0;

for (const filePath of files) {
  const original = readFileSync(filePath, "utf8");
  if (!original.includes("@myon/shared")) continue;

  const next = original
    .replace(FROM_SPECIFIER_RE, (_match, prefix, quote, subpath) => {
      return `${prefix}${quote}${resolveRelativeSharedSpecifier(filePath, subpath)}${quote}`;
    })
    .replace(SIDE_EFFECT_IMPORT_RE, (_match, prefix, quote, subpath) => {
      return `${prefix}${quote}${resolveRelativeSharedSpecifier(filePath, subpath)}${quote}`;
    })
    .replace(DYNAMIC_IMPORT_RE, (_match, prefix, quote, subpath, suffix) => {
      return `${prefix}${quote}${resolveRelativeSharedSpecifier(filePath, subpath)}${quote}${suffix}`;
    });

  if (next !== original) {
    writeFileSync(filePath, next, "utf8");
    rewrittenCount += 1;
  }

  if (REMAINING_BARE_SPECIFIER_RE.test(next)) {
    console.error(`[myon] Unrewritten @myon/shared specifier remains in: ${filePath}`);
    process.exit(1);
  }
}

console.log(`[myon] Rewrote @myon/shared imports in ${rewrittenCount} server dist file(s).`);
