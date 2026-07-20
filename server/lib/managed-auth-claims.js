"use strict"

const { AppError } = require("./errors.js")

const ALLOWED_FIELDS = Object.freeze(new Set([
  "provider",
  "subject",
  "emailNormalized",
  "emailVerified",
  "authenticatedAt",
  "claimsVerified",
]))
const PROVIDER_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/u
const SUBJECT_MAX_LENGTH = 255
const EMAIL_MAX_LENGTH = 320
const DEFAULT_CLOCK_SKEW_MS = 60_000
const DEFAULT_MAX_AUTH_AGE_MS = 300_000

function claimsError(code, message) {
  return new AppError(500, code, message, { expose: false })
}

function hasControlCharacters(value) {
  return [...value].some(character => {
    const code = character.codePointAt(0)
    return code <= 31 || code === 127
  })
}

function nowDate(clock) {
  const value = typeof clock === "function" ? clock() : new Date()
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  return date
}

function positiveDuration(value, fallback) {
  const duration = value === undefined ? fallback : value
  if (!Number.isSafeInteger(duration) || duration <= 0) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims policy is invalid.")
  }
  return duration
}

function nonNegativeDuration(value, fallback) {
  const duration = value === undefined ? fallback : value
  if (!Number.isSafeInteger(duration) || duration < 0) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims policy is invalid.")
  }
  return duration
}

function validateEmail(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== "string" || value.length === 0 || value.length > EMAIL_MAX_LENGTH || value !== value.trim().toLowerCase()) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  if (/\s/u.test(value) || hasControlCharacters(value) || !/^[^@]+@[^@]+\.[^@]+$/u.test(value)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  return value
}

function parseAuthenticatedAt(value) {
  if (!(typeof value === "string" || typeof value === "number" || value instanceof Date)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  return date
}

function assertAuthenticationAge(authenticatedAt, options = {}) {
  const timestamp = parseAuthenticatedAt(authenticatedAt)
  const now = nowDate(options.clock)
  const clockSkewMs = nonNegativeDuration(options.clockSkewMs, DEFAULT_CLOCK_SKEW_MS)
  const maxAgeMs = positiveDuration(options.maxAgeMs, DEFAULT_MAX_AUTH_AGE_MS)
  if (timestamp.valueOf() > now.valueOf() + clockSkewMs) {
    throw claimsError("AUTH_CLAIMS_FUTURE_TIMESTAMP", "Authentication time is invalid.")
  }
  if (now.valueOf() - timestamp.valueOf() > maxAgeMs) {
    throw claimsError("AUTH_CLAIMS_TOO_OLD", "Authentication is too old.")
  }
  return timestamp
}

function validateManagedAuthClaims(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  for (const field of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(field)) throw claimsError("AUTH_CLAIMS_UNSUPPORTED_FIELD", "Authentication claims contain an unsupported field.")
  }
  // This is an internal adapter assertion, not public evidence of verification.
  if (input.claimsVerified !== true) throw claimsError("AUTH_CLAIMS_UNVERIFIED", "Authentication claims are unverified.")
  if (typeof input.provider !== "string" || !PROVIDER_PATTERN.test(input.provider)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  if (typeof input.subject !== "string" || input.subject.length === 0 || input.subject.length > SUBJECT_MAX_LENGTH
    || input.subject !== input.subject.trim() || hasControlCharacters(input.subject)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  const emailNormalized = validateEmail(input.emailNormalized)
  if (typeof input.emailVerified !== "boolean" || (emailNormalized === null && input.emailVerified)) {
    throw claimsError("AUTH_CLAIMS_INVALID", "Authentication claims are invalid.")
  }
  const authenticatedAt = assertAuthenticationAge(input.authenticatedAt, options)
  return Object.freeze({
    provider: input.provider,
    subject: input.subject,
    emailNormalized,
    emailVerified: input.emailVerified,
    authenticatedAt: authenticatedAt.toISOString(),
    claimsVerified: true,
  })
}

module.exports = {
  DEFAULT_CLOCK_SKEW_MS,
  DEFAULT_MAX_AUTH_AGE_MS,
  assertAuthenticationAge,
  validateManagedAuthClaims,
}
