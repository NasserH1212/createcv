"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")

const { databaseConfigDiagnostics, readDatabaseConfig } = require("../server/lib/database-config.js")

const VALID_URL = "postgresql://user:p%40ss@db.internal:5432/createcv?application_name=test"

function enabledEnv(overrides = {}) {
  return { DATABASE_URL: VALID_URL, ...overrides }
}

function read(env = {}, nodeEnv = "test", enabled = true) {
  return readDatabaseConfig(env, { enabled, nodeEnv })
}

function expectCode(fn, code, forbidden = []) {
  assert.throws(fn, error => {
    assert.equal(error.code, code)
    assert.equal(error.expose, false)
    const serialized = `${error.message} ${JSON.stringify(error.diagnostics || {})}`
    for (const value of forbidden) assert.doesNotMatch(serialized, new RegExp(value, "u"))
    return true
  })
}

test("disabled database uses safe defaults and ignores placeholder variables", () => {
  const absent = read({}, "production", false)
  assert.equal(absent.enabled, false)
  assert.equal(absent.connectionString, "")
  assert.equal(absent.sslMode, "unset")
  const placeholders = read({
    DATABASE_URL: "not a URL",
    DATABASE_NETWORK_MODE: "invalid",
    DATABASE_POOL_MAX: "invalid",
  }, "test", false)
  assert.equal(placeholders.enabled, false)
  assert.equal(placeholders.connectionString, "")
})

test("enabled database requires a safe PostgreSQL URL", () => {
  expectCode(() => read({}), "DATABASE_URL_REQUIRED")
  expectCode(() => read({ DATABASE_URL: "not-a-url" }), "DATABASE_URL_INVALID", ["not-a-url"])
  expectCode(() => read({ DATABASE_URL: "https://user:secret@example.test/db" }), "DATABASE_URL_INVALID", ["secret", "example"])
  assert.equal(read({ DATABASE_URL: "postgres://localhost/db" }).enabled, true)
  assert.equal(read({ DATABASE_URL: VALID_URL }).connectionString, VALID_URL)
})

test("database network and SSL modes enforce production policy", () => {
  assert.equal(read(enabledEnv()).networkMode, "private")
  expectCode(() => read(enabledEnv({ DATABASE_NETWORK_MODE: "tunnel" })), "DATABASE_NETWORK_MODE_INVALID", ["tunnel"])
  assert.equal(read(enabledEnv(), "development").sslMode, "disable")
  assert.equal(read(enabledEnv(), "test").sslMode, "disable")
  expectCode(() => read(enabledEnv(), "production"), "DATABASE_SSL_MODE_REQUIRED")
  expectCode(() => read(enabledEnv({ DATABASE_SSL_MODE: "verify-full" })), "DATABASE_SSL_MODE_INVALID", ["verify-full"])
  expectCode(() => read(enabledEnv({ DATABASE_NETWORK_MODE: "public", DATABASE_SSL_MODE: "disable" }), "production"), "DATABASE_PUBLIC_TLS_REQUIRED")
  assert.equal(read(enabledEnv({ DATABASE_NETWORK_MODE: "public", DATABASE_SSL_MODE: "require" }), "production").sslMode, "require")
  assert.equal(read(enabledEnv({ DATABASE_NETWORK_MODE: "private", DATABASE_SSL_MODE: "disable" }), "production").sslMode, "disable")
})

test("database integer settings use documented defaults and boundaries", () => {
  const defaults = read(enabledEnv())
  assert.deepEqual({
    poolMax: defaults.poolMax,
    connectionTimeoutMs: defaults.connectionTimeoutMs,
    idleTimeoutMs: defaults.idleTimeoutMs,
    statementTimeoutMs: defaults.statementTimeoutMs,
    startupMaxAttempts: defaults.startupMaxAttempts,
    startupRetryMs: defaults.startupRetryMs,
  }, {
    poolMax: 5,
    connectionTimeoutMs: 5000,
    idleTimeoutMs: 30000,
    statementTimeoutMs: 15000,
    startupMaxAttempts: 3,
    startupRetryMs: 500,
  })

  const cases = [
    ["DATABASE_POOL_MAX", 1, 20],
    ["DATABASE_CONNECTION_TIMEOUT_MS", 1000, 30000],
    ["DATABASE_IDLE_TIMEOUT_MS", 1000, 300000],
    ["DATABASE_STATEMENT_TIMEOUT_MS", 1000, 120000],
    ["DATABASE_STARTUP_MAX_ATTEMPTS", 1, 10],
    ["DATABASE_STARTUP_RETRY_MS", 0, 10000],
  ]
  for (const [name, min, max] of cases) {
    assert.doesNotThrow(() => read(enabledEnv({ [name]: String(min) })))
    assert.doesNotThrow(() => read(enabledEnv({ [name]: String(max) })))
    if (min > 0) expectCode(() => read(enabledEnv({ [name]: String(min - 1) })), "INVALID_CONFIGURATION")
    expectCode(() => read(enabledEnv({ [name]: String(max + 1) })), "INVALID_CONFIGURATION")
    expectCode(() => read(enabledEnv({ [name]: "1.5" })), "INVALID_CONFIGURATION", ["1.5"])
  }
})

test("database configuration and diagnostics are immutable and redact the URL", () => {
  const env = enabledEnv({ DATABASE_SSL_MODE: "require" })
  const before = { ...env }
  const config = read(env)
  const diagnostics = databaseConfigDiagnostics(config)
  assert.ok(Object.isFrozen(config))
  assert.ok(Object.isFrozen(diagnostics))
  assert.throws(() => { config.poolMax = 99 }, TypeError)
  assert.deepEqual(env, before)
  assert.equal(diagnostics.urlPresent, true)
  assert.doesNotMatch(JSON.stringify(diagnostics), /postgres|user|p%40ss|db\.internal|createcv/iu)
})
