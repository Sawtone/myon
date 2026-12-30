import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  bumpVersionString,
  detectVersionFromPath,
  extractHtmlTitle,
  findUpwardReferences,
  importExternalPath,
  importUploadedBuffers,
  importUploadedFiles,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_TOTAL_BYTES,
  UploadLimitError,
  removeVaultSnapshotDir,
  inspectExternalPath,
} from "./importer.js";

test("extractHtmlTitle & detectVersionFromPath", () => {
  assert.equal(extractHtmlTitle("<title>demo-app 1.4.5</title>", "1.4.5.html"), "demo-app 1.4.5");
  assert.equal(extractHtmlTitle("<body>no title</body>", "demo.html"), "demo");
  assert.equal(detectVersionFromPath("/tmp/demo-app/output/1.4.5.html"), "v1.4.5");
  assert.equal(detectVersionFromPath("/tmp/docs-kit/versions/1.0.2.2/index.html"), "v1.0.2.2");
  assert.equal(bumpVersionString("v1.4.5"), "v1.4.6");
});

test("detectVersionFromPath preserves branch iterations and standalone suffixes", () => {
  assert.equal(detectVersionFromPath("foo-lab.html"), "lab");
  assert.equal(detectVersionFromPath("foo-1.html"), "v1");
  assert.equal(detectVersionFromPath("foo-2.0-v1.html"), "v2.0-v1");
  assert.equal(detectVersionFromPath("foo2.0.html"), "v2.0");
  assert.equal(detectVersionFromPath("foo-final.html"), "final");
  assert.equal(detectVersionFromPath("/tmp/foo-2.0-v12/index.html"), "v2.0-v12");
  assert.equal(detectVersionFromPath("/tmp/v5/label-3d.html"), "v5");
});

test("findUpwardReferences detects ../ paths cleanly", () => {
  const html = `
    <link rel="stylesheet" href="styles.css">
    <script src="../../version-switcher.js"></script>
    <script src="../shared/helper.js?v=2"></script>
  `;
  assert.deepEqual(findUpwardReferences(html), ["../../version-switcher.js", "../shared/helper.js"]);
});

test("importExternalPath copies directory bundle and auto-collects upward dependencies", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "myon-test-"));
  try {
    const srcRoot = path.join(tmp, "external-repo");
    const verDir = path.join(srcRoot, "versions", "1.0.2.2");
    const vaultDir = path.join(tmp, "vault");
    mkdirSync(verDir, { recursive: true });
    writeFileSync(path.join(srcRoot, "version-switcher.js"), "window.__SWITCHER__ = true;");
    writeFileSync(
      path.join(verDir, "index.html"),
      `<!doctype html><title>Docs Kit 1.0.2.2</title><link rel="stylesheet" href="app.css"><script src="../../version-switcher.js"></script>`
    );
    writeFileSync(path.join(verDir, "app.css"), "body { color: #111; }");

    const inspected = inspectExternalPath(verDir, []);
    assert.equal(inspected.isDirectory, true);
    assert.equal(inspected.detectedTitle, "Docs Kit 1.0.2.2");
    assert.equal(inspected.detectedVersion, "v1.0.2.2");
    assert.deepEqual(inspected.upwardRefs, ["../../version-switcher.js"]);

    const art = importExternalPath(
      vaultDir,
      {
        sourcePath: verDir,
        projectId: "docs-kit",
        folder: "versions",
        title: "Docs Kit PR 复盘",
        version: "v1.0.2.2",
        stage: "iterating",
      },
      []
    );

    assert.equal(art.bundleType, "bundle");
    assert.equal(existsSync(art.vaultPath), true);
    const copiedHtml = readFileSync(art.vaultPath, "utf-8");
    assert.ok(copiedHtml.includes("_myon_deps/version-switcher.js"));
    assert.equal(existsSync(path.join(path.dirname(art.vaultPath), "_myon_deps/version-switcher.js")), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("static imports and uploads never overwrite or remove a route snapshot", (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "myon-versions-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const vault = path.join(home, "vault");
  const existing = path.join(vault, "demo", "dock", "v1", "snapshot.html");
  mkdirSync(path.dirname(existing), { recursive: true });
  writeFileSync(existing, "snapshot");
  const sourcePath = path.join(home, "snapshot.html");
  writeFileSync(sourcePath, "<title>Static</title>");
  const options = { projectId: "demo", folder: "dock", version: "v1", title: "Dock", stage: "final" as const };
  const imported = importExternalPath(vault, { sourcePath, ...options }, []);
  assert.equal(imported.version, "v2");
  const uploaded = importUploadedFiles(vault, {
    ...options, files: [{ relPath: "snapshot.html", contentBase64: Buffer.from("upload").toString("base64") }],
  });
  assert.equal(uploaded.version, "v3");
  removeVaultSnapshotDir(vault, imported.vaultRelDir);
  assert.equal(readFileSync(existing, "utf8"), "snapshot");
  assert.equal(readFileSync(uploaded.vaultPath, "utf8"), "upload");
});

const uploadOptions = { projectId: "demo", folder: "dock", version: "v1", title: "", stage: "final" as const };
const page = { relPath: "index.html", data: Buffer.from("<title>Demo</title>") };

function uploadVault(t: TestContext) {
  const vault = mkdtempSync(path.join(os.tmpdir(), "myon-upload-"));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  return vault;
}

test("buffer uploads preserve a single HTM and strip one shared bundle directory", (t) => {
  const vault = uploadVault(t);
  const single = importUploadedBuffers(vault, {
    ...uploadOptions, files: [{ ...page, relPath: "demo.HTM" }],
  });
  assert.equal(single.bundleType, "single");
  assert.equal(single.title, "Demo");
  assert.equal(single.entryRelPath, "demo.HTM");
  assert.deepEqual(readFileSync(single.vaultPath), page.data);

  const binary = Buffer.from([0, 128, 255]);
  const bundle = importUploadedBuffers(vault, {
    ...uploadOptions,
    files: [
      { ...page, relPath: "site/other.html" },
      { ...page, relPath: "site/index.html" },
      { relPath: "site\\assets\\logo.png", data: binary },
    ],
  });
  assert.equal(bundle.bundleType, "bundle");
  assert.equal(bundle.fileCount, 3);
  assert.equal(bundle.sizeBytes, 2 * page.data.length + binary.length);
  assert.equal(bundle.entryRelPath, "index.html");
  assert.equal(bundle.localUrl, "/vault/demo/dock/v2/index.html");
  assert.deepEqual(readFileSync(path.join(bundle.sourceDir, "assets", "logo.png")), binary);
});

test("buffer uploads accept exactly 500 files, 20 MiB per file and 50 MiB in total", (t) => {
  const vault = uploadVault(t);
  const full = Buffer.alloc(20 * 1024 * 1024);
  const files = Array.from({ length: 500 }, (_, i) => ({
    relPath: i + ".bin",
    data: i < 2 ? full : Buffer.alloc(0),
  }));
  files[2].data = full.subarray(0, 10 * 1024 * 1024);
  files[3].relPath = "index.html";
  const artifact = importUploadedBuffers(vault, { ...uploadOptions, files });
  assert.equal(artifact.sizeBytes, 50 * 1024 * 1024);
  assert.equal(artifact.fileCount, 500);
  assert.equal(readdirSync(artifact.sourceDir).length, 500);
});

test("buffer limits reject one extra file or byte before creating any directory", (t) => {
  const vault = uploadVault(t);
  const large = Buffer.alloc(MAX_UPLOAD_FILE_BYTES + 1);
  const full = large.subarray(1);
  for (const files of [
    Array(MAX_UPLOAD_FILES + 1).fill(page),
    [{ ...page, data: large }],
    [full, full, full.subarray(0, MAX_UPLOAD_TOTAL_BYTES - full.length * 2 + 1)]
      .map((data, i) => ({ relPath: i ? i + ".bin" : "index.html", data })),
  ]) {
    assert.throws(() => importUploadedBuffers(vault, { ...uploadOptions, files }),
      (err) => err instanceof UploadLimitError && err.status === 413);
    assert.deepEqual(readdirSync(vault), []);
  }
});

test("Base64 uploads enforce decoded size and count limits before allocation", (t) => {
  const vault = uploadVault(t);
  const file = { relPath: "index.html", contentBase64: "YQ==" };
  const full = Buffer.alloc(MAX_UPLOAD_FILE_BYTES).toString("base64");
  assert.ok(full.endsWith("="));
  for (const files of [
    Array(MAX_UPLOAD_FILES + 1).fill(file),
    [{ ...file, contentBase64: full.slice(0, -1) + "A" }], // Replace padding with one more byte.
    [full, full, full].map((contentBase64, i) => ({ relPath: i + ".html", contentBase64 })),
  ]) {
    assert.throws(() => importUploadedFiles(vault, { ...uploadOptions, files }), UploadLimitError);
    assert.deepEqual(readdirSync(vault), []);
  }
});

test("missing HTML, traversal and absolute paths fail before allocation", (t) => {
  const vault = uploadVault(t);
  for (const relPath of ["style.css", "../index.html", "site/../index.html", "site\\..\\index.html",
    "/index.html", "C:\\index.html", "\\\\share\\index.html"]) {
    assert.throws(() => importUploadedBuffers(vault, { ...uploadOptions, files: [{ ...page, relPath }] }));
    assert.deepEqual(readdirSync(vault), []);
  }
  assert.throws(() => importUploadedFiles(vault, {
    ...uploadOptions, files: [{ relPath: "../demo.html", contentBase64: "YQ==" }],
  }));
  assert.deepEqual(readdirSync(vault), []);
});

test("failed writes roll back the whole upload and only its newly created directories", (t) => {
  const vault = uploadVault(t);
  const files = [page, { ...page, relPath: "index.html/nested.js" }];
  assert.throws(() => importUploadedBuffers(vault, { ...uploadOptions, files }));
  assert.deepEqual(readdirSync(vault), []);

  const saved = importUploadedBuffers(vault, { ...uploadOptions, files: [page] });
  assert.throws(() => importUploadedBuffers(vault, { ...uploadOptions, files }));
  assert.deepEqual(readdirSync(path.dirname(saved.sourceDir)), ["v1"]);
  assert.deepEqual(readFileSync(saved.vaultPath), page.data);
});

test("uploads refuse symlinked vault subdirectories", (t) => {
  const vault = uploadVault(t);
  const outside = uploadVault(t);
  symlinkSync(outside, path.join(vault, uploadOptions.projectId), "junction");
  assert.throws(() => importUploadedBuffers(vault, { ...uploadOptions, files: [page] }));
  assert.deepEqual(readdirSync(outside), []);
});

test("upload filters all ignored segments before prefix stripping and dot sanitization", (t) => {
  const vault = uploadVault(t);
  const ignored = ["node_modules", ".git", "dist", ".next", "target", "__pycache__", ".DS_Store"];
  const files = ignored.map((dir) => ({ ...page, relPath: `site\\assets\\${dir}\\index.html` }));
  const artifact = importUploadedBuffers(vault, {
    ...uploadOptions, files: [...files, { ...page, relPath: "site/home.html" }, { ...page, relPath: "site/.DS_Store" }],
  });
  assert.equal(artifact.entryRelPath, "home.html");
  assert.equal(artifact.fileCount, 1);
  assert.deepEqual(readdirSync(artifact.sourceDir), ["home.html"]);
  assert.throws(() => importUploadedBuffers(vault, {
    ...uploadOptions, files: [{ ...page, relPath: ".git/index.html" }],
  }), /未包含/);
});

test("repository matching respects directory boundaries and Windows separators", (t) => {
  const root = uploadVault(t);
  const repo = path.join(root, "demo");
  const sibling = repo + "-tools";
  const project = { id: "demo", name: "Demo", repo } as Parameters<typeof inspectExternalPath>[1][number];
  for (const dir of [repo, sibling]) {
    mkdirSync(dir);
    writeFileSync(path.join(dir, "index.html"), page.data);
  }
  assert.equal(inspectExternalPath(sibling, [project]).matchedProjectId, null);
  assert.equal(inspectExternalPath(repo, [project]).matchedProjectId, project.id);
  const windows = { ...project, repo: repo.replaceAll("/", "\\") + "\\" };
  assert.equal(inspectExternalPath(path.join(repo, "index.html"), [windows]).matchedProjectId, project.id);
});

test("upload rollback preserves the registration error when a parent cannot be removed", (t) => {
  const vault = uploadVault(t);
  const failure = new Error("registration failed");
  assert.throws(() => importUploadedBuffers(vault, {
    ...uploadOptions, files: [page],
    register(artifact) {
      const parent = path.dirname(artifact.sourceDir);
      rmSync(parent, { recursive: true });
      writeFileSync(parent, "no longer a directory");
      throw failure;
    },
  }), (error) => error === failure);
});
