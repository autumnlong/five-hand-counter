import { describe, expect, it, vi } from "vitest";

import { createController } from "../../src/application/controller.js";
import { uuid } from "../fixtures/core.js";

function harness(options = {}) {
  let monotonicNow = 0;
  let wallSecond = 0;
  let idNumber = 10;
  const models = [];
  const commits = [];
  const commitResults = [];
  const deliveries = [];
  const sounds = [];
  const repository = {
    load: () => options.loadResult ?? { status: "missing" },
    commit: (core, context) => {
      commits.push({ core, context, lastModel: models.at(-1) });
      const queued = commitResults.shift();
      if (queued) return queued;
      return {
        ok: true,
        raw: `raw-${commits.length}-${core.activeSession.completedHands}`,
        savedAt: context.savedAt,
      };
    },
    listRecoveries: () => ({ ok: true, recoveries: options.recoveries ?? [] }),
    replaceProtectedState: vi.fn(() => ({
      ok: true,
      raw: "fresh-protected-raw",
      savedAt: "2026-07-31T00:00:00.000Z",
    })),
    restoreRecovery: vi.fn(),
  };
  const idGenerator = {
    generate: () => {
      if (options.failId?.()) throw new Error("no crypto");
      return uuid(idNumber++);
    },
  };
  const controller = createController({
    repository,
    wallClock: {
      nowIso: () => new Date(Date.UTC(2026, 6, 31, 0, 0, wallSecond++)).toISOString(),
    },
    monotonicClock: { now: () => monotonicNow },
    idGenerator,
    pwaClient: options.pwaClient ?? {
      subscribe: (listener) => listener({ state: "not-ready" }),
      start: () => Promise.resolve(),
    },
    fileDelivery: {
      deliver: async (artifact) => {
        deliveries.push({ artifact, modelBeforeDelivery: models.at(-1) });
        return { ok: true, method: "download" };
      },
    },
    soundPlayer: {
      playAdvanceTone: async () => {
        sounds.push(true);
        return { ok: true };
      },
    },
    renderer: { render: (model) => models.push(model) },
    appVersion: "1.0.0",
    inputLockMs: 400,
  });

  return {
    controller,
    repository,
    models,
    commits,
    commitResults,
    deliveries,
    sounds,
    setMonotonic: (value) => { monotonicNow = value; },
  };
}

describe("application controller", () => {
  it("creates and persists a fresh session on first launch", () => {
    const test = harness();
    expect(test.controller.start()).toEqual({ ok: true });
    expect(test.commits).toHaveLength(1);
    expect(test.controller.getRuntimeState()).toMatchObject({
      saveStatus: "saved",
      dataStatus: "healthy",
    });
    expect(test.models.at(-1).counter).toMatchObject({
      completedHands: 0,
      showM: true,
      showZ: false,
    });
  });

  it("renders an accepted advance before saving, then suppresses locked input", () => {
    const test = harness();
    test.controller.start();
    test.setMonotonic(1000);
    const first = test.controller.dispatch({ type: "advance" });
    expect(first.ok).toBe(true);
    expect(test.commits.at(-1).lastModel.counter.completedHands).toBe(1);
    expect(test.controller.getRuntimeState().core.activeSession.completedHands).toBe(1);

    const commitCount = test.commits.length;
    const eventCount = test.controller.getRuntimeState().core.activeSession.events.length;
    expect(test.controller.dispatch({ type: "advance" })).toEqual({
      ok: false,
      code: "INPUT_LOCKED",
    });
    expect(test.commits).toHaveLength(commitCount);
    expect(test.controller.getRuntimeState().core.activeSession.events).toHaveLength(eventCount);

    test.setMonotonic(1400);
    expect(test.controller.dispatch({ type: "advance" }).ok).toBe(true);
    expect(test.controller.getRuntimeState().core.activeSession.completedHands).toBe(2);
  });

  it("does not acquire the input lock when ID generation fails", () => {
    let shouldFail = false;
    const test = harness({ failId: () => shouldFail });
    test.controller.start();
    test.setMonotonic(1000);
    shouldFail = true;
    expect(test.controller.dispatch({ type: "advance" })).toEqual({
      ok: false,
      code: "ID_GENERATION_FAILED",
    });
    expect(test.controller.getRuntimeState().inputLockedUntil).toBe(0);
    shouldFail = false;
    expect(test.controller.dispatch({ type: "advance" }).ok).toBe(true);
  });

  it("keeps unsaved in-memory events and retries the complete latest core", () => {
    const test = harness();
    test.controller.start();
    test.commitResults.push({ ok: false, code: "WRITE_FAILED" });
    test.setMonotonic(1000);
    test.controller.dispatch({ type: "advance" });
    expect(test.controller.getRuntimeState()).toMatchObject({ saveStatus: "unsaved" });
    expect(test.controller.getRuntimeState().core.activeSession.completedHands).toBe(1);

    test.commitResults.push({ ok: false, code: "WRITE_FAILED" });
    test.setMonotonic(1400);
    test.controller.dispatch({ type: "advance" });
    expect(test.controller.getRuntimeState().core.activeSession.completedHands).toBe(2);

    test.setMonotonic(1800);
    expect(test.controller.dispatch({ type: "retrySave" }).ok).toBe(true);
    expect(test.commits.at(-1).core.activeSession.completedHands).toBe(2);
    expect(test.controller.getRuntimeState().saveStatus).toBe("saved");
  });

  it("prepares offline content without changing the counter or event history", async () => {
    let notify = () => undefined;
    const prepareOffline = vi.fn(async () => {
      notify({ state: "preparing" });
      notify({ state: "ready" });
      return { state: "ready", reason: null };
    });
    const test = harness({
      pwaClient: {
        subscribe: (listener) => {
          notify = listener;
          listener({ state: "not-ready" });
        },
        start: () => Promise.resolve(),
        prepareOffline,
      },
    });
    test.controller.start();
    const before = structuredClone(test.controller.getRuntimeState().core);

    await expect(test.controller.dispatch({ type: "prepareOffline" })).resolves.toEqual({ ok: true });

    expect(prepareOffline).toHaveBeenCalledOnce();
    expect(test.controller.getRuntimeState().core).toEqual(before);
    expect(test.models.at(-1)).toMatchObject({
      pwa: { state: "ready", label: "离线已就绪" },
      settingsMessage: "离线内容已准备完成。",
    });
  });

  it("freezes into a non-resettable protection view when rollback cannot be verified", () => {
    const test = harness();
    test.controller.start();
    test.commitResults.push({ ok: false, code: "ROLLBACK_FAILED" });
    test.setMonotonic(1000);
    test.controller.dispatch({ type: "advance" });
    expect(test.controller.getRuntimeState()).toMatchObject({
      saveStatus: "protected",
      dataStatus: "corrupt",
      protectionReason: "ROLLBACK_FAILED",
    });
    expect(test.models.at(-1)).toMatchObject({
      protectedMode: true,
      protectedResetAllowed: false,
      protectedDownloadAvailable: true,
    });
    expect(test.controller.dispatch({ type: "advance" }).code).toBe("MUTATION_BLOCKED");
  });

  it("keeps the old in-memory session when new-session commit fails", () => {
    const test = harness();
    test.controller.start();
    test.setMonotonic(1000);
    test.controller.dispatch({ type: "advance" });
    const before = structuredClone(test.controller.getRuntimeState().core);
    test.commitResults.push({ ok: false, code: "WRITE_FAILED" });
    test.setMonotonic(1400);
    const result = test.controller.dispatch({ type: "startNewSession" });
    expect(result).toEqual({ ok: false, code: "WRITE_FAILED" });
    expect(test.controller.getRuntimeState().core).toEqual(before);
    expect(test.models.at(-1).settingsMessage).toBe("无法新开场，旧场次保持不变。");
  });

  it("freezes every persisted mutation after an external storage change", () => {
    const test = harness();
    test.controller.start();
    test.controller.dispatch({
      type: "externalStorageChange",
      key: "five-hand-counter:state:v1",
      newValue: "other-tab",
    });
    expect(test.controller.getRuntimeState().saveStatus).toBe("conflict");
    expect(test.controller.dispatch({ type: "advance" }).code).toBe("MUTATION_BLOCKED");
    expect(test.controller.dispatch({ type: "setSound", enabled: true }).code).toBe("MUTATION_BLOCKED");
    expect(test.controller.dispatch({ type: "startNewSession" }).code).toBe("MUTATION_BLOCKED");
  });

  it("shows the unsaved export warning before handing the file to the browser", async () => {
    const test = harness();
    test.controller.start();
    test.commitResults.push({ ok: false, code: "WRITE_FAILED" });
    test.setMonotonic(1000);
    test.controller.dispatch({ type: "advance" });
    const result = await test.controller.dispatch({ type: "exportJson" });
    expect(result.ok).toBe(true);
    expect(test.deliveries[0].modelBeforeDelivery.settingsMessage).toBe(
      "导出的是当前内存状态，刷新仍可能丢失。",
    );
    expect(JSON.parse(test.deliveries[0].artifact.text).activeSession.completedHands).toBe(1);
  });

  it("replaces protected data only after repository isolation succeeds", () => {
    const test = harness({
      loadResult: {
        status: "protected",
        reason: "INVALID_JSON",
        raw: "{bad",
        lastGoodRaw: null,
      },
    });
    test.controller.start();
    expect(test.models.at(-1).protectedMode).toBe(true);
    test.setMonotonic(1000);
    const result = test.controller.dispatch({ type: "replaceProtected" });
    expect(result.ok).toBe(true);
    expect(test.repository.replaceProtectedState).toHaveBeenCalledOnce();
    expect(test.controller.getRuntimeState()).toMatchObject({
      saveStatus: "saved",
      dataStatus: "healthy",
      protectionReason: null,
    });
    expect(test.models.at(-1).counter.completedHands).toBe(0);
  });
});
