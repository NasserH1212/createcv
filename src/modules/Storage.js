/**
 * storage.js — LocalStorage persistence
 * Handles save, load, and clear of all resume data.
 * Isolated from UI — only deals with raw data objects.
 */

"use strict"

const STORAGE_KEY    = "createcv_data_v3"
const AUTOSAVE_DELAY = 5000 // 5 seconds — decoupled from live preview
const activeAutosaves = new Set()

/**
 * Serializes and saves the given data to localStorage.
 * Silently catches errors (private browsing, storage full, etc.).
 * @param {object} data
 * @returns {boolean} Whether the data was persisted successfully.
 */
export function saveData(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    return true
  } catch (err) {
    console.warn("[Storage] Save failed:", err.message)
    return false
  }
}

/**
 * Loads and parses data from localStorage.
 * Returns null if no data exists or parsing fails.
 * @returns {object|null}
 */
export function loadData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw)
  } catch (err) {
    console.warn("[Storage] Load failed:", err.message)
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
