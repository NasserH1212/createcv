"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")

const { migrationConfigSummary, readMigrationConfig, validateDownCount } = require("../server/lib/migration-config.js")
const { readConfig } = require("../server/lib/config.js")

const URL = "postgresql://user:p%40ss@private.invalid:5432/createcv?token=hidden"
const CONFIRM = "CREATECV_PRODUCTION_MIGRATIONS_APPROVED"

function enabled(overrides = {}) {
  return { MIGRATIONS_ENABLED: "true", MIGRATIONS_DATABASE_URL: URL, ...overrides }
}

function expectCode(fn, code, forbidden = []) {
  assert.throws(fn, error => {
    assert.equal(error.code, code)
    assert.equal(error.expose, false)
    const output = `${error.message} ${JSON.stringify(error.diagnostics || {})}`
    for (const value of forbidden) assert.doesNotMatch(output, new RegExp(value, "iu"))
    return true
  })
}

test("migration settings are disabled and immutable by default", () => {
  const config = readMigrationConfig({})
  assert.equal(config.enabled, false)
  assert.equal(config.targetEnv, "development")
  assert.equal(config.productionApproved, false)
  assert.equal(config.allowDown, false)
  assert.equal(config.connectionString, "")
  assert.ok(Object.isFrozen(config))
  assert.ok(Object.isFrozen(config.settings))
  assert.throws(() => { config.targetEnv = "production" }, TypeError)
})

test("database commands require explicit enablement and dedicated URL", () => {
  expectCode(() => readMigrationConfig({}, { requireDatabase: true }), "MIGRATIONS_DISABLED")
  expectCode(() => readMigrationConfig({ MIGRATIONS_ENABLED: "true" }, { requireDatabase: true }), "MIGRATIONS_DATABASE_URL_REQUIRED")
  expectCode(() => readMigrationConfig({ MIGRATIONS_ENABLED: "true", DATABASE_URL: URL }, { requireDatabase: true }), "MIGRATIONS_DATABASE_URL_REQUIRED")
  expectCode(() => readMigrationConfig(enabled({ MIGRATIONS_DATABASE_URL: "invalid" }), { requireDatabase: true }), "MIGRATIONS_DATABASE_URL_INVALID", ["invalid"])
  expectCode(() => readMigrationConfig(enabled({ MIGRATIONS_DATABASE_URL: "https://user:secret@host/db" }), { requireDatabase: true }), "MIGRATIONS_DATABASE_URL_INVALID", ["secret", "host"])
  assert.equal(readMigrationConfig(enabled(), { requireDatabase: true }).connectionString, URL)
})

test("target environments are allowlisted", () => {
  for (const target of ["development", "test", "staging"]) {
    assert.equal(readMigrationConfig(enabled({ MIGRATIONS_TARGET_ENV: target }), { requireDatabase: true }).targetEnv, target)
  }
  expectCode(() => readMigrationConfig({ MIGRATIONS_TARGET_ENV: "preview" }), "MIGRATIONS_TARGET_ENV_INVALID", ["preview"])
})

test("production requires both approval and the exact confirmation token", () => {
  const base = enabled({ MIGRATIONS_TARGET_ENV: "production" })
  expectCode(() => readMigrationConfig(base, { requireDatabase: true }), "MIGRATIONS_PRODUCTION_CONFIRMATION_REQUIRED")
  expectCode(() => readMigrationConfig({ ...base, MIGRATIONS_PRODUCTION_APPROVED: "true" }, { requireDatabase: true }), "MIGRATIONS_PRODUCTION_CONFIRMATION_REQUIRED")
  expectCode(() => readMigrationConfig({ ...base, MIGRATIONS_PRODUCTION_APPROVED: "true", MIGRATIONS_PRODUCTION_CONFIRM: ` ${CONFIRM}` }, { requireDatabase: true }), "MIGRATIONS_PRODUCTION_CONFIRMATION_REQUIRED", [CONFIRM])
  assert.equal(readMigrationConfig({ ...base, MIGRATIONS_PRODUCTION_APPROVED: "true", MIGRATIONS_PRODUCTION_CONFIRM: CONFIRM }, { requireDatabase: true }).targetEnv, "production")
})

test("down migrations are one-only, opt-in, and always blocked in production", () => {
  expectCode(() => readMigrationConfig(enabled(), { requireDatabase: true, direction: "down" }), "MIGRATIONS_DOWN_DISABLED")
  assert.equal(readMigrationConfig(enabled({ MIGRATIONS_ALLOW_DOWN: "true" }), { requireDatabase: true, direction: "down", count: 1 }).allowDown, true)
  for (const count of [0, -1, 1.5, 2, "1"]) expectCode(() => validateDownCount(count), "MIGRATIONS_COMMAND_INVALID")
  expectCode(() => readMigrationConfig(enabled({
    MIGRATIONS_TARGET_ENV: "production",
    MIGRATIONS_PRODUCTION_APPROVED: "true",
    MIGRATIONS_PRODUCTION_CONFIRM: CONFIRM,
    MIGRATIONS_ALLOW_DOWN: "true",
  }), { requireDatabase: true, direction: "down", count: 1 }), "MIGRATIONS_DOWN_DISABLED")
})

test("strict booleans reject coercion without reflecting values", () => {
  for (const name of ["MIGRATIONS_ENABLED", "MIGRATIONS_PRODUCTION_APPROVED", "MIGRATIONS_ALLOW_DOWN"]) {
    expectCode(() => readMigrationConfig({ [name]: "yes-secret" }), "MIGRATIONS_COMMAND_INVALID", ["yes-secret"])
  }
})

test("safe summary contains only approved fields and no secrets", () => {
  const env = enabled({ MIGRATIONS_TARGET_ENV: "staging" })
  const before = { ...env }
  const config = readMigrationConfig(env, { requireDatabase: true })
  const summary = migrationConfigSummary(config, env)
  assert.deepEqual(Object.keys(summary), [
    "enabled", "targetEnvironment", "productionApproved", "downEnabled", "urlPresent",
    "migrationSchema", "migrationTable", "lockMode", "transactionMode",
  ])
  assert.ok(Object.isFrozen(summary))
  assert.equal(summary.urlPresent, true)
  assert.doesNotMatch(JSON.stringify(summary), /postgresql:|user|p%40ss|private\.invalid|token=hidden/iu)
  assert.deepEqual(env, before)
})

test("application database configuration remains independent", () => {
  const application = readConfig({ NODE_ENV: "test", DATABASE_URL: URL })
  assert.equal(application.database.enabled, false)
  assert.equal(application.database.connectionString, "")
  const migration = readMigrationConfig({ DATABASE_URL: URL })
  assert.equal(migration.enabled, false)
  assert.equal(migration.connectionString, "")
})
