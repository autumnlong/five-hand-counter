import { deriveCounter } from "../domain/counter.js";

const EVENT_LABELS = Object.freeze({
  session_start: "场次开始",
  advance: "完成一把",
  undo: "撤销一把",
  session_end: "场次结束",
});

function formatLocalTime(iso) {
  if (!iso) {
    return "";
  }
  return new Date(iso).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function historySession(session, active, index) {
  return {
    id: session.id,
    active,
    title: active ? "当前场次" : `历史场次 ${index + 1}`,
    summary: `已完成 ${session.completedHands} 把 · ${formatLocalTime(session.startedAt)}`,
    events: session.events.map((item) => ({
      id: item.eventId,
      occurredAt: item.occurredAt,
      timeLabel: formatLocalTime(item.occurredAt),
      typeLabel: EVENT_LABELS[item.type] || item.type,
      deltaLabel: `${item.beforeCompletedHands} → ${item.afterCompletedHands}`,
    })),
  };
}

function savePresentation(runtime) {
  if (runtime.saveStatus === "saved") {
    return {
      label: runtime.lastSavedAt ? `已保存 · ${formatLocalTime(runtime.lastSavedAt)}` : "已保存",
      state: "saved",
    };
  }
  if (runtime.saveStatus === "conflict") {
    return { label: "另一页面已修改", state: "conflict" };
  }
  if (runtime.saveStatus === "protected") {
    return { label: "数据保护中", state: "error" };
  }
  return { label: "未保存，刷新会丢失", state: "error" };
}

function pwaPresentation(status) {
  const labels = {
    checking: "检查离线状态",
    preparing: "正在准备离线内容",
    ready: "离线已就绪",
    "not-ready": "离线未就绪，需要联网完成准备",
    "update-waiting": "新版本将在下次启动使用",
    error: "离线未就绪",
  };
  return { label: labels[status] || labels.error, state: status };
}

export function createViewModel(runtime) {
  const protectedMode = runtime.core === null || runtime.saveStatus === "protected";
  const counter = runtime.core ? deriveCounter(runtime.core.activeSession.completedHands) : null;
  const conflict = runtime.saveStatus === "conflict";
  const save = savePresentation(runtime);
  const pwa = pwaPresentation(runtime.pwaStatus);
  const sessions = runtime.core && runtime.view === "settings"
    ? [
        historySession(runtime.core.activeSession, true, 0),
        ...[...runtime.core.archivedSessions]
          .reverse()
          .map((session, index) => historySession(session, false, index)),
      ]
    : [];

  let alert = runtime.userMessage;
  if (runtime.saveStatus === "unsaved") {
    alert = "未保存，刷新会丢失。后续有效操作会自动重试。";
  } else if (conflict) {
    alert = "数据已在另一页面改变，请重新加载。";
  }

  return {
    view: runtime.view,
    protectedMode,
    protectionReason: runtime.protectionReason,
    protectedDownloadAvailable: typeof runtime.protectedRaw === "string"
      || typeof runtime.lastGoodRaw === "string",
    protectedResetAllowed: runtime.core === null && runtime.saveStatus === "protected",
    counter,
    soundEnabled: runtime.core?.settings.soundEnabled || false,
    blocked: conflict || runtime.saveStatus === "protected",
    undoDisabled: !counter || counter.completedHands === 0 || conflict,
    retryVisible: runtime.saveStatus === "unsaved",
    save,
    pwa,
    pwaPreparing: runtime.pwaStatus === "preparing",
    alert,
    settingsMessage: runtime.settingsMessage,
    historySessions: sessions,
    historyEventCount: runtime.core
      ? [runtime.core.activeSession, ...runtime.core.archivedSessions]
          .reduce((total, session) => total + session.events.length, 0)
      : 0,
    recoveries: runtime.recoveries.map((item) => ({
      recoveryId: item.recoveryId,
      createdLabel: item.createdAt ? formatLocalTime(item.createdAt) : "时间未知",
      valid: item.valid,
      statusLabel: item.valid ? "可恢复" : "仅可下载",
    })),
  };
}
