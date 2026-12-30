import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono, type Context } from "hono";
import { ZodError } from "zod";
import type { TelemetryPollingMode } from "@myon/shared";
import { ManifestStore } from "./store/manifest.js";
import { PortMonitor } from "./os/ports.js";
import { ImportInputError } from "./vault/importer.js";
import { VaultWatcher } from "./vault/watcher.js";
import { serveVaultFile, type ServeVaultOptions } from "./vault/static.js";
import { createApiRouter } from "./routes/api.js";
import { createEventsHub, type EventsHub } from "./routes/events.js";
import {
  buildPreviewKeyBridgeScript,
  createCsrfGuard,
  createHostGuard,
  parseHttpOrigin,
} from "./security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function normalizeOrigin(raw?: string): string {
  if (!raw) return "";
  return raw.trim().replace(/\/+$/, "");
}

function consoleOrigins(port: number, preview: string, devOrigins: string[] = []): string[] {
  const hosts = ["127.0.0.1", "localhost", "[::1]"];
  const candidates = [
    ...(port > 0 ? hosts.map((host) => `http://${host}:${port}`) : []),
    ...devOrigins,
    ...(process.env.MYON_DEV_ORIGINS ?? "").split(","),
  ];
  const excluded = new Set<string>();
  if (preview) {
    const url = new URL(preview);
    excluded.add(url.origin);
    if (hosts.includes(url.hostname)) {
      for (const host of hosts) {
        url.hostname = host;
        excluded.add(url.origin);
      }
    }
  }
  const allowed = new Set<string>();
  for (const candidate of candidates) {
    const origin = parseHttpOrigin(normalizeOrigin(candidate));
    if (origin && !excluded.has(origin)) allowed.add(origin);
  }
  return [...allowed];
}

function serveLiveRoute(
  c: Context,
  store: ManifestStore,
  opts?: ServeVaultOptions
): Response | Promise<Response> {
  let rootId: string;
  try {
    rootId = decodeURIComponent(c.req.param("rootId") ?? "");
  } catch {
    return c.text("Bad Request", 400);
  }
  const root = store.getManifest().watchRoots.find((r) => r.id === rootId && r.enabled);
  if (!root) return c.text("Watch root not found or disabled", 404);
  const prefix = `/live/${encodeURIComponent(rootId)}/`;
  const rawPrefix = `/live/${rootId}/`;
  const subPath = c.req.path.startsWith(prefix)
    ? c.req.path.slice(prefix.length)
    : c.req.path.startsWith(rawPrefix)
    ? c.req.path.slice(rawPrefix.length)
    : "";
  return serveVaultFile(c, root.path, subPath, opts);
}

export interface CreatePreviewAppOptions {
  store: ManifestStore;
  mainOrigin: string;
  previewPort?: number;
  devOrigins?: string[];
}

export function createPreviewApp({
  store,
  mainOrigin,
  previewPort,
  devOrigins,
}: CreatePreviewAppOptions): Hono {
  const app = new Hono();
  const allowedPorts = previewPort && previewPort > 0 ? [previewPort] : undefined;
  const normalizedMain = parseHttpOrigin(mainOrigin);
  if (!normalizedMain?.startsWith("http://")) throw new Error("Invalid mainOrigin");
  const mainPort = Number(new URL(normalizedMain).port || 80);
  const previewOrigin = previewPort ? `http://127.0.0.1:${previewPort}` : "";
  const origins = consoleOrigins(mainPort, previewOrigin, devOrigins);
  if (!origins.includes(normalizedMain)) throw new Error("Invalid or conflicting mainOrigin");
  const injectHtmlSuffix = buildPreviewKeyBridgeScript(origins.filter((origin) => origin.startsWith("http://")));

  app.use("*", createHostGuard(allowedPorts));

  // Frozen immutable snapshots inside ~/MyonVault
  app.get("/vault/*", (c) => {
    const subPath = c.req.path.replace(/^\/vault\/?/, "");
    return serveVaultFile(c, store.vaultDir, subPath, {
      immutable: true,
      injectHtmlSuffix,
    });
  });

  // Live-linked files served directly off disk inside enabled WatchRoots
  app.get("/live/:rootId/*", (c) =>
    serveLiveRoute(c, store, {
      immutable: false,
      injectHtmlSuffix,
    })
  );

  return app;
}

export interface CreateAppOptions {
  store: ManifestStore;
  monitor: PortMonitor;
  watcher: VaultWatcher;
  serverPort: number;
  webDistDir?: string;
  previewOrigin?: string;
  eventsHub?: EventsHub;
  devOrigins?: string[];
}

export function createMyonApp({
  store,
  monitor,
  watcher,
  serverPort,
  webDistDir,
  previewOrigin,
  eventsHub,
  devOrigins,
}: CreateAppOptions): Hono {
  const app = new Hono();
  const normalizedPreviewOrigin = normalizeOrigin(previewOrigin);
  const allowedHostPorts = serverPort > 0 ? [serverPort] : undefined;
  const allowedOrigins = consoleOrigins(serverPort, normalizedPreviewOrigin, devOrigins);

  app.use("*", createHostGuard(allowedHostPorts));
  app.use("*", createCsrfGuard(allowedOrigins));

  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json({ error: "参数格式有误", details: err.flatten() }, 400);
    }
    if (err instanceof ImportInputError) return c.json({ error: err.message }, 400);
    if (err instanceof SyntaxError) return c.json({ error: "JSON 格式有误" }, 400);
    return c.json({ error: err.message || "服务内部错误" }, 500);
  });

  const hub = eventsHub ?? createEventsHub(monitor, watcher);
  let desiredMode: TelemetryPollingMode = "normal";

  const syncPollingMode = (clientCount: number) => {
    if (clientCount <= 0) {
      monitor.setPollingMode("paused");
    } else {
      monitor.setPollingMode(desiredMode);
    }
  };

  syncPollingMode(hub.getClientCount());
  hub.onClientCountChange(syncPollingMode);

  const onTelemetryModeChange = (mode: TelemetryPollingMode) => {
    desiredMode = mode;
    if (hub.getClientCount() > 0) {
      monitor.setPollingMode(mode);
    }
  };

  app.route(
    "/api",
    createApiRouter(store, monitor, watcher, serverPort, {
      previewOrigin: normalizedPreviewOrigin,
      onTelemetryModeChange,
      getSseClientCount: () => hub.getClientCount(),
    })
  );
  app.route("/api/events", hub.router);

  const redirectToPreview = (c: Context) => {
    let search = "";
    try {
      search = new URL(c.req.url).search;
    } catch {
      search = "";
    }
    return c.redirect(`${normalizedPreviewOrigin}${c.req.path}${search}`, 307);
  };

  // Frozen immutable snapshots inside ~/MyonVault
  app.get("/vault/*", (c) => {
    if (normalizedPreviewOrigin) {
      return redirectToPreview(c);
    }
    const subPath = c.req.path.replace(/^\/vault\/?/, "");
    return serveVaultFile(c, store.vaultDir, subPath, { immutable: true });
  });

  // Live-linked files served directly off disk inside enabled WatchRoots
  // Relative paths like `../../version-switcher.js` resolve natively with zero rewriting!
  app.get("/live/:rootId/*", (c) => {
    if (normalizedPreviewOrigin) {
      return redirectToPreview(c);
    }
    return serveLiveRoute(c, store, { immutable: false });
  });

  const resolvedDist = webDistDir || path.resolve(__dirname, "../../web/dist");
  if (existsSync(resolvedDist)) {
    app.get("*", async (c) => {
      if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
        return c.notFound();
      }
      const reqPath = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
      const isAsset = reqPath.startsWith("assets/");
      if (reqPath !== "index.html") {
        const res = await serveVaultFile(c, resolvedDist, reqPath, { immutable: isAsset });
        if (res.status !== 404 || isAsset) {
          return res;
        }
      }
      return serveVaultFile(c, resolvedDist, "index.html", { immutable: false });
    });
  } else {
    app.get("/", (c) =>
      c.text("Myon local API is running. Start the web dev server (`npm run dev`) or run `npm run build`.")
    );
  }

  return app;
}
