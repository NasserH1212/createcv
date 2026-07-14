/**
 * StateCoordinator.js — revision and conflict tracking for async workflows.
 */

"use strict"

let revision = 0
let sessionGeneration = 0
const listeners = new Set()

function readPath(source, path) {
  if (path === "*") return source
  return path.split(".").reduce((value, key) => value?.[key], source)
}

function cloneValue(value) {
  if (value === undefined) return undefined
  try {
    return structuredClone(value)
  } catch {
    return JSON.parse(JSON.stringify(value))
  }
}

function equalValue(left, right) {
  if (Object.is(left, right)) return true
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

export function markResumeChanged(paths = ["*"]) {
  revision += 1
  const normalized = Array.isArray(paths) && paths.length ? paths : ["*"]
  listeners.forEach(listener => {
    try {
      listener({ revision, paths: normalized })
    } catch (error) {
      console.warn("[State] Change listener failed:", error?.message || error)
    }
  })
  return revision
}

export function getResumeRevision() {
  return revision
}

/** Invalidates every outstanding snapshot without retaining prior state. */
export function resetResumeStateCoordinator() {
  sessionGeneration += 1
  revision += 1
  listeners.forEach(listener => {
    try {
      listener({ revision, paths: ["*"] })
    } catch (error) {
      console.warn("[State] Reset listener failed:", error?.message || error)
    }
  })
  return revision
}

export function captureResumeSnapshot(state, paths = ["*"]) {
  const normalized = Array.isArray(paths) && paths.length ? paths : ["*"]
  const values = Object.fromEntries(
    normalized.map(path => [path, cloneValue(readPath(state, path))])
  )
  return { revision, sessionGeneration, paths: normalized, values }
}

export function getSnapshotConflicts(snapshot, currentState) {
  if (!snapshot?.paths || !snapshot.values) return ["*"]
  if (snapshot.sessionGeneration !== sessionGeneration) return [...snapshot.paths]
  return snapshot.paths.filter(path => !equalValue(snapshot.values[path], readPath(currentState, path)))
}

export function isSnapshotCurrent(snapshot, currentState) {
  return getSnapshotConflicts(snapshot, currentState).length === 0
}

export function subscribeToResumeChanges(listener) {
  if (typeof listener !== "function") return () => {}
  listeners.add(listener)
  return () => listeners.delete(listener)
}
