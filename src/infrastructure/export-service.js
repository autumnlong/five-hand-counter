import { deriveCounter } from "../domain/counter.js";

export const JSON_MIME_TYPE = "application/json;charset=utf-8";
export const CSV_MIME_TYPE = "text/csv;charset=utf-8";

const CSV_HEADERS = Object.freeze([
  "sessionId",
  "sessionStartedAt",
  "sessionEndedAt",
  "eventId",
  "eventType",
  "occurredAt",
  "beforeCompletedHands",
  "afterCompletedHands",
  "currentHandAfter",
  "currentGroupAfter",
  "currentSlotAfter",
  "showMAfter",
  "showZAfter",
]);

function exportError(cause) {
  const error = new Error("EXPORT_FAILED", { cause });
  error.code = "EXPORT_FAILED";
  return error;
}

function normalizeExportedAt(value) {
  if (typeof value !== "string") {
    throw exportError(new TypeError("exportedAt must be an ISO 8601 string"));
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw exportError(new TypeError("exportedAt must be a valid date"));
  }
  return date.toISOString();
}

function filenameTimestamp(exportedAt) {
  return exportedAt.slice(0, 19).replaceAll("-", "").replaceAll(":", "") + "Z";
}

function assertCore(core) {
  if (!core || typeof core !== "object"
      || !core.settings || typeof core.settings !== "object"
      || !core.activeSession || typeof core.activeSession !== "object"
      || !Array.isArray(core.activeSession.events)
      || !Array.isArray(core.archivedSessions)
      || core.archivedSessions.some((session) => !Array.isArray(session?.events))) {
    throw exportError(new TypeError("core must be a validated CoreState"));
  }
}

function assertAppVersion(appVersion) {
  if (typeof appVersion !== "string" || appVersion.length === 0) {
    throw exportError(new TypeError("appVersion must be non-empty"));
  }
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Builds the complete JSON export from the current in-memory CoreState.
 */
export function createJsonExport(core, { exportedAt, appVersion }) {
  try {
    assertCore(core);
    assertAppVersion(appVersion);
    const normalizedExportedAt = normalizeExportedAt(exportedAt);
    const payload = {
      exportFormatVersion: 1,
      exportedAt: normalizedExportedAt,
      schemaVersion: 1,
      appVersion,
      settings: core.settings,
      activeSession: core.activeSession,
      archivedSessions: core.archivedSessions,
    };

    return Object.freeze({
      filename: `five-hand-counter-${filenameTimestamp(normalizedExportedAt)}.json`,
      mimeType: JSON_MIME_TYPE,
      text: `${JSON.stringify(payload, null, 2)}\n`,
    });
  } catch (error) {
    throw error?.code === "EXPORT_FAILED" ? error : exportError(error);
  }
}

/**
 * Builds the event-level CSV export from the current in-memory CoreState.
 */
export function createCsvExport(core, { exportedAt }) {
  try {
    assertCore(core);
    const normalizedExportedAt = normalizeExportedAt(exportedAt);
    const rows = [CSV_HEADERS];
    const sessions = [...core.archivedSessions, core.activeSession];

    for (const session of sessions) {
      for (const item of session.events) {
        const after = deriveCounter(item.afterCompletedHands);
        rows.push([
          session.id,
          session.startedAt,
          session.endedAt,
          item.eventId,
          item.type,
          item.occurredAt,
          item.beforeCompletedHands,
          item.afterCompletedHands,
          after.currentHand,
          after.currentGroup,
          after.currentSlot,
          after.showM,
          after.showZ,
        ]);
      }
    }

    return Object.freeze({
      filename: `five-hand-counter-${filenameTimestamp(normalizedExportedAt)}.csv`,
      mimeType: CSV_MIME_TYPE,
      text: `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`,
    });
  } catch (error) {
    throw error?.code === "EXPORT_FAILED" ? error : exportError(error);
  }
}
