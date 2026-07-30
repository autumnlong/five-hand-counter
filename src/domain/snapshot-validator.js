const SNAPSHOT_KEYS = [
  "schemaVersion",
  "appVersion",
  "savedAt",
  "settings",
  "activeSession",
  "archivedSessions",
];
const CORE_KEYS = ["settings", "activeSession", "archivedSessions"];
const SETTINGS_KEYS = ["soundEnabled"];
const SESSION_KEYS = [
  "id",
  "startedAt",
  "updatedAt",
  "endedAt",
  "endReason",
  "completedHands",
  "events",
];
const EVENT_KEYS = [
  "eventId",
  "type",
  "occurredAt",
  "beforeCompletedHands",
  "afterCompletedHands",
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const EVENT_TYPES = new Set(["session_start", "advance", "undo", "session_end"]);

function failure(path, detail = "INVALID_SNAPSHOT") {
  return { ok: false, code: "INVALID_SNAPSHOT", path, detail };
}

function hasExactKeys(value, expected) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length
    && actual.every((key, index) => key === sortedExpected[index]);
}

function isCanonicalIso(value) {
  if (typeof value !== "string") {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateSettings(settings, path) {
  if (!hasExactKeys(settings, SETTINGS_KEYS)) {
    return failure(path, "INVALID_FIELDS");
  }
  return typeof settings.soundEnabled === "boolean"
    ? { ok: true }
    : failure(`${path}.soundEnabled`, "INVALID_BOOLEAN");
}

function validateEvent(event, path) {
  if (!hasExactKeys(event, EVENT_KEYS)) {
    return failure(path, "INVALID_FIELDS");
  }
  if (!UUID_PATTERN.test(event.eventId)) {
    return failure(`${path}.eventId`, "INVALID_UUID");
  }
  if (!EVENT_TYPES.has(event.type)) {
    return failure(`${path}.type`, "UNKNOWN_EVENT");
  }
  if (!isCanonicalIso(event.occurredAt)) {
    return failure(`${path}.occurredAt`, "INVALID_ISO_TIME");
  }
  if (!isCount(event.beforeCompletedHands)) {
    return failure(`${path}.beforeCompletedHands`, "INVALID_COUNT");
  }
  if (!isCount(event.afterCompletedHands)) {
    return failure(`${path}.afterCompletedHands`, "INVALID_COUNT");
  }

  const before = event.beforeCompletedHands;
  const after = event.afterCompletedHands;
  const validTransition = (
    (event.type === "session_start" && before === 0 && after === 0)
    || (event.type === "advance" && after === before + 1)
    || (event.type === "undo" && before > 0 && after === before - 1)
    || (event.type === "session_end" && after === before)
  );
  return validTransition ? { ok: true } : failure(path, "INVALID_EVENT_TRANSITION");
}

function validateSession(session, archived, path) {
  if (!hasExactKeys(session, SESSION_KEYS)) {
    return failure(path, "INVALID_FIELDS");
  }
  if (!UUID_PATTERN.test(session.id)) {
    return failure(`${path}.id`, "INVALID_UUID");
  }
  if (!isCanonicalIso(session.startedAt)) {
    return failure(`${path}.startedAt`, "INVALID_ISO_TIME");
  }
  if (!isCanonicalIso(session.updatedAt)) {
    return failure(`${path}.updatedAt`, "INVALID_ISO_TIME");
  }
  if (!isCount(session.completedHands)) {
    return failure(`${path}.completedHands`, "INVALID_COUNT");
  }
  if (!Array.isArray(session.events) || session.events.length === 0) {
    return failure(`${path}.events`, "INVALID_EVENTS");
  }

  for (let index = 0; index < session.events.length; index += 1) {
    const result = validateEvent(session.events[index], `${path}.events[${index}]`);
    if (!result.ok) {
      return result;
    }
  }

  const first = session.events[0];
  const last = session.events.at(-1);
  if (first.type !== "session_start" || first.occurredAt !== session.startedAt) {
    return failure(`${path}.events[0]`, "INVALID_SESSION_START");
  }
  if (session.events.filter((item) => item.type === "session_start").length !== 1) {
    return failure(`${path}.events`, "DUPLICATE_SESSION_START");
  }

  for (let index = 1; index < session.events.length; index += 1) {
    const previous = session.events[index - 1];
    const current = session.events[index];
    if (current.beforeCompletedHands !== previous.afterCompletedHands) {
      return failure(`${path}.events[${index}]`, "BROKEN_EVENT_CHAIN");
    }
    if (Date.parse(current.occurredAt) < Date.parse(previous.occurredAt)) {
      return failure(`${path}.events[${index}].occurredAt`, "TIME_MOVED_BACKWARDS");
    }
  }

  if (Date.parse(session.updatedAt) < Date.parse(session.startedAt)
      || session.updatedAt !== last.occurredAt
      || session.completedHands !== last.afterCompletedHands) {
    return failure(path, "INCONSISTENT_SESSION_SNAPSHOT");
  }

  const endEvents = session.events.filter((item) => item.type === "session_end");
  if (archived) {
    if (!isCanonicalIso(session.endedAt)
        || session.endReason !== "user_new_session"
        || endEvents.length !== 1
        || last.type !== "session_end"
        || session.endedAt !== last.occurredAt
        || session.updatedAt !== session.endedAt) {
      return failure(path, "INVALID_ARCHIVED_SESSION");
    }
  } else if (session.endedAt !== null
      || session.endReason !== null
      || endEvents.length !== 0) {
    return failure(path, "INVALID_ACTIVE_SESSION");
  }

  return { ok: true };
}

function validateCoreInternal(core, path = "$") {
  if (!hasExactKeys(core, CORE_KEYS)) {
    return failure(path, "INVALID_FIELDS");
  }
  const settingsResult = validateSettings(core.settings, `${path}.settings`);
  if (!settingsResult.ok) {
    return settingsResult;
  }
  const activeResult = validateSession(core.activeSession, false, `${path}.activeSession`);
  if (!activeResult.ok) {
    return activeResult;
  }
  if (!Array.isArray(core.archivedSessions)) {
    return failure(`${path}.archivedSessions`, "INVALID_ARRAY");
  }
  for (let index = 0; index < core.archivedSessions.length; index += 1) {
    const result = validateSession(
      core.archivedSessions[index],
      true,
      `${path}.archivedSessions[${index}]`,
    );
    if (!result.ok) {
      return result;
    }
  }

  const sessions = [core.activeSession, ...core.archivedSessions];
  const sessionIds = sessions.map((session) => session.id);
  const eventIds = sessions.flatMap((session) => session.events.map((item) => item.eventId));
  if (new Set(sessionIds).size !== sessionIds.length) {
    return failure(path, "DUPLICATE_SESSION_ID");
  }
  if (new Set(eventIds).size !== eventIds.length) {
    return failure(path, "DUPLICATE_EVENT_ID");
  }
  return { ok: true, value: core };
}

export function validateCore(core) {
  return validateCoreInternal(core);
}

export function validateSnapshot(value) {
  if (!hasExactKeys(value, SNAPSHOT_KEYS)) {
    return failure("$", "INVALID_FIELDS");
  }
  if (value.schemaVersion !== 1) {
    return failure("$.schemaVersion", "UNSUPPORTED_SCHEMA");
  }
  if (typeof value.appVersion !== "string" || !SEMVER_PATTERN.test(value.appVersion)) {
    return failure("$.appVersion", "INVALID_SEMVER");
  }
  if (!isCanonicalIso(value.savedAt)) {
    return failure("$.savedAt", "INVALID_ISO_TIME");
  }
  const core = {
    settings: value.settings,
    activeSession: value.activeSession,
    archivedSessions: value.archivedSessions,
  };
  const coreResult = validateCoreInternal(core);
  return coreResult.ok ? { ok: true, value } : coreResult;
}

export function decodeSnapshot(raw) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, code: "INVALID_JSON", path: "$" };
  }
  if (value !== null
      && typeof value === "object"
      && Object.hasOwn(value, "schemaVersion")
      && value.schemaVersion !== 1) {
    return { ok: false, code: "UNSUPPORTED_SCHEMA", path: "$.schemaVersion" };
  }
  return validateSnapshot(value);
}

export function buildPersistedSnapshot(core, metadata) {
  const coreResult = validateCore(core);
  if (!coreResult.ok) {
    return coreResult;
  }
  const value = {
    schemaVersion: 1,
    appVersion: metadata?.appVersion,
    savedAt: metadata?.savedAt,
    settings: core.settings,
    activeSession: core.activeSession,
    archivedSessions: core.archivedSessions,
  };
  return validateSnapshot(value).ok
    ? { ok: true, value }
    : validateSnapshot(value);
}

export const snapshotInternals = Object.freeze({
  isCanonicalIso,
  UUID_PATTERN,
  SEMVER_PATTERN,
});
