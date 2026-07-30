import { describe, expect, it } from "vitest";

import {
  CSV_MIME_TYPE,
  JSON_MIME_TYPE,
  createCsvExport,
  createJsonExport,
} from "../../src/infrastructure/export-service.js";

function event(eventId, type, occurredAt, before, after) {
  return {
    eventId,
    type,
    occurredAt,
    beforeCompletedHands: before,
    afterCompletedHands: after,
  };
}

function coreFixture() {
  const archivedStart = "2026-07-30T10:00:00.000Z";
  const archivedEnd = "2026-07-30T10:01:00.000Z";
  const activeStart = "2026-07-30T11:00:00.000Z";
  return {
    settings: { soundEnabled: false },
    activeSession: {
      id: "active-session",
      startedAt: activeStart,
      updatedAt: activeStart,
      endedAt: null,
      endReason: null,
      completedHands: 0,
      events: [event("active-event", "session_start", activeStart, 0, 0)],
    },
    archivedSessions: [{
      id: "archive,\"one\nline",
      startedAt: archivedStart,
      updatedAt: archivedEnd,
      endedAt: archivedEnd,
      endReason: "user_new_session",
      completedHands: 99,
      events: [event("archive-event", "session_end", archivedEnd, 99, 99)],
    }],
  };
}

describe("createJsonExport", () => {
  it("uses fixed fields, current memory core, two spaces, LF and a seconds-only filename", () => {
    const core = coreFixture();
    const before = structuredClone(core);
    const result = createJsonExport(core, {
      exportedAt: "2026-07-31T01:02:03.987Z",
      appVersion: "1.0.0",
    });

    expect(result.filename).toBe("five-hand-counter-20260731T010203Z.json");
    expect(result.mimeType).toBe(JSON_MIME_TYPE);
    expect(result.text.endsWith("\n")).toBe(true);
    expect(result.text.endsWith("\n\n")).toBe(false);
    expect(result.text).toContain('\n  "exportedAt":');

    const parsed = JSON.parse(result.text);
    expect(Object.keys(parsed)).toEqual([
      "exportFormatVersion",
      "exportedAt",
      "schemaVersion",
      "appVersion",
      "settings",
      "activeSession",
      "archivedSessions",
    ]);
    expect(parsed.exportFormatVersion).toBe(1);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed).not.toHaveProperty("savedAt");
    expect(parsed.activeSession).toEqual(core.activeSession);
    expect(core).toEqual(before);
  });

  it("reports EXPORT_FAILED for invalid metadata", () => {
    expect(() => createJsonExport(coreFixture(), {
      exportedAt: "not-a-date",
      appVersion: "1.0.0",
    })).toThrow(expect.objectContaining({ code: "EXPORT_FAILED" }));
  });
});

describe("createCsvExport", () => {
  it("uses fixed columns, archive-first ordering, RFC 4180 escaping and derived M/Z fields", () => {
    const result = createCsvExport(coreFixture(), {
      exportedAt: "2026-07-31T01:02:03.987Z",
    });

    expect(result.filename).toBe("five-hand-counter-20260731T010203Z.csv");
    expect(result.mimeType).toBe(CSV_MIME_TYPE);
    expect(result.text.startsWith("\uFEFFsessionId,sessionStartedAt,sessionEndedAt,eventId,"))
      .toBe(true);
    expect(result.text.endsWith("\r\n")).toBe(true);
    expect(result.text).toContain('"archive,""one\nline"');

    const archiveIndex = result.text.indexOf("archive,");
    const activeIndex = result.text.indexOf("active-session");
    expect(archiveIndex).toBeLessThan(activeIndex);
    expect(result.text).toContain(",99,99,100,20,5,true,true\r\n");
    expect(result.text).toContain("active-session,2026-07-30T11:00:00.000Z,,");
    expect(result.text).toContain(",0,0,1,1,1,true,false\r\n");
  });
});
