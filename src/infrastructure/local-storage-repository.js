import {
  buildPersistedSnapshot,
  decodeSnapshot,
  validateSnapshot,
} from "../domain/snapshot-validator.js";

export const STORAGE_KEY = "five-hand-counter:state:v1";
export const LAST_GOOD_KEY = "five-hand-counter:state:v1:last-good";
export const RECOVERY_PREFIX = "five-hand-counter:recovery:v1:";

function coreFromSnapshot(snapshot) {
  return {
    settings: snapshot.settings,
    activeSession: snapshot.activeSession,
    archivedSessions: snapshot.archivedSessions,
  };
}

function verifiedRaw(raw) {
  if (typeof raw !== "string") {
    return false;
  }
  return decodeSnapshot(raw).ok;
}

function restorePrimary(storage, oldRaw, requireValid = true) {
  try {
    if (oldRaw === null) {
      storage.removeItem(STORAGE_KEY);
      return storage.getItem(STORAGE_KEY) === null;
    }
    storage.setItem(STORAGE_KEY, oldRaw);
    const restored = storage.getItem(STORAGE_KEY);
    return restored === oldRaw && (!requireValid || verifiedRaw(restored));
  } catch {
    return false;
  }
}

function writePrimary(storage, candidateRaw, oldRaw, requireValidRollback = true) {
  let failureCode = "WRITE_FAILED";
  try {
    storage.setItem(STORAGE_KEY, candidateRaw);
    const readBack = storage.getItem(STORAGE_KEY);
    if (readBack !== candidateRaw) {
      failureCode = "READBACK_MISMATCH";
      throw new Error(failureCode);
    }
    if (!decodeSnapshot(readBack).ok) {
      failureCode = "READBACK_MISMATCH";
      throw new Error(failureCode);
    }
    return { ok: true };
  } catch {
    return restorePrimary(storage, oldRaw, requireValidRollback)
      ? { ok: false, code: failureCode }
      : { ok: false, code: "ROLLBACK_FAILED" };
  }
}

function writeBackup(storage, raw) {
  try {
    storage.setItem(LAST_GOOD_KEY, raw);
    const readBack = storage.getItem(LAST_GOOD_KEY);
    return readBack === raw && verifiedRaw(readBack)
      ? { ok: true }
      : { ok: false, code: "BACKUP_WRITE_FAILED" };
  } catch {
    return { ok: false, code: "BACKUP_WRITE_FAILED" };
  }
}

function recoveryCreatedAt(recoveryId, raw) {
  const encoded = recoveryId.match(/^(\d{8}T\d{6}Z)--/i)?.[1];
  if (encoded) {
    const iso = encoded.replace(
      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
      "$1-$2-$3T$4:$5:$6.000Z",
    );
    if (!Number.isNaN(Date.parse(iso))) {
      return iso;
    }
  }
  const decoded = decodeSnapshot(raw);
  return decoded.ok ? decoded.value.savedAt : null;
}

export function createLocalStorageRepository(storage, { appVersion }) {
  function load() {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      const lastGoodRaw = storage.getItem(LAST_GOOD_KEY);
      if (raw === null) {
        return lastGoodRaw === null
          ? { status: "missing" }
          : {
              status: "protected",
              reason: "MISSING_PRIMARY",
              raw: null,
              lastGoodRaw,
            };
      }
      const decoded = decodeSnapshot(raw);
      if (!decoded.ok) {
        return {
          status: "protected",
          reason: decoded.code,
          path: decoded.path,
          raw,
          lastGoodRaw,
        };
      }
      return {
        status: "ok",
        core: coreFromSnapshot(decoded.value),
        raw,
        savedAt: decoded.value.savedAt,
      };
    } catch {
      return { status: "unavailable", errorCode: "STORAGE_UNAVAILABLE" };
    }
  }

  function commit(core, { savedAt, expectedRaw }) {
    const built = buildPersistedSnapshot(core, { appVersion, savedAt });
    if (!built.ok) {
      return { ok: false, code: built.code, path: built.path };
    }
    const candidateRaw = JSON.stringify(built.value);
    let currentRaw;
    try {
      currentRaw = storage.getItem(STORAGE_KEY);
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    if (currentRaw !== expectedRaw) {
      return { ok: false, code: "STORAGE_CONFLICT" };
    }
    if (currentRaw !== null) {
      const backup = writeBackup(storage, currentRaw);
      if (!backup.ok) {
        return backup;
      }
    }
    const write = writePrimary(storage, candidateRaw, currentRaw);
    return write.ok
      ? { ok: true, raw: candidateRaw, savedAt, snapshot: built.value }
      : write;
  }

  function quarantine(raw, recoveryId) {
    if (typeof raw !== "string" || typeof recoveryId !== "string" || recoveryId === "") {
      return { ok: false, code: "QUARANTINE_FAILED" };
    }
    const key = RECOVERY_PREFIX + recoveryId;
    try {
      storage.setItem(key, raw);
      return storage.getItem(key) === raw
        ? { ok: true, key, recoveryId }
        : { ok: false, code: "QUARANTINE_FAILED" };
    } catch {
      return { ok: false, code: "QUARANTINE_FAILED" };
    }
  }

  function listRecoveries() {
    try {
      const recoveries = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(RECOVERY_PREFIX)) {
          continue;
        }
        const raw = storage.getItem(key);
        if (raw === null) {
          continue;
        }
        const recoveryId = key.slice(RECOVERY_PREFIX.length);
        const decoded = decodeSnapshot(raw);
        recoveries.push({
          recoveryId,
          key,
          raw,
          createdAt: recoveryCreatedAt(recoveryId, raw),
          valid: decoded.ok,
          validationCode: decoded.ok ? null : decoded.code,
          core: decoded.ok ? coreFromSnapshot(decoded.value) : null,
          savedAt: decoded.ok ? decoded.value.savedAt : null,
        });
      }
      recoveries.sort((left, right) => (
        (right.createdAt || "").localeCompare(left.createdAt || "")
        || right.recoveryId.localeCompare(left.recoveryId)
      ));
      return { ok: true, recoveries };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE", recoveries: [] };
    }
  }

  function replaceProtectedState(initialCore, context) {
    const built = buildPersistedSnapshot(initialCore, {
      appVersion,
      savedAt: context.savedAt,
    });
    if (!built.ok) {
      return { ok: false, code: built.code, path: built.path };
    }
    const candidateRaw = JSON.stringify(built.value);
    let currentRaw;
    try {
      currentRaw = storage.getItem(STORAGE_KEY);
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    if (currentRaw !== context.expectedRaw) {
      return { ok: false, code: "STORAGE_CONFLICT" };
    }
    const rawToProtect = currentRaw ?? context.lastGoodRaw;
    if (rawToProtect !== null && rawToProtect !== undefined) {
      const isolated = quarantine(rawToProtect, context.recoveryId);
      if (!isolated.ok) {
        return isolated;
      }
    }
    const write = writePrimary(storage, candidateRaw, currentRaw, false);
    return write.ok
      ? { ok: true, raw: candidateRaw, savedAt: context.savedAt, snapshot: built.value }
      : write;
  }

  function restoreRecovery(recoveryId, context) {
    const key = RECOVERY_PREFIX + recoveryId;
    let targetRaw;
    let currentRaw;
    try {
      targetRaw = storage.getItem(key);
      currentRaw = storage.getItem(STORAGE_KEY);
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    if (currentRaw !== context.expectedRaw) {
      return { ok: false, code: "STORAGE_CONFLICT" };
    }
    if (targetRaw === null) {
      return { ok: false, code: "RECOVERY_NOT_FOUND" };
    }
    const decoded = decodeSnapshot(targetRaw);
    if (!decoded.ok) {
      return { ok: false, code: "INVALID_RECOVERY" };
    }
    if (currentRaw !== null) {
      const isolated = quarantine(currentRaw, context.currentRecoveryId);
      if (!isolated.ok) {
        return isolated;
      }
      const backup = verifiedRaw(currentRaw) ? writeBackup(storage, currentRaw) : { ok: true };
      if (!backup.ok) {
        return backup;
      }
    }
    const write = writePrimary(storage, targetRaw, currentRaw, false);
    if (!write.ok) {
      return write;
    }
    return {
      ok: true,
      raw: targetRaw,
      savedAt: decoded.value.savedAt,
      snapshot: decoded.value,
      core: coreFromSnapshot(decoded.value),
    };
  }

  function inspectRaw(raw) {
    return decodeSnapshot(raw);
  }

  return {
    load,
    commit,
    quarantine,
    listRecoveries,
    replaceProtectedState,
    restoreRecovery,
    inspectRaw,
  };
}

export const repositoryInternals = Object.freeze({
  coreFromSnapshot,
  restorePrimary,
  writePrimary,
  writeBackup,
  validateSnapshot,
});
