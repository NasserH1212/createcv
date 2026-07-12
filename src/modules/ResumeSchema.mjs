/**
 * ResumeSchema.mjs — canonical resume data contract shared by browser and server.
 *
 * This module is intentionally runtime-neutral: no DOM, storage, or Node APIs.
 * Strict mode reports invalid data without truncating it. Recover mode produces a
 * safe canonical value and records every lossy repair as a warning.
 */

"use strict"

export const SCHEMA_VERSION = 4
export const COLLECTION_LIMIT = 10
export const MAX_SECTION_ITEMS = COLLECTION_LIMIT

export const LIMITS = Object.freeze({
  name: 100,
  role: 100,
  email: 120,
  phone: 30,
  location: 100,
  linkedin: 200,
  github: 200,
  summary: 800,
  skills: 500,
})

export const AI_INPUT_LIMITS = Object.freeze({
  jobTitle: 150,
  jobDescription: 3000,
  achievement: 300,
  years: 10,
})

export const ITEM_FIELDS = Object.freeze({
  education: Object.freeze({
    degree: Object.freeze({ max: 150 }),
    university: Object.freeze({ max: 150 }),
    start: Object.freeze({ max: 40 }),
    end: Object.freeze({ max: 40 }),
    gpa: Object.freeze({ max: 40 }),
    current: Object.freeze({ type: "boolean" }),
  }),
  experience: Object.freeze({
    title: Object.freeze({ max: 150 }),
    company: Object.freeze({ max: 150 }),
    start: Object.freeze({ max: 40 }),
    end: Object.freeze({ max: 40 }),
    desc: Object.freeze({ max: 2000 }),
    current: Object.freeze({ type: "boolean" }),
  }),
  projects: Object.freeze({
    name: Object.freeze({ max: 150 }),
    url: Object.freeze({ max: 300, url: true }),
    desc: Object.freeze({ max: 2000 }),
  }),
  certifications: Object.freeze({
    name: Object.freeze({ max: 180 }),
    issuer: Object.freeze({ max: 150 }),
    date: Object.freeze({ max: 40 }),
  }),
  languages: Object.freeze({
    language: Object.freeze({ max: 60 }),
    level: Object.freeze({ max: 30 }),
  }),
})

export const ENUMS = Object.freeze({
  profileType: Object.freeze(["graduate", "experienced"]),
  template: Object.freeze(["classic", "executive", "minimal"]),
  lang: Object.freeze(["en", "ar"]),
})

export const ENUM_DEFAULTS = Object.freeze({
  profileType: "experienced",
  template: "classic",
  lang: "en",
})

export const COMPACT_KEYS = Object.freeze({
  name: "n",
  role: "r",
  email: "e",
  phone: "p",
  location: "l",
  linkedin: "li",
  github: "g",
  summary: "s",
  skills: "sk",
  profileType: "pt",
  template: "tmpl",
  lang: "lang",
  education: "edu",
  experience: "exp",
  projects: "proj",
  certifications: "cert",
  languages: "langs",
})

export const RESUME_LIMITS = Object.freeze({
  fields: LIMITS,
  collections: Object.freeze(Object.fromEntries(
    Object.entries(ITEM_FIELDS).map(([name, fields]) => [
      name,
      Object.freeze({ maxItems: COLLECTION_LIMIT, fields }),
    ])
  )),
  enums: ENUMS,
})

const SECTION_KEYS = Object.freeze(Object.keys(ITEM_FIELDS))
const STRING_KEYS = Object.freeze(Object.keys(LIMITS))
const PRESENT_VALUES = new Set(["present", "current", "حتى الآن", "حالياً", "حاليا"])

const ITEM_ALIASES = Object.freeze({
  education: Object.freeze({ university: ["institution"], start: ["from"], end: ["to"] }),
  experience: Object.freeze({ title: ["jobTitle", "role"], start: ["from"], end: ["to"], desc: ["description"] }),
  projects: Object.freeze({ name: ["projectName", "title"], desc: ["description"] }),
  certifications: Object.freeze({ name: ["certification", "title"], issuer: ["organization"] }),
  languages: Object.freeze({ language: ["name"], level: ["proficiency"] }),
})

export class ResumeSchemaError extends Error {
  constructor(message, errors = []) {
    super(message)
    this.name = "ResumeSchemaError"
    this.code = "RESUME_SCHEMA_INVALID"
    this.errors = errors
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function issue(code, path, message, details = {}) {
  return { code, path, message, ...details }
}

function pick(source, key, aliases = []) {
  if (source[key] !== undefined) return { value: source[key], key, aliased: false }
  for (const alias of aliases) {
    if (source[alias] !== undefined) return { value: source[alias], key: alias, aliased: true }
  }
  return { value: undefined, key, aliased: false }
}

function readRoot(source, key) {
  const compact = COMPACT_KEYS[key]
  const aliases = compact && compact !== key ? [compact] : []
  if (key === "languages") aliases.push("languagesData")
  return pick(source, key, aliases)
}

function addAliasWarning(result, aliased, canonicalPath, actualKey) {
  if (!aliased) return
  result.warnings.push(issue(
    "legacy-alias",
    canonicalPath,
    `Migrated legacy field ${actualKey} to ${canonicalPath}.`,
    { from: actualKey }
  ))
  result.migrated = true
}

function normalizeString(value, max, path, result) {
  if (value === undefined || value === null) return ""

  if (typeof value !== "string") {
    if (!result.recover) {
      result.errors.push(issue("invalid-type", path, `${path} must be a string.`, { expected: "string" }))
      return value
    }
    result.warnings.push(issue("coerced-string", path, `${path} was converted to text.`))
    value = String(value)
  }

  if (value.length <= max) return value
  if (!result.recover) {
    result.errors.push(issue("too-long", path, `${path} exceeds ${max} characters.`, {
      limit: max,
      actual: value.length,
    }))
    return value
  }

  result.warnings.push(issue("truncated", path, `${path} was shortened to ${max} characters.`, {
    limit: max,
    actual: value.length,
  }))
  return value.slice(0, max)
}

function normalizeEnum(value, field, result) {
  const fallback = ENUM_DEFAULTS[field]
  if (value === undefined || value === null || value === "") return fallback
  if (typeof value === "string" && ENUMS[field].includes(value)) return value

  if (!result.recover) {
    result.errors.push(issue("invalid-enum", field, `${field} is not supported.`, {
      allowed: [...ENUMS[field]],
    }))
  } else {
    result.warnings.push(issue("defaulted-enum", field, `${field} was reset to ${fallback}.`, {
      fallback,
    }))
  }
  return fallback
}

function normalizeBoolean(value, path, result) {
  if (value === undefined || value === null || value === "") return false
  if (typeof value === "boolean") return value

  if (result.recover && [1, "1", "true"].includes(value)) {
    result.warnings.push(issue("coerced-boolean", path, `${path} was converted to true.`))
    return true
  }
  if (result.recover && [0, "0", "false"].includes(value)) {
    result.warnings.push(issue("coerced-boolean", path, `${path} was converted to false.`))
    return false
  }

  if (!result.recover) {
    result.errors.push(issue("invalid-type", path, `${path} must be a boolean.`, { expected: "boolean" }))
  } else {
    result.warnings.push(issue("defaulted-boolean", path, `${path} was reset to false.`))
  }
  return false
}

function isPresentText(value) {
  return typeof value === "string" && PRESENT_VALUES.has(value.trim().toLocaleLowerCase("en"))
}

function normalizeItem(item, section, index, result) {
  const path = `${section}[${index}]`
  if (!isPlainObject(item)) {
    const entry = issue("invalid-item", path, `${path} must be an object.`)
    if (result.recover) result.warnings.push(entry)
    else result.errors.push(entry)
    return result.recover ? null : item
  }

  const output = {}
  for (const [key, rule] of Object.entries(ITEM_FIELDS[section])) {
    const aliases = ITEM_ALIASES[section]?.[key] ?? []
    const field = pick(item, key, aliases)
    addAliasWarning(result, field.aliased, `${path}.${key}`, field.key)

    output[key] = rule.type === "boolean"
      ? normalizeBoolean(field.value, `${path}.${key}`, result)
      : normalizeString(field.value, rule.max, `${path}.${key}`, result)

    if (rule.url && output[key]) {
      const safe = safeWebUrl(output[key])
      if (!safe) {
        const entry = issue("unsafe-url", `${path}.${key}`, `${path}.${key} must use HTTP or HTTPS.`)
        if (result.recover) {
          result.warnings.push(entry)
          output[key] = ""
        } else {
          result.errors.push(entry)
        }
      } else {
        output[key] = safe
      }
    }
  }

  if (Object.hasOwn(output, "current")) {
    const endWasPresent = isPresentText(output.end)
    const currentWasProvided = item.current !== undefined && item.current !== null && item.current !== ""

    if (!currentWasProvided && endWasPresent) {
      output.current = true
      output.end = ""
      result.warnings.push(issue("migrated-current", `${path}.current`, "Converted a legacy Present date to the current flag."))
      result.migrated = true
    } else if (output.current && output.end) {
      if (endWasPresent || result.recover) {
        output.end = ""
        result.warnings.push(issue("cleared-current-end", `${path}.end`, "Cleared the end date because current is true."))
      } else {
        result.errors.push(issue("current-end-conflict", `${path}.end`, "End date must be empty when current is true."))
      }
    } else if (!output.current && endWasPresent) {
      if (result.recover) {
        output.current = true
        output.end = ""
        result.warnings.push(issue("migrated-current", `${path}.current`, "Converted a Present date to the current flag."))
      } else {
        result.errors.push(issue("current-end-conflict", `${path}.end`, "Present requires current to be true."))
      }
    }
  }

  return output
}

function normalizeCollection(value, section, result) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    const entry = issue("invalid-list", section, `${section} must be an array.`)
    if (result.recover) result.warnings.push(entry)
    else result.errors.push(entry)
    return []
  }

  let values = value
  if (value.length > COLLECTION_LIMIT) {
    const entry = issue(
      result.recover ? "list-truncated" : "too-many-items",
      section,
      `${section} supports at most ${COLLECTION_LIMIT} items.`,
      { limit: COLLECTION_LIMIT, actual: value.length }
    )
    if (result.recover) {
      result.warnings.push(entry)
      values = value.slice(0, COLLECTION_LIMIT)
    } else {
      result.errors.push(entry)
    }
  }

  return values
    .map((item, index) => normalizeItem(item, section, index, result))
    .filter(item => item !== null)
}

function createResultContext(mode) {
  if (!['strict', 'recover'].includes(mode)) {
    throw new TypeError('Resume schema mode must be "strict" or "recover".')
  }
  return {
    recover: mode === "recover",
    errors: [],
    warnings: [],
    migrated: false,
  }
}

export function createEmptyResume() {
  return {
    name: "",
    role: "",
    email: "",
    phone: "",
    location: "",
    linkedin: "",
    github: "",
    summary: "",
    skills: "",
    profileType: ENUM_DEFAULTS.profileType,
    lang: ENUM_DEFAULTS.lang,
    template: ENUM_DEFAULTS.template,
    education: [],
    experience: [],
    projects: [],
    certifications: [],
    languages: [],
  }
}

/**
 * @param {unknown} input
 * @param {{mode?: "strict"|"recover"}} options
 */
export function normalizeResume(input, { mode = "strict" } = {}) {
  const result = createResultContext(mode)
  let source = input
  let sourceVersion = null

  if (isPlainObject(source) && typeof source.v === "number" && Object.hasOwn(source, "data")) {
    sourceVersion = source.v
    source = source.data
    result.migrated = sourceVersion !== SCHEMA_VERSION
    if (sourceVersion > SCHEMA_VERSION) {
      result.warnings.push(issue("newer-version", "v", "Resume data was created by a newer schema version.", {
        version: sourceVersion,
      }))
    }
  } else if (isPlainObject(source)) {
    const declared = source._schemaVersion ?? source.schemaVersion ?? source.sv
    if (declared !== undefined) {
      const parsed = Number(declared)
      if (Number.isInteger(parsed) && parsed > 0) sourceVersion = parsed
      else if (result.recover) result.warnings.push(issue("invalid-version", "schemaVersion", "Ignored an invalid schema version."))
      else result.errors.push(issue("invalid-version", "schemaVersion", "Schema version must be a positive integer."))
    }
  }

  if (!isPlainObject(source)) {
    result.errors.push(issue("invalid-root", "", "Resume data must be an object."))
    const data = createEmptyResume()
    return {
      ok: false,
      data,
      state: data,
      errors: result.errors,
      warnings: result.warnings,
      issues: [...result.errors, ...result.warnings],
      version: SCHEMA_VERSION,
      sourceVersion,
      migrated: result.migrated,
    }
  }

  const data = createEmptyResume()
  for (const key of STRING_KEYS) {
    const field = readRoot(source, key)
    addAliasWarning(result, field.aliased, key, field.key)
    data[key] = normalizeString(field.value, LIMITS[key], key, result)
  }

  for (const fieldName of ["profileType", "lang", "template"]) {
    const field = readRoot(source, fieldName)
    addAliasWarning(result, field.aliased, fieldName, field.key)
    data[fieldName] = normalizeEnum(field.value, fieldName, result)
  }

  for (const section of SECTION_KEYS) {
    const field = readRoot(source, section)
    addAliasWarning(result, field.aliased, section, field.key)
    data[section] = normalizeCollection(field.value, section, result)
  }

  if (sourceVersion !== null && sourceVersion !== SCHEMA_VERSION) result.migrated = true

  return {
    ok: result.errors.length === 0,
    data,
    state: data,
    errors: result.errors,
    warnings: result.warnings,
    issues: [...result.errors, ...result.warnings],
    version: SCHEMA_VERSION,
    sourceVersion,
    migrated: result.migrated,
  }
}

export function validateResume(input, options = {}) {
  return normalizeResume(input, { ...options, mode: options.mode ?? "strict" })
}

/** Compatibility API used by the existing browser modules. */
export function normalizeResumeState(input) {
  const normalized = normalizeResume(input, { mode: "recover" })
  return { state: normalized.data, issues: normalized.issues }
}

export function toCompactPayload(state) {
  const output = {}
  for (const [full, compact] of Object.entries(COMPACT_KEYS)) output[compact] = state?.[full]
  output.sv = SCHEMA_VERSION
  return output
}

export function toCompactShare(input, { mode = "strict" } = {}) {
  const normalized = normalizeResume(input, { mode })
  return { ...normalized, data: normalized.ok ? toCompactPayload(normalized.data) : null }
}

export function fromCompactShare(payload, { mode = "strict" } = {}) {
  return normalizeResume(payload, { mode })
}

export function hasResumeContent(state) {
  if (!isPlainObject(state)) return false
  return Boolean(
    state.name?.trim?.() || state.role?.trim?.() || state.summary?.trim?.() || state.skills?.trim?.() ||
    SECTION_KEYS.some(section => Array.isArray(state[section]) && state[section].length > 0)
  )
}

export function toStorageEnvelope(state) {
  return { v: SCHEMA_VERSION, savedAt: new Date().toISOString(), data: state }
}

export function migrateStoredData(raw) {
  if (!isPlainObject(raw)) return null

  const isEnvelope = typeof raw.v === "number" && Object.hasOwn(raw, "data")
  const sourceVersion = isEnvelope ? raw.v : null
  const normalized = normalizeResume(raw, { mode: "recover" })
  if (normalized.errors.some(error => error.code === "invalid-root")) return null
  const futureVersion = sourceVersion !== null && sourceVersion > SCHEMA_VERSION

  return {
    state: normalized.data,
    data: normalized.data,
    issues: normalized.issues,
    errors: normalized.errors,
    warnings: normalized.warnings,
    migrated: futureVersion ? false : (!isEnvelope || sourceVersion !== SCHEMA_VERSION || normalized.warnings.length > 0),
    futureVersion,
    sourceVersion,
    version: SCHEMA_VERSION,
  }
}

export function normalizeDigits(text) {
  if (typeof text !== "string") return ""
  return text
    .replace(/[٠-٩]/g, character => String(character.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, character => String(character.charCodeAt(0) - 0x06f0))
}

export function isValidEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(value)
}

export function isValidPhone(value) {
  return normalizeDigits(value).replace(/\D/g, "").length >= 7
}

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

function projectResumeForAi(state) {
  return {
    role: state.role,
    profileType: state.profileType,
    summary: state.summary,
    skills: state.skills,
    education: state.education.map(({ degree, university, start, end, gpa, current }) => ({
      degree, university, start, end, gpa, current,
    })),
    experience: state.experience.map(({ title, company, start, end, desc, current }) => ({
      title, company, start, end, desc, current,
    })),
    projects: state.projects.map(({ name, desc }) => ({ name, desc })),
    certifications: state.certifications.map(({ name, issuer, date }) => ({ name, issuer, date })),
    languages: state.languages.map(({ language, level }) => ({ language, level })),
  }
}

/**
 * Returns a PII-minimized resume projection for an AI task.
 * Supports the preferred (task, input) signature and the legacy reverse order.
 */
export function selectAiPayload(taskOrInput, inputOrTask, options = {}) {
  const task = typeof taskOrInput === "string" ? taskOrInput : inputOrTask
  const input = typeof taskOrInput === "string" ? inputOrTask : taskOrInput
  const normalizedTask = task === "analyze" ? "analysis" : task
  const normalized = normalizeResume(input, { mode: options.mode ?? "strict" })
  if (!normalized.ok) return { ...normalized, data: null, task: normalizedTask }

  let data
  if (["analysis", "optimize", "tailor"].includes(normalizedTask)) {
    data = projectResumeForAi(normalized.data)
  } else if (normalizedTask === "onboarding") {
    data = {
      role: normalized.data.role,
      profileType: normalized.data.profileType,
      lang: normalized.data.lang,
    }
  } else {
    const errors = [issue("unsupported-ai-task", "task", `Unsupported AI task: ${String(task)}`)]
    return { ...normalized, ok: false, data: null, errors, issues: [...errors, ...normalized.warnings], task: normalizedTask }
  }

  return { ...normalized, data, task: normalizedTask }
}
