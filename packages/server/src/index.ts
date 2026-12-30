import { realpathSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAdaptorServer, type ServerType } from "@hono/node-server";
import { ManifestStore } from "./store/manifest.js";
import { PortMonitor } from "./os/ports.js";
import { VaultWatcher } from "./vault/watcher.js";
import { openExternalUrl } from "./os/picker.js";
import { createEventsHub, type EventsHub } from "./routes/events.js";
import { createMyonApp, createPreviewApp } from "./app.js";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 4820;
const MAX_PORT = 65535;
const DEFAULT_AUTO_PORT_ATTEMPTS = 30;

export interface PortPairResult {
  mainPort: number;
  previewPort: number;
  shifted: boolean;
}

export interface FindAvailablePortPairOptions {
  maxAttempts?: number;
  probe?: (host: string, port: number) => Promise<boolean>;
}

export function probePortAvailable(host: string, port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (available: boolean) => {
      if (settled) return;
      settled = true;
      resolve(available);
    };

    const server = net.createServer();
    server.unref();

    server.once("error", () => {
      finish(false);
    });

    server.once("listening", () => {
      server.close(() => finish(true));
    });

    try {
      server.listen({ host, port, exclusive: true });
    } catch {
      finish(false);
    }
  });
}

async function findFirstAvailablePort(
  host: string,
  startPort: number,
  maxAttempts: number,
  probe: (host: string, port: number) => Promise<boolean>,
  excludePort?: number
): Promise<number | null> {
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (candidate < 1 || candidate > MAX_PORT) break;
    if (excludePort !== undefined && candidate === excludePort) continue;
    if (await probe(host, candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function findAvailablePortPair(
  host: string,
  startPort: number,
  explicitPreviewPort?: number,
  options?: FindAvailablePortPairOptions
): Promise<PortPairResult | null> {
  const maxAttempts = options?.maxAttempts ?? DEFAULT_AUTO_PORT_ATTEMPTS;
  const probe = options?.probe ?? probePortAvailable;

  if (!Number.isInteger(startPort) || startPort < 1 || startPort > MAX_PORT || maxAttempts <= 0) {
    return null;
  }

  if (explicitPreviewPort !== undefined) {
    if (!Number.isInteger(explicitPreviewPort) || explicitPreviewPort < 1 || explicitPreviewPort > MAX_PORT) {
      return null;
    }

    // Prefer keeping the user's explicit preview port if it is free and distinct from startPort
    if (explicitPreviewPort !== startPort && (await probe(host, explicitPreviewPort))) {
      const mainPort = await findFirstAvailablePort(
        host,
        startPort,
        maxAttempts,
        probe,
        explicitPreviewPort
      );
      if (mainPort !== null) {
        return {
          mainPort,
          previewPort: explicitPreviewPort,
          shifted: mainPort !== startPort,
        };
      }
    }

    const mainPort = await findFirstAvailablePort(host, startPort, maxAttempts, probe);
    if (mainPort === null) return null;

    const previewPort = await findFirstAvailablePort(
      host,
      explicitPreviewPort,
      maxAttempts,
      probe,
      mainPort
    );
    if (previewPort === null) return null;

    return {
      mainPort,
      previewPort,
      shifted: mainPort !== startPort || previewPort !== explicitPreviewPort,
    };
  }

  const expectedPreviewPort = startPort + 1;
  const mainPort = await findFirstAvailablePort(host, startPort, maxAttempts, probe);
  if (mainPort === null) return null;

  const previewPort = await findFirstAvailablePort(
    host,
    mainPort + 1,
    maxAttempts,
    probe,
    mainPort
  );
  if (previewPort === null) return null;

  return {
    mainPort,
    previewPort,
    shifted: mainPort !== startPort || previewPort !== expectedPreviewPort,
  };
}

export function formatPortConflictMessage(options: {
  host: string;
  mainPort: number;
  previewPort: number;
  mainBusy: boolean;
  previewBusy: boolean;
}): string {
  const { host, mainPort, previewPort, mainBusy, previewBusy } = options;
  const suggestedPort = Math.min(MAX_PORT - 1, Math.max(mainPort, previewPort) + 1);

  let headline: string;
  if (mainBusy && previewBusy) {
    headline = `Ports ${mainPort} (main server) and ${previewPort} (preview server) are already in use on ${host}.`;
  } else if (mainBusy) {
    headline = `Port ${mainPort} (main server) is already in use on ${host}.`;
  } else {
    headline = `Port ${previewPort} (preview server) is already in use on ${host}.`;
  }

  const lines = [
    `Error: ${headline}`,
    "",
    "Try one of the following:",
    `  myon --port ${suggestedPort}`,
  ];
  if (!mainBusy && previewBusy) {
    lines.push(`  myon --port ${mainPort} --preview-port ${suggestedPort}`);
  }
  lines.push("  myon --auto-port");
  return lines.join("\n");
}

function parseEnvPort(
  raw: string | undefined,
  defaultPort: number,
  allowZero: boolean,
  label: string
): number {
  if (raw === undefined || raw.trim() === "") return defaultPort;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    console.error(`Error: Invalid ${label} value "${raw}". Expected an integer port.`);
    process.exit(1);
  }
  const num = Number(trimmed);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(num) || num < min || num > MAX_PORT) {
    console.error(`Error: Invalid ${label} value "${raw}". Port must be between ${min} and ${MAX_PORT}.`);
    process.exit(1);
  }
  return num;
}

function isAddrInUseError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as NodeJS.ErrnoException).code === "EADDRINUSE");
}

function bindAdaptorServer(
  fetch: Parameters<typeof createAdaptorServer>[0]["fetch"],
  hostname: string,
  port: number
): Promise<{ server: ServerType; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createAdaptorServer({ fetch, hostname });
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({ server, port: boundPort });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, hostname);
  });
}

function closeServerQuietly(server: ServerType | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

async function startServer(): Promise<void> {
  const rawPort = process.env.MYON_PORT;
  const rawPreviewPort = process.env.MYON_PREVIEW_PORT;
  const autoPort = process.env.MYON_AUTO_PORT === "1";

  const requestedPort = parseEnvPort(rawPort, DEFAULT_PORT, true, "MYON_PORT");
  const hasExplicitPreviewPort = rawPreviewPort !== undefined && rawPreviewPort.trim() !== "";
  const requestedPreviewPort = hasExplicitPreviewPort
    ? parseEnvPort(rawPreviewPort, 0, true, "MYON_PREVIEW_PORT")
    : requestedPort > 0
      ? requestedPort + 1
      : 0;

  if (!hasExplicitPreviewPort && requestedPort > 0 && requestedPreviewPort > MAX_PORT) {
    console.error(
      `Error: Default preview port (${requestedPreviewPort}) exceeds ${MAX_PORT}. Specify --preview-port <number> or use a lower --port.`
    );
    process.exit(1);
  }

  if (
    !autoPort &&
    requestedPort > 0 &&
    requestedPreviewPort > 0 &&
    requestedPort === requestedPreviewPort
  ) {
    console.error(
      `Error: Main port and preview port cannot be identical (${requestedPort}). Specify a different --preview-port.`
    );
    process.exit(1);
  }

  let mainServer: ServerType | undefined;
  let previewServer: ServerType | undefined;
  let monitor: PortMonitor | undefined;
  let watcher: VaultWatcher | undefined;
  let eventsHub: EventsHub | undefined;
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;

    const forceExit = setTimeout(() => process.exit(0), 2000);
    forceExit.unref();

    monitor?.stop();
    watcher?.stop();
    eventsHub?.closeAll();

    const servers = [mainServer, previewServer].filter((s): s is ServerType => Boolean(s));
    if (servers.length === 0) {
      clearTimeout(forceExit);
      process.exit(0);
    }

    let remaining = servers.length;
    const onClosed = () => {
      remaining -= 1;
      if (remaining <= 0) {
        clearTimeout(forceExit);
        process.exit(0);
      }
    };

    for (const s of servers) {
      s.close(onClosed);
      (s as { closeAllConnections?: () => void }).closeAllConnections?.();
    }
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  function logReady(store: ManifestStore, activeWatcher: VaultWatcher, mainPort: number, previewPort: number) {
    const url = `http://${HOST}:${mainPort}`;
    const previewUrl = `http://${HOST}:${previewPort}`;
    console.log(`\n  Myon is ready at ${url}`);
    console.log(`  Preview origin: ${previewUrl}`);
    console.log(`  Vault directory: ${store.vaultDir}`);
    console.log(
      `  Watching ${store.getManifest().watchRoots.filter((r) => r.enabled).length} root(s) -> ${activeWatcher.getLatest().artifacts.length} HTML item(s)\n`
    );
    if (process.env.MYON_AUTO_OPEN === "1") {
      void openExternalUrl(url);
    }
  }

  async function startApps(mainPort: number, previewPort: number) {
    const store = new ManifestStore();
    const activeWatcher = new VaultWatcher(store);
    watcher = activeWatcher;
    monitor = new PortMonitor(
      () => store.getManifest().services,
      mainPort,
      () => activeWatcher.getLatest().projects
    );
    eventsHub = createEventsHub(monitor, watcher);
    const mainApp = createMyonApp({
      store, monitor, watcher, eventsHub,
      serverPort: mainPort,
      previewOrigin: `http://${HOST}:${previewPort}`,
    });
    const previewApp = createPreviewApp({
      store, previewPort,
      mainOrigin: `http://${HOST}:${mainPort}`,
    });
    await watcher.restartWatchers();
    monitor.start();
    return { store, watcher, mainApp, previewApp };
  }

  // Port zero is assigned by the OS at bind time.
  const ephemeral = requestedPort === 0 || requestedPreviewPort === 0;
  let resolvedMainPort = requestedPort;
  let resolvedPreviewPort = requestedPreviewPort;
  let shifted = false;

  if (!ephemeral && !autoPort) {
    const [mainFree, previewFree] = await Promise.all([
      probePortAvailable(HOST, requestedPort),
      probePortAvailable(HOST, requestedPreviewPort),
    ]);
    if (!mainFree || !previewFree) {
      console.error(
        formatPortConflictMessage({
          host: HOST,
          mainPort: requestedPort,
          previewPort: requestedPreviewPort,
          mainBusy: !mainFree,
          previewBusy: !previewFree,
        })
      );
      process.exit(1);
    }
  } else if (!ephemeral) {
    const pair = await findAvailablePortPair(
      HOST,
      requestedPort,
      hasExplicitPreviewPort ? requestedPreviewPort : undefined,
      { maxAttempts: DEFAULT_AUTO_PORT_ATTEMPTS }
    );
    if (!pair) {
      console.error(
        `Error: Could not find an available port pair starting from ${requestedPort} after ${DEFAULT_AUTO_PORT_ATTEMPTS} attempts.`
      );
      process.exit(1);
    }
    resolvedMainPort = pair.mainPort;
    resolvedPreviewPort = pair.previewPort;
    shifted = pair.shifted;
  }

  const maxBindRetries = autoPort && !ephemeral ? 5 : 1;

  for (let attempt = 0; attempt < maxBindRetries; attempt++) {
    const currentMainPort = resolvedMainPort;
    const currentPreviewPort = resolvedPreviewPort;

    let previewApp: ReturnType<typeof createPreviewApp> | null = null;
    let mainApp: ReturnType<typeof createMyonApp> | null = null;
    let boundPreview: { server: ServerType; port: number } | undefined;

    try {
      boundPreview = await bindAdaptorServer(
        (req, env) => (previewApp ? previewApp.fetch(req, env) : new Response("Starting", { status: 503 })),
        HOST,
        currentPreviewPort
      );
      const boundMain = await bindAdaptorServer(
        (req, env) => (mainApp ? mainApp.fetch(req, env) : new Response("Starting", { status: 503 })),
        HOST,
        currentMainPort
      );

      previewServer = boundPreview.server;
      mainServer = boundMain.server;

      const apps = await startApps(boundMain.port, boundPreview.port);
      mainApp = apps.mainApp;
      previewApp = apps.previewApp;

      if (shifted) {
        console.log(
          `  Port conflict detected; auto-switched to main=${boundMain.port}, preview=${boundPreview.port}`
        );
      }
      logReady(apps.store, apps.watcher, boundMain.port, boundPreview.port);
      return;
    } catch (err) {
      watcher?.stop();
      monitor?.stop();
      eventsHub?.closeAll();
      await Promise.all([closeServerQuietly(mainServer), closeServerQuietly(boundPreview?.server)]);

      if (isAddrInUseError(err)) {
        if (autoPort && attempt + 1 < maxBindRetries) {
          const nextPair = await findAvailablePortPair(
            HOST,
            currentMainPort + 1,
            hasExplicitPreviewPort ? currentPreviewPort + 1 : undefined,
            { maxAttempts: DEFAULT_AUTO_PORT_ATTEMPTS }
          );
          if (nextPair) {
            resolvedMainPort = nextPair.mainPort;
            resolvedPreviewPort = nextPair.previewPort;
            shifted = true;
            continue;
          }
        }

        const previewBusy = !boundPreview;
        const mainBusy = Boolean(boundPreview);
        console.error(
          formatPortConflictMessage({
            host: HOST,
            mainPort: currentMainPort,
            previewPort: currentPreviewPort,
            mainBusy,
            previewBusy,
          })
        );
        process.exit(1);
      }

      console.error(
        `Error: Failed to start Myon server: ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    }
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(entry));
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entry);
  }
}

if (isMainModule()) {
  void startServer();
}
