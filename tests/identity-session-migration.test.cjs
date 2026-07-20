"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const MIGRATION_FILE = path.join(__dirname, "..", "migrations", "20260720142934-create-identity-session-foundation.cjs")
const migration = require(MIGRATION_FILE)

function record(direction) {
  const operations = []
  const pgm = new Proxy({
    func(value) { return { function: value } },
  }, {
    get(target, property) {
      if (property in target) return target[property]
      return (...args) => operations.push({ method: property, args })
    },
  })
  migration[direction](pgm)
  return operations
}

function tables(operations) {
  return operations.filter(item => item.method === "createTable").map(item => ({ name: item.args[0].name, columns: item.args[1] }))
}

function constraints(operations, table) {
  return operations.filter(item => item.method === "addConstraint" && item.args[0].name === table)
}

test("up creates only the dedicated schema and three approved tables", () => {
  const operations = record("up")
  assert.deepEqual(operations.filter(item => item.method === "createSchema").map(item => item.args[0]), ["createcv"])
  assert.deepEqual(tables(operations).map(item => item.name), ["users", "auth_identities", "user_sessions"])
  assert.ok(tables(operations).every(item => !/resume|billing|invoice|payment|file|notification|admin|subscription/iu.test(item.name)))
  assert.equal(operations.some(item => item.method === "createExtension"), false)
})

test("UUID primary keys have no defaults and product columns exclude credentials and raw tokens", () => {
  const definitions = tables(record("up"))
  for (const table of definitions) {
    assert.deepEqual(table.columns.id, { type: "uuid", notNull: true })
    assert.equal(Object.hasOwn(table.columns.id, "default"), false)
    assert.ok(Object.keys(table.columns).every(name => !/password|raw_token|access_token|refresh_token/iu.test(name)))
  }
  assert.equal(definitions.find(item => item.name === "user_sessions").columns.token_hash.type, "bytea")
})

test("foreign keys and provider identity uniqueness enforce the ownership model", () => {
  const operations = record("up")
  const identity = constraints(operations, "auth_identities")
  const sessions = constraints(operations, "user_sessions")
  assert.deepEqual(identity.find(item => item.args[1] === "auth_identities_user_id_fkey").args[2].foreignKeys, {
    columns: "user_id", references: "createcv.users(id)", onDelete: "CASCADE",
  })
  assert.deepEqual(sessions.find(item => item.args[1] === "user_sessions_user_id_fkey").args[2].foreignKeys, {
    columns: "user_id", references: "createcv.users(id)", onDelete: "CASCADE",
  })
  assert.equal(sessions.find(item => item.args[1] === "user_sessions_rotated_from_fkey").args[2].foreignKeys.onDelete, "SET NULL")
  assert.deepEqual(identity.find(item => item.args[1] === "auth_identities_provider_subject_key").args[2].unique, ["provider", "provider_subject"])
  assert.equal(identity.some(item => JSON.stringify(item.args[2]).includes("email_normalized") && item.args[2].unique), false)
})

test("named user constraints enforce deletion and timestamp states", () => {
  const values = Object.fromEntries(constraints(record("up"), "users").map(item => [item.args[1], item.args[2]]))
  for (const name of [
    "users_pkey", "users_status_check", "users_scheduled_deletion_request_check", "users_deleted_state_check",
    "users_deletion_pending_state_check", "users_deletion_schedule_order_check", "users_timestamp_order_check",
  ]) assert.ok(values[name], name)
  const checks = JSON.stringify(values)
  assert.match(checks, /deletion_pending/u)
  assert.match(checks, /scheduled_deletion_at >= deletion_requested_at/u)
  assert.match(checks, /updated_at >= created_at/u)
})

test("session constraints enforce 32-byte hashes, expiry ordering, revocation, and rotation", () => {
  const values = Object.fromEntries(constraints(record("up"), "user_sessions").map(item => [item.args[1], item.args[2]]))
  assert.equal(values.user_sessions_token_hash_key.unique, "token_hash")
  assert.equal(values.user_sessions_token_hash_length_check.check, "octet_length(token_hash) = 32")
  assert.match(values.user_sessions_idle_expiry_check.check, /idle_expires_at > created_at/u)
  assert.match(values.user_sessions_absolute_expiry_check.check, /absolute_expires_at > created_at/u)
  assert.match(values.user_sessions_expiry_order_check.check, /idle_expires_at <= absolute_expires_at/u)
  assert.match(values.user_sessions_revoked_at_check.check, /revoked_at >= created_at/u)
  assert.match(values.user_sessions_revocation_reason_check.check, /revocation_reason IS NULL/u)
  assert.match(values.user_sessions_rotation_self_check.check, /rotated_from_session_id <> id/u)
})

test("explicit indexes support ownership, active listing, and expiration cleanup", () => {
  const indexes = record("up").filter(item => item.method === "createIndex")
  assert.deepEqual(indexes.map(item => item.args[2].name), [
    "auth_identities_user_id_idx", "user_sessions_user_id_idx", "user_sessions_active_listing_idx",
    "user_sessions_expiration_cleanup_idx",
  ])
  assert.deepEqual(indexes[2].args[1], ["user_id", "revoked_at", "absolute_expires_at"])
  assert.deepEqual(indexes[3].args[1], ["absolute_expires_at", "idle_expires_at"])
})

test("down removes tables in reverse order and drops only the product schema safely", () => {
  const operations = record("down")
  assert.deepEqual(operations.map(item => [item.method, item.args[0]?.name || item.args[0]]), [
    ["dropTable", "user_sessions"], ["dropTable", "auth_identities"], ["dropTable", "users"], ["dropSchema", "createcv"],
  ])
  assert.deepEqual(operations[3].args[1], { ifExists: true })
  assert.doesNotMatch(JSON.stringify(operations), /createcv_meta|public|cascade/iu)
})

test("migration source is static, API-only, and performs no data or external operations", () => {
  const source = fs.readFileSync(MIGRATION_FILE, "utf8")
  assert.doesNotMatch(source, /process\.env|require\(|import\s|https?:|pgm\.sql|pgm\.insert|createExtension/iu)
  const operations = record("up")
  assert.equal(operations.some(item => /sql|insert|rename|alterData/iu.test(String(item.method))), false)
  assert.ok(operations.every(item => typeof item.args[1] !== "object" || item.method !== "createTable" || !Object.hasOwn(item.args[1], "password_hash")))
})
