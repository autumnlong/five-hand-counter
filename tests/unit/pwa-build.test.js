import { createHash, webcrypto } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  computeBuildId,
  generateServiceWorker,
} from "../../scripts/generate-service-worker.mjs";

const temporaryDirectories = [];

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "five-hand-pwa-"));
  temporaryDirectories.push(root);
  const dist = path.join(root, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await writeFile(path.join(dist, "index.html"), "<!doctype html><p>counter</p>\n");
  await writeFile(path.join(dist, "assets", "app.js"), "console.log('counter');\n");
  await writeFile(path.join(dist, "assets", "app.js.map"), "ignored map");
  await writeFile(path.join(dist, ".DS_Store"), "ignored system file");
  await writeFile(path.join(dist, "sw.js"), "stale worker");
  await writeFile(path.join(dist, "build-meta.json"), "stale metadata");
  return { root, dist };
}

class MemoryCache {
  constructor() {
    this.responses = new Map();
  }

  async delete(input) {
    return this.responses.delete(typeof input === "string" ? input : input.url);
  }

  async match(input) {
    const response = this.responses.get(typeof input === "string" ? input : input.url);
    return response?.clone();
  }

  async put(input, response) {
    this.responses.set(typeof input === "string" ? input : input.url, response.clone());
  }
}

class MemoryCacheStorage {
  constructor() {
    this.values = new Map();
  }

  async delete(name) {
    return this.values.delete(name);
  }

  async has(name) {
    return this.values.has(name);
  }

  async keys() {
    return [...this.values.keys()];
  }

  async open(name) {
    if (!this.values.has(name)) {
      this.values.set(name, new MemoryCache());
    }
    return this.values.get(name);
  }
}

const TEST_SCOPE = "https://example.test/tools/counter/";

async function resourceNetwork(result, dist, scope = TEST_SCOPE) {
  const network = new Map();
  for (const entry of result.resources) {
    const relativePath = decodeURIComponent(entry.url.slice(2));
    network.set(new URL(entry.url, scope).href, await readFile(path.join(dist, relativePath)));
  }
  return network;
}

async function workerHarness(workerText, result, dist, options = {}) {
  const scope = options.scope ?? TEST_SCOPE;
  const listeners = new Map();
  const network = options.network ?? await resourceNetwork(result, dist, scope);

  const caches = options.caches ?? new MemoryCacheStorage();
  const claim = vi.fn(async () => undefined);
  const self = {
    registration: { scope },
    location: { origin: new URL(scope).origin },
    clients: { claim },
    addEventListener: (type, listener) => listeners.set(type, listener),
  };
  const fetchMock = vi.fn(async (input) => {
    const url = typeof input === "string" ? input : input.url;
    const bytes = network.get(url);
    return bytes
      ? new Response(bytes, { status: 200 })
      : new Response("missing", { status: 404 });
  });
  vm.runInNewContext(workerText, {
    Response,
    URL,
    Uint8Array,
    caches,
    crypto: webcrypto,
    fetch: fetchMock,
    self,
  });

  async function dispatch(type, extra = {}) {
    let pending;
    listeners.get(type)({
      ...extra,
      waitUntil(value) {
        pending = value;
      },
    });
    return pending;
  }

  async function dispatchFetch(request) {
    let responsePromise = null;
    const pending = [];
    listeners.get("fetch")({
      request,
      respondWith(value) {
        responsePromise = Promise.resolve(value);
      },
      waitUntil(value) {
        pending.push(Promise.resolve(value));
      },
    });
    const response = await responsePromise;
    await Promise.all(pending);
    return response;
  }

  return {
    caches,
    claim,
    dispatch,
    dispatchFetch,
    fetchMock,
    network,
    scope,
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe("PWA build generator", () => {
  test("uses a deterministic URL and SHA-256 build identity", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });

    const shellResources = [
      {
        url: "./assets/app.js",
        hash: hash("console.log('counter');\n"),
      },
      {
        url: "./index.html",
        hash: hash("<!doctype html><p>counter</p>\n"),
      },
    ];
    expect(result.buildId).toBe(computeBuildId(shellResources, "1.0.0"));
    expect(result.resources.map(({ url }) => url)).toEqual([
      "./assets/app.js",
      "./build-meta.json",
      "./index.html",
    ]);

    const metadata = JSON.parse(await readFile(path.join(dist, "build-meta.json"), "utf8"));
    expect(metadata).toEqual({ buildId: result.buildId, appVersion: "1.0.0" });
    const metadataEntry = result.resources.find(({ url }) => url === "./build-meta.json");
    expect(metadataEntry.hash).toBe(hash(`${JSON.stringify(metadata, null, 2)}\n`));

    const second = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    expect(second).toEqual(result);
  });

  test("uses distinct cache identities for version-only releases", async () => {
    const { root, dist } = await fixture();
    const versionA = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const versionB = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.1",
    });

    expect(versionB.buildId).not.toBe(versionA.buildId);
    expect(versionB.cacheName).not.toBe(versionA.cacheName);
  });

  test("generates the strict lifecycle and cache-verification protocol", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");

    expect(worker).toContain(`const BUILD_ID = "${result.buildId}";`);
    expect(worker).toContain('const CACHE_PREFIX = "five-hand-counter-shell-";');
    expect(worker).toContain('cache: "reload"');
    expect(worker).toContain('type: "CACHE_STATUS", ready, buildId: BUILD_ID');
    expect(worker).toContain('type: "CACHE_REPAIR_RESULT", ready, buildId: BUILD_ID, error');
    expect(worker).toContain('event.data?.type !== "REPAIR_CACHE"');
    expect(worker).toContain('CACHE_NAME + "-staging-"');
    expect(worker).toContain("await responseHash(response) === expectedHash");
    expect(worker).toContain("await self.clients.claim()");
    expect(worker).not.toContain("skipWaiting");
    expect(worker).not.toContain(".map\"");
  });

  test("installs only verified bytes and keeps unrelated caches on activation", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);

    await harness.dispatch("install");
    expect(await harness.caches.has(result.cacheName)).toBe(true);
    expect(harness.fetchMock).toHaveBeenCalledTimes(result.resources.length);

    await harness.caches.open("five-hand-counter-shell-old-complete");
    await harness.caches.open("another-application-cache");
    await harness.dispatch("activate");
    expect(harness.claim).toHaveBeenCalledTimes(1);
    expect(await harness.caches.has("five-hand-counter-shell-old-complete")).toBe(false);
    expect(await harness.caches.has("another-application-cache")).toBe(true);
  });

  test("fails installation on a hash mismatch without replacing an old cache", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    const firstResourceUrl = new URL(result.resources[0].url, harness.scope).href;
    harness.network.set(firstResourceUrl, Buffer.from("tampered resource"));
    await harness.caches.open("five-hand-counter-shell-old-complete");

    await expect(harness.dispatch("install")).rejects.toThrow("PWA_RESOURCE_MISMATCH");
    expect(await harness.caches.has(result.cacheName)).toBe(false);
    expect(await harness.caches.has("five-hand-counter-shell-old-complete")).toBe(true);
  });

  test("keeps version A offline while version B waits, then switches caches on activation", async () => {
    const { root, dist } = await fixture();
    const versionA = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const workerA = await readFile(path.join(dist, "sw.js"), "utf8");
    const sharedCaches = new MemoryCacheStorage();
    const networkA = await resourceNetwork(versionA, dist);
    const harnessA = await workerHarness(workerA, versionA, dist, {
      caches: sharedCaches,
      network: networkA,
    });
    await harnessA.dispatch("install");

    const versionB = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.1",
    });
    const workerB = await readFile(path.join(dist, "sw.js"), "utf8");
    const networkB = await resourceNetwork(versionB, dist);
    const harnessB = await workerHarness(workerB, versionB, dist, {
      caches: sharedCaches,
      network: networkB,
    });

    // B is installed but not activated while A still represents an open app.
    await harnessB.dispatch("install");
    expect(await sharedCaches.has(versionA.cacheName)).toBe(true);
    expect(await sharedCaches.has(versionB.cacheName)).toBe(true);

    networkA.clear();
    const aIndex = await harnessA.dispatchFetch({
      method: "GET",
      mode: "navigate",
      url: new URL("./", harnessA.scope).href,
    });
    expect(aIndex.status).toBe(200);
    expect(await aIndex.text()).toBe("<!doctype html><p>counter</p>\n");

    // This models the browser activating B only after the A client has closed.
    await harnessB.dispatch("activate");
    expect(await sharedCaches.has(versionA.cacheName)).toBe(false);
    expect(await sharedCaches.has(versionB.cacheName)).toBe(true);

    networkB.clear();
    const bIndex = await harnessB.dispatchFetch({
      method: "GET",
      mode: "navigate",
      url: new URL("./", harnessB.scope).href,
    });
    expect(bIndex.status).toBe(200);
    expect(await bIndex.text()).toBe("<!doctype html><p>counter</p>\n");
  });

  test("VERIFY_CACHE re-hashes every cached response", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const reply = { postMessage: vi.fn() };
    await harness.dispatch("message", {
      data: { type: "VERIFY_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_STATUS",
      ready: true,
      buildId: result.buildId,
    });

    const cache = await harness.caches.open(result.cacheName);
    const damagedUrl = new URL(result.resources[0].url, harness.scope).href;
    await cache.put(damagedUrl, new Response("damaged", { status: 200 }));
    await harness.dispatch("message", {
      data: { type: "VERIFY_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_STATUS",
      ready: false,
      buildId: result.buildId,
    });
  });

  test("uses a verified network fallback and repairs a damaged shell cache", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const damagedEntry = result.resources[0];
    const damagedUrl = new URL(damagedEntry.url, harness.scope).href;
    const cache = await harness.caches.open(result.cacheName);
    await cache.put(damagedUrl, new Response("damaged", { status: 200 }));

    const response = await harness.dispatchFetch({
      method: "GET",
      mode: "cors",
      url: damagedUrl,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("console.log('counter');\n");

    const reply = { postMessage: vi.fn() };
    await harness.dispatch("message", {
      data: { type: "VERIFY_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_STATUS",
      ready: true,
      buildId: result.buildId,
    });
  });

  test("uses a verified network fallback and repairs a missing shell resource", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const missingEntry = result.resources[0];
    const missingUrl = new URL(missingEntry.url, harness.scope).href;
    const cache = await harness.caches.open(result.cacheName);
    await cache.delete(missingUrl);

    const response = await harness.dispatchFetch({
      method: "GET",
      mode: "cors",
      url: missingUrl,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("console.log('counter');\n");

    const reply = { postMessage: vi.fn() };
    await harness.dispatch("message", {
      data: { type: "VERIFY_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_STATUS",
      ready: true,
      buildId: result.buildId,
    });
  });

  test("returns unavailable offline bytes without falsely repairing a hash mismatch", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const damagedEntry = result.resources[0];
    const damagedUrl = new URL(damagedEntry.url, harness.scope).href;
    const cache = await harness.caches.open(result.cacheName);
    await cache.put(damagedUrl, new Response("damaged", { status: 200 }));
    harness.network.set(damagedUrl, Buffer.from("network tampered"));

    const response = await harness.dispatchFetch({
      method: "GET",
      mode: "cors",
      url: damagedUrl,
    });
    expect(response.status).toBe(503);

    const reply = { postMessage: vi.fn() };
    await harness.dispatch("message", {
      data: { type: "VERIFY_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_STATUS",
      ready: false,
      buildId: result.buildId,
    });
  });

  test("REPAIR_CACHE preserves a complete cache when temporary download verification fails", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const firstEntry = result.resources[0];
    const firstUrl = new URL(firstEntry.url, harness.scope).href;
    harness.network.set(firstUrl, Buffer.from("network tampered"));
    const reply = { postMessage: vi.fn() };

    await harness.dispatch("message", {
      data: { type: "REPAIR_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_REPAIR_RESULT",
      ready: false,
      buildId: result.buildId,
      error: "PWA_RESOURCE_MISMATCH: ./assets/app.js",
    });

    const currentCache = await harness.caches.open(result.cacheName);
    const response = await currentCache.match(firstUrl);
    expect(await response.text()).toBe("console.log('counter');\n");
    expect(await harness.caches.keys()).toEqual([result.cacheName]);
  });

  test("REPAIR_CACHE replaces an incomplete cache only after a verified staging cache exists", async () => {
    const { root, dist } = await fixture();
    const result = await generateServiceWorker({
      projectRoot: root,
      distDirectory: dist,
      appVersion: "1.0.0",
    });
    const worker = await readFile(path.join(dist, "sw.js"), "utf8");
    const harness = await workerHarness(worker, result, dist);
    await harness.dispatch("install");

    const damagedEntry = result.resources[0];
    const damagedUrl = new URL(damagedEntry.url, harness.scope).href;
    const currentCache = await harness.caches.open(result.cacheName);
    await currentCache.put(damagedUrl, new Response("damaged", { status: 200 }));
    const reply = { postMessage: vi.fn() };

    await harness.dispatch("message", {
      data: { type: "REPAIR_CACHE", buildId: result.buildId },
      ports: [reply],
    });
    expect(reply.postMessage).toHaveBeenLastCalledWith({
      type: "CACHE_REPAIR_RESULT",
      ready: true,
      buildId: result.buildId,
      error: null,
    });

    const repaired = await currentCache.match(damagedUrl);
    expect(await repaired.text()).toBe("console.log('counter');\n");
    expect(await harness.caches.keys()).toEqual([result.cacheName]);
  });
});
