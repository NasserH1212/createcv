"use strict"

const crypto = require("node:crypto")
const { AppError } = require("./errors.js")
const { validateManagedAuthClaims } = require("./managed-auth-claims.js")

const STATUS_CODES = Object.freeze({
  disabled: "IDENTITY_USER_DISABLED",
  deletion_pending: "IDENTITY_USER_DELETION_PENDING",
  deleted: "IDENTITY_USER_DELETED",
})

function identityError(code, message, cause) {
  return new AppError(500, code, message, { expose: false, cause })
}

function requireDependency(value, method) {
  if (!value || typeof value[method] !== "function") throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity service is unavailable.")
  return value
}

function principalFrom(user, identity, claims) {
  if (!user || !identity || user.id !== identity.userId) throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity resolution failed.")
  if (user.status !== "active") {
    throw identityError(STATUS_CODES[user.status] || "IDENTITY_RESOLUTION_FAILED", "Local user is inactive.")
  }
  return Object.freeze({
    userId: user.id,
    userStatus: user.status,
    identityId: identity.id,
    provider: identity.provider,
    emailVerified: identity.emailVerified === true,
    authenticatedAt: claims.authenticatedAt,
  })
}

function createIdentityService(options = {}) {
  const identityRepository = requireDependency(options.identityRepository, "findByProviderSubject")
  const userRepository = requireDependency(options.userRepository, "findUserById")
  const onboardingRepository = requireDependency(options.onboardingRepository, "onboard")
  const generateUuid = options.generateUuid || crypto.randomUUID
  const validateClaims = options.validateClaims || validateManagedAuthClaims
  const claimsOptions = Object.freeze({
    clock: options.clock,
    clockSkewMs: options.clockSkewMs,
    maxAgeMs: options.maxClaimAgeMs,
  })
  if (typeof generateUuid !== "function" || typeof validateClaims !== "function") {
    throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity service is unavailable.")
  }

  async function loadExisting(identity, claims) {
    let currentIdentity = identity
    const user = await userRepository.findUserById(identity.userId)
    if (!user) throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity resolution failed.")
    if (user.status !== "active") return principalFrom(user, currentIdentity, claims)
    const shouldUpdateEmail = claims.emailVerified && claims.emailNormalized
      && (identity.emailNormalized !== claims.emailNormalized || identity.emailVerified !== true)
    if (shouldUpdateEmail) {
      if (typeof identityRepository.updateMirroredEmail !== "function") throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity resolution failed.")
      currentIdentity = await identityRepository.updateMirroredEmail(identity.id, user.id, claims.emailNormalized, true)
    }
    return principalFrom(user, currentIdentity, claims)
  }

  async function resolveClaims(rawClaims) {
    const claims = validateClaims(rawClaims, claimsOptions)
    try {
      const existing = await identityRepository.findByProviderSubject(claims.provider, claims.subject)
      if (existing) return loadExisting(existing, claims)

      const userId = generateUuid()
      const identityId = generateUuid()
      if (typeof userId !== "string" || !userId || typeof identityId !== "string" || !identityId) {
        throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity resolution failed.")
      }
      try {
        const created = await onboardingRepository.onboard({
          userId,
          identityId,
          provider: claims.provider,
          providerSubject: claims.subject,
          emailNormalized: claims.emailVerified ? claims.emailNormalized : null,
          emailVerified: claims.emailVerified,
        })
        return principalFrom(created.user, created.identity, claims)
      } catch (error) {
        if (error?.code !== "REPOSITORY_CONFLICT") throw error
        const winner = await identityRepository.findByProviderSubject(claims.provider, claims.subject)
        if (!winner) throw identityError("IDENTITY_CONFLICT", "Identity resolution conflicted.", error)
        return loadExisting(winner, claims)
      }
    } catch (error) {
      if (error instanceof AppError && (error.code.startsWith("AUTH_CLAIMS_") || error.code.startsWith("IDENTITY_"))) throw error
      throw identityError("IDENTITY_RESOLUTION_FAILED", "Identity resolution failed.", error)
    }
  }

  return Object.freeze({ resolveClaims })
}

module.exports = { createIdentityService }
