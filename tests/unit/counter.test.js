import { describe, expect, it } from "vitest";

import { deriveCounter } from "../../src/domain/counter.js";

function reference(hand) {
  const completedHands = hand - 1;
  const currentGroup = Math.ceil(hand / 5);
  const currentSlot = ((hand - 1) % 5) + 1;
  const mSlot = ((currentGroup - 1) % 5) + 1;
  const zActive = currentGroup % 4 === 0;
  const zSlot = zActive ? (((currentGroup / 4) - 1) % 5) + 1 : null;
  return { completedHands, currentGroup, currentSlot, mSlot, zActive, zSlot };
}

describe("deriveCounter", () => {
  it("matches an independent reference for the first 1,000 hands", () => {
    const mHands = [];
    const zHands = [];
    for (let hand = 1; hand <= 1000; hand += 1) {
      const expected = reference(hand);
      const actual = deriveCounter(hand - 1);
      expect(actual.currentHand).toBe(hand);
      expect(actual.currentGroup).toBe(expected.currentGroup);
      expect(actual.currentSlot).toBe(expected.currentSlot);
      expect(actual.mSlot).toBe(expected.mSlot);
      expect(actual.zActive).toBe(expected.zActive);
      expect(actual.zSlot).toBe(expected.zSlot);
      expect(actual.showM).toBe(expected.currentSlot === expected.mSlot);
      expect(actual.showZ).toBe(expected.zActive && expected.currentSlot === expected.zSlot);
      if (actual.showM) mHands.push(hand);
      if (actual.showZ) zHands.push(hand);
    }
    expect(mHands.slice(0, 7)).toEqual([1, 7, 13, 19, 25, 26, 32]);
    expect(zHands.slice(0, 5)).toEqual([16, 37, 58, 79, 100]);
    expect(deriveCounter(99)).toMatchObject({ showM: true, showZ: true });
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, "0"])(
    "rejects invalid completedHands %s",
    (value) => expect(() => deriveCounter(value)).toThrow("INVALID_COMPLETED_HANDS"),
  );
});
