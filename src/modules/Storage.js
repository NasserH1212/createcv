/**
 * Storage.js — verified, versioned local resume persistence.
 *
 * Detailed APIs return structured outcomes. Boolean/null compatibility wrappers
 * remain for the current UI while callers migrate to the richer result objects.
 */

"use strict"

import {
  migrateStoredData,
  normalizeResume,
  toStorageEnvelope,
} from "./Schema.js"

const STORAGE_KEY = "createcv_data_v3"
const BACKUP_KEY = "createcv_backup_v1"
const QUARANTINE_KEY = "createcv_quarantine_v1"
const LEGACY_KEYS = ["createcv_data_v2", "createcv_data_v1", "createcv_data"]
const RESUME_KEYS = [STORAGE_KEY, BACKUP_KEY, QUARANTINE_KEY, ...LEGACY_KEYS]
const AUTOSAVE_DELAY = 5000
const activeAutosaves = new Set()

function safeError(code, message, cause) {
  return {
    code,
    message,
    ...(cause?.name ? { cause: cause.name } : {}),
  }
}

function verifiedWrite(key, serialized) {
  let previous = null
  try {
    previous = localStorage.getItem(key)
    localStorage.setItem(key, serialized)
    if (localStorage.getItem(key) !== serialized) {
      throw new Error("Storage verification failed")
    }
    return { ok: true }
  } catch (error) {
    try {
      if (previous === null) localStorage.removeItem(key)
      else localStorage.setItem(key, previous)
    } catch {
      // Best-effort rollback. The returned failure prevents a false success UI.
    }
    return {
      ok: false,
      error: safeError("write-failed", "Local resume storage could not be verified.", error),
    }
  }
}

function parseStored(raw, key) {
  try {
    const parsed = JSON.parse(raw)
    const migrated = migrateStoredData(parsed)
    if (!migrated) {
      return {
        ok: false,
        raw,
        error: safeError("invalid-data", `Stored resume data in ${key} is not usable.`),
      }
    }
    return { ok: true, raw, key, ...migrated }
  } catch (error) {
    return {
      ok: false,
      raw,
      error: safeError("corrupt-json", `Stored resume data in ${key} is corrupt.`, error),
    }
  }
}

function readKey(key) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { ok: true, empty: true, key, state: null, data: null }
    return parseStored(raw, key)
  } catch (error) {
    return {
      ok: false,
      error: safeError("storage-unavailable", "Local resume storage is unavailable.", error),
    }
  }
}

function quarantine(raw, reason) {
  if (typeof raw !== "string" || !raw) return { ok: false }
  const serialized = JSON.stringify({
    quarantinedAt: new Date().toISOString(),
    reason,
    raw,
  })
  return verifiedWrite(QUARANTINE_KEY, serialized)
}

function canonicalEnvelope(data) {
  const normalized = normalizeResume(data, { mode: "strict" })
  if (!normalized.ok) {
    return {
      ok: false,
      error: safeError("invalid-data", "Resume data did not pass schema validation."),
      errors: normalized.errors,
      warnings: normalized.warnings,
    }
  }

  try {
    return {
      ok: true,
      state: normalized.data,
      serialized: JSON.stringify(toStorageEnvelope(normalized.data)),
      warnings: normalized.warnings,
    }
  } catch (error) {
    return {
      ok: false,
      error: safeError("serialize-failed", "Resume data could not be serialized.", error),
      errors: [],
      warnings: normalized.warnings,
    }
  }
}

export function saveDataResult(data, { preserveBackup = true } = {}) {
  const prepared = canonicalEnvelope(data)
  if (!prepared.ok) return prepared

  const warnings = [...prepared.warnings]
  let existingRaw = null
  try {
    existingRaw = localStorage.getItem(STORAGE_KEY)
  } catch (error) {
    return {
      ok: false,
      state: prepared.state,
      error: safeError("storage-unavailable", "Local resume storage is unavailable.", error),
      errors: [],
      warnings,
    }
  }

  if (existingRaw) {
    const existing = parseStored(existingRaw, STORAGE_KEY)
    if (existing.ok && existing.futureVersion) {
      return {
        ok: false,
        state: prepared.state,
        error: safeError("future-version", "A newer resume format is stored on this device."),
        errors: [],
        warnings,
      }
    }

    if (preserveBackup && existing.ok && existingRaw !== prepared.serialized) {
      const backupWrite = verifiedWrite(BACKUP_KEY, existingRaw)
      if (!backupWrite.ok) {
        warnings.push(safeError("backup-failed", "The previous resume could not be backed up."))
      }
    } else if (!existing.ok) {
      quarantine(existingRaw, existing.error.code)
    }
  }

  const write = verifiedWrite(STORAGE_KEY, prepared.serialized)
  if (!write.ok) {
    return {
      ok: false,
      state: prepared.state,
      error: write.error,
      errors: [],
      warnings,
    }
  }

  return {
    ok: true,
    state: prepared.state,
    data: prepared.state,
    errors: [],
    warnings,
    code: "saved",
  }
}

/** Boolean compatibility wrapper used by the existing UI. */
export function saveData(data) {
  const result = saveDataResult(data)
  if (!result.ok) console.warn("[Storage] Save failed:", result.error?.code ?? "unknown")
  return result.ok
}

export function backupDataResult(data) {
  const prepared = canonicalEnvelope(data)
  if (!prepared.ok) return prepared
  const write = verifiedWrite(BACKUP_KEY, prepared.serialized)
  return write.ok
    ? { ok: true, state: prepared.state, data: prepared.state, errors: [], warnings: prepared.warnings, code: "backed-up" }
    : { ok: false, state: prepared.state, errors: [], warnings: prepared.warnings, error: write.error }
}

export function backupData(data) {
  const result = backupDataResult(data)
  if (!result.ok) console.warn("[Storage] Backup failed:", result.error?.code ?? "unknown")
  return result.ok
}

export function loadBackupResult() {
  const backup = readKey(BACKUP_KEY)
  if (!backup.ok) return backup
  if (backup.empty) return { ok: true, empty: true, state: null, data: null, source: "backup" }
  return { ...backup, source: "backup" }
}

export function loadBackup() {
  const result = loadBackupResult()
  return result.ok && result.state ? result : null
}

export function loadDataResult() {
  const primary = readKey(STORAGE_KEY)
  if (primary.ok && !primary.empty) return { ...primary, source: "primary" }

  const recoveryWarnings = []
  if (!primary.ok || primary.empty) {
    if (primary.raw) {
      const quarantined = quarantine(primary.raw, primary.error.code)
      if (!quarantined.ok) recoveryWarnings.push(safeError("quarantine-failed", "Corrupt resume data could not be quarantined."))
    }

    const backup = loadBackupResult()
    if (backup.ok && backup.state) {
      const restored = verifiedWrite(STORAGE_KEY, JSON.stringify(toStorageEnvelope(backup.state)))
      if (!restored.ok) recoveryWarnings.push(restored.error)
      return {
        ...backup,
        ok: true,
        recovered: true,
        source: "backup",
        warnings: [...(backup.warnings ?? []), ...recoveryWarnings],
      }
    }
  }

  for (const key of LEGACY_KEYS) {
    const legacy = readKey(key)
    if (legacy.ok && legacy.state) {
      return {
        ...legacy,
        migrated: true,
        source: key,
        warnings: [...(legacy.warnings ?? []), ...recoveryWarnings],
      }
    }
  }

  if (!primary.ok) {
    return {
      ok: false,
      state: null,
      data: null,
      error: primary.error,
      errors: [],
      warnings: recoveryWarnings,
      code: "recovery-failed",
    }
  }

  return { ok: true, empty: true, state: null, data: null, errors: [], warnings: [], code: "empty" }
}

/** Detailed-result compatibility expected by the current main.js. */
export function loadData() {
  const result = loadDataResult()
  if (!result.ok || !result.state) {
    if (!result.ok) console.warn("[Storage] Load failed:", result.error?.code ?? "unknown")
    return null
  }
  return result
}

export function clearDataResult() {
  activeAutosaves.forEach(autosave => autosave.cancel())
  const errors = []

  for (const key of RESUME_KEYS) {
    try {
      localStorage.removeItem(key)
      if (localStorage.getItem(key) !== null) {
        errors.push(safeError("clear-verification-failed", `Could not verify deletion of ${key}.`))
      }
    } catch (error) {
      errors.push(safeError("clear-failed", `Could not delete ${key}.`, error))
    }
  }

  return {
    ok: errors.length === 0,
    code: errors.length ? "clear-failed" : "cleared",
    errors,
    warnings: [],
  }
}

export function clearData() {
  const result = clearDataResult()
  if (!result.ok) console.warn("[Storage] Clear failed:", result.errors.map(error => error.code).join(","))
  return result.ok
}

export function createAutosave(getDataFn, onStatus) {
  let timer = null
  let dirty = false

  const notify = (status, error) => {
    if (typeof onStatus !== "function") return
    try {
      onStatus(status, error)
    } catch (callbackError) {
      console.warn("[Storage] Status callback failed:", callbackError.name)
    }
  }

  const persist = () => {
    notify("saving")
    let data
    try {
      data = getDataFn()
    } catch (error) {
      console.warn("[Storage] Data collection failed:", error.name)
      notify("error", safeError("collection-failed", "Resume data could not be collected.", error))
      return false
    }

    const result = saveDataResult(data)
    notify(result.ok ? "saved" : "error", result.error)
    return result.ok
  }

  function scheduleAutosave() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => scheduleAutosave.flush(), AUTOSAVE_DELAY)
  }

  scheduleAutosave.flush = () => {
    clearTimeout(timer)
    timer = null
    if (!dirty) return true

    dirty = false
    const saved = persist()
    if (!saved) dirty = true
    return saved
  }

  scheduleAutosave.cancel = () => {
    clearTimeout(timer)
    timer = null
    dirty = false
  }

  const onPageHide = () => scheduleAutosave.flush()
  if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide)

  scheduleAutosave.dispose = () => {
    scheduleAutosave.cancel()
    activeAutosaves.delete(scheduleAutosave)
    if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide)
  }

  activeAutosaves.add(scheduleAutosave)
  return scheduleAutosave
}
