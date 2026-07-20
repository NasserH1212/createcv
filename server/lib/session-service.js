"use strict"

const crypto = require("node:crypto")
const { AppError } = require("./errors.js")
const { generateSessionToken, hashSessionToken, isValidSessionTokenFormat } = require("./session-token.js")
const { serializeSessionCookie, serializeSessionCookieDeletion } = require("./session-policy.js")

const UNAUTHENTICATED = Object.freeze({ authenticated: false, code: "AUTHENTICATION_REQUIRED" })

function sessionError(code, message) {
  return new AppError(500, code, message, { expose: false })
}

function requireMethod(value, method) {
  if (!value || typeof value[method] !== "function") throw sessionError("SESSION_LOOKUP_FAILED", "Session service is unavailable.")
  return value
}

function dateFrom(value, code = "SESSION_LOOKUP_FAILED") {
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) throw sessionError(code, "Session operation failed.")
  return date
}

function createSessionService(options = {}) {
  const repository = requireMethod(options.sessionRepository, "createSession")
  for (const method of ["findActiveByHash", "touch", "rotate", "revokeByHash", "revokeOne", "revokeAll", "listActive"]) requireMethod(repository, method)
  const policy = options.policy
  if (!policy || !Number.isSafeInteger(policy.idleTtlMs) || !Number.isSafeInteger(policy.absoluteTtlMs)
    || !Number.isSafeInteger(policy.touchIntervalMs) || policy.idleTtlMs <= 0 || policy.absoluteTtlMs < policy.idleTtlMs) {
    throw sessionError("SESSION_LOOKUP_FAILED", "Session service is unavailable.")
  }
  const clock = options.clock || (() => new Date())
  const generateUuid = options.generateUuid || crypto.randomUUID
  const randomBytes = options.randomBytes || crypto.randomBytes
  const generateToken = options.generateToken || generateSessionToken
  const hashToken = options.hashToken || hashSessionToken
  if ([clock, generateUuid, randomBytes, generateToken, hashToken].some(value => typeof value !== "function")) {
    throw sessionError("SESSION_LOOKUP_FAILED", "Session service is unavailable.")
  }

  function now() { return dateFrom(clock()) }

  function activePrincipal(principal) {
    if (!principal || typeof principal !== "object" || typeof principal.userId !== "string" || !principal.userId || principal.userStatus !== "active") {
      throw sessionError("SESSION_USER_INACTIVE", "Session user is inactive.")
    }
    return principal
  }

  function expirationTimes(createdAt) {
    return Object.freeze({
      idleExpiresAt: new Date(createdAt.valueOf() + policy.idleTtlMs),
      absoluteExpiresAt: new Date(createdAt.valueOf() + policy.absoluteTtlMs),
    })
  }

  function safeSessionMetadata(session) {
    return Object.freeze({
      sessionId: session.id,
      createdAt: dateFrom(session.createdAt).toISOString(),
      lastSeenAt: dateFrom(session.lastSeenAt).toISOString(),
      idleExpiresAt: dateFrom(session.idleExpiresAt).toISOString(),
      absoluteExpiresAt: dateFrom(session.absoluteExpiresAt).toISOString(),
    })
  }

  function authenticatedPrincipal(session, userStatus = "active") {
    const metadata = safeSessionMetadata(session)
    return Object.freeze({
      authenticated: true,
      userId: session.userId,
      sessionId: session.id,
      userStatus,
      authenticationTime: metadata.createdAt,
      sessionCreatedAt: metadata.createdAt,
      lastSeenAt: metadata.lastSeenAt,
      idleExpiresAt: metadata.idleExpiresAt,
      absoluteExpiresAt: metadata.absoluteExpiresAt,
    })
  }

  function createRawMaterial() {
    const rawToken = generateToken(randomBytes)
    if (!isValidSessionTokenFormat(rawToken)) throw sessionError("SESSION_ISSUE_FAILED", "Session issuance failed.")
    const tokenHash = hashToken(rawToken)
    if (!Buffer.isBuffer(tokenHash) || tokenHash.length !== 32) throw sessionError("SESSION_ISSUE_FAILED", "Session issuance failed.")
    const sessionId = generateUuid()
    if (typeof sessionId !== "string" || !sessionId) throw sessionError("SESSION_ISSUE_FAILED", "Session issuance failed.")
    return { rawToken, tokenHash, sessionId }
  }

  async function issueSession(principal) {
    const trusted = activePrincipal(principal)
    const createdAt = now()
    let material
    try {
      material = createRawMaterial()
      const expiration = expirationTimes(createdAt)
      const session = await repository.createSession({
        id: material.sessionId,
        userId: trusted.userId,
        tokenHash: material.tokenHash,
        createdAt,
        lastSeenAt: createdAt,
        ...expiration,
      })
      return Object.freeze({
        rawToken: material.rawToken,
        session: safeSessionMetadata(session),
        cookie: serializeSessionCookie(material.rawToken, policy),
      })
    } catch (error) {
      material = null
      if (error?.code === "SESSION_USER_INACTIVE") throw error
      throw sessionError("SESSION_ISSUE_FAILED", "Session issuance failed.")
    }
  }

  async function authenticateSession(rawToken) {
    if (!isValidSessionTokenFormat(rawToken)) return UNAUTHENTICATED
    try {
      const tokenHash = hashToken(rawToken)
      const found = await repository.findActiveByHash(tokenHash, now())
      if (!found || found.userStatus !== "active") return UNAUTHENTICATED
      return authenticatedPrincipal(found.session, found.userStatus)
    } catch {
      return UNAUTHENTICATED
    }
  }

  async function touchSession(principal) {
    if (!principal || principal.authenticated !== true || principal.userStatus !== "active") return UNAUTHENTICATED
    const current = now()
    const lastSeenAt = dateFrom(principal.lastSeenAt)
    if (current.valueOf() - lastSeenAt.valueOf() < policy.touchIntervalMs) {
      return Object.freeze({ updated: false, session: null })
    }
    const absoluteExpiresAt = dateFrom(principal.absoluteExpiresAt)
    const idleExpiresAt = new Date(Math.min(current.valueOf() + policy.idleTtlMs, absoluteExpiresAt.valueOf()))
    if (idleExpiresAt <= current) return UNAUTHENTICATED
    try {
      const touched = await repository.touch(principal.sessionId, principal.userId, current, idleExpiresAt, Math.ceil(policy.touchIntervalMs / 1000))
      return touched
        ? Object.freeze({ updated: true, session: safeSessionMetadata(touched) })
        : Object.freeze({ updated: false, session: null })
    } catch {
      throw sessionError("SESSION_LOOKUP_FAILED", "Session operation failed.")
    }
  }

  async function rotateSession(rawToken) {
    const principal = await authenticateSession(rawToken)
    if (!principal.authenticated) return UNAUTHENTICATED
    const createdAt = now()
    let material
    try {
      material = createRawMaterial()
      const next = {
        id: material.sessionId,
        tokenHash: material.tokenHash,
        createdAt,
        lastSeenAt: createdAt,
        ...expirationTimes(createdAt),
      }
      const session = await repository.rotate(principal.sessionId, principal.userId, next, createdAt)
      return Object.freeze({ rawToken: material.rawToken, session: safeSessionMetadata(session), cookie: serializeSessionCookie(material.rawToken, policy) })
    } catch {
      material = null
      throw sessionError("SESSION_ROTATION_FAILED", "Session rotation failed.")
    }
  }

  async function revokeCurrentSession(rawToken) {
    if (isValidSessionTokenFormat(rawToken)) {
      try { await repository.revokeByHash(hashToken(rawToken), "logout", now()) } catch { throw sessionError("SESSION_REVOKE_FAILED", "Session revocation failed.") }
    }
    return Object.freeze({ revoked: true, cookie: serializeSessionCookieDeletion(policy) })
  }

  async function revokeUserSession(principal, targetSessionId) {
    activePrincipal(principal)
    if (principal.authenticated !== true || typeof targetSessionId !== "string" || !targetSessionId) throw sessionError("AUTHENTICATION_REQUIRED", "Authentication is required.")
    try {
      const revoked = await repository.revokeOne(targetSessionId, principal.userId, "user_revoked", now())
      return Object.freeze({ revoked: Boolean(revoked) })
    } catch { throw sessionError("SESSION_REVOKE_FAILED", "Session revocation failed.") }
  }

  async function revokeAllUserSessions(principal, options = {}) {
    activePrincipal(principal)
    if (principal.authenticated !== true) throw sessionError("AUTHENTICATION_REQUIRED", "Authentication is required.")
    const excludeSessionId = options.excludeCurrent === true ? principal.sessionId : null
    try {
      const count = await repository.revokeAll(principal.userId, "user_revoked_all", excludeSessionId, now())
      return Object.freeze({ revokedCount: count })
    } catch { throw sessionError("SESSION_REVOKE_FAILED", "Session revocation failed.") }
  }

  async function listActiveSessions(principal) {
    activePrincipal(principal)
    if (principal.authenticated !== true) throw sessionError("AUTHENTICATION_REQUIRED", "Authentication is required.")
    try {
      const sessions = await repository.listActive(principal.userId, now())
      return Object.freeze(sessions.map(safeSessionMetadata))
    } catch { throw sessionError("SESSION_LOOKUP_FAILED", "Session lookup failed.") }
  }

  return Object.freeze({ authenticateSession, issueSession, listActiveSessions, revokeAllUserSessions, revokeCurrentSession, revokeUserSession, rotateSession, touchSession })
}

module.exports = { UNAUTHENTICATED, createSessionService }
