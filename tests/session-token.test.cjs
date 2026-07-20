"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")

const {
  TOKEN_BYTES,
  generateSessionToken,
  hashSessionToken,
  isValidSessionTokenFormat,
  sessionTokenHashesEqual,
} = require("../server/lib/session-token.js")

test("generated tokens contain exactly 32 random bytes encoded as canonical base64url", () => {
  const token = generateSessionToken()
  assert.equal(typeof token, "string")
  assert.match(token, /^[A-Za-z0-9_-]+$/u)
  assert.doesNotMatch(token, /=|\s/u)
  assert.equal(Buffer.from(token, "base64url").length, TOKEN_BYTES)
  assert.equal(isValidSessionTokenFormat(token), true)
})

test("independent token generations differ without global token state", () => {
  const values = new Set(Array.from({ length: 16 }, () => generateSessionToken()))
  assert.equal(values.size, 16)
})

test("injected randomness is deterministic and must return exactly 32 bytes", () => {
  const source = size => {
    assert.equal(size, 32)
    return Buffer.alloc(size, 7)
  }
  assert.equal(generateSessionToken(source), Buffer.alloc(32, 7).toString("base64url"))
  assert.throws(() => generateSessionToken(() => Buffer.alloc(31)), error => error.code === "SESSION_TOKEN_GENERATION_FAILED")
  assert.throws(() => generateSessionToken(null), error => error.code === "SESSION_TOKEN_GENERATION_FAILED")
})

test("hashing returns stable 32-byte SHA-256 Buffers", () => {
  const token = generateSessionToken(() => Buffer.alloc(32, 1))
  const first = hashSessionToken(token)
  const second = hashSessionToken(token)
  assert.ok(Buffer.isBuffer(first))
  assert.equal(first.length, 32)
  assert.deepEqual(first, second)
  assert.deepEqual(first, crypto.createHash("sha256").update(token).digest())
  assert.notDeepEqual(first, hashSessionToken(generateSessionToken(() => Buffer.alloc(32, 2))))
})

test("hashing preserves every token byte and never trims input", () => {
  assert.notDeepEqual(hashSessionToken(" token "), hashSessionToken("token"))
  assert.notDeepEqual(hashSessionToken("token "), hashSessionToken("token"))
})

test("empty and non-string hash inputs fail with stable redacted errors", () => {
  for (const value of ["", null, undefined, Buffer.alloc(32), 42]) {
    assert.throws(() => hashSessionToken(value), error => {
      assert.equal(error.code, "SESSION_TOKEN_INVALID")
      assert.equal(error.expose, false)
      assert.doesNotMatch(error.message, /AAAA|token-fragment|[0-9a-f]{32}/iu)
      return true
    })
  }
})

test("format validation rejects invalid alphabet, whitespace, padding, prefixes, and lengths", () => {
  const valid = generateSessionToken(() => Buffer.alloc(32, 3))
  assert.equal(isValidSessionTokenFormat(valid), true)
  for (const value of [null, "", `${valid}=`, `${valid} `, ` ${valid}`, `prefix.${valid}`, valid.replace(/.$/u, "+"), Buffer.alloc(31).toString("base64url"), Buffer.alloc(33).toString("base64url")]) {
    assert.equal(isValidSessionTokenFormat(value), false)
  }
})

test("constant-time hash comparison accepts only equal 32-byte Buffers", () => {
  const first = hashSessionToken("first")
  const same = Buffer.from(first)
  const other = hashSessionToken("other")
  assert.equal(sessionTokenHashesEqual(first, same), true)
  assert.equal(sessionTokenHashesEqual(first, other), false)
  assert.equal(sessionTokenHashesEqual(first, Buffer.alloc(31)), false)
  assert.equal(sessionTokenHashesEqual(first, "not-a-buffer"), false)
  assert.equal(sessionTokenHashesEqual(null, null), false)
})

test("token primitives contain no logging, external clients, or mutable token storage", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "lib", "session-token.js"), "utf8")
  assert.doesNotMatch(source, /console\.|logger|fetch\(|https?:|axios|undici|process\.env/iu)
  assert.doesNotMatch(source, /let\s+.*token|globalThis|module\.exports\..*token\s*=/iu)
})
