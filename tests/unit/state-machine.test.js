import { describe, expect, it } from "vitest";

import { createInitialCore, transition } from "../../src/domain/state-machine.js";
import { iso, makeCore, uuid } from "../fixtures/core.js";

describe("state machine", () => {
  it("creates a valid zero-hand session", () => {
    const result = createInitialCore({
      occurredAt: iso(),
      sessionId: uuid(1),
      eventIds: [uuid(2)],
    });
    expect(result.ok).toBe(true);
    expect(result.core.activeSession.completedHands).toBe(0);
    expect(result.core.activeSession.events).toEqual([{
      eventId: uuid(2),
      type: "session_start",
      occurredAt: iso(),
      beforeCompletedHands: 0,
      afterCompletedHands: 0,
    }]);
  });

  it("advances and undoes without mutating its input", () => {
    const original = makeCore();
    const before = structuredClone(original);
    const advanced = transition(original, { type: "advance" }, {
      occurredAt: iso(1),
      eventIds: [uuid(3)],
    });
    expect(advanced.ok).toBe(true);
    expect(original).toEqual(before);
    expect(advanced.core.activeSession.completedHands).toBe(1);

    const undone = transition(advanced.core, { type: "undo" }, {
      occurredAt: iso(2),
      eventIds: [uuid(4)],
    });
    expect(undone.ok).toBe(true);
    expect(undone.core.activeSession.completedHands).toBe(0);
    expect(undone.core.activeSession.events.at(-1).type).toBe("undo");
  });

  it("rejects undo at zero and a no-op setting", () => {
    expect(transition(makeCore(), { type: "undo" }, {})).toEqual({
      ok: false,
      code: "UNDO_AT_ZERO",
    });
    expect(transition(makeCore(), { type: "setSound", enabled: false })).toEqual({
      ok: false,
      code: "NO_CHANGE",
    });
  });

  it("keeps event time non-decreasing when the device clock moves backwards", () => {
    const advanced = transition(makeCore(), { type: "advance" }, {
      occurredAt: iso(2),
      eventIds: [uuid(3)],
    });
    const second = transition(advanced.core, { type: "advance" }, {
      occurredAt: iso(1),
      eventIds: [uuid(4)],
    });
    expect(second.core.activeSession.updatedAt).toBe(iso(2));
    expect(second.core.activeSession.events.at(-1).occurredAt).toBe(iso(2));
  });

  it("archives exactly once and starts a fresh session", () => {
    const advanced = transition(makeCore(), { type: "advance" }, {
      occurredAt: iso(1),
      eventIds: [uuid(3)],
    });
    const original = structuredClone(advanced.core);
    const result = transition(advanced.core, { type: "startNewSession" }, {
      occurredAt: iso(2),
      sessionId: uuid(4),
      eventIds: [uuid(5), uuid(6)],
    });
    expect(result.ok).toBe(true);
    expect(advanced.core).toEqual(original);
    expect(result.core.archivedSessions).toHaveLength(1);
    expect(result.core.archivedSessions[0].events.at(-1).type).toBe("session_end");
    expect(result.core.activeSession).toMatchObject({
      id: uuid(4),
      completedHands: 0,
      endedAt: null,
    });
  });

  it("changes sound without touching events or updatedAt", () => {
    const core = makeCore();
    const result = transition(core, { type: "setSound", enabled: true });
    expect(result.ok).toBe(true);
    expect(result.effect).toBe("settings");
    expect(result.core.settings.soundEnabled).toBe(true);
    expect(result.core.activeSession).toBe(core.activeSession);
  });

  it("rejects malformed or duplicate context IDs instead of returning an invalid core", () => {
    expect(transition(makeCore(), { type: "advance" }, {
      occurredAt: iso(1),
      eventIds: ["not-a-uuid"],
    })).toEqual({ ok: false, code: "INVALID_CONTEXT" });
    expect(transition(makeCore(), { type: "advance" }, {
      occurredAt: iso(1),
      eventIds: [uuid(2)],
    })).toEqual({ ok: false, code: "INVALID_CONTEXT" });
  });
});
