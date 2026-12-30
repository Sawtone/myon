import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { LiveArtifactsPayload, LiveTelemetryPayload } from "@myon/shared";
import type { Hono } from "hono";
import { SSEStreamingApi } from "hono/streaming";
import type { PortMonitor } from "../os/ports.js";
import type { VaultWatcher } from "../vault/watcher.js";
import { createEventsHub, createEventsRouter } from "./events.js";

const telemetry: LiveTelemetryPayload = { services: [], unmanagedPorts: [], timestamp: 1 };
const artifacts: LiveArtifactsPayload = { artifacts: [], projects: [], timestamp: 2 };

function source<T>(initial: T) {
  const listeners = new Set<(payload: T) => void>();
  return {
    api: {
      getLatest: () => initial,
      subscribe(fn: (payload: T) => void): () => void {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    listeners,
    emit(payload: T) {
      for (const listener of listeners) listener(payload);
    },
  };
}

function setup(t: TestContext) {
  const ports = source(telemetry);
  const files = source(artifacts);
  const monitor = ports.api as PortMonitor;
  const watcher = files.api as VaultWatcher;
  const hub = createEventsHub(monitor, watcher);
  const counts: number[] = [];
  hub.onClientCountChange((count) => counts.push(count));
  t.after(() => hub.closeAll());

  function assertClients(count: number) {
    assert.equal(hub.getClientCount(), count);
    assert.equal(ports.listeners.size, count);
    assert.equal(files.listeners.size, count);
  }
  return { hub, monitor, watcher, ports, files, counts, assertClients };
}

async function expectFrame(reader: ReadableStreamDefaultReader<Uint8Array>, event: string, data: unknown) {
  const { done, value } = await reader.read();
  assert.equal(done, false);
  assert.equal(new TextDecoder().decode(value), `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function connect(router: Hono, request: Request | string = "/") {
  const response = await router.request(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/event-stream");
  assert.equal(response.headers.get("X-Accel-Buffering"), "no");
  assert.equal(response.headers.get("Cache-Control"), "no-cache, no-transform");
  const reader = response.body!.getReader();
  await expectFrame(reader, "telemetry", telemetry);
  await expectFrame(reader, "artifacts", artifacts);
  // Let the handler finish the second write and enter its heartbeat wait.
  await setImmediate();
  return reader;
}

test("concurrent clients receive snapshots and live updates despite a throwing observer", async (t) => {
  const { hub, ports, files, counts, assertClients } = setup(t);
  hub.onClientCountChange(() => { throw new Error("observer failed"); });
  const observed: number[] = [];
  const unsubscribe = hub.onClientCountChange((count) => observed.push(count));
  const [first, second] = await Promise.all([connect(hub.router), connect(hub.router)]);
  assertClients(2);
  assert.deepEqual(observed, [1, 2]);
  unsubscribe();

  const nextPorts = { ...telemetry, timestamp: 3 };
  const nextFiles = { ...artifacts, timestamp: 4 };
  ports.emit(nextPorts);
  files.emit(nextFiles);
  for (const reader of [first, second]) {
    await expectFrame(reader, "telemetry", nextPorts);
    await expectFrame(reader, "artifacts", nextFiles);
  }
  await first.cancel();
  assertClients(1);
  await second.cancel();
  assertClients(0);
  assert.deepEqual(counts, [1, 2, 1, 0]);
  assert.deepEqual(observed, [1, 2]);
});

test("request abort releases both subscriptions and ends the stream within 100 ms", async (t) => {
  const { hub, counts, assertClients } = setup(t);
  const controller = new AbortController();
  const request = new Request("http://localhost/", { signal: controller.signal });
  const reader = await connect(hub.router, request);
  assertClients(1);
  const start = performance.now();
  controller.abort();
  assert.equal((await reader.read()).done, true);
  assertClients(0);
  const elapsed = performance.now() - start;
  t.diagnostic(`abort: ${elapsed.toFixed(2)} ms`);
  assert.ok(elapsed < 100);
  assert.equal(getEventListeners(request.signal, "abort").length, 0);
  hub.closeAll();
  assert.deepEqual(counts, [1, 0]);
});

test("closeAll interrupts sleeping clients within 300 ms and rejects late streams", async (t) => {
  const { hub, counts, assertClients } = setup(t);
  const schedule = t.mock.method(globalThis, "setTimeout");
  const clear = t.mock.method(globalThis, "clearTimeout");
  const readers = await Promise.all([connect(hub.router), connect(hub.router)]);
  assertClients(2);
  const heartbeats = schedule.mock.calls.filter((call) => call.arguments[1] === 20_000);
  assert.equal(heartbeats.length, 2);
  const start = performance.now();
  hub.closeAll();
  hub.closeAll();
  assertClients(0);
  for (const reader of readers) assert.equal((await reader.read()).done, true);
  const elapsed = performance.now() - start;
  t.diagnostic(`closeAll: ${elapsed.toFixed(2)} ms`);
  assert.ok(elapsed < 300);
  for (const timer of heartbeats) {
    assert.ok(clear.mock.calls.some((call) => call.arguments[0] === timer.result));
  }
  assert.equal(await (await hub.router.request("/")).text(), "");
  assert.deepEqual(counts, [1, 2, 1, 0]);
});

test("closeAll releases a client blocked on the initial writes", async (t) => {
  const { hub, counts, assertClients } = setup(t);
  const response = await hub.router.request("/");
  await setImmediate();
  assert.equal(hub.getClientCount(), 1);
  hub.closeAll();
  await response.text();
  assertClients(0);
  assert.deepEqual(counts, [1, 0]);
});

test("observers see counts in order when one closes the hub during registration", async (t) => {
  const { hub, assertClients } = setup(t);
  const observed: number[] = [];
  hub.onClientCountChange(() => hub.closeAll());
  hub.onClientCountChange((count) => observed.push(count));
  assert.equal(await (await hub.router.request("/")).text(), "");
  assert.deepEqual(observed, [1, 0]);
  assertClients(0);
});

test("a rejected live write closes the stream and unsubscribes exactly once", async (t) => {
  const { hub, ports, counts, assertClients } = setup(t);
  const reader = await connect(hub.router);
  assertClients(1);
  t.mock.method(SSEStreamingApi.prototype, "writeSSE", async () => { throw new Error("write failed"); });
  ports.emit(telemetry);
  assert.equal((await reader.read()).done, true);
  assertClients(0);
  assert.deepEqual(counts, [1, 0]);
});

test("HEAD and already aborted requests never register a client", async (t) => {
  const { hub, counts, assertClients } = setup(t);
  const head = await hub.router.request("/", { method: "HEAD" });
  assert.equal(head.body, null);
  const aborted = await hub.router.request("/", { signal: AbortSignal.abort() });
  assert.equal(await aborted.text(), "");
  assertClients(0);
  assert.deepEqual(counts, []);
});

test("createEventsRouter retains the SSE protocol and cleans up on reader cancellation", async (t) => {
  const { monitor, watcher, ports, files } = setup(t);
  const reader = await connect(createEventsRouter(monitor, watcher));
  assert.equal(ports.listeners.size, 1);
  assert.equal(files.listeners.size, 1);
  await reader.cancel();
  assert.equal(ports.listeners.size, 0);
  assert.equal(files.listeners.size, 0);
});
