"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { AppError } = require("../server/lib/errors.js")
const { createIdentityService } = require("../server/lib/identity-service.js")

const claims = Object.freeze({ provider: "managed-oidc", subject: "Subject", emailNormalized: "person@example.test", emailVerified: true, authenticatedAt: "2026-07-20T11:59:00.000Z", claimsVerified: true })
const user = Object.freeze({ id: "user-id", status: "active" })
const identity = Object.freeze({ id: "identity-id", userId: "user-id", provider: "managed-oidc", emailNormalized: "person@example.test", emailVerified: true })

function fixture({ existing = identity, currentUser = user, onboardingError, created, updatedIdentity } = {}) {
  const calls = []
  const identityRepository = {
    async findByProviderSubject(provider, subject) { calls.push(["findIdentity", provider, subject]); return typeof existing === "function" ? existing(calls) : existing },
    async updateMirroredEmail(id, userId, email, verified) { calls.push(["updateEmail", id, userId, email, verified]); return updatedIdentity || { ...identity, emailNormalized: email, emailVerified: verified } },
  }
  const userRepository = {
    async findUserById(id) { calls.push(["findUser", id]); return currentUser },
    async findByEmail() { calls.push(["forbiddenEmailLookup"]); throw new Error("must not run") },
  }
  const onboardingRepository = {
    async onboard(input) { calls.push(["onboard", input]); if (onboardingError) throw onboardingError; return created || { user, identity } },
  }
  let sequence = 0
  const service = createIdentityService({
    identityRepository,
    userRepository,
    onboardingRepository,
    generateUuid: () => ["user-id", "identity-id"][sequence++],
    clock: () => new Date("2026-07-20T12:00:00Z"),
    maxClaimAgeMs: 300_000,
  })
  return { calls, service }
}

test("resolves an existing identity and active local user to an immutable minimal principal", async () => {
  const { calls, service } = fixture()
  const input = { ...claims }
  const result = await service.resolveClaims(input)
  assert.deepEqual(input, claims)
  assert.deepEqual(result, { userId: "user-id", userStatus: "active", identityId: "identity-id", provider: "managed-oidc", emailVerified: true, authenticatedAt: claims.authenticatedAt })
  assert.ok(Object.isFrozen(result))
  assert.deepEqual(calls.map(call => call[0]), ["findIdentity", "findUser"])
  assert.equal(result.subject, undefined)
})

test("rejects every inactive local-user state with a stable redacted code", async () => {
  for (const [status, code] of [["disabled", "IDENTITY_USER_DISABLED"], ["deletion_pending", "IDENTITY_USER_DELETION_PENDING"], ["deleted", "IDENTITY_USER_DELETED"]]) {
    const { service } = fixture({ currentUser: { ...user, status } })
    await assert.rejects(service.resolveClaims(claims), error => error.code === code && !`${error.message}${error.stack}`.includes(claims.subject))
  }
})

test("first verified login creates exactly one local user and identity atomically with injected UUIDs", async () => {
  const { calls, service } = fixture({ existing: null })
  const result = await service.resolveClaims(claims)
  assert.equal(result.userId, "user-id")
  assert.deepEqual(calls.map(call => call[0]), ["findIdentity", "onboard"])
  assert.deepEqual(calls[1][1], { userId: "user-id", identityId: "identity-id", provider: claims.provider, providerSubject: claims.subject, emailNormalized: claims.emailNormalized, emailVerified: true })
  assert.equal(calls.some(call => call[0] === "forbiddenEmailLookup"), false)
  assert.equal(calls.some(call => call[0].toLowerCase().includes("session")), false)
})

test("provider-subject uniqueness race resolves the winning identity without attaching it to a new user", async () => {
  let lookup = 0
  const conflict = new AppError(500, "REPOSITORY_CONFLICT", "Repository conflict.", { expose: false })
  const { calls, service } = fixture({ existing: () => (++lookup === 1 ? null : identity), onboardingError: conflict })
  const result = await service.resolveClaims(claims)
  assert.equal(result.userId, user.id)
  assert.deepEqual(calls.map(call => call[0]), ["findIdentity", "onboard", "findIdentity", "findUser"])
})

test("verified mirrored email updates only when changed and unverified metadata never overwrites", async () => {
  const stale = { ...identity, emailNormalized: "old@example.test", emailVerified: true }
  const verified = fixture({ existing: stale })
  await verified.service.resolveClaims(claims)
  assert.equal(verified.calls.some(call => call[0] === "updateEmail"), true)
  const unverified = fixture({ existing: stale })
  await unverified.service.resolveClaims({ ...claims, emailNormalized: "new@example.test", emailVerified: false })
  assert.equal(unverified.calls.some(call => call[0] === "updateEmail"), false)
  const absent = fixture({ existing: stale })
  await absent.service.resolveClaims({ ...claims, emailNormalized: null, emailVerified: false })
  assert.equal(absent.calls.some(call => call[0] === "updateEmail"), false)
})

test("duplicate mirrored email never triggers lookup or merge", async () => {
  const { calls, service } = fixture({ existing: null })
  await service.resolveClaims({ ...claims, emailNormalized: "duplicate@example.test" })
  assert.equal(calls.some(call => call[0] === "forbiddenEmailLookup"), false)
})

test("provider credentials and raw payload are rejected before repositories", async () => {
  for (const field of ["accessToken", "refreshToken", "idToken", "rawPayload"]) {
    const { calls, service } = fixture()
    await assert.rejects(service.resolveClaims({ ...claims, [field]: "secret" }), error => error.code === "AUTH_CLAIMS_UNSUPPORTED_FIELD")
    assert.equal(calls.length, 0)
  }
})

test("service errors expose neither subject nor email and source has no provider, database, environment, or HTTP connection", async () => {
  const { service } = fixture({ existing: null, onboardingError: new Error(`failure ${claims.subject} ${claims.emailNormalized}`) })
  await assert.rejects(service.resolveClaims(claims), error => error.code === "IDENTITY_RESOLUTION_FAILED" && !error.message.includes(claims.subject) && !error.message.includes(claims.emailNormalized))
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "identity-service.js"), "utf8")
  assert.doesNotMatch(source, /new Pool|require\(["']pg["']\)|process\.env|fetch\(|https?:|express|\breq\.|\bres\.|console\.|logger/iu)
})
