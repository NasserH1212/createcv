"use strict"

const { AppError } = require("./errors.js")
const { assertAuthenticationAge, validateManagedAuthClaims } = require("./managed-auth-claims.js")

function authenticationError(code, message, retryable = false) {
  return new AppError(500, code, message, { expose: false, diagnostics: Object.freeze({ retryable }) })
}

function requireMethod(value, method) {
  if (!value || typeof value[method] !== "function") throw authenticationError("AUTHENTICATION_SERVICE_UNAVAILABLE", "Authentication service is unavailable.")
  return value
}

function createAuthenticationService(options = {}) {
  const identityService = requireMethod(options.identityService, "resolveClaims")
  const sessionService = requireMethod(options.sessionService, "issueSession")
  const validateClaims = options.validateClaims || validateManagedAuthClaims
  const clock = options.clock
  const clockSkewMs = options.clockSkewMs
  const maxClaimAgeMs = options.maxClaimAgeMs
  if (typeof validateClaims !== "function") throw authenticationError("AUTHENTICATION_SERVICE_UNAVAILABLE", "Authentication service is unavailable.")

  async function completeSignIn(rawClaims, context = {}) {
    if (!context || typeof context !== "object" || Array.isArray(context) || Object.keys(context).some(key => key !== "operation")) {
      throw authenticationError("AUTHENTICATION_CONTEXT_INVALID", "Authentication context is invalid.")
    }
    const claims = validateClaims(rawClaims, { clock, clockSkewMs, maxAgeMs: maxClaimAgeMs })
    const principalCandidate = await identityService.resolveClaims(claims)
    if (!principalCandidate || principalCandidate.userStatus !== "active") {
      throw authenticationError("AUTHENTICATION_USER_INACTIVE", "Authentication failed.")
    }
    let issued
    try {
      issued = await sessionService.issueSession(principalCandidate)
    } catch {
      // Identity onboarding is durable at this boundary. Never compensate by deleting it.
      throw authenticationError("AUTHENTICATION_SESSION_FAILED", "Authentication session could not be issued.", true)
    }
    const principal = Object.freeze({
      authenticated: true,
      userId: principalCandidate.userId,
      userStatus: principalCandidate.userStatus,
      identityId: principalCandidate.identityId,
      sessionId: issued.session.sessionId,
      authenticationTime: principalCandidate.authenticatedAt,
      sessionCreatedAt: issued.session.createdAt,
      absoluteExpiresAt: issued.session.absoluteExpiresAt,
    })
    return Object.freeze({ principal, rawToken: issued.rawToken, cookie: issued.cookie, session: issued.session })
  }

  function satisfiesAuthenticationAge(authenticatedAt, requiredMaxAgeMs) {
    try {
      assertAuthenticationAge(authenticatedAt, { clock, clockSkewMs, maxAgeMs: requiredMaxAgeMs })
      return true
    } catch (error) {
      if (["AUTH_CLAIMS_TOO_OLD", "AUTH_CLAIMS_FUTURE_TIMESTAMP", "AUTH_CLAIMS_INVALID"].includes(error?.code)) return false
      throw error
    }
  }

  return Object.freeze({ completeSignIn, satisfiesAuthenticationAge })
}

module.exports = { createAuthenticationService }
