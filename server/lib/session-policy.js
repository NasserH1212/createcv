"use strict"

const { AppError } = require("./errors.js")
const { isValidSessionTokenFormat } = require("./session-token.js")

const COOKIE_NAME = "createcv_session"
const COOKIE_PATH = "/"
const DEFAULT_IDLE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_ABSOLUTE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_TOUCH_INTERVAL_MS = 15 * 60 * 1000
const DEFAULT_MAX_CLAIM_AGE_MS = 5 * 60 * 1000
const INTEGER_PATTERN = /^\d+$/u
const COOKIE_PAIR_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
const COOKIE_VALUE = /^[\x21-\x3a\x3c-\x7e]+$/u

function policyError(code, message) {
  return new AppError(500, code, message, { expose: false })
}

function parseInteger(env, name, fallback, min, max) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  if (typeof raw !== "string" || !INTEGER_PATTERN.test(raw)) throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  return value
}

function parseBoolean(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  if (typeof raw !== "string") throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  if (raw.trim().toLowerCase() === "true") return true
  if (raw.trim().toLowerCase() === "false") return false
  throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
}

function readSessionPolicy(env = {}, nodeEnv = "development") {
  if (!env || typeof env !== "object" || !["development", "test", "production"].includes(nodeEnv)) {
    throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  }
  const idleTtlMs = parseInteger(env, "AUTH_SESSION_IDLE_TTL_MS", DEFAULT_IDLE_TTL_MS, 60_000, 31 * 24 * 60 * 60 * 1000)
  const absoluteTtlMs = parseInteger(env, "AUTH_SESSION_ABSOLUTE_TTL_MS", DEFAULT_ABSOLUTE_TTL_MS, 60_000, 365 * 24 * 60 * 60 * 1000)
  const touchIntervalMs = parseInteger(env, "AUTH_SESSION_TOUCH_INTERVAL_MS", DEFAULT_TOUCH_INTERVAL_MS, 1_000, 24 * 60 * 60 * 1000)
  const maxClaimAgeMs = parseInteger(env, "AUTH_SESSION_MAX_CLAIM_AGE_MS", DEFAULT_MAX_CLAIM_AGE_MS, 1_000, 24 * 60 * 60 * 1000)
  if (absoluteTtlMs < idleTtlMs || touchIntervalMs >= idleTtlMs) throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  const secure = parseBoolean(env, "AUTH_COOKIE_SECURE", nodeEnv === "production")
  if (nodeEnv === "production" && !secure) throw policyError("SESSION_COOKIE_SECURE_REQUIRED", "A secure session cookie is required.")
  const rawSameSite = env.AUTH_COOKIE_SAME_SITE === undefined || env.AUTH_COOKIE_SAME_SITE === "" ? "lax" : env.AUTH_COOKIE_SAME_SITE
  if (typeof rawSameSite !== "string" || !["lax", "strict"].includes(rawSameSite.trim().toLowerCase())) {
    throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  }
  const sameSite = rawSameSite.trim().toLowerCase()
  return Object.freeze({
    idleTtlMs,
    absoluteTtlMs,
    touchIntervalMs,
    maxClaimAgeMs,
    cookie: Object.freeze({ name: COOKIE_NAME, path: COOKIE_PATH, httpOnly: true, secure, sameSite }),
  })
}

function validatePolicy(policy) {
  if (!policy || typeof policy !== "object" || !policy.cookie || policy.cookie.name !== COOKIE_NAME
    || policy.cookie.path !== COOKIE_PATH || policy.cookie.httpOnly !== true || !["lax", "strict"].includes(policy.cookie.sameSite)
    || typeof policy.cookie.secure !== "boolean" || !Number.isSafeInteger(policy.idleTtlMs) || policy.idleTtlMs <= 0) {
    throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  }
  return policy
}

function cookieScope(policy) {
  const checked = validatePolicy(policy)
  return [`Path=${COOKIE_PATH}`, "HttpOnly", `SameSite=${checked.cookie.sameSite === "lax" ? "Lax" : "Strict"}`, ...(checked.cookie.secure ? ["Secure"] : [])]
}

function serializeSessionCookie(token, policy) {
  if (!isValidSessionTokenFormat(token)) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
  const checked = validatePolicy(policy)
  const maxAge = Math.floor(checked.idleTtlMs / 1000)
  if (maxAge < 1) throw policyError("SESSION_POLICY_INVALID", "Session policy is invalid.")
  return `${COOKIE_NAME}=${token}; ${cookieScope(checked).join("; ")}; Max-Age=${maxAge}`
}

function serializeSessionCookieDeletion(policy) {
  return `${COOKIE_NAME}=; ${cookieScope(policy).join("; ")}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
}

function extractSessionCookie(cookieHeader) {
  if (cookieHeader === undefined || cookieHeader === null || cookieHeader === "") return null
  if (typeof cookieHeader !== "string" || /[\r\n]/u.test(cookieHeader)) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
  let found = null
  for (const segment of cookieHeader.split(";")) {
    const pair = segment.trim()
    if (!pair) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
    const separator = pair.indexOf("=")
    if (separator <= 0) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1)
    if (!COOKIE_PAIR_NAME.test(name) || !COOKIE_VALUE.test(value)) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
    if (name !== COOKIE_NAME) continue
    if (found !== null) throw policyError("SESSION_COOKIE_DUPLICATE", "Duplicate session cookie.")
    if (!isValidSessionTokenFormat(value)) throw policyError("SESSION_COOKIE_INVALID", "Session cookie is invalid.")
    found = value
  }
  return found
}

module.exports = {
  COOKIE_NAME,
  DEFAULT_ABSOLUTE_TTL_MS,
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_MAX_CLAIM_AGE_MS,
  DEFAULT_TOUCH_INTERVAL_MS,
  extractSessionCookie,
  readSessionPolicy,
  serializeSessionCookie,
  serializeSessionCookieDeletion,
}
