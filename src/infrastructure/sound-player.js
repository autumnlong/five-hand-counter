const FREQUENCY_HZ = 660;
const DURATION_SECONDS = 0.07;
const ATTACK_SECONDS = 0.008;
const MAX_GAIN = 0.08;
const SILENT_GAIN = 0.0001;

function defaultCreateAudioContext() {
  const AudioContextConstructor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioContextConstructor !== "function") {
    throw new Error("Web Audio API is unavailable");
  }
  return new AudioContextConstructor();
}

/**
 * Creates a lazy Web Audio player. The controller decides when an advance is valid.
 */
export function createSoundPlayer({
  createAudioContext = defaultCreateAudioContext,
  logger = globalThis.console,
} = {}) {
  let audioContext = null;

  async function playAdvanceTone() {
    try {
      audioContext ??= createAudioContext();
      if (audioContext.state === "suspended" && typeof audioContext.resume === "function") {
        await audioContext.resume();
      }

      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const start = audioContext.currentTime;

      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(FREQUENCY_HZ, start);
      gain.gain.setValueAtTime(SILENT_GAIN, start);
      gain.gain.exponentialRampToValueAtTime(MAX_GAIN, start + ATTACK_SECONDS);
      gain.gain.exponentialRampToValueAtTime(SILENT_GAIN, start + DURATION_SECONDS);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(start);
      oscillator.stop(start + DURATION_SECONDS);

      return Object.freeze({ ok: true });
    } catch (error) {
      try {
        logger?.error?.("SOUND_PLAYBACK_FAILED", error);
      } catch {
        // Logging must never make sound failure affect counter state.
      }
      return Object.freeze({ ok: false });
    }
  }

  return Object.freeze({ playAdvanceTone });
}
