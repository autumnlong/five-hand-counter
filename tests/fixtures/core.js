import { createInitialCore, transition } from "../../src/domain/state-machine.js";
import { buildPersistedSnapshot } from "../../src/domain/snapshot-validator.js";

export function uuid(number) {
  return `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
}

export function iso(second = 0) {
  return new Date(Date.UTC(2026, 6, 31, 0, 0, second)).toISOString();
}

export function makeCore() {
  const result = createInitialCore({
    occurredAt: iso(0),
    sessionId: uuid(1),
    eventIds: [uuid(2)],
  });
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result.core;
}

export function advanceCore(core = makeCore(), second = 1, id = 3) {
  const result = transition(core, { type: "advance" }, {
    occurredAt: iso(second),
    eventIds: [uuid(id)],
  });
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result.core;
}

export function makeSnapshot(core = makeCore(), savedAt = iso(1), appVersion = "1.0.0") {
  const result = buildPersistedSnapshot(core, { savedAt, appVersion });
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result.value;
}
