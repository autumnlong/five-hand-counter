import { describe, expect, it } from "vitest";

import {
  createLocalStorageRepository,
  LAST_GOOD_KEY,
  RECOVERY_PREFIX,
  STORAGE_KEY,
} from "../../src/infrastructure/local-storage-repository.js";
import { advanceCore, iso, makeCore, makeSnapshot } from "../fixtures/core.js";
import { MemoryStorage } from "../support/memory-storage.js";

function setup(storage = new MemoryStorage()) {
  return {
    storage,
    repository: createLocalStorageRepository(storage, { appVersion: "1.0.0" }),
  };
}

describe("local storage repository", () => {
  it("commits a complete snapshot and preserves the previous success", () => {
    const { storage, repository } = setup();
    expect(repository.load()).toEqual({ status: "missing" });
    const first = repository.commit(makeCore(), { savedAt: iso(1), expectedRaw: null });
    expect(first.ok).toBe(true);
    const second = repository.commit(advanceCore(), {
      savedAt: iso(2),
      expectedRaw: first.raw,
    });
    expect(second.ok).toBe(true);
    expect(storage.getItem(LAST_GOOD_KEY)).toBe(first.raw);
    expect(repository.load()).toMatchObject({
      status: "ok",
      raw: second.raw,
      savedAt: iso(2),
    });
  });

  it("protects a missing primary when last-good exists", () => {
    const raw = JSON.stringify(makeSnapshot());
    const { repository } = setup(new MemoryStorage([[LAST_GOOD_KEY, raw]]));
    expect(repository.load()).toEqual({
      status: "protected",
      reason: "MISSING_PRIMARY",
      raw: null,
      lastGoodRaw: raw,
    });
  });

  it("rejects stale expectedRaw without writing", () => {
    const oldRaw = JSON.stringify(makeSnapshot());
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, oldRaw]]));
    expect(repository.commit(makeCore(), { savedAt: iso(2), expectedRaw: null })).toEqual({
      ok: false,
      code: "STORAGE_CONFLICT",
    });
    expect(storage.getItem(STORAGE_KEY)).toBe(oldRaw);
    expect(storage.getItem(LAST_GOOD_KEY)).toBeNull();
  });

  it("does not overwrite primary when last-good cannot be written", () => {
    const oldRaw = JSON.stringify(makeSnapshot());
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, oldRaw]]));
    storage.onSet = (key) => {
      if (key === LAST_GOOD_KEY) throw new Error("quota");
      return false;
    };
    expect(repository.commit(advanceCore(), {
      savedAt: iso(2),
      expectedRaw: oldRaw,
    })).toEqual({ ok: false, code: "BACKUP_WRITE_FAILED" });
    expect(storage.values.get(STORAGE_KEY)).toBe(oldRaw);
  });

  it("rolls primary back after a candidate write throws", () => {
    const oldRaw = JSON.stringify(makeSnapshot());
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, oldRaw]]));
    let primaryWrites = 0;
    storage.onSet = (key) => {
      if (key === STORAGE_KEY && primaryWrites++ === 0) throw new Error("quota");
      return false;
    };
    const result = repository.commit(advanceCore(), {
      savedAt: iso(2),
      expectedRaw: oldRaw,
    });
    expect(result).toEqual({ ok: false, code: "WRITE_FAILED" });
    expect(storage.values.get(STORAGE_KEY)).toBe(oldRaw);
  });

  it("reports a readback mismatch after restoring the old primary", () => {
    const oldRaw = JSON.stringify(makeSnapshot());
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, oldRaw]]));
    let corruptNextPrimaryRead = false;
    storage.onSet = (key, value, target) => {
      target.values.set(key, value);
      if (key === STORAGE_KEY && value !== oldRaw) corruptNextPrimaryRead = true;
      return true;
    };
    storage.onGet = (key, original) => {
      if (key === STORAGE_KEY && corruptNextPrimaryRead) {
        corruptNextPrimaryRead = false;
        return "mismatch";
      }
      return original;
    };
    const result = repository.commit(advanceCore(), {
      savedAt: iso(2),
      expectedRaw: oldRaw,
    });
    expect(result).toEqual({ ok: false, code: "READBACK_MISMATCH" });
    expect(storage.values.get(STORAGE_KEY)).toBe(oldRaw);
  });

  it("enters rollback failure when the old primary cannot be restored", () => {
    const oldRaw = JSON.stringify(makeSnapshot());
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, oldRaw]]));
    let primaryWrites = 0;
    storage.onSet = (key, value, target) => {
      if (key !== STORAGE_KEY) return false;
      primaryWrites += 1;
      if (primaryWrites === 1) {
        target.values.set(key, value);
        return true;
      }
      throw new Error("rollback blocked");
    };
    storage.onGet = (key, original) => (
      key === STORAGE_KEY && primaryWrites === 1 ? "mismatch" : original
    );
    expect(repository.commit(advanceCore(), {
      savedAt: iso(2),
      expectedRaw: oldRaw,
    })).toEqual({ ok: false, code: "ROLLBACK_FAILED" });
  });

  it("keeps corrupt primary untouched when quarantine fails", () => {
    const corruptRaw = "{broken";
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, corruptRaw]]));
    storage.onSet = (key) => {
      if (key.startsWith(RECOVERY_PREFIX)) throw new Error("quota");
      return false;
    };
    const result = repository.replaceProtectedState(makeCore(), {
      savedAt: iso(2),
      expectedRaw: corruptRaw,
      lastGoodRaw: null,
      recoveryId: "recovery-one",
    });
    expect(result).toEqual({ ok: false, code: "QUARANTINE_FAILED" });
    expect(storage.values.get(STORAGE_KEY)).toBe(corruptRaw);
  });

  it("restores corrupt primary exactly if protected replacement write fails", () => {
    const corruptRaw = "{broken";
    const { storage, repository } = setup(new MemoryStorage([[STORAGE_KEY, corruptRaw]]));
    let primaryWrites = 0;
    storage.onSet = (key) => {
      if (key === STORAGE_KEY && primaryWrites++ === 0) throw new Error("quota");
      return false;
    };
    const result = repository.replaceProtectedState(makeCore(), {
      savedAt: iso(2),
      expectedRaw: corruptRaw,
      lastGoodRaw: null,
      recoveryId: "recovery-two",
    });
    expect(result).toEqual({ ok: false, code: "WRITE_FAILED" });
    expect(storage.values.get(STORAGE_KEY)).toBe(corruptRaw);
    expect(storage.values.get(`${RECOVERY_PREFIX}recovery-two`)).toBe(corruptRaw);
  });

  it("lists all recoveries and only restores a strictly valid one", () => {
    const currentRaw = JSON.stringify(makeSnapshot(advanceCore(), iso(2)));
    const targetRaw = JSON.stringify(makeSnapshot(makeCore(), iso(1)));
    const targetId = "20260731T000001Z--target";
    const invalidId = "20260731T000002Z--invalid";
    const storage = new MemoryStorage([
      [STORAGE_KEY, currentRaw],
      [`${RECOVERY_PREFIX}${targetId}`, targetRaw],
      [`${RECOVERY_PREFIX}${invalidId}`, "{bad"],
      ["unrelated", "leave-me"],
    ]);
    const { repository } = setup(storage);
    const listed = repository.listRecoveries();
    expect(listed.ok).toBe(true);
    expect(listed.recoveries).toHaveLength(2);
    expect(listed.recoveries.find((item) => item.recoveryId === targetId).valid).toBe(true);
    expect(listed.recoveries.find((item) => item.recoveryId === invalidId).valid).toBe(false);

    expect(repository.restoreRecovery(invalidId, {
      expectedRaw: currentRaw,
      currentRecoveryId: "current-invalid-attempt",
    })).toEqual({ ok: false, code: "INVALID_RECOVERY" });

    const restored = repository.restoreRecovery(targetId, {
      expectedRaw: currentRaw,
      currentRecoveryId: "current-before-restore",
    });
    expect(restored.ok).toBe(true);
    expect(storage.values.get(STORAGE_KEY)).toBe(targetRaw);
    expect(storage.values.get(`${RECOVERY_PREFIX}current-before-restore`)).toBe(currentRaw);
    expect(storage.values.get("unrelated")).toBe("leave-me");
  });
});
