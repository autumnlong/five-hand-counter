export function createIdGenerator(cryptoObject = globalThis.crypto) {
  function generate() {
    if (typeof cryptoObject?.randomUUID === "function") {
      return cryptoObject.randomUUID();
    }
    if (typeof cryptoObject?.getRandomValues !== "function") {
      const error = new Error("ID_GENERATION_FAILED");
      error.code = "ID_GENERATION_FAILED";
      throw error;
    }
    const bytes = new Uint8Array(16);
    cryptoObject.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
  }
  return Object.freeze({ generate });
}

export const browserWallClock = Object.freeze({
  nowIso: () => new Date().toISOString(),
});

export const browserMonotonicClock = Object.freeze({
  now: () => performance.now(),
});
