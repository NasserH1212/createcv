"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const net = require("node:net")
const path = require("node:path")
const { fork } = require("node:child_process")

const { readConfig } = require("../server/lib/config.js")
const { MemoryQuotaStore } = require("../server/lib/quota-store.js")
const { closeServices, createApp, startServer } = require("../server/server.js")

const SAFE_URL = "postgresql://test:encoded%40value@db.invalid:5432/createcv"
const CHILD_PATH = path.join(__dirname, "fixtures", "database-child.cjs")

function serverConfig(overrides = {}) {
  const resolved = readConfig({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    SAAS_DATABASE_ENABLED: "true",
    DATABASE_URL: SAFE_URL,
    DATABASE_STARTUP_RETRY_MS: "0",
    ...overrides,
  })
  return Object.freeze({ ...resolved, port: 0, host: "127.0.0.1" })
}

function poolFactory({ events = [], queryError = null } = {}) {
  const instances = []
  class FakePool extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.endCalls = 0
      instances.push(this)
      events.push("pool_created")
    }

    async connect() {
      events.push("client_acquired")
      return {
        query: async sql => {
          events.push(`query:${sql}`)
          if (queryError) throw queryError
          return { rows: [{ value: 1 }] }
        },
        release: () => events.push("client_released"),
      }
    }

    async end() {
      this.endCalls += 1
      events.push("pool_closed")
    }
  }
  return { FakePool, instances }
}

function createFixture({ config = serverConfig(), Pool, logger } = {}) {
  return createApp({
    config,
    DatabasePool: Pool,
    logger: logger || { info() {}, warn() {}, error() {} },
    quotaStore: new MemoryQuotaStore({ maxEntries: 1000 }),
  })
}

async function stop(app, server) {
  if (server?.listening) await new Promise(resolve => server.close(resolve))
  await closeServices(app.locals.createcv)
}

test("disabled database preserves startup and readiness without creating a pool", async () => {
  const disabled = readConfig({ NODE_ENV: "test" })
  const config = Object.freeze({ ...disabled, port: 0, host: "127.0.0.1" })
  class ForbiddenPool { constructor() { throw new Error("Pool must not be created") } }
  const app = createFixture({ config, Pool: ForbiddenPool })
  const server = await startServer(app, { installHandlers: false })
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    assert.deepEqual(await (await fetch(`${base}/api/health/ready`)).json(), { status: "ready", version: "3.0.0" })
    assert.deepEqual(await (await fetch(`${base}/api/ready`)).json(), { status: "ready", schema: true, missingFiles: 0 })
  } finally {
    await stop(app, server)
  }
})

test("enabled database probes before listen and emits safe startup diagnostics", async () => {
  const events = []
  const factory = poolFactory({ events })
  const logs = []
  const app = createFixture({
    Pool: factory.FakePool,
    logger: { info(event) { logs.push(event) }, warn(event) { logs.push(event) }, error(event) { logs.push(event) } },
  })
  const server = await startServer(app, { installHandlers: false })
  try {
    assert.deepEqual(events.slice(0, 4), ["pool_created", "client_acquired", "query:SELECT 1", "client_released"])
    assert.equal(factory.instances.length, 1)
    const base = `http://127.0.0.1:${server.address().port}`
    assert.equal((await fetch(`${base}/api/health/ready`)).status, 200)
    const diagnostic = logs.find(event => event.event === "saas_configuration")
    assert.deepEqual({
      databaseEnabled: diagnostic.databaseEnabled,
      databaseState: diagnostic.databaseState,
      databaseNetworkMode: diagnostic.databaseNetworkMode,
      databaseSslMode: diagnostic.databaseSslMode,
      databasePoolMax: diagnostic.databasePoolMax,
    }, {
      databaseEnabled: true,
      databaseState: "ready",
      databaseNetworkMode: "private",
      databaseSslMode: "disable",
      databasePoolMax: 5,
    })
    assert.doesNotMatch(JSON.stringify(logs), /encoded|db\.invalid|createcv|postgresql/iu)
  } finally {
    await stop(app, server)
  }
  assert.equal(factory.instances[0].endCalls, 1)
})

test("failed database startup prevents listen and closes partial resources", async () => {
  const failure = Object.assign(new Error("synthetic private failure"), { code: "28P01" })
  const factory = poolFactory({ queryError: failure })
  const app = createFixture({ Pool: factory.FakePool })
  await assert.rejects(startServer(app, { installHandlers: false }), error => error.code === "DATABASE_CONNECTION_FAILED")
  assert.equal(factory.instances.length, 1)
  assert.equal(factory.instances[0].endCalls, 1)
  assert.equal(app.locals.createcv.database.snapshot().state, "closed")
})

test("database configuration failures occur before pool creation or listen", () => {
  let pools = 0
  class CountingPool { constructor() { pools += 1 } }
  assert.throws(
    () => createApp({ env: { NODE_ENV: "test", SAAS_DATABASE_ENABLED: "true", DATABASE_URL: "" }, DatabasePool: CountingPool }),
    error => error.code === "DATABASE_URL_REQUIRED",
  )
  assert.throws(
    () => createApp({ env: { NODE_ENV: "test", SAAS_DATABASE_ENABLED: "true", DATABASE_URL: "invalid" }, DatabasePool: CountingPool }),
    error => error.code === "DATABASE_URL_INVALID",
  )
  assert.equal(pools, 0)
})

test("degraded database fails readiness while liveness remains healthy", async () => {
  const factory = poolFactory()
  const app = createFixture({ Pool: factory.FakePool })
  const server = await startServer(app, { installHandlers: false })
  try {
    factory.instances[0].emit("error", Object.assign(new Error("temporary"), { code: "ECONNRESET" }))
    const base = `http://127.0.0.1:${server.address().port}`
    const readiness = await fetch(`${base}/api/health/ready`)
    assert.equal(readiness.status, 503)
    assert.deepEqual(await readiness.json(), { status: "not_ready", version: "3.0.0" })
    const liveness = await fetch(`${base}/api/health/live`)
    assert.equal(liveness.status, 200)
    assert.deepEqual(await liveness.json(), { status: "ok", version: "3.0.0" })
  } finally {
    await stop(app, server)
  }
})

test("database shutdown is idempotent and other SaaS features remain locked", async () => {
  const factory = poolFactory()
  const app = createFixture({ Pool: factory.FakePool })
  const server = await startServer(app, { installHandlers: false })
  await stop(app, server)
  await closeServices(app.locals.createcv)
  assert.equal(factory.instances[0].endCalls, 1)
  assert.throws(
    () => readConfig({
      NODE_ENV: "test",
      SAAS_ACCOUNTS_ENABLED: "true",
      SAAS_DATABASE_ENABLED: "true",
      DATABASE_URL: SAFE_URL,
    }),
    error => error.code === "SAAS_FEATURE_NOT_IMPLEMENTED",
  )
})

test("HTTP listen waits until the database readiness probe completes", async () => {
  let releaseProbe
  const probeGate = new Promise(resolve => { releaseProbe = resolve })
  const events = []
  class DeferredPool extends EventEmitter {
    async connect() {
      events.push("connected")
      return {
        query: async sql => {
          events.push(`query:${sql}`)
          await probeGate
        },
        release: () => events.push("released"),
      }
    }
    async end() { events.push("closed") }
  }
  const logs = []
  const app = createFixture({
    Pool: DeferredPool,
    logger: { info(event) { logs.push(event) }, warn() {}, error() {} },
  })
  const startup = startServer(app, { installHandlers: false })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ["connected", "query:SELECT 1"])
  assert.equal(logs.some(event => event.event === "server_started"), false)
  releaseProbe()
  const server = await startup
  try {
    assert.ok(server.listening)
    assert.ok(logs.some(event => event.event === "server_started"))
  } finally {
    await stop(app, server)
  }
})

async function ephemeralPort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", resolve)
    server.once("error", reject)
  })
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

async function assertPortClosed(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    socket.once("connect", () => {
      socket.destroy()
      reject(new Error(`Port ${port} remained open`))
    })
    socket.once("error", resolve)
    socket.setTimeout(500, () => {
      socket.destroy()
      resolve()
    })
  })
}

async function signalFixture(signal) {
  const port = await ephemeralPort()
  const child = fork(CHILD_PATH, [], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(port),
      SAAS_DATABASE_ENABLED: "true",
      DATABASE_URL: SAFE_URL,
      DATABASE_STARTUP_RETRY_MS: "0",
      ANTHROPIC_API_KEY: "",
    },
    silent: true,
    windowsHide: true,
  })
  let output = ""
  child.stdout.on("data", chunk => { output += chunk })
  child.stderr.on("data", chunk => { output += chunk })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Child startup timed out")), 4000)
      child.once("message", message => {
        if (!message?.ready) return
        clearTimeout(timer)
        resolve()
      })
      child.once("error", reject)
    })
    child.send(signal)
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error("Child shutdown timed out"))
      }, 4000)
      child.once("exit", (code, exitSignal) => {
        clearTimeout(timer)
        resolve({ code, signal: exitSignal })
      })
    })
    assert.equal(result.code, 0)
    assert.equal((output.match(/DATABASE_POOL_CLOSED/gu) || []).length, 1)
    assert.doesNotMatch(output, /encoded|db\.invalid|postgresql|SELECT 1/iu)
    await assertPortClosed(port)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

test("SIGTERM and SIGINT close the database pool and release the port", async () => {
  await signalFixture("SIGTERM")
  await signalFixture("SIGINT")
})
