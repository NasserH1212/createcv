"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { assertAuthenticationAge, validateManagedAuthClaims } = require("../server/lib/managed-auth-claims.js")

const now = new Date("2026-07-20T12:00:00.000Z")
const valid = Object.freeze({
  provider: "managed-oidc",
  subject: "CaseSensitiveSubject",
  emailNormalized: "person@example.test",
  emailVerified: true,
  authenticatedAt: "2026-07-20T11:59:00.000Z",
  claimsVerified: true,
})
const options = Object.freeze({ clock: () => now, maxAgeMs: 300_000, clockSkewMs: 30_000 })

test("accepts verified claims without mutating input and returns an immutable allowlisted record", () => {
  const input = { ...valid }
  const output = validateManagedAuthClaims(input, options)
  assert.deepEqual(input, valid)
  assert.deepEqual(output, valid)
  assert.ok(Object.isFrozen(output))
  assert.throws(() => { output.subject = "changed" }, TypeError)
})

test("requires the internal verification marker to be exactly true", () => {
  for (const claimsVerified of [undefined, false, "true", 1, {}]) {
    assert.throws(() => validateManagedAuthClaims({ ...valid, claimsVerified }, options), error => error.code === "AUTH_CLAIMS_UNVERIFIED")
  }
})

test("validates conservative provider and exact provider-subject semantics", () => {
  for (const provider of ["", " ", "OIDC", "a/b", "a\\b", "a\n", "a".repeat(101)]) {
    assert.throws(() => validateManagedAuthClaims({ ...valid, provider }, options), error => error.code === "AUTH_CLAIMS_INVALID")
  }
  for (const subject of ["", " subject", "subject ", "a\u0000b", "x".repeat(256)]) {
    assert.throws(() => validateManagedAuthClaims({ ...valid, subject }, options), error => error.code === "AUTH_CLAIMS_INVALID")
  }
  assert.equal(validateManagedAuthClaims({ ...valid, subject: " MiXeD " .trim() }, options).subject, "MiXeD")
})

test("rejects unknown fields and every provider credential or raw-payload field", () => {
  for (const field of ["unknown", "accessToken", "refreshToken", "idToken", "authorizationCode", "rawPayload", "profile", "roles", "scopes", "headers"]) {
    assert.throws(() => validateManagedAuthClaims({ ...valid, [field]: "secret" }, options), error => error.code === "AUTH_CLAIMS_UNSUPPORTED_FIELD")
  }
})

test("keeps email optional mirrored metadata and requires normalized safe syntax", () => {
  assert.equal(validateManagedAuthClaims({ ...valid, emailNormalized: null, emailVerified: false }, options).emailNormalized, null)
  for (const emailNormalized of ["Person@example.test", " person@example.test", "person", "person@@example.test", "a\n@example.test", "x".repeat(321)]) {
    assert.throws(() => validateManagedAuthClaims({ ...valid, emailNormalized }, options), error => error.code === "AUTH_CLAIMS_INVALID")
  }
  assert.throws(() => validateManagedAuthClaims({ ...valid, emailNormalized: null, emailVerified: true }, options), error => error.code === "AUTH_CLAIMS_INVALID")
})

test("validates authentication time with injected clock, skew, and maximum age", () => {
  assert.equal(assertAuthenticationAge(valid.authenticatedAt, options).toISOString(), valid.authenticatedAt)
  assert.throws(() => validateManagedAuthClaims({ ...valid, authenticatedAt: "2026-07-20T12:00:31Z" }, options), error => error.code === "AUTH_CLAIMS_FUTURE_TIMESTAMP")
  assert.throws(() => validateManagedAuthClaims({ ...valid, authenticatedAt: "2026-07-20T11:54:59Z" }, options), error => error.code === "AUTH_CLAIMS_TOO_OLD")
  assert.throws(() => validateManagedAuthClaims({ ...valid, authenticatedAt: "invalid" }, options), error => error.code === "AUTH_CLAIMS_INVALID")
})

test("claim errors never expose claim values", () => {
  const secretSubject = "private-provider-subject"
  assert.throws(() => validateManagedAuthClaims({ ...valid, subject: ` ${secretSubject}` }, options), error => {
    assert.equal(error.expose, false)
    assert.doesNotMatch(`${error.message} ${error.stack}`, /private-provider-subject|person@example\.test/u)
    return true
  })
})

test("claims contract has no environment, network, provider, or HTTP dependency", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "managed-auth-claims.js"), "utf8")
  assert.doesNotMatch(source, /process\.env|fetch\(|https?:|axios|undici|express|\breq\.|\bres\.|console\.|logger/iu)
})
