/**
 * Schema.js — the single canonical resume schema.
 *
 * This module is the one source of truth for every field, length limit,
 * collection cap, and enum in the product. It is imported by:
 *   - the browser (form limits, storage, share links, validation)
 *   - the Node server (dynamic import — request sanitization)
 *   - the test suite
 *
 * It must therefore stay pure: no DOM, no Node APIs, no side effects.
 * `URL` is the only global it touches, available in both runtimes.
 */

"use strict"

/** Bump when the stored/shared shape changes in a way that needs migration. */
export const SCHEMA_VERSION = 4

/**
 * Canonical per-field maximum lengths for top-level resume fields.
 * The server accepts exactly what the form accepts — no silent mismatch.
 */
export const LIMITS = {
  name: 100,
  role: 100,
  email: 120,
  phone: 30,
  location: 100,
  linkedin: 200,
  github: 200,
  summary: 800,
  skills: 500,
}

/** Inputs that belong to AI requests rather than the resume itself. */
export const AI_INPUT_LIMITS = {
  jobTitle: 150,
  jobDescription: 3000,
  achievement: 300,
  years: 10,
}

/** Maximum number of entries per repeated section. */
export const MAX_SECTION_ITEMS = 10

/** Canonical repeated-section item shapes. `max` = string length cap. */
export const ITEM_FIELDS = {
  education: {
    degree: { max: 150 },
    university: { max: 150 },
    start: { max: 40 },
    end: { max: 40 },
    gpa: { max: 40 },
    current: { type: "boolean" },
  },
  experience: {
    title: { max: 150 },
    company: { max: 150 },
    start: { max: 40 },
    end: { max: 40 },
    desc: { max: 2000 },
    current: { type: "boolean" },
  },
  projects: {
    name: { max: 150 },
    url: { max: 300, url: true },
    desc: { max: 2000 },
  },
  certifications: {
    name: { max: 180 },
    issuer: { max: 150 },
    date: { max: 40 },
  },
  languages: {
    language: { max: 60 },
    level: { max: 30 },
  },
}

export const ENUMS = {
  profileType: ["graduate", "experienced"],
  template: ["classic", "executive", "minimal"],
  lang: ["en", "ar"],
}

export const ENUM_DEFAULTS = {
  profileType: "experienced",
  template: "classic",
  lang: "en",
}

/** Compact keys used inside share-link payloads (v1 wire format). */
export const COMPACT_KEYS = {
  name: "n", role: "r", email: "e", phone: "p", location: "l",
  linkedin: "li", github: "g", summary: "s", skills: "sk",
  profileType: "pt", template: "tmpl", lang: "lang",
  education: "edu", experience: "exp", projects: "proj",
  certifications: "cert", languages: "langs",
}

const SECTION_KEYS = ["education", "experience", "projects", "certifications", "languages"]
const STRING_KEYS = Object.keys(LIMITS)

// ─── Primitive coercers ────────────────────────────────────────────────────────

/** Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) → ASCII digits. */
export function normalizeDigits(text) {
  if (typeof text !== "string") return ""
  return text
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06f0))
}

function clampString(value, max, issues, path) {
  if (value === undefined || value === null) return ""
  const str = typeof value === "string" ? value : String(value)
  const trimmed = str.trim()
  if (trimmed.length > max) {
    issues?.push({ code: "truncated", path, limit: max })
    return trimmed.slice(0, max)
  }
  return trimmed
}

function coerceEnum(value, field) {
  return ENUMS[field].includes(value) ? value : ENUM_DEFAULTS[field]
}

/**
 * Normalizes a user-entered web URL; rejects unsafe protocols.
 * Bare domains become HTTPS. Returns "" when the value is not a safe web URL.
 */
export function safeWebUrl(value) {
  if (typeof value !== "string") return ""
  const raw = value.trim()
  if (!raw) return ""

  const isBareHostWithPort = /^(?:(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d-]+|localhost|127(?:\.\d{1,3}){3}|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(raw)
  const hasExplicitScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) && !isBareHostWithPort
  const candidate = raw.startsWith("//") ? `https:${raw}` : hasExplicitScheme ? raw : `https://${raw}`

  try {
    const parsed = new URL(candidate)
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return ""
    const hasWebPrefix = raw.startsWith("//") || hasExplicitScheme
    const isBareWebHost = parsed.hostname === "localhost"
      || parsed.hostname.includes(".")
      || parsed.hostname.includes(":")
    if (!hasWebPrefix && !isBareWebHost) return ""
    return parsed.href
  } catch {
    return ""
  }
}

// ─── Validation primitives (shared by client validation + server checks) ─────

export function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(value)
}

/** Accepts Western and Arabic-Indic digits; requires at least 7 digits. */
export function isValidPhone(value) {
  return normalizeDigits(value).replace(/\D/g, "").length >= 7
}

// ─── Normalization ────────────────────────────────────────────────────────────

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function readRaw(raw, key) {
  // Full key wins; compact share key is the fallback.
  if (raw[key] !== undefined) return raw[key]
  const compact = COMPACT_KEYS[key]
  if (compact && raw[compact] !== undefined) return raw[compact]
  // Historical alias kept for legacy share payloads.
  if (key === "languages" && raw.languagesData !== undefined) return raw.languagesData
  return undefined
}

function normalizeItems(rawValue, section, issues) {
  if (rawValue === undefined || rawValue === null) return []
  if (!Array.isArray(rawValue)) {
    issues?.push({ code: "invalid-list", path: section })
    return []
  }
  if (rawValue.length > MAX_SECTION_ITEMS) {
    issues?.push({ code: "list-truncated", path: section, limit: MAX_SECTION_ITEMS })
  }

  const fields = ITEM_FIELDS[section]
  return rawValue.slice(0, MAX_SECTION_ITEMS).map((item, index) => {
    const source = isPlainObject(item) ? item : {}
    if (!isPlainObject(item)) issues?.push({ code: "invalid-item", path: `${section}[${index}]` })

    const out = {}
    for (const [key, rule] of Object.entries(fields)) {
      if (rule.type === "boolean") {
        out[key] = source[key] === true
      } else {
        out[key] = clampString(source[key], rule.max, issues, `${section}[${index}].${key}`)
        if (rule.url && out[key]) {
          const safe = safeWebUrl(out[key])
          if (!safe) issues?.push({ code: "unsafe-url", path: `${section}[${index}].${key}` })
          out[key] = safe
        }
      }
    }
    return out
  })
}

/**
 * Normalizes any raw resume-shaped input (form state, stored data, share
 * payloads, API request bodies) into the canonical full-key state.
 *
 * Never throws. Unknown keys are dropped, strings clamped, booleans coerced,
 * enums defaulted, arrays capped. Every lossy operation is recorded in
 * `issues` so callers can surface it instead of truncating silently.
 *
 * @param {unknown} raw
 * @returns {{ state: object, issues: Array<{code:string, path?:string, limit?:number}> }}
 */
export function normalizeResumeState(raw) {
  const issues = []
  const source = isPlainObject(raw) ? raw : {}
  if (!isPlainObject(raw)) issues.push({ code: "invalid-root" })

  const state = {}
  for (const key of STRING_KEYS) {
    state[key] = clampString(readRaw(source, key), LIMITS[key], issues, key)
  }
  state.profileType = coerceEnum(readRaw(source, "profileType"), "profileType")
  state.template = coerceEnum(readRaw(source, "template"), "template")
  state.lang = coerceEnum(readRaw(source, "lang"), "lang")

  for (const section of SECTION_KEYS) {
    state[section] = normalizeItems(readRaw(source, section), section, issues)
  }

  return { state, issues }
}

/** Converts canonical state into the compact share-link payload shape. */
export function toCompactPayload(state) {
  const out = {}
  for (const [full, compact] of Object.entries(COMPACT_KEYS)) {
    out[compact] = state[full]
  }
  return out
}

/** True when the resume has any user-entered content worth keeping. */
export function hasResumeContent(state) {
  if (!isPlainObject(state)) return false
  return Boolean(
    state.name?.trim() || state.role?.trim() || state.summary?.trim() || state.skills?.trim() ||
    state.education?.length || state.experience?.length || state.projects?.length ||
    state.certifications?.length || state.languages?.length
  )
}

// ─── Stored-data migration ────────────────────────────────────────────────────

/**
 * Migrates any historical localStorage payload to the canonical shape.
 *
 * v4 envelope: { v: 4, savedAt: ISO, data: {...canonical state} }
 * v3 and earlier: the bare state object (full or compact keys).
 *
 * @param {unknown} raw — parsed JSON from storage
 * @returns {{ state: object, issues: Array, migrated: boolean } | null}
 *   null when the payload is unusable.
 */
export function migrateStoredData(raw) {
  if (!isPlainObject(raw)) return null

  if (typeof raw.v === "number") {
    if (raw.v > SCHEMA_VERSION) {
      // Data written by a newer app version: normalize what we understand
      // rather than destroying it.
      const { state, issues } = normalizeResumeState(raw.data)
      issues.push({ code: "newer-version", limit: raw.v })
      return { state, issues, migrated: true }
    }
    const { state, issues } = normalizeResumeState(raw.data)
    return { state, issues, migrated: false }
  }

  // Legacy bare object (v3 and earlier).
  const { state, issues } = normalizeResumeState(raw)
  return { state, issues, migrated: true }
}

/** Wraps canonical state in the versioned storage envelope. */
export function toStorageEnvelope(state) {
  return { v: SCHEMA_VERSION, savedAt: new Date().toISOString(), data: state }
}
