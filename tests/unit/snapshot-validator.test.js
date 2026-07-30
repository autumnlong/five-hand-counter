import { describe, expect, it } from "vitest";

import {
  buildPersistedSnapshot,
  decodeSnapshot,
  validateSnapshot,
} from "../../src/domain/snapshot-validator.js";
import { makeCore, makeSnapshot } from "../fixtures/core.js";

function changed(mutator) {
  const value = structuredClone(makeSnapshot());
  mutator(value);
  return value;
}

describe("snapshot validator", () => {
  it("builds and decodes a strict snapshot", () => {
    const built = buildPersistedSnapshot(makeCore(), {
      appVersion: "1.0.0",
      savedAt: "2026-07-31T00:00:01.000Z",
    });
    expect(built.ok).toBe(true);
    expect(decodeSnapshot(JSON.stringify(built.value))).toEqual({
      ok: true,
      value: built.value,
    });
  });

  it("accepts the valid prerelease version used by the archived demo", () => {
    const legacy = makeSnapshot(makeCore(), "2026-07-31T00:00:01.000Z", "1.0.0-demo.1");
    expect(validateSnapshot(legacy).ok).toBe(true);
  });

  it.each([
    ["extra top-level field", (value) => { value.extra = true; }],
    ["non UUID", (value) => { value.activeSession.id = "session-1"; }],
    ["non-semver app version", (value) => { value.appVersion = "version one"; }],
    ["non-canonical ISO", (value) => { value.savedAt = "2026-07-31T00:00:01Z"; }],
    ["updatedAt before startedAt", (value) => { value.activeSession.updatedAt = "2026-07-30T23:59:59.000Z"; }],
    ["unknown event", (value) => { value.activeSession.events[0].type = "mystery"; }],
    ["unsafe integer", (value) => { value.activeSession.completedHands = Number.MAX_SAFE_INTEGER + 1; }],
    ["active session_end", (value) => { value.activeSession.events[0].type = "session_end"; }],
    ["extra settings field", (value) => { value.settings.extra = false; }],
  ])("rejects %s", (_name, mutate) => {
    expect(validateSnapshot(changed(mutate)).ok).toBe(false);
  });

  it("distinguishes invalid JSON and unsupported schema", () => {
    expect(decodeSnapshot("{broken").code).toBe("INVALID_JSON");
    expect(decodeSnapshot(JSON.stringify({ schemaVersion: 2 })).code).toBe("UNSUPPORTED_SCHEMA");
  });

  it("rejects duplicate IDs across all sessions", () => {
    const duplicate = changed((value) => {
      value.activeSession.events.push({
        ...value.activeSession.events[0],
        type: "advance",
        beforeCompletedHands: 0,
        afterCompletedHands: 1,
      });
      value.activeSession.completedHands = 1;
      value.activeSession.updatedAt = value.activeSession.events[1].occurredAt;
    });
    expect(validateSnapshot(duplicate)).toMatchObject({
      ok: false,
      detail: "DUPLICATE_EVENT_ID",
    });
  });
});
