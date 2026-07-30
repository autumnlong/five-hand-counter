import { createInitialCore, transition } from "../domain/state-machine.js";
import { createCsvExport, createJsonExport } from "../infrastructure/export-service.js";
import { STORAGE_KEY } from "../infrastructure/local-storage-repository.js";
import { createInputGate } from "./input-gate.js";
import { createViewModel } from "./view-model.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function compactTimestamp(iso) {
  return iso.slice(0, 19).replaceAll("-", "").replaceAll(":", "") + "Z";
}

function initialRuntime() {
  return {
    core: null,
    lastCommittedRaw: null,
    lastSavedAt: null,
    saveStatus: "protected",
    dataStatus: "missing",
    pwaStatus: "checking",
    view: "counter",
    inputLockedUntil: 0,
    userMessage: null,
    settingsMessage: "",
    protectionReason: null,
    protectedRaw: null,
    lastGoodRaw: null,
    recoveries: [],
  };
}

export function createController(dependencies) {
  const {
    repository,
    wallClock,
    monotonicClock,
    idGenerator,
    pwaClient,
    fileDelivery,
    soundPlayer,
    renderer,
    appVersion,
    inputLockMs = 400,
  } = dependencies;
  const runtime = initialRuntime();
  const gate = createInputGate(monotonicClock, inputLockMs);

  function render() {
    runtime.inputLockedUntil = gate.getLockedUntil();
    renderer.render(createViewModel(runtime));
  }

  function safeNow() {
    const value = wallClock.nowIso();
    if (typeof value !== "string"
        || Number.isNaN(Date.parse(value))
        || new Date(value).toISOString() !== value) {
      throw new Error("INVALID_CLOCK");
    }
    return value;
  }

  function safeIds(count) {
    const ids = [];
    for (let index = 0; index < count; index += 1) {
      const id = idGenerator.generate();
      if (!UUID_PATTERN.test(id)) {
        const error = new Error("ID_GENERATION_FAILED");
        error.code = "ID_GENERATION_FAILED";
        throw error;
      }
      ids.push(id);
    }
    return ids;
  }

  function prepareLockedAction({ idCount = 0, needsTime = true } = {}) {
    const inspection = gate.inspect();
    if (!inspection.accepted) {
      return { ok: false, code: "INPUT_LOCKED" };
    }
    let occurredAt;
    let ids;
    try {
      occurredAt = needsTime ? safeNow() : null;
      ids = safeIds(idCount);
    } catch {
      return { ok: false, code: "ID_GENERATION_FAILED" };
    }
    if (!gate.acquireAt(inspection.now)) {
      return { ok: false, code: "INPUT_LOCKED" };
    }
    runtime.inputLockedUntil = gate.getLockedUntil();
    return { ok: true, occurredAt, ids };
  }

  function mutationBlocked() {
    return runtime.core === null
      || runtime.saveStatus === "conflict"
      || runtime.saveStatus === "protected";
  }

  function handlePersistentFailure(result, keepCandidate) {
    if (result.code === "STORAGE_CONFLICT") {
      runtime.saveStatus = "conflict";
      runtime.userMessage = "数据已在另一页面改变，请重新加载。";
      return;
    }
    if (result.code === "ROLLBACK_FAILED") {
      runtime.saveStatus = "protected";
      runtime.dataStatus = "corrupt";
      runtime.protectionReason = "ROLLBACK_FAILED";
      runtime.lastGoodRaw ??= runtime.lastCommittedRaw;
      runtime.userMessage = "本地数据状态不确定，已冻结修改。";
      return;
    }
    if (keepCandidate) {
      runtime.saveStatus = "unsaved";
      runtime.userMessage = "未保存，刷新会丢失。";
    }
  }

  function persistCore(core, { keepCandidate = true, savedAt = null } = {}) {
    let commitTime;
    try {
      commitTime = savedAt || safeNow();
    } catch {
      const result = { ok: false, code: "STORAGE_UNAVAILABLE" };
      handlePersistentFailure(result, keepCandidate);
      return result;
    }
    const result = repository.commit(core, {
      savedAt: commitTime,
      expectedRaw: runtime.lastCommittedRaw,
    });
    if (result.ok) {
      runtime.lastCommittedRaw = result.raw;
      runtime.lastSavedAt = result.savedAt;
      runtime.saveStatus = "saved";
      runtime.dataStatus = "healthy";
      runtime.userMessage = null;
    } else {
      handlePersistentFailure(result, keepCandidate);
    }
    return result;
  }

  function refreshRecoveries() {
    const listed = repository.listRecoveries();
    runtime.recoveries = listed.ok ? listed.recoveries : [];
    if (!listed.ok && runtime.core) {
      runtime.settingsMessage = "无法读取隔离副本。";
    }
  }

  function createFreshCore() {
    const occurredAt = safeNow();
    const [sessionId, eventId] = safeIds(2);
    return createInitialCore({
      occurredAt,
      sessionId,
      eventIds: [eventId],
    });
  }

  function start() {
    const loaded = repository.load();
    if (loaded.status === "ok") {
      runtime.core = loaded.core;
      runtime.lastCommittedRaw = loaded.raw;
      runtime.lastSavedAt = loaded.savedAt;
      runtime.saveStatus = "saved";
      runtime.dataStatus = "healthy";
    } else if (loaded.status === "protected") {
      runtime.core = null;
      runtime.saveStatus = "protected";
      runtime.dataStatus = loaded.reason === "UNSUPPORTED_SCHEMA" ? "unsupported" : "corrupt";
      runtime.protectionReason = loaded.reason;
      runtime.protectedRaw = loaded.raw;
      runtime.lastGoodRaw = loaded.lastGoodRaw;
      refreshRecoveries();
    } else {
      let fresh;
      try {
        fresh = createFreshCore();
      } catch {
        runtime.protectionReason = "ID_GENERATION_FAILED";
        runtime.dataStatus = "unavailable";
        render();
        return { ok: false, code: "ID_GENERATION_FAILED" };
      }
      if (!fresh.ok) {
        runtime.protectionReason = fresh.code;
        runtime.dataStatus = "unavailable";
        render();
        return fresh;
      }
      runtime.core = fresh.core;
      runtime.lastCommittedRaw = null;
      runtime.lastSavedAt = null;
      runtime.saveStatus = "unsaved";
      runtime.dataStatus = loaded.status === "unavailable" ? "unavailable" : "missing";
      runtime.userMessage = loaded.status === "unavailable"
        ? "本地存储不可用；当前只在内存中计数。"
        : null;
      if (loaded.status === "missing") {
        persistCore(runtime.core);
      }
    }
    render();

    if (pwaClient?.start) {
      pwaClient.subscribe?.((status) => {
        runtime.pwaStatus = typeof status === "string" ? status : status.state;
        render();
      });
      Promise.resolve(pwaClient.start()).catch(() => {
        runtime.pwaStatus = "error";
        render();
      });
    }
    return { ok: true };
  }

  function applyEventCommand(type) {
    if (mutationBlocked()) {
      return { ok: false, code: "MUTATION_BLOCKED" };
    }
    if (type === "undo" && runtime.core.activeSession.completedHands === 0) {
      return { ok: false, code: "UNDO_AT_ZERO" };
    }
    const prepared = prepareLockedAction({ idCount: 1 });
    if (!prepared.ok) {
      return prepared;
    }
    const result = transition(runtime.core, { type }, {
      occurredAt: prepared.occurredAt,
      eventIds: prepared.ids,
    });
    if (!result.ok) {
      render();
      return result;
    }
    runtime.core = result.core;
    runtime.userMessage = null;
    render();
    if (type === "advance") {
      renderer.flashAdvance?.();
    }
    if (type === "advance" && runtime.core.settings.soundEnabled) {
      void soundPlayer.playAdvanceTone();
    }
    persistCore(runtime.core);
    render();
    return result;
  }

  function setSound(enabled) {
    if (mutationBlocked()) {
      return { ok: false, code: "MUTATION_BLOCKED" };
    }
    if (runtime.core.settings.soundEnabled === enabled) {
      return { ok: false, code: "NO_CHANGE" };
    }
    const prepared = prepareLockedAction({ needsTime: false });
    if (!prepared.ok) {
      render();
      return prepared;
    }
    const result = transition(runtime.core, { type: "setSound", enabled });
    if (!result.ok) {
      return result;
    }
    runtime.core = result.core;
    render();
    persistCore(runtime.core);
    render();
    return result;
  }

  function retrySave() {
    if (runtime.core === null || runtime.saveStatus !== "unsaved") {
      return { ok: false, code: "NO_CHANGE" };
    }
    const prepared = prepareLockedAction();
    if (!prepared.ok) {
      return prepared;
    }
    const result = persistCore(runtime.core, { savedAt: prepared.occurredAt });
    render();
    return result;
  }

  function startNewSession() {
    if (mutationBlocked()) {
      return { ok: false, code: "MUTATION_BLOCKED" };
    }
    const prepared = prepareLockedAction({ idCount: 3 });
    if (!prepared.ok) {
      return prepared;
    }
    const candidate = transition(runtime.core, { type: "startNewSession" }, {
      occurredAt: prepared.occurredAt,
      sessionId: prepared.ids[0],
      eventIds: [prepared.ids[1], prepared.ids[2]],
    });
    if (!candidate.ok) {
      render();
      return candidate;
    }
    const result = persistCore(candidate.core, {
      keepCandidate: false,
      savedAt: prepared.occurredAt,
    });
    if (result.ok) {
      runtime.core = candidate.core;
      runtime.view = "counter";
      runtime.settingsMessage = "已归档上一场，并开始新场。";
    } else if (result.code !== "STORAGE_CONFLICT" && result.code !== "ROLLBACK_FAILED") {
      runtime.settingsMessage = "无法新开场，旧场次保持不变。";
    }
    render();
    return result;
  }

  async function exportData(format) {
    if (!runtime.core) {
      return { ok: false, code: "MUTATION_BLOCKED" };
    }
    if (runtime.saveStatus === "unsaved") {
      runtime.settingsMessage = "导出的是当前内存状态，刷新仍可能丢失。";
      render();
    }
    let artifact;
    try {
      const exportedAt = safeNow();
      artifact = format === "json"
        ? createJsonExport(runtime.core, { exportedAt, appVersion })
        : createCsvExport(runtime.core, { exportedAt });
    } catch {
      runtime.settingsMessage = "导出失败，请重试。";
      render();
      return { ok: false, code: "EXPORT_FAILED" };
    }
    const result = await fileDelivery.deliver(artifact);
    runtime.settingsMessage = result.ok
      ? "导出完成。"
      : result.code === "SHARE_CANCELLED" ? "已取消导出。" : "导出失败，请重试。";
    render();
    return result;
  }

  async function prepareOffline() {
    if (!pwaClient?.prepareOffline) {
      runtime.settingsMessage = "当前浏览器不支持离线准备。";
      render();
      return { ok: false, code: "PWA_UNSUPPORTED" };
    }
    runtime.settingsMessage = "正在准备离线内容，请保持联网。";
    render();
    try {
      const status = await pwaClient.prepareOffline();
      if (status?.state === "ready") {
        runtime.settingsMessage = "离线内容已准备完成。";
        render();
        return { ok: true };
      }
      runtime.settingsMessage = "离线内容尚未准备完成，请保持联网后重试。";
      render();
      return { ok: false, code: status?.reason ?? "PWA_REPAIR_FAILED" };
    } catch {
      runtime.settingsMessage = "离线内容尚未准备完成，请保持联网后重试。";
      render();
      return { ok: false, code: "PWA_REPAIR_FAILED" };
    }
  }

  async function downloadRecovery(recoveryId) {
    const recovery = runtime.recoveries.find((item) => item.recoveryId === recoveryId);
    if (!recovery) {
      return { ok: false, code: "RECOVERY_NOT_FOUND" };
    }
    const extension = recovery.valid ? "json" : "txt";
    const result = await fileDelivery.deliver({
      filename: `five-hand-counter-recovery-${recoveryId}.${extension}`,
      mimeType: recovery.valid ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
      text: recovery.raw,
    });
    runtime.settingsMessage = result.ok
      ? "隔离副本导出完成。"
      : result.code === "SHARE_CANCELLED" ? "已取消导出。" : "导出失败，请重试。";
    render();
    return result;
  }

  async function downloadProtectedRaw() {
    const raw = runtime.protectedRaw ?? runtime.lastGoodRaw;
    if (typeof raw !== "string") {
      return { ok: false, code: "RECOVERY_NOT_FOUND" };
    }
    const inspected = repository.inspectRaw(raw);
    const valid = inspected.ok;
    const result = await fileDelivery.deliver({
      filename: `five-hand-counter-protected-${compactTimestamp(safeNow())}.${valid ? "json" : "txt"}`,
      mimeType: valid ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
      text: raw,
    });
    runtime.settingsMessage = result.ok
      ? "受保护原文导出完成。"
      : result.code === "SHARE_CANCELLED" ? "已取消导出。" : "导出失败，请重试。";
    render();
    return result;
  }

  function replaceProtected() {
    if (runtime.core !== null || runtime.saveStatus !== "protected") {
      return { ok: false, code: "NO_CHANGE" };
    }
    const prepared = prepareLockedAction({ idCount: 3 });
    if (!prepared.ok) {
      return prepared;
    }
    const fresh = createInitialCore({
      occurredAt: prepared.occurredAt,
      sessionId: prepared.ids[0],
      eventIds: [prepared.ids[1]],
    });
    if (!fresh.ok) {
      return fresh;
    }
    const recoveryId = `${compactTimestamp(prepared.occurredAt)}--${prepared.ids[2]}`;
    const result = repository.replaceProtectedState(fresh.core, {
      savedAt: prepared.occurredAt,
      expectedRaw: runtime.protectedRaw,
      lastGoodRaw: runtime.lastGoodRaw,
      recoveryId,
    });
    if (result.ok) {
      runtime.core = fresh.core;
      runtime.lastCommittedRaw = result.raw;
      runtime.lastSavedAt = result.savedAt;
      runtime.saveStatus = "saved";
      runtime.dataStatus = "healthy";
      runtime.protectionReason = null;
      runtime.protectedRaw = null;
      runtime.lastGoodRaw = null;
      runtime.view = "counter";
      runtime.userMessage = null;
      refreshRecoveries();
    } else {
      runtime.protectionReason = result.code;
    }
    render();
    return result;
  }

  function restoreRecovery(recoveryId) {
    if (runtime.saveStatus === "conflict") {
      return { ok: false, code: "STORAGE_CONFLICT" };
    }
    const recovery = runtime.recoveries.find((item) => item.recoveryId === recoveryId);
    if (!recovery?.valid) {
      return { ok: false, code: "INVALID_RECOVERY" };
    }
    const prepared = prepareLockedAction({ idCount: 1 });
    if (!prepared.ok) {
      return prepared;
    }
    const currentRecoveryId = `${compactTimestamp(prepared.occurredAt)}--${prepared.ids[0]}`;
    const result = repository.restoreRecovery(recoveryId, {
      expectedRaw: runtime.lastCommittedRaw ?? runtime.protectedRaw,
      currentRecoveryId,
    });
    if (result.ok) {
      runtime.core = result.core;
      runtime.lastCommittedRaw = result.raw;
      runtime.lastSavedAt = result.savedAt;
      runtime.saveStatus = "saved";
      runtime.dataStatus = "healthy";
      runtime.protectionReason = null;
      runtime.protectedRaw = null;
      runtime.lastGoodRaw = null;
      runtime.view = "counter";
      runtime.settingsMessage = "隔离副本已恢复。";
      refreshRecoveries();
    } else {
      handlePersistentFailure(result, false);
      runtime.settingsMessage = "恢复失败，当前数据保持不变。";
    }
    render();
    return result;
  }

  function dispatch(action) {
    switch (action?.type) {
      case "advance":
      case "undo":
        return applyEventCommand(action.type);
      case "setSound":
        return setSound(action.enabled);
      case "retrySave":
        return retrySave();
      case "startNewSession":
        return startNewSession();
      case "openSettings":
        runtime.view = "settings";
        runtime.settingsMessage = "";
        refreshRecoveries();
        render();
        return { ok: true };
      case "closeSettings":
        runtime.view = "counter";
        render();
        return { ok: true };
      case "exportJson":
        return exportData("json");
      case "exportCsv":
        return exportData("csv");
      case "prepareOffline":
        return prepareOffline();
      case "downloadRecovery":
        return downloadRecovery(action.recoveryId);
      case "downloadProtectedRaw":
        return downloadProtectedRaw();
      case "replaceProtected":
        return replaceProtected();
      case "restoreRecovery":
        return restoreRecovery(action.recoveryId);
      case "externalStorageChange":
        if (action.key === STORAGE_KEY && action.newValue !== runtime.lastCommittedRaw) {
          runtime.saveStatus = "conflict";
          runtime.userMessage = "数据已在另一页面改变，请重新加载。";
          render();
        }
        return { ok: true };
      default:
        return { ok: false, code: "UNKNOWN_ACTION" };
    }
  }

  return Object.freeze({
    start,
    dispatch,
    getRuntimeState: () => ({ ...runtime }),
  });
}
