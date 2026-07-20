"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")

const { createDatabase } = require("../server/lib/database.js")

const SECRET_URL = "postgresql://private:encoded%40secret@internal.example:5432/createcv?token=hidden"

function config(overrides = {}) {
  return Object.freeze({
    enabled: true,
    connectionString: SECRET_URL,
    networkMode: "private",
    sslMode: "require",
    poolMax: 5,
    connectionTimeoutMs: 5000,
    idleTimeoutMs: 30000,
    statementTimeoutMs: 15000,
    startupMaxAttempts: 3,
    startupRetryMs: 0,
    ...overrides,
  })
}

function fakePoolFactory(outcomes = []) {
  const instances = []
  class FakePool extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.connectCalls = 0
      this.endCalls = 0
      this.queries = []
      this.releaseCalls = 0
      instances.push(this)
    }

    async connect() {
      const index = this.connectCalls++
      const outcome = outcomes[index]
      if (outcome?.connectError) throw outcome.connectError
      return {
        query: async sql => {
          this.queries.push(sql)
          if (outcome?.queryError) throw outcome.queryError
          return { rows: [{ "?column?": 1 }] }
        },
        release: () => { this.releaseCalls += 1 },
      }
    }

    async end() { this.endCalls += 1 }
  }
  return { FakePool, instances }
}

const silentLogger = { info() {}, warn() {}, error() {} }

test("disabled database creates no pool and closes safely", async () => {
  const factory = fakePoolFactory()
  const database = createDatabase(config({ enabled: false, connectionString: "" }), {
    Pool: factory.FakePool, logger: silentLogger,
  })
  assert.deepEqual(database.snapshot(), { enabled: false, state: "disabled", attempts: 0, errorCategory: "none" })
  assert.equal(await database.health(), true)
  await database.start()
  await database.close()
  await database.close()
  assert.equal(factory.instances.length, 0)
})

test("database creates one pool with safe options and runs only SELECT 1", async () => {
  const factory = fakePoolFactory()
  const database = createDatabase(config(), { Pool: factory.FakePool, logger: silentLogger })
  const first = database.start()
  const second = database.start()
  assert.equal(first, second)
  assert.equal((await first).state, "ready")
  assert.equal(factory.instances.length, 1)
  const pool = factory.instances[0]
  assert.deepEqual(pool.queries, ["SELECT 1"])
  assert.equal(pool.releaseCalls, 1)
  assert.deepEqual({ ...pool.options, connectionString: "redacted" }, {
    connectionString: "redacted",
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 15000,
    application_name: "createcv",
    ssl: { rejectUnauthorized: true },
  })
  await database.close()
  assert.equal(pool.endCalls, 1)
  await database.close()
  assert.equal(pool.endCalls, 1)
})

test("probe releases clients after query failure and permanent errors do not retry", async () => {
  const error = Object.assign(new Error("credential failure"), { code: "28P01" })
  const factory = fakePoolFactory([{ queryError: error }])
  const logs = []
  const database = createDatabase(config(), {
    Pool: factory.FakePool,
    logger: { warn(event) { logs.push(event) }, error(event) { logs.push(event) } },
  })
  await assert.rejects(database.start(), failure => failure.code === "DATABASE_CONNECTION_FAILED")
  assert.equal(factory.instances[0].connectCalls, 1)
  assert.equal(factory.instances[0].releaseCalls, 1)
  assert.equal(database.snapshot().state, "failed")
  assert.doesNotMatch(JSON.stringify(logs), /private|secret|internal\.example|SELECT 1|credential/iu)
  await database.close()
})

test("temporary startup failures retry with an injected bounded delay", async () => {
  const temporary = Object.assign(new Error("temporary"), { code: "ECONNREFUSED" })
  const factory = fakePoolFactory([{ connectError: temporary }, { connectError: temporary }, {}])
  const delays = []
  const database = createDatabase(config({ startupRetryMs: 7 }), {
    Pool: factory.FakePool,
    logger: silentLogger,
    delay: async ms => { delays.push(ms) },
  })
  assert.equal((await database.start()).state, "ready")
  assert.equal(factory.instances[0].connectCalls, 3)
  assert.deepEqual(delays, [7, 7])
  await database.close()

  const exhaustedFactory = fakePoolFactory([{ connectError: temporary }, { connectError: temporary }])
  const exhausted = createDatabase(config({ startupMaxAttempts: 2 }), {
    Pool: exhaustedFactory.FakePool, logger: silentLogger, delay: async () => {},
  })
  await assert.rejects(exhausted.start(), error => error.code === "DATABASE_STARTUP_TIMEOUT")
  assert.equal(exhaustedFactory.instances[0].connectCalls, 2)
  await exhausted.close()
})

test("pool errors degrade state safely without listener accumulation", async () => {
  const factory = fakePoolFactory()
  const logs = []
  const database = createDatabase(config(), {
    Pool: factory.FakePool,
    logger: { warn() {}, error(event) { logs.push(event) } },
  })
  await database.start()
  const pool = factory.instances[0]
  assert.equal(pool.listenerCount("error"), 1)
  pool.emit("error", Object.assign(new Error("private failure"), { code: "ECONNRESET" }))
  assert.equal(database.snapshot().state, "degraded")
  assert.equal(await database.health(), false)
  assert.doesNotMatch(JSON.stringify(logs), /private failure|secret|internal\.example/iu)
  await database.close()
  assert.equal(pool.listenerCount("error"), 0)
})

test("close is safe before start, after failure, and prevents later use", async () => {
  const beforeFactory = fakePoolFactory()
  const before = createDatabase(config(), { Pool: beforeFactory.FakePool, logger: silentLogger })
  await before.close()
  assert.equal(beforeFactory.instances.length, 0)
  assert.equal(before.snapshot().state, "closed")
  await assert.rejects(before.start(), error => error.code === "DATABASE_CLOSED")

  const failure = Object.assign(new Error("failure"), { code: "28P01" })
  const failedFactory = fakePoolFactory([{ connectError: failure }])
  const failed = createDatabase(config(), { Pool: failedFactory.FakePool, logger: silentLogger })
  await assert.rejects(failed.start())
  await failed.close()
  assert.equal(failedFactory.instances[0].endCalls, 1)
  assert.doesNotMatch(JSON.stringify(failed.snapshot()), /postgres|private|secret|internal\.example/iu)
})
