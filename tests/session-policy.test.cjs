"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { generateSessionToken } = require("../server/lib/session-token.js")
const {
  COOKIE_NAME,
  DEFAULT_ABSOLUTE_TTL_MS,
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_MAX_CLAIM_AGE_MS,
  DEFAULT_TOUCH_INTERVAL_MS,
  extractSessionCookie,
  readSessionPolicy,
  serializeSessionCookie,
  serializeSessionCookieDeletion,
} = require("../server/lib/session-policy.js")

const token = generateSessionToken(() => Buffer.alloc(32, 9))

test("ADR defaults are immutable and keep a fixed host-only HttpOnly cookie", () => {
  const policy = readSessionPolicy({}, "production")
  assert.equal(policy.idleTtlMs, DEFAULT_IDLE_TTL_MS)
  assert.equal(policy.absoluteTtlMs, DEFAULT_ABSOLUTE_TTL_MS)
  assert.equal(policy.touchIntervalMs, DEFAULT_TOUCH_INTERVAL_MS)
  assert.equal(policy.maxClaimAgeMs, DEFAULT_MAX_CLAIM_AGE_MS)
  assert.deepEqual(policy.cookie, { name: "createcv_session", path: "/", httpOnly: true, secure: true, sameSite: "lax" })
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.cookie))
  assert.equal(COOKIE_NAME, "createcv_session")
})

test("strict bounded lifetime configuration enforces absolute, idle, touch, and claim-age relationships", () => {
  const custom = readSessionPolicy({ AUTH_SESSION_IDLE_TTL_MS: "60000", AUTH_SESSION_ABSOLUTE_TTL_MS: "120000", AUTH_SESSION_TOUCH_INTERVAL_MS: "1000", AUTH_SESSION_MAX_CLAIM_AGE_MS: "2000" }, "test")
  assert.deepEqual([custom.idleTtlMs, custom.absoluteTtlMs, custom.touchIntervalMs, custom.maxClaimAgeMs], [60000, 120000, 1000, 2000])
  for (const env of [
    { AUTH_SESSION_IDLE_TTL_MS: "0" },
    { AUTH_SESSION_IDLE_TTL_MS: "120000", AUTH_SESSION_ABSOLUTE_TTL_MS: "60000" },
    { AUTH_SESSION_TOUCH_INTERVAL_MS: String(DEFAULT_IDLE_TTL_MS) },
    { AUTH_SESSION_MAX_CLAIM_AGE_MS: "false" },
  ]) assert.throws(() => readSessionPolicy(env, "test"), error => error.code === "SESSION_POLICY_INVALID")
})

test("production requires Secure while local development and tests may explicitly disable it", () => {
  assert.equal(readSessionPolicy({}, "production").cookie.secure, true)
  assert.throws(() => readSessionPolicy({ AUTH_COOKIE_SECURE: "false" }, "production"), error => error.code === "SESSION_COOKIE_SECURE_REQUIRED")
  assert.equal(readSessionPolicy({}, "development").cookie.secure, false)
  assert.equal(readSessionPolicy({ AUTH_COOKIE_SECURE: "false" }, "test").cookie.secure, false)
  assert.equal(readSessionPolicy({ AUTH_COOKIE_SECURE: "true" }, "test").cookie.secure, true)
})

test("SameSite is limited to Lax or Strict and cannot become None", () => {
  assert.equal(readSessionPolicy({ AUTH_COOKIE_SAME_SITE: " Strict " }, "test").cookie.sameSite, "strict")
  for (const value of ["none", "unsafe", "lax\nSecure", 1]) assert.throws(() => readSessionPolicy({ AUTH_COOKIE_SAME_SITE: value }, "test"), error => error.code === "SESSION_POLICY_INVALID")
})

test("serialization uses the exact fixed scope, Max-Age, and no Domain", () => {
  const production = serializeSessionCookie(token, readSessionPolicy({}, "production"))
  assert.equal(production, `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800`)
  assert.doesNotMatch(production, /Domain=/u)
  const local = serializeSessionCookie(token, readSessionPolicy({}, "development"))
  assert.doesNotMatch(local, /; Secure/u)
  assert.match(local, /HttpOnly; SameSite=Lax; Max-Age=604800$/u)
  assert.throws(() => serializeSessionCookie(`${token}\nInjected=x`, readSessionPolicy({}, "test")), error => error.code === "SESSION_COOKIE_INVALID" && !error.message.includes(token))
})

test("deletion uses the same host-only scope without requiring a token", () => {
  const header = serializeSessionCookieDeletion(readSessionPolicy({}, "production"))
  assert.equal(header, `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`)
  assert.doesNotMatch(header, /Domain=/u)
})

test("extraction returns only the exact session cookie and rejects duplicates or malformed pairs", () => {
  assert.equal(extractSessionCookie(`theme=dark; ${COOKIE_NAME}=${token}; createcv_anon=anonymous`), token)
  assert.equal(extractSessionCookie("createcv_anon=anonymous; theme=dark"), null)
  assert.equal(extractSessionCookie(null), null)
  for (const header of [`${COOKIE_NAME}=${token}; ${COOKIE_NAME}=${token}`, `${COOKIE_NAME}`, `${COOKIE_NAME}=${token}\nInjected=x`, `${COOKIE_NAME}=not-a-token`, "=value", "a=b;;c=d"]) {
    assert.throws(() => extractSessionCookie(header), error => ["SESSION_COOKIE_INVALID", "SESSION_COOKIE_DUPLICATE"].includes(error.code) && !error.message.includes(token))
  }
})

test("cookie policy has no Express, frontend, storage, logging, or request-channel fallback", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "session-policy.js"), "utf8")
  assert.doesNotMatch(source, /express|\breq\.|\bres\.|localStorage|sessionStorage|authorization|query|body|createcv_anon|console\.|logger|Domain=/iu)
})
