"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const schema = require("../server/lib/database-schema.js")

test("identity schema constants exactly match the migration identifiers", () => {
  assert.equal(schema.PRODUCT_SCHEMA, "createcv")
  assert.deepEqual(schema.TABLES, {
    users: "users",
    authIdentities: "auth_identities",
    userSessions: "user_sessions",
  })
  assert.deepEqual(schema.QUALIFIED_TABLES, {
    users: "createcv.users",
    authIdentities: "createcv.auth_identities",
    userSessions: "createcv.user_sessions",
  })
  const migration = fs.readFileSync(path.join(__dirname, "..", "migrations", "20260720142934-create-identity-session-foundation.cjs"), "utf8")
  for (const identifier of [schema.PRODUCT_SCHEMA, ...Object.values(schema.TABLES)]) assert.match(migration, new RegExp(`"${identifier}"`, "u"))
})

test("schema constants are deeply immutable and input independent", () => {
  assert.ok(Object.isFrozen(schema))
  assert.ok(Object.isFrozen(schema.TABLES))
  assert.ok(Object.isFrozen(schema.QUALIFIED_TABLES))
  assert.throws(() => { schema.TABLES.users = "request_value" }, TypeError)
  process.env.CREATECV_PRODUCT_SCHEMA = "environment_value"
  try {
    assert.equal(schema.PRODUCT_SCHEMA, "createcv")
  } finally {
    delete process.env.CREATECV_PRODUCT_SCHEMA
  }
})

test("schema constants contain no SQL, secrets, environment reads, or frontend imports", () => {
  const modulePath = path.join(__dirname, "..", "server", "lib", "database-schema.js")
  const source = fs.readFileSync(modulePath, "utf8")
  assert.doesNotMatch(source, /\b(?:select|insert|update|delete|create table|drop table|alter table)\b|process\.env|password|secret|token|provider/iu)
  for (const relative of ["src", "public"]) {
    const root = path.join(__dirname, "..", relative)
    const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(?:js|mjs|html)$/u.test(entry.name))
    for (const entry of files) {
      const file = path.join(entry.parentPath, entry.name)
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), /server\/lib\/database-schema|database-schema\.js/u, file)
    }
  }
})
