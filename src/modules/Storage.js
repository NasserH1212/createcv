/**
 * Storage.js — cleanup for resume data written by earlier releases.
 *
 * Resume content is memory-only. This module must never write resume data; it
 * exists solely to remove current and legacy persistence when a session starts
 * or is reset.
 */

"use strict"

export const RESUME_STORAGE_KEYS = Object.freeze([
  "createcv_data_v3",
  "createcv_backup_v1",
  "createcv_quarantine_v1",
  "createcv_data_v2",
  "createcv_data_v1",
  "createcv_data",
  "createcv_resume",
  "createcv_resume_backup",
  "cv_ai_writes",
])

function safeError(key, cause) {
  return {
    code: "clear-failed",
    message: `Could not delete ${key}.`,
    ...(cause?.name ? { cause: cause.name } : {}),
  }
}

export function clearDataResult() {
  const errors = []

  for (const key of RESUME_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key)
      if (localStorage.getItem(key) !== null) errors.push(safeError(key))
    } catch (error) {
      errors.push(safeError(key, error))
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
  if (!result.ok) console.warn("[Storage] Resume cleanup failed:", result.errors.map(error => error.code).join(","))
  return result.ok
}
