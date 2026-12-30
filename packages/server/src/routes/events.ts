import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { PortMonitor } from "../os/ports.js";
import type { VaultWatcher } from "../vault/watcher.js";

export interface EventsHub {
  router: Hono;
  getClientCount(): number;
  onClientCountChange(fn: (count: number) => void): () => void;
  closeAll(): void;
}

function interruptibleSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(wake, ms);
    signal.addEventListener("abort", wake, { once: true });

    function wake() {
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      resolve();
    }
  });
}

export function createEventsHub(monitor: PortMonitor, watcher: VaultWatcher): EventsHub {
  const router = new Hono();
  const activeClients = new Set<() => void>();
  const listeners = new Set<(count: number) => void>();
  const pendingCounts: number[] = [];
  let closed = false;

  function notifyCountChange() {
    // A listener may call closeAll(). Finish the current notification first.
    pendingCounts.push(activeClients.size);
    if (pendingCounts.length > 1) return;
    for (const count of pendingCounts) {
      for (const listener of [...listeners]) {
        try {
          listener(count);
        } catch {
          // A failing observer must not interrupt other observers or client cleanup.
        }
      }
    }
    pendingCounts.length = 0;
  }

  router.get("/", (c) => {
    c.header("X-Accel-Buffering", "no");
    const response = streamSSE(c, async (stream) => {
      const requestSignal = c.req.raw.signal;
      // Hono dispatches HEAD through GET but discards the response body.
      if (closed || requestSignal.aborted || c.req.method === "HEAD") return;

      const controller = new AbortController();
      const { signal } = controller;
      let unsubPorts: (() => void) | undefined;
      let unsubArts: (() => void) | undefined;

      const close = () => {
        if (!activeClients.delete(close)) return;
        controller.abort();
        requestSignal.removeEventListener("abort", close);
        unsubPorts?.();
        unsubArts?.();
        // Cancel the underlying reader too, so a backpressured write can settle.
        stream.abort();
        notifyCountChange();
      };

      const write = async (event: string, payload: unknown) => {
        if (signal.aborted) return;
        try {
          await stream.writeSSE({ event, data: JSON.stringify(payload) });
        } catch {
          close();
        }
      };

      stream.onAbort(close);
      requestSignal.addEventListener("abort", close, { once: true });
      activeClients.add(close);
      notifyCountChange();

      try {
        await write("telemetry", monitor.getLatest());
        if (signal.aborted) return;
        await write("artifacts", watcher.getLatest());
        if (signal.aborted) return;

        unsubPorts = monitor.subscribe((payload) => void write("telemetry", payload));
        unsubArts = watcher.subscribe((payload) => void write("artifacts", payload));

        while (!signal.aborted) {
          await interruptibleSleep(20_000, signal);
          if (!signal.aborted) await write("ping", Date.now());
        }
      } finally {
        close();
        await stream.close().catch(() => {});
      }
    });
    // streamSSE sets its own Cache-Control while constructing the response.
    response.headers.set("Cache-Control", "no-cache, no-transform");
    return response;
  });

  return {
    router,
    getClientCount: () => activeClients.size,
    onClientCountChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    closeAll() {
      if (closed) return;
      closed = true;
      for (const close of activeClients) close();
    },
  };
}

export function createEventsRouter(monitor: PortMonitor, watcher: VaultWatcher): Hono {
  return createEventsHub(monitor, watcher).router;
}
