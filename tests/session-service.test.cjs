"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { hashSessionToken } = require("../server/lib/session-token.js")
const { readSessionPolicy } = require("../server/lib/session-policy.js")
const { createSessionService } = require("../server/lib/session-service.js")

const now = new Date("2026-07-20T12:00:00Z")
const rawToken = Buffer.alloc(32, 1).toString("base64url")
const nextToken = Buffer.alloc(32, 2).toString("base64url")
const principalCandidate = Object.freeze({ userId: "user-id", userStatus: "active", token: "caller-token", sessionId: "caller-session" })

function stored(id = "session-id", created = now) {
  return Object.freeze({ id, userId: "user-id", createdAt: created, lastSeenAt: created, idleExpiresAt: new Date(created.valueOf() + 604800000), absoluteExpiresAt: new Date(created.valueOf() + 2592000000), revokedAt: null, revocationReason: null, rotatedFromSessionId: null })
}

function fixture(overrides = {}) {
  const calls = []
  const row = stored()
  const repository = {
    async createSession(input) { calls.push(["create", input]); if (overrides.createError) throw overrides.createError; return overrides.created || row },
    async findActiveByHash(hash, at) { calls.push(["find", hash, at]); if (overrides.findError) throw overrides.findError; return overrides.found === undefined ? { session: row, userStatus: "active" } : overrides.found },
    async touch(...args) { calls.push(["touch", ...args]); return overrides.touched === undefined ? stored("session-id", now) : overrides.touched },
    async rotate(...args) { calls.push(["rotate", ...args]); if (overrides.rotateError) throw overrides.rotateError; return overrides.rotated || stored("new-session-id", now) },
    async revokeByHash(...args) { calls.push(["revokeByHash", ...args]); if (overrides.revokeError) throw overrides.revokeError; return overrides.revoked || row },
    async revokeOne(...args) { calls.push(["revokeOne", ...args]); return overrides.revokeOne === undefined ? row : overrides.revokeOne },
    async revokeAll(...args) { calls.push(["revokeAll", ...args]); return overrides.revokeCount ?? 2 },
    async listActive(...args) { calls.push(["list", ...args]); return overrides.list || [row] },
  }
  let tokenIndex = 0
  let uuidIndex = 0
  const tokens = overrides.tokens || [rawToken, nextToken]
  const uuids = overrides.uuids || ["generated-session-id", "generated-session-id-2"]
  const service = createSessionService({
    sessionRepository: repository,
    policy: overrides.policy || readSessionPolicy({}, "production"),
    clock: overrides.clock || (() => now),
    generateUuid: () => uuids[uuidIndex++],
    randomBytes: size => Buffer.alloc(size, 7),
    generateToken: overrides.generateToken || (() => tokens[tokenIndex++]),
  })
  return { calls, service }
}

test("issue stores only a token hash with correct lifetimes and ignores caller-controlled token and ID", async () => {
  const { calls, service } = fixture()
  const result = await service.issueSession(principalCandidate)
  const input = calls[0][1]
  assert.equal(input.id, "generated-session-id")
  assert.notEqual(input.id, principalCandidate.sessionId)
  assert.deepEqual(input.tokenHash, hashSessionToken(rawToken))
  assert.equal(input.rawToken, undefined)
  assert.equal(input.createdAt.toISOString(), now.toISOString())
  assert.equal(input.idleExpiresAt.toISOString(), "2026-07-27T12:00:00.000Z")
  assert.equal(input.absoluteExpiresAt.toISOString(), "2026-08-19T12:00:00.000Z")
  assert.equal(result.rawToken, rawToken)
  assert.equal(result.tokenHash, undefined)
  assert.match(result.cookie, /^createcv_session=/u)
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.session))
})

test("issue rejects inactive principals and repository failure never exposes generated material", async () => {
  await assert.rejects(fixture().service.issueSession({ userId: "u", userStatus: "disabled" }), error => error.code === "SESSION_USER_INACTIVE")
  const secret = rawToken
  await assert.rejects(fixture({ createError: new Error(secret) }).service.issueSession(principalCandidate), error => error.code === "SESSION_ISSUE_FAILED" && !`${error.message}${error.stack}`.includes(secret))
})

test("authentication validates and hashes tokens and returns a minimal immutable principal", async () => {
  const { calls, service } = fixture()
  const result = await service.authenticateSession(rawToken)
  assert.equal(result.authenticated, true)
  assert.deepEqual(calls[0][1], hashSessionToken(rawToken))
  assert.equal(result.token, undefined)
  assert.equal(result.tokenHash, undefined)
  assert.ok(Object.isFrozen(result))
})

test("malformed, unknown, revoked, expired, inactive, and lookup failures share one public result", async () => {
  const cases = [
    fixture().service.authenticateSession("malformed"),
    fixture({ found: null }).service.authenticateSession(rawToken),
    fixture({ found: null }).service.authenticateSession(rawToken),
    fixture({ found: null }).service.authenticateSession(rawToken),
    fixture({ found: null }).service.authenticateSession(rawToken),
    fixture({ found: { session: stored(), userStatus: "disabled" } }).service.authenticateSession(rawToken),
    fixture({ findError: new Error("database") }).service.authenticateSession(rawToken),
  ]
  for (const result of await Promise.all(cases)) assert.deepEqual(result, { authenticated: false, code: "AUTHENTICATION_REQUIRED" })
})

test("touch respects the minimum interval, avoids unnecessary calls, and clamps to absolute expiry", async () => {
  const fresh = { ...(await fixture().service.authenticateSession(rawToken)), lastSeenAt: new Date(now.valueOf() - 1000).toISOString() }
  const noWrite = fixture()
  assert.deepEqual(await noWrite.service.touchSession(fresh), { updated: false, session: null })
  assert.equal(noWrite.calls.some(call => call[0] === "touch"), false)

  const old = { ...fresh, lastSeenAt: new Date(now.valueOf() - 901000).toISOString(), absoluteExpiresAt: new Date(now.valueOf() + 1000).toISOString() }
  const write = fixture({ touched: null })
  assert.deepEqual(await write.service.touchSession(old), { updated: false, session: null })
  const touch = write.calls.find(call => call[0] === "touch")
  assert.equal(touch[4].toISOString(), new Date(now.valueOf() + 1000).toISOString())
})

test("rotation generates new material and delegates atomic revoke-and-create without caller reuse", async () => {
  const { calls, service } = fixture({ tokens: [nextToken], uuids: ["new-generated-id"] })
  const result = await service.rotateSession(rawToken)
  const rotate = calls.find(call => call[0] === "rotate")
  assert.equal(rotate[3].id, "new-generated-id")
  assert.deepEqual(rotate[3].tokenHash, hashSessionToken(nextToken))
  assert.notDeepEqual(rotate[3].tokenHash, hashSessionToken(rawToken))
  assert.equal(result.rawToken, nextToken)
  assert.equal(result.tokenHash, undefined)
})

test("rotation failure exposes neither the new token nor hash and repository owns rollback safety", async () => {
  const { service } = fixture({ tokens: [nextToken], rotateError: new Error(nextToken) })
  await assert.rejects(service.rotateSession(rawToken), error => error.code === "SESSION_ROTATION_FAILED" && !`${error.message}${error.stack}`.includes(nextToken))
})

test("current revocation is idempotent publicly and always returns deletion instructions", async () => {
  const missing = fixture({ revoked: null })
  const result = await missing.service.revokeCurrentSession(rawToken)
  assert.deepEqual(result, { revoked: true, cookie: "createcv_session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT" })
  assert.equal(missing.calls[0][0], "revokeByHash")
  assert.equal((await fixture().service.revokeCurrentSession("malformed")).revoked, true)
})

test("one, all, exclusion, and listing are scoped to the authenticated user and expose safe fields only", async () => {
  const { calls, service } = fixture()
  const authenticated = await service.authenticateSession(rawToken)
  await service.revokeUserSession(authenticated, "target-session")
  await service.revokeAllUserSessions(authenticated, { excludeCurrent: true })
  const list = await service.listActiveSessions(authenticated)
  assert.deepEqual(calls.find(call => call[0] === "revokeOne").slice(1, 3), ["target-session", "user-id"])
  assert.deepEqual(calls.find(call => call[0] === "revokeAll").slice(1, 4), ["user-id", "user_revoked_all", "session-id"])
  assert.equal(list[0].token, undefined)
  assert.equal(list[0].tokenHash, undefined)
  assert.equal(list[0].providerSubject, undefined)
  assert.ok(Object.isFrozen(list) && Object.isFrozen(list[0]))
})

test("service has no Express, route, environment, pool, external, or logging dependency", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "session-service.js"), "utf8")
  assert.doesNotMatch(source, /express|\breq\.|\bres\.|process\.env|new Pool|require\(["']pg["']\)|fetch\(|https?:|axios|undici|console\.|logger|setHeader|res\.cookie/iu)
})
