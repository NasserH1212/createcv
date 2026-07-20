"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { createAuthenticationService } = require("../server/lib/authentication-service.js")
const { createIdentityService } = require("../server/lib/identity-service.js")
const { validateManagedAuthClaims } = require("../server/lib/managed-auth-claims.js")
const { extractSessionCookie, readSessionPolicy, serializeSessionCookie, serializeSessionCookieDeletion } = require("../server/lib/session-policy.js")
const { createSessionService } = require("../server/lib/session-service.js")
const { hashSessionToken } = require("../server/lib/session-token.js")

const root = path.join(__dirname, "..")
const now = new Date("2026-07-20T12:00:00Z")
const oldToken = Buffer.alloc(32, 21).toString("base64url")
const newToken = Buffer.alloc(32, 22).toString("base64url")
const claims = Object.freeze({ provider: "managed-oidc", subject: "sensitive-subject", emailNormalized: "secret@example.test", emailVerified: true, authenticatedAt: "2026-07-20T11:59:00.000Z", claimsVerified: true })

function sessionRow(id = "old-session-id") {
  return Object.freeze({ id, userId: "user-id", createdAt: now, lastSeenAt: now, idleExpiresAt: new Date(now.valueOf() + 604800000), absoluteExpiresAt: new Date(now.valueOf() + 2592000000), revokedAt: null, revocationReason: null, rotatedFromSessionId: null })
}

function serviceFixture({ found = { session: sessionRow(), userStatus: "active" }, rotateError } = {}) {
  const calls = []
  const repository = {
    async createSession(input) { calls.push(["create", input]); return sessionRow(input.id) },
    async findActiveByHash(hash) { calls.push(["find", hash]); return found },
    async touch() { return null },
    async rotate(oldId, userId, next) { calls.push(["rotate", oldId, userId, next]); if (rotateError) throw rotateError; return sessionRow(next.id) },
    async revokeByHash(hash) { calls.push(["revokeByHash", hash]); return null },
    async revokeOne(id, userId) { calls.push(["revokeOne", id, userId]); return null },
    async revokeAll(userId, reason, excluded) { calls.push(["revokeAll", userId, reason, excluded]); return 0 },
    async listActive(userId) { calls.push(["list", userId]); return [sessionRow()] },
  }
  let uuid = 0
  const service = createSessionService({
    sessionRepository: repository,
    policy: readSessionPolicy({}, "production"),
    clock: () => now,
    generateUuid: () => ["generated-one", "generated-two"][uuid++],
    randomBytes: size => Buffer.alloc(size, 22),
    generateToken: () => newToken,
  })
  return { calls, service }
}

test("service errors and safe records redact claims, subjects, emails, cookie headers, tokens, and hashes", async () => {
  const secrets = [claims.subject, claims.emailNormalized, oldToken, newToken, hashSessionToken(oldToken).toString("hex"), `createcv_session=${oldToken}`]
  for (const input of [
    { ...claims, subject: ` ${claims.subject}` },
    { ...claims, emailNormalized: ` ${claims.emailNormalized}` },
    { ...claims, accessToken: oldToken },
  ]) {
    assert.throws(() => validateManagedAuthClaims(input, { clock: () => now }), error => secrets.every(secret => !error.message.includes(secret)))
  }
  const { service } = serviceFixture({ rotateError: new Error(newToken) })
  await assert.rejects(service.rotateSession(oldToken), error => secrets.every(secret => !`${error.message}${error.stack}`.includes(secret)))
  const authenticated = await serviceFixture().service.authenticateSession(oldToken)
  assert.equal(authenticated.token, undefined)
  assert.equal(authenticated.tokenHash, undefined)
  assert.doesNotMatch(JSON.stringify(authenticated), new RegExp(oldToken, "u"))
})

test("business services isolate HTTP, storage, and environment-shaped input channels", async () => {
  const identityCalls = []
  const service = createAuthenticationService({
    identityService: { async resolveClaims(value) { identityCalls.push(value); return { userId: "u", userStatus: "active", identityId: "i", authenticatedAt: value.authenticatedAt } } },
    sessionService: { async issueSession() { return { rawToken: newToken, cookie: "safe", session: { sessionId: "s", createdAt: now.toISOString(), absoluteExpiresAt: new Date(now.valueOf() + 1000).toISOString() } } } },
    clock: () => now,
  })
  const channels = { request: {}, response: {}, headers: {}, query: {}, body: {}, cookies: {}, localStorage: {}, sessionStorage: {}, env: { AUTH_BYPASS: "true" } }
  await assert.rejects(service.completeSignIn(claims, channels), error => error.code === "AUTHENTICATION_CONTEXT_INVALID")
  assert.equal(identityCalls.length, 0)
  assert.equal(process.env.AUTH_BYPASS, undefined)
})

test("issuance and rotation prevent caller-controlled session fixation", async () => {
  const issuedFixture = serviceFixture()
  const issued = await issuedFixture.service.issueSession({ userId: "user-id", userStatus: "active", token: oldToken, sessionId: "attacker-id" })
  const create = issuedFixture.calls.find(call => call[0] === "create")[1]
  assert.equal(create.id, "generated-one")
  assert.notEqual(create.id, "attacker-id")
  assert.equal(issued.rawToken, newToken)
  assert.notEqual(issued.rawToken, oldToken)

  const rotatedFixture = serviceFixture()
  const rotated = await rotatedFixture.service.rotateSession(oldToken)
  const rotate = rotatedFixture.calls.find(call => call[0] === "rotate")
  assert.equal(rotate[3].id, "generated-one")
  assert.deepEqual(rotate[3].tokenHash, hashSessionToken(newToken))
  assert.equal(rotated.rawToken, newToken)
})

test("failed rotation returns no new token and delegates old-token rollback to the atomic repository operation", async () => {
  const fixture = serviceFixture({ rotateError: new Error("creation failed") })
  let returned
  try { returned = await fixture.service.rotateSession(oldToken) } catch (error) { assert.equal(error.code, "SESSION_ROTATION_FAILED") }
  assert.equal(returned, undefined)
  assert.equal(fixture.calls.some(call => call[0] === "revokeByHash"), false)
  assert.equal(fixture.calls.filter(call => call[0] === "rotate").length, 1)
})

test("production cookie is fixed, HttpOnly, Secure, host-only, Lax, and deletion matches its scope", () => {
  const policy = readSessionPolicy({}, "production")
  const cookie = serializeSessionCookie(oldToken, policy)
  const deletion = serializeSessionCookieDeletion(policy)
  for (const header of [cookie, deletion]) {
    assert.match(header, /^createcv_session=/u)
    assert.match(header, /; Path=\//u)
    assert.match(header, /; HttpOnly/u)
    assert.match(header, /; SameSite=Lax/u)
    assert.match(header, /; Secure/u)
    assert.doesNotMatch(header, /Domain=/u)
  }
  assert.throws(() => extractSessionCookie(`createcv_session=${oldToken}; createcv_session=${oldToken}`), error => error.code === "SESSION_COOKIE_DUPLICATE")
  assert.equal(extractSessionCookie("createcv_anon=anonymous"), null)
  assert.equal(extractSessionCookie("authorization=Bearer-value"), null)
})

test("all public authentication failure categories are deliberately indistinguishable", async () => {
  const results = []
  results.push(await serviceFixture().service.authenticateSession(undefined))
  results.push(await serviceFixture().service.authenticateSession("malformed"))
  for (const category of ["unknown", "revoked", "idle_expired", "absolute_expired", "disabled", "deletion_pending", "deleted"]) {
    results.push(await serviceFixture({ found: null, category }).service.authenticateSession(oldToken))
  }
  for (const result of results) assert.deepEqual(result, { authenticated: false, code: "AUTHENTICATION_REQUIRED" })
})

test("claims cannot link by email, normalize subjects destructively, bypass verification, or satisfy stale reauthentication", async () => {
  assert.equal(validateManagedAuthClaims(claims, { clock: () => now }).subject, claims.subject)
  assert.throws(() => validateManagedAuthClaims({ ...claims, subject: ` ${claims.subject}` }, { clock: () => now }), error => error.code === "AUTH_CLAIMS_INVALID")
  assert.throws(() => validateManagedAuthClaims({ ...claims, claimsVerified: "true" }, { clock: () => now }), error => error.code === "AUTH_CLAIMS_UNVERIFIED")

  const calls = []
  const identityService = createIdentityService({
    identityRepository: { async findByProviderSubject() { calls.push("providerSubject"); return null }, async updateMirroredEmail() {} },
    userRepository: { async findUserById() {}, async findByEmail() { calls.push("email"); throw new Error("forbidden") } },
    onboardingRepository: { async onboard(input) { calls.push("onboard"); return { user: { id: input.userId, status: "active" }, identity: { id: input.identityId, userId: input.userId, provider: input.provider, emailNormalized: input.emailNormalized, emailVerified: input.emailVerified } } } },
    generateUuid: (() => { let n = 0; return () => `id-${++n}` })(),
    clock: () => now,
  })
  await identityService.resolveClaims(claims)
  assert.deepEqual(calls, ["providerSubject", "onboard"])

  const auth = createAuthenticationService({ identityService: { resolveClaims: async () => ({}) }, sessionService: { issueSession: async () => ({}) }, clock: () => now })
  assert.equal(auth.satisfiesAuthenticationAge("2026-07-20T11:00:00Z", 300000), false)
})

test("code boundaries contain no public auth route, frontend UI, SDK, Express service import, pool, provider call, or migration execution", () => {
  const serviceNames = ["managed-auth-claims.js", "session-policy.js", "identity-service.js", "session-service.js", "authentication-service.js"]
  const sources = serviceNames.map(name => fs.readFileSync(path.join(root, "server", "lib", name), "utf8"))
  for (const source of sources) {
    assert.doesNotMatch(source, /require\(["']express["']\)|new Pool|require\(["']pg["']\)|fetch\(|https?:\/\/|node-pg-migrate|migrate|\breq\.|\bres\./iu)
  }
  const server = fs.readFileSync(path.join(root, "server", "server.js"), "utf8")
  assert.doesNotMatch(server, /\/api\/auth|createAuthenticationService|createSessionService/iu)
  const frontend = ["public/index.html", ...fs.readdirSync(path.join(root, "src", "modules")).map(name => `src/modules/${name}`)]
    .map(name => fs.readFileSync(path.join(root, name), "utf8")).join("\n")
  assert.doesNotMatch(frontend, /createcv_session|authentication-service|session-service|managed-auth-claims/iu)
  const packageJson = fs.readFileSync(path.join(root, "package.json"), "utf8")
  assert.doesNotMatch(packageJson, /auth0|clerk|firebase-auth|passport|supabase|next-auth/iu)
})
