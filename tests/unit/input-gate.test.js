import { describe, expect, it } from "vitest";

import { createInputGate } from "../../src/application/input-gate.js";

describe("input gate", () => {
  it("rejects 50, 100, 300 and 399.999ms, then accepts exactly 400ms", () => {
    let now = 1000;
    const gate = createInputGate({ now: () => now }, 400);
    const first = gate.inspect();
    expect(first.accepted).toBe(true);
    expect(gate.acquireAt(first.now)).toBe(true);

    for (const elapsed of [50, 100, 300, 399.999]) {
      now = 1000 + elapsed;
      expect(gate.inspect().accepted).toBe(false);
      expect(gate.acquireAt(now)).toBe(false);
    }

    now = 1400;
    expect(gate.inspect().accepted).toBe(true);
    expect(gate.acquireAt(now)).toBe(true);
    expect(gate.getLockedUntil()).toBe(1800);
  });
});
