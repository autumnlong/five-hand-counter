export function createInputGate(monotonicClock, durationMs = 400) {
  if (!monotonicClock || typeof monotonicClock.now !== "function") {
    throw new TypeError("A monotonic clock is required");
  }
  let lockedUntil = 0;

  function inspect() {
    const now = monotonicClock.now();
    return {
      now,
      accepted: Number.isFinite(now) && now >= lockedUntil,
      lockedUntil,
    };
  }

  function acquireAt(now) {
    if (!Number.isFinite(now) || now < lockedUntil) {
      return false;
    }
    lockedUntil = now + durationMs;
    return true;
  }

  return Object.freeze({
    inspect,
    acquireAt,
    getLockedUntil: () => lockedUntil,
  });
}
