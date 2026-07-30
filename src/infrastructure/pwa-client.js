const BUILD_ID_PATTERN = /^[a-f0-9]{64}$/;
const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_REPAIR_TIMEOUT_MS = 15000;

function validBuildMetadata(value) {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).sort().join(",") === "appVersion,buildId"
    && typeof value.appVersion === "string"
    && value.appVersion.length > 0
    && typeof value.buildId === "string"
    && BUILD_ID_PATTERN.test(value.buildId);
}

export function createPwaClient(options = {}) {
  const serviceWorker = options.serviceWorker
    ?? globalThis.navigator?.serviceWorker
    ?? null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const MessageChannelCtor = options.MessageChannelCtor ?? globalThis.MessageChannel;
  const metaUrl = options.metaUrl ?? "./build-meta.json";
  const workerUrl = options.workerUrl ?? "./sw.js";
  const scope = options.scope ?? "./";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const repairTimeoutMs = options.repairTimeoutMs
    ?? Math.max(timeoutMs, DEFAULT_REPAIR_TIMEOUT_MS);
  const listeners = new Set();
  let status = Object.freeze({ state: "checking", reason: null, buildId: null });
  let buildMetadata = null;
  let registration = null;
  let disposed = false;
  let preparingPromise = null;

  function emit(state, reason = null) {
    status = Object.freeze({
      state,
      reason,
      buildId: buildMetadata?.buildId ?? null,
    });
    for (const listener of listeners) {
      listener(status);
    }
    return status;
  }

  async function loadBuildMetadata() {
    if (typeof fetchImpl !== "function") {
      throw new Error("PWA_FETCH_UNAVAILABLE");
    }
    const response = await fetchImpl(metaUrl, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response?.ok) {
      throw new Error("PWA_BUILD_META_UNAVAILABLE");
    }
    const value = await response.json();
    if (!validBuildMetadata(value)) {
      throw new Error("PWA_BUILD_META_INVALID");
    }
    return Object.freeze({ ...value });
  }

  function askController(controller, message, requestTimeoutMs = timeoutMs) {
    return new Promise((resolve) => {
      if (typeof MessageChannelCtor !== "function") {
        resolve(null);
        return;
      }
      const channel = new MessageChannelCtor();
      let settled = false;
      const finish = (value) => {
        if (settled) {
          return;
        }
        settled = true;
        globalThis.clearTimeout(timer);
        channel.port1.close?.();
        channel.port2.close?.();
        resolve(value);
      };
      const timer = globalThis.setTimeout(() => finish(null), requestTimeoutMs);
      channel.port1.onmessage = (event) => finish(event.data);
      channel.port1.onmessageerror = () => finish(null);
      channel.port1.start?.();
      try {
        controller.postMessage(
          message,
          [channel.port2],
        );
      } catch {
        finish(null);
      }
    });
  }

  async function verify() {
    if (disposed) {
      return status;
    }
    const controller = serviceWorker?.controller;
    if (!controller) {
      return emit("not-ready", "NO_CONTROLLER");
    }
    if (!buildMetadata) {
      return emit("not-ready", "NO_BUILD_META");
    }

    const response = await askController(controller, {
      type: "VERIFY_CACHE",
      buildId: buildMetadata.buildId,
    });
    if (!response || response.type !== "CACHE_STATUS") {
      return emit("not-ready", "VERIFY_FAILED");
    }
    if (response.buildId !== buildMetadata.buildId) {
      return emit("not-ready", "BUILD_ID_MISMATCH");
    }
    if (response.ready !== true) {
      return emit("not-ready", "CACHE_INCOMPLETE");
    }
    return emit("ready");
  }

  async function prepareOffline() {
    if (disposed) {
      return status;
    }
    if (preparingPromise) {
      return preparingPromise;
    }

    preparingPromise = (async () => {
      try {
        if (!buildMetadata) {
          buildMetadata = await loadBuildMetadata();
        }
        const controller = serviceWorker?.controller;
        if (!controller) {
          return emit("not-ready", "NO_CONTROLLER");
        }

        emit("preparing");
        const response = await askController(controller, {
          type: "REPAIR_CACHE",
          buildId: buildMetadata.buildId,
        }, repairTimeoutMs);
        if (!response) {
          return emit("not-ready", "REPAIR_TIMEOUT");
        }
        if (response.type !== "CACHE_REPAIR_RESULT") {
          return emit("not-ready", "REPAIR_FAILED");
        }
        if (response.buildId !== buildMetadata.buildId) {
          return emit("not-ready", "BUILD_ID_MISMATCH");
        }
        if (response.ready !== true) {
          return emit("not-ready", response.error || "REPAIR_FAILED");
        }
        return verify();
      } catch (error) {
        return emit("not-ready", error?.message ?? "REPAIR_FAILED");
      } finally {
        preparingPromise = null;
      }
    })();
    return preparingPromise;
  }

  function watchInstallingWorker(worker) {
    if (!worker?.addEventListener) {
      return;
    }
    worker.addEventListener("statechange", () => {
      if (disposed) {
        return;
      }
      if (worker.state === "installed" && serviceWorker.controller) {
        emit("update-waiting");
      } else if (worker.state === "activated") {
        void verify();
      }
    });
  }

  function watchRegistration(value) {
    value.addEventListener?.("updatefound", () => {
      watchInstallingWorker(value.installing);
    });
    watchInstallingWorker(value.installing);
  }

  function handleControllerChange() {
    void verify();
  }

  async function start() {
    if (disposed) {
      return status;
    }
    if (!serviceWorker || typeof serviceWorker.register !== "function") {
      return emit("not-ready", "UNSUPPORTED");
    }

    emit("checking");
    try {
      buildMetadata = await loadBuildMetadata();
      registration = await serviceWorker.register(workerUrl, { scope });
      serviceWorker.addEventListener?.("controllerchange", handleControllerChange);
      watchRegistration(registration);
      await verify();
      if (registration.waiting && serviceWorker.controller && status.state === "ready") {
        emit("update-waiting");
      }
      return status;
    } catch (error) {
      return emit("error", error?.message ?? "PWA_START_FAILED");
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(status);
    return () => listeners.delete(listener);
  }

  function dispose() {
    disposed = true;
    serviceWorker?.removeEventListener?.("controllerchange", handleControllerChange);
    listeners.clear();
  }

  return {
    dispose,
    getStatus: () => status,
    prepareOffline,
    start,
    subscribe,
    verify,
  };
}
