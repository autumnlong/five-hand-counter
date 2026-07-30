import { describe, expect, test, vi } from "vitest";

import { createPwaClient } from "../../src/infrastructure/pwa-client.js";

const PAGE_BUILD_ID = "a".repeat(64);

class FakePort {
  constructor() {
    this.onmessage = null;
    this.onmessageerror = null;
    this.peer = null;
  }

  close() {}

  start() {}

  postMessage(data) {
    queueMicrotask(() => this.peer?.onmessage?.({ data }));
  }
}

class FakeMessageChannel {
  constructor() {
    this.port1 = new FakePort();
    this.port2 = new FakePort();
    this.port1.peer = this.port2;
    this.port2.peer = this.port1;
  }
}

function responseMeta(buildId = PAGE_BUILD_ID) {
  return {
    ok: true,
    json: async () => ({ buildId, appVersion: "1.0.0" }),
  };
}

function serviceWorkerFixture(workerResponse, options = {}) {
  const listeners = new Map();
  const controller = options.controller === false ? null : {
    postMessage: vi.fn((message, ports) => {
      const response = typeof workerResponse === "function"
        ? workerResponse(message)
        : workerResponse;
      if (response !== null) {
        ports[0].postMessage(response);
      }
    }),
  };
  const registration = {
    waiting: options.waiting ? {} : null,
    installing: null,
    addEventListener: vi.fn(),
  };
  return {
    controller,
    register: vi.fn(async () => registration),
    addEventListener: vi.fn((type, listener) => listeners.set(type, listener)),
    removeEventListener: vi.fn((type) => listeners.delete(type)),
  };
}

function client(serviceWorker, fetchImpl, extra = {}) {
  return createPwaClient({
    serviceWorker,
    fetchImpl,
    MessageChannelCtor: FakeMessageChannel,
    timeoutMs: 20,
    ...extra,
  });
}

describe("PWA page/worker handshake", () => {
  test("reports ready only for a complete cache with the page buildId", async () => {
    const serviceWorker = serviceWorkerFixture({
      type: "CACHE_STATUS",
      ready: true,
      buildId: PAGE_BUILD_ID,
    });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));

    await expect(pwa.start()).resolves.toEqual({
      state: "ready",
      reason: null,
      buildId: PAGE_BUILD_ID,
    });
    expect(serviceWorker.register).toHaveBeenCalledWith("./sw.js", { scope: "./" });
    expect(serviceWorker.controller.postMessage).toHaveBeenCalledWith(
      { type: "VERIFY_CACHE", buildId: PAGE_BUILD_ID },
      expect.any(Array),
    );
    pwa.dispose();
  });

  test("rejects a worker from a different build", async () => {
    const serviceWorker = serviceWorkerFixture({
      type: "CACHE_STATUS",
      ready: true,
      buildId: "b".repeat(64),
    });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));

    await pwa.start();
    expect(pwa.getStatus()).toEqual({
      state: "not-ready",
      reason: "BUILD_ID_MISMATCH",
      buildId: PAGE_BUILD_ID,
    });
    pwa.dispose();
  });

  test("does not claim readiness before the page is controlled", async () => {
    const serviceWorker = serviceWorkerFixture(null, { controller: false });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));

    await pwa.start();
    expect(pwa.getStatus()).toEqual({
      state: "not-ready",
      reason: "NO_CONTROLLER",
      buildId: PAGE_BUILD_ID,
    });
    pwa.dispose();
  });

  test("reports a waiting update without activating it", async () => {
    const serviceWorker = serviceWorkerFixture({
      type: "CACHE_STATUS",
      ready: true,
      buildId: PAGE_BUILD_ID,
    }, { waiting: true });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));

    await pwa.start();
    expect(pwa.getStatus().state).toBe("update-waiting");
    expect(serviceWorker.register).toHaveBeenCalledTimes(1);
    pwa.dispose();
  });

  test("treats an unanswered cache verification as not ready", async () => {
    const serviceWorker = serviceWorkerFixture(null);
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()), { timeoutMs: 1 });

    await pwa.start();
    expect(pwa.getStatus().state).toBe("not-ready");
    expect(pwa.getStatus().reason).toBe("VERIFY_FAILED");
    pwa.dispose();
  });

  test("requests an atomic cache repair and becomes ready only after re-verification", async () => {
    const serviceWorker = serviceWorkerFixture((message) => {
      if (message.type === "REPAIR_CACHE") {
        return {
          type: "CACHE_REPAIR_RESULT",
          ready: true,
          buildId: PAGE_BUILD_ID,
          error: null,
        };
      }
      return {
        type: "CACHE_STATUS",
        ready: true,
        buildId: PAGE_BUILD_ID,
      };
    });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));
    const states = [];
    pwa.subscribe((status) => states.push(status.state));

    await pwa.start();
    await expect(pwa.prepareOffline()).resolves.toEqual({
      state: "ready",
      reason: null,
      buildId: PAGE_BUILD_ID,
    });
    expect(serviceWorker.controller.postMessage).toHaveBeenCalledWith(
      { type: "REPAIR_CACHE", buildId: PAGE_BUILD_ID },
      expect.any(Array),
    );
    expect(states).toContain("preparing");
    expect(serviceWorker.controller.postMessage).toHaveBeenCalledTimes(3);
    pwa.dispose();
  });

  test("keeps the page not ready when cache repair reports a verification failure", async () => {
    const serviceWorker = serviceWorkerFixture((message) => {
      if (message.type === "REPAIR_CACHE") {
        return {
          type: "CACHE_REPAIR_RESULT",
          ready: false,
          buildId: PAGE_BUILD_ID,
          error: "PWA_RESOURCE_MISMATCH: ./index.html",
        };
      }
      return {
        type: "CACHE_STATUS",
        ready: true,
        buildId: PAGE_BUILD_ID,
      };
    });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()));

    await pwa.start();
    await pwa.prepareOffline();
    expect(pwa.getStatus()).toEqual({
      state: "not-ready",
      reason: "PWA_RESOURCE_MISMATCH: ./index.html",
      buildId: PAGE_BUILD_ID,
    });
    pwa.dispose();
  });

  test("reports a repair timeout without claiming offline readiness", async () => {
    const serviceWorker = serviceWorkerFixture((message) => {
      if (message.type === "REPAIR_CACHE") {
        return null;
      }
      return {
        type: "CACHE_STATUS",
        ready: true,
        buildId: PAGE_BUILD_ID,
      };
    });
    const pwa = client(serviceWorker, vi.fn(async () => responseMeta()), {
      repairTimeoutMs: 1,
    });

    await pwa.start();
    await pwa.prepareOffline();
    expect(pwa.getStatus()).toEqual({
      state: "not-ready",
      reason: "REPAIR_TIMEOUT",
      buildId: PAGE_BUILD_ID,
    });
    pwa.dispose();
  });
});
