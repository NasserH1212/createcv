"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const { requireQueryClient, immutableRecord } = require("../server/lib/repository-utils.js")
const { withTransaction } = require("../server/lib/database-transaction.js")

test("query-client contract rejects missing clients and accepts fakes", () => {
  for (const value of [null, {}, { query: 1 }]) assert.throws(() => requireQueryClient(value), e => e.code === "REPOSITORY_CLIENT_REQUIRED")
  const fake = { query() {} }
  assert.equal(requireQueryClient(fake), fake)
})
test("row mapping is explicit, immutable, and non-mutating", () => {
  const row = { id: "id", secret: "hidden" }
  const mapped = immutableRecord(row, [["id", "id"]])
  assert.deepEqual(mapped, { id: "id" }); assert.ok(Object.isFrozen(mapped)); assert.deepEqual(row, { id: "id", secret: "hidden" })
  assert.throws(() => immutableRecord({}, [["id", "id"]]), e => e.code === "REPOSITORY_INVALID_INPUT")
})
test("transaction commits in order", async () => {
  const calls = []; const client = { async query(sql) { calls.push(sql) } }
  assert.equal(await withTransaction(client, async () => { calls.push("CALLBACK"); return 7 }), 7)
  assert.deepEqual(calls, ["BEGIN", "CALLBACK", "COMMIT"])
})
test("transaction rolls back failures and never commits", async () => {
  const calls = []; const client = { async query(sql) { calls.push(sql) } }
  await assert.rejects(withTransaction(client, async () => { calls.push("CALLBACK"); throw new Error("sensitive") }), e => e.code === "REPOSITORY_TRANSACTION_FAILED" && !e.message.includes("sensitive"))
  assert.deepEqual(calls, ["BEGIN", "CALLBACK", "ROLLBACK"])
})
test("rollback failure preserves original safe error and nesting is rejected", async () => {
  const client = { async query(sql) { if (sql === "ROLLBACK") throw new Error("SQL secret") } }
  await assert.rejects(withTransaction(client, async () => { throw Object.assign(new Error("duplicate"), { code: "REPOSITORY_CONFLICT" }) }), e => !e.message.includes("SQL secret"))
  const nested = { async query() {} }
  await withTransaction(nested, async () => assert.rejects(withTransaction(nested, async () => {}), e => e.code === "REPOSITORY_TRANSACTION_FAILED"))
})
