"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { AppError } = require("../server/lib/errors.js")
const { createAuthenticationService } = require("../server/lib/authentication-service.js")
const { validateManagedAuthClaims } = require("../server/lib/managed-auth-claims.js")

const now = new Date("2026-07-20T12:00:00Z")
const claims = Object.freeze({ provider: "managed-oidc", subject: "private-subject", emailNormalized: "private@example.test", emailVerified: true, authenticatedAt: "2026-07-20T11:59:00.000Z", claimsVerified: true })
const candidate = Object.freeze({ userId: "user-id", userStatus: "active", identityId: "identity-id", provider: "managed-oidc", emailVerified: true, authenticatedAt: claims.authenticatedAt })
const issued = Object.freeze({ rawToken: Buffer.alloc(32, 4).toString("base64url"), cookie: "createcv_session=value; HttpOnly", session: Object.freeze({ sessionId: "session-id", createdAt: now.toISOString(), lastSeenAt: now.toISOString(), idleExpiresAt: "2026-07-27T12:00:00.000Z", absoluteExpiresAt: "2026-08-19T12:00:00.000Z" }) })

function fixture({ resolved = candidate, identityError, sessionError, validator } = {}) {
  const calls = []
  const identityService = { async resolveClaims(value) { calls.push(["identity", value]); if (identityError) throw identityError; return resolved } }
  const sessionService = { async issueSession(value) { calls.push(["session", value]); if (sessionError) throw sessionError; return issued } }
  const validateClaims = validator || ((value, options) => { calls.push(["claims", value]); return validateManagedAuthClaims(value, options) })
  const service = createAuthenticationService({ identityService, sessionService, validateClaims, clock: () => now, maxClaimAgeMs: 300000, clockSkewMs: 30000 })
  return { calls, service }
}

test("complete sign-in validates, resolves identity, and issues one session in order", async () => {
  const { calls, service } = fixture()
  const result = await service.completeSignIn(claims, { operation: "managed_callback" })
  assert.deepEqual(calls.map(call => call[0]), ["claims", "identity", "session"])
  assert.equal(result.rawToken, issued.rawToken)
  assert.equal(result.cookie, issued.cookie)
  assert.deepEqual(result.principal, { authenticated: true, userId: "user-id", userStatus: "active", identityId: "identity-id", sessionId: "session-id", authenticationTime: claims.authenticatedAt, sessionCreatedAt: now.toISOString(), absoluteExpiresAt: issued.session.absoluteExpiresAt })
  assert.equal(result.principal.providerSubject, undefined)
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.principal))
})

test("claims failure occurs before identity and session operations", async () => {
  const { calls, service } = fixture()
  await assert.rejects(service.completeSignIn({ ...claims, claimsVerified: false }), error => error.code === "AUTH_CLAIMS_UNVERIFIED")
  assert.deepEqual(calls.map(call => call[0]), ["claims"])
})

test("identity failure never issues a session", async () => {
  for (const code of ["IDENTITY_USER_DISABLED", "IDENTITY_USER_DELETION_PENDING", "IDENTITY_USER_DELETED"]) {
    const { calls, service } = fixture({ identityError: new AppError(500, code, "Inactive.", { expose: false }) })
    await assert.rejects(service.completeSignIn(claims), error => error.code === code)
    assert.deepEqual(calls.map(call => call[0]), ["claims", "identity"])
  }
})

test("inactive candidate is rejected even if an injected identity service returns it", async () => {
  const { calls, service } = fixture({ resolved: { ...candidate, userStatus: "disabled" } })
  await assert.rejects(service.completeSignIn(claims), error => error.code === "AUTHENTICATION_USER_INACTIVE")
  assert.equal(calls.some(call => call[0] === "session"), false)
})

test("session failure is retryable and never repeats or compensates onboarding", async () => {
  const { calls, service } = fixture({ sessionError: new Error(`failed ${claims.subject}`) })
  await assert.rejects(service.completeSignIn(claims), error => {
    assert.equal(error.code, "AUTHENTICATION_SESSION_FAILED")
    assert.equal(error.diagnostics.retryable, true)
    assert.doesNotMatch(`${error.message}${error.stack}`, /private-subject|private@example\.test/u)
    return true
  })
  assert.deepEqual(calls.map(call => call[0]), ["claims", "identity", "session"])
})

test("email is never used by orchestration for merge or lookup", async () => {
  const { calls, service } = fixture()
  await service.completeSignIn({ ...claims, emailNormalized: "duplicate@example.test" })
  assert.equal(calls.some(call => JSON.stringify(call).includes("findByEmail")), false)
})

test("provider tokens, raw payload, and untrusted context fields are rejected", async () => {
  for (const field of ["accessToken", "refreshToken", "idToken", "rawPayload"]) {
    const { calls, service } = fixture()
    await assert.rejects(service.completeSignIn({ ...claims, [field]: "secret" }), error => error.code === "AUTH_CLAIMS_UNSUPPORTED_FIELD")
    assert.deepEqual(calls.map(call => call[0]), ["claims"])
  }
  await assert.rejects(fixture().service.completeSignIn(claims, { request: {}, anonymousCookie: "value" }), error => error.code === "AUTHENTICATION_CONTEXT_INVALID")
})

test("reauthentication helper uses injected time and required maximum age", () => {
  const { service } = fixture()
  assert.equal(service.satisfiesAuthenticationAge("2026-07-20T11:59:00Z", 120000), true)
  assert.equal(service.satisfiesAuthenticationAge("2026-07-20T11:59:00Z", 30000), false)
  assert.equal(service.satisfiesAuthenticationAge("2026-07-20T12:01:00Z", 120000), false)
})

test("service source has no route, Express, provider, database, anonymous-data, or external boundary", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "authentication-service.js"), "utf8")
  assert.doesNotMatch(source, /express|\breq\.|\bres\.|router|app\.(?:get|post|use)|new Pool|require\(["']pg["']\)|fetch\(|https?:|axios|undici|createcv_anon|localStorage|sessionStorage|resume|console\.|logger/iu)
})
