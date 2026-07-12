/**
 * storage.js — LocalStorage persistence
 * Handles save, load, and clear of all resume data.
 * Isolated from UI — only deals with raw data objects.
 */

"use strict"

import { normalizeResumeState, migrateStoredData, toStorageEnvelope } from "./Schema.js"

const STORAGE_KEY    = "createcv_data_v3"
const BACKUP_KEY     = "createcv_backup_v1"
const AUTOSAVE_DELAY = 5000 // 5 seconds — decoupled from live preview
const activeAutosaves = new Set()

/**
 * Normalizes and saves the given state to localStorage inside the
 * versioned envelope. Returns whether the write actually succeeded —
 * callers must not show a success message on false.
 * @param {object} data
 * @returns {boolean}
 */
export function saveData(data) {
  try {
    const { state } = normalizeResumeState(data)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toStorageEnvelope(state)))
    return true
  } catch (err) {
    console.warn("[Storage] Save failed:", err.message)
    return false
  }
}

/**
 * Loads, migrates, and normalizes stored data.
 * Handles the v4 envelope, bare legacy objects, and corrupt JSON.
 *
 * @returns {{ state: object, issues: Array, migrated: boolean } | null}
 *   null when nothing usable is stored.
 */
export function loadData() {
  let raw
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch (err) {
    console.warn("[Storage] Load failed:", err.message)
    return null
  }
  if (!raw) return null

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    console.warn("[Storage] Stored data is corrupt:", err.message)
    return null
  }

  return migrateStoredData(parsed)
}

/**
 * Keeps one last-known-good copy before a destructive or AI-driven
 * replacement, so "Clear all" or a bad AI apply is recoverable.
 * @param {object} data — canonical state to back up
 * @returns {boolean}
 */
export function backupData(data) {
  try {
    const { state } = normalizeResumeState(data)
    localStorage.setItem(BACKUP_KEY, JSON.stringify(toStorageEnvelope(state)))
    return true
  } catch (err) {
    console.warn("[Storage] Backup failed:", err.message)
    return false
  }
}

/**
 * Restores the last backup, if one exists.
 * @returns {{ state: object, issues: Array, migrated: boolean } | null}
 */
export function loadBackup() {
  try {
    const raw = localStorage.getItem(BACKUP_KEY)
    if (!raw) return null
    return migrateStoredData(JSON.parse(raw))
  } catch (err) {
    console.warn("[Storage] Backup load failed:", err.message)
    return null
  }
}

/**
 * Removes all CreateCV data from localStorage.
 */
export function clearData() {
  activeAutosaves.forEach(autosave => autosave.cancel())
  try {
    localStorage.removeItem(STORAGE_KEY)
    return true
  } catch (err) {
    console.warn("[Storage] Clear failed:", err.message)
    return false
  }
}

/**
 * Creates a debounced auto-save function.
 * Call scheduleAutosave(getData) from your form change handlers.
 * @param {Function} getDataFn — function that returns the current state object
 * @param {Function} [onStatus] — receives "saving", "saved", or "error"
 * @returns {Function & {flush: Function, cancel: Function, dispose: Function}}
 */
export function createAutosave(getDataFn, onStatus) {
  let timer = null
  let dirty = false

  const notify = (status, error) => {
    if (typeof onStatus !== "function") return
    try {
      onStatus(status, error)
    } catch (err) {
      console.warn("[Storage] Status callback failed:", err.message)
    }
  }

  const persist = () => {
    notify("saving")
    let data
    try {
      data = getDataFn()
    } catch (err) {
      console.warn("[Storage] Data collection failed:", err.message)
      notify("error", err)
      return false
    }

    const saved = saveData(data)
    notify(saved ? "saved" : "error")
    return saved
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
