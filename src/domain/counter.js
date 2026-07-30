export function deriveCounter(completedHands) {
  if (!Number.isSafeInteger(completedHands) || completedHands < 0) {
    throw new TypeError("INVALID_COMPLETED_HANDS");
  }

  const currentHand = completedHands + 1;
  const completedGroups = Math.floor(completedHands / 5);
  const currentGroup = completedGroups + 1;
  const currentSlot = (completedHands % 5) + 1;
  const mSlot = ((currentGroup - 1) % 5) + 1;
  const zActive = currentGroup % 4 === 0;
  const zSlot = zActive ? (((currentGroup / 4) - 1) % 5) + 1 : null;

  return Object.freeze({
    completedHands,
    currentHand,
    completedGroups,
    currentGroup,
    currentSlot,
    mSlot,
    showM: currentSlot === mSlot,
    zActive,
    zSlot,
    showZ: zActive && currentSlot === zSlot,
  });
}
