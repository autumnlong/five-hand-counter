import { describe, expect, it, vi } from "vitest";

import { createSoundPlayer } from "../../src/infrastructure/sound-player.js";

function audioFixture({ state = "running" } = {}) {
  const frequency = { setValueAtTime: vi.fn() };
  const gainParam = {
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
  const oscillator = {
    type: "square",
    frequency,
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const gain = {
    gain: gainParam,
    connect: vi.fn(),
  };
  const context = {
    state,
    currentTime: 12.5,
    destination: {},
    resume: vi.fn(async () => undefined),
    createOscillator: vi.fn(() => oscillator),
    createGain: vi.fn(() => gain),
  };
  return { context, oscillator, frequency, gain, gainParam };
}

describe("createSoundPlayer", () => {
  it("generates a local 660Hz sine tone for exactly 70ms with gain at most 0.08", async () => {
    const fixture = audioFixture();
    const createAudioContext = vi.fn(() => fixture.context);
    const player = createSoundPlayer({ createAudioContext });

    await expect(player.playAdvanceTone()).resolves.toEqual({ ok: true });
    expect(fixture.oscillator.type).toBe("sine");
    expect(fixture.frequency.setValueAtTime).toHaveBeenCalledWith(660, 12.5);
    expect(fixture.gainParam.exponentialRampToValueAtTime)
      .toHaveBeenNthCalledWith(1, 0.08, 12.508);
    expect(fixture.gainParam.exponentialRampToValueAtTime.mock.calls
      .every(([value]) => value <= 0.08)).toBe(true);
    expect(fixture.oscillator.start).toHaveBeenCalledWith(12.5);
    expect(fixture.oscillator.stop.mock.calls[0][0]).toBeCloseTo(12.57, 10);

    await player.playAdvanceTone();
    expect(createAudioContext).toHaveBeenCalledOnce();
  });

  it("resumes a suspended context before generating the tone", async () => {
    const fixture = audioFixture({ state: "suspended" });
    const player = createSoundPlayer({ createAudioContext: () => fixture.context });

    await player.playAdvanceTone();
    expect(fixture.context.resume).toHaveBeenCalledOnce();
    expect(fixture.context.createOscillator).toHaveBeenCalledOnce();
  });

  it("logs playback failure and never throws it into counter state", async () => {
    const logger = { error: vi.fn() };
    const failure = new Error("audio denied");
    const player = createSoundPlayer({
      createAudioContext: () => { throw failure; },
      logger,
    });

    await expect(player.playAdvanceTone()).resolves.toEqual({ ok: false });
    expect(logger.error).toHaveBeenCalledWith("SOUND_PLAYBACK_FAILED", failure);
  });
});
