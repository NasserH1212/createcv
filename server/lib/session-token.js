"use strict"

const crypto = require("node:crypto")
const { AppError } = require("./errors.js")

const TOKEN_BYTES = 32
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u

function tokenError(code, message, cause) {
  return new AppError(500, code, message, { expose: false, cause })
}

function generateSessionToken(randomBytes = crypto.randomBytes) {
  try {
    if (typeof randomBytes !== "function") throw new TypeError("random source")
    const bytes = randomBytes(TOKEN_BYTES)
    if (!Buffer.isBuffer(bytes) || bytes.length !== TOKEN_BYTES) throw new TypeError("random output")
    return bytes.toString("base64url")
  } catch (error) {
    throw tokenError("SESSION_TOKEN_GENERATION_FAILED", "Session token generation failed.", error)
  }
}

function isValidSessionTokenFormat(token) {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return false
  try {
    const decoded = Buffer.from(token, "base64url")
    return decoded.length === TOKEN_BYTES && decoded.toString("base64url") === token
  } catch {
    return false
  }
}

function hashSessionToken(token) {
  if (typeof token !== "string" || token.length === 0) {
    throw tokenError("SESSION_TOKEN_INVALID", "Session token is invalid.")
  }
  try {
    return crypto.createHash("sha256").update(token, "utf8").digest()
  } catch (error) {
    throw tokenError("SESSION_TOKEN_HASH_FAILED", "Session token hashing failed.", error)
  }
}

function sessionTokenHashesEqual(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right)) return false
  if (left.length !== TOKEN_BYTES || right.length !== TOKEN_BYTES || left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

module.exports = {
  TOKEN_BYTES,
  generateSessionToken,
  hashSessionToken,
  isValidSessionTokenFormat,
  sessionTokenHashesEqual,
}
