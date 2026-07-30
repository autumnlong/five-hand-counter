import { validateCore } from "./snapshot-validator.js";

function makeEvent(eventId, type, occurredAt, before, after) {
  return {
    eventId,
    type,
    occurredAt,
    beforeCompletedHands: before,
    afterCompletedHands: after,
  };
}

function normalizeTime(candidate, previous) {
  return Date.parse(candidate) >= Date.parse(previous) ? candidate : previous;
}

function contextEventId(context, index) {
  return Array.isArray(context?.eventIds) ? context.eventIds[index] : undefined;
}

function validContext(context, requiredEventIds = 1, requireSessionId = false) {
  return typeof context?.occurredAt === "string"
    && (!requireSessionId || typeof context?.sessionId === "string")
    && Array.isArray(context?.eventIds)
    && context.eventIds.length >= requiredEventIds;
}

function successfulTransition(core, effect) {
  return validateCore(core).ok
    ? { ok: true, core, effect }
    : { ok: false, code: "INVALID_CONTEXT" };
}

export function createInitialCore(context) {
  if (!validContext(context, 1, true)) {
    return { ok: false, code: "INVALID_CONTEXT" };
  }
  const start = makeEvent(contextEventId(context, 0), "session_start", context.occurredAt, 0, 0);
  const core = {
    settings: { soundEnabled: false },
    activeSession: {
      id: context.sessionId,
      startedAt: context.occurredAt,
      updatedAt: context.occurredAt,
      endedAt: null,
      endReason: null,
      completedHands: 0,
      events: [start],
    },
    archivedSessions: [],
  };
  const validation = validateCore(core);
  return validation.ok ? { ok: true, core, effect: "new-session" } : validation;
}

export function transition(core, command, context = {}) {
  const validation = validateCore(core);
  if (!validation.ok) {
    return { ok: false, code: "INVALID_CORE" };
  }
  if (!command || typeof command.type !== "string") {
    return { ok: false, code: "UNKNOWN_COMMAND" };
  }

  if (command.type === "setSound") {
    if (typeof command.enabled !== "boolean") {
      return { ok: false, code: "INVALID_SETTING" };
    }
    if (core.settings.soundEnabled === command.enabled) {
      return { ok: false, code: "NO_CHANGE" };
    }
    return successfulTransition({
        ...core,
        settings: { soundEnabled: command.enabled },
      }, "settings");
  }

  if (command.type === "undo" && core.activeSession.completedHands === 0) {
    return { ok: false, code: "UNDO_AT_ZERO" };
  }
  if (!validContext(
    context,
    command.type === "startNewSession" ? 2 : 1,
    command.type === "startNewSession",
  )) {
    return { ok: false, code: "INVALID_CONTEXT" };
  }

  const active = core.activeSession;
  const occurredAt = normalizeTime(context.occurredAt, active.updatedAt);
  if (command.type === "advance" || command.type === "undo") {
    const before = active.completedHands;
    const after = command.type === "advance" ? before + 1 : before - 1;
    const nextEvent = makeEvent(
      contextEventId(context, 0),
      command.type,
      occurredAt,
      before,
      after,
    );
    return successfulTransition({
        ...core,
        activeSession: {
          ...active,
          updatedAt: occurredAt,
          completedHands: after,
          events: [...active.events, nextEvent],
        },
      }, command.type);
  }

  if (command.type === "startNewSession") {
    const endEvent = makeEvent(
      contextEventId(context, 0),
      "session_end",
      occurredAt,
      active.completedHands,
      active.completedHands,
    );
    const archived = {
      ...active,
      updatedAt: occurredAt,
      endedAt: occurredAt,
      endReason: "user_new_session",
      events: [...active.events, endEvent],
    };
    const startEvent = makeEvent(
      contextEventId(context, 1),
      "session_start",
      occurredAt,
      0,
      0,
    );
    const nextActive = {
      id: context.sessionId,
      startedAt: occurredAt,
      updatedAt: occurredAt,
      endedAt: null,
      endReason: null,
      completedHands: 0,
      events: [startEvent],
    };
    return successfulTransition({
        settings: core.settings,
        activeSession: nextActive,
        archivedSessions: [...core.archivedSessions, archived],
      }, "new-session");
  }

  return { ok: false, code: "UNKNOWN_COMMAND" };
}
