"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const net = require("node:net")
const path = require("node:path")
const { spawn } = require("node:child_process")

const SERVER_PATH = path.join(__dirname, "..", "server", "server.js")
const SAAS_FLAGS = [
  "SAAS_ACCOUNTS_ENABLED",
  "SAAS_DATABASE_ENABLED",
  "SAAS_SAVED_RESUMES_ENABLED",
  "SAAS_SUBSCRIPTIONS_ENABLED",
  "SAAS_FILE_STORAGE_ENABLED",
  "SAAS_ADMIN_ENABLED",
]
const SYNTHETIC_SECRET = "synthetic://user:päss@host/db?token=سري"
const FUTURE_PROVIDER_VARS = [
  "DATABASE_URL", "AUTH_PROVIDER", "AUTH_CLIENT_ID", "AUTH_CLIENT_SECRET",
  "AUTH_SESSION_SECRET", "EMAIL_PROVIDER", "EMAIL_API_KEY", "MONITORING_DSN",
]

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

function childEnv(port, overrides = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: String(port),
    ANTHROPIC_API_KEY: "",
    AI_QUOTA_STORE: "memory",
  }
  for (const name of FUTURE_PROVIDER_VARS) {
    env[name] = `${SYNTHETIC_SECRET} "اقتباس"\r\nINJECTED\\escape ${"x".repeat(256)}`
  }
  for (const flag of SAAS_FLAGS) env[flag] = "false"
  return { ...env, ...overrides }
}

function spawnServer(env) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: path.join(__dirname, ".."),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  let output = ""
  child.stdout.on("data", chunk => { output += chunk })
  child.stderr.on("data", chunk => { output += chunk })
  return { child, output: () => output }
}

async function waitForExit(child, timeoutMs = 4000) {
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error("Child process did not exit within the timeout"))
    }, timeoutMs)
    child.once("exit", (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
    child.once("error", error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

async function assertPortClosed(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    socket.once("connect", () => {
      socket.destroy()
      reject(new Error(`Port ${port} is still listening`))
    })
    socket.once("error", () => resolve())
    socket.setTimeout(500, () => {
      socket.destroy()
      resolve()
    })
  })
}

async function failedStartup(overrides, expectedCode) {
  const port = await ephemeralPort()
  const fixture = spawnServer(childEnv(port, overrides))
  const result = await waitForExit(fixture.child)
  assert.notEqual(result.code, 0)
  assert.equal(result.signal, null)
  assert.match(fixture.output(), new RegExp(expectedCode, "u"))
  assert.doesNotMatch(fixture.output(), /synthetic|päss|token=|سري/iu)
  await assertPortClosed(port)
  return fixture.output()
}

test("server starts normally with SaaS flags absent and shuts down cleanly", async () => {
  const port = await ephemeralPort()
  const env = childEnv(port)
  for (const flag of SAAS_FLAGS) delete env[flag]
  const fixture = spawnServer(env)
  const deadline = Date.now() + 4000
  let response
  while (Date.now() < deadline) {
    try {
      response = await fetch(`http://127.0.0.1:${port}/api/health/ready`)
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  assert.equal(response?.status, 200, fixture.output())
  fixture.child.kill("SIGTERM")
  const result = await waitForExit(fixture.child)
  assert.ok(result.code === 0 || (process.platform === "win32" && result.code === null))
  await assertPortClosed(port)
})

test("server starts normally when every SaaS flag is false", async () => {
  const port = await ephemeralPort()
  const fixture = spawnServer(childEnv(port))
  const deadline = Date.now() + 4000
  while (!/server_started/u.test(fixture.output()) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.match(fixture.output(), /server_started/u)
  assert.equal((fixture.output().match(/saas_configuration/gu) || []).length, 1)
  assert.doesNotMatch(fixture.output(), /synthetic|päss|token=|سري|INJECTED|DATABASE_URL|AUTH_CLIENT_SECRET/iu)
  fixture.child.kill("SIGTERM")
  const result = await waitForExit(fixture.child)
  assert.ok(result.code === 0 || (process.platform === "win32" && result.code === null))
  await assertPortClosed(port)
})

test("unimplemented capabilities fail before listening with deterministic output", async () => {
  await failedStartup({ SAAS_ACCOUNTS_ENABLED: "true" }, "SAAS_FEATURE_NOT_IMPLEMENTED")
  await failedStartup({ SAAS_DATABASE_ENABLED: "true" }, "SAAS_FEATURE_NOT_IMPLEMENTED")
  const multiple = await failedStartup({
    SAAS_ACCOUNTS_ENABLED: "true",
    SAAS_DATABASE_ENABLED: "true",
  }, "SAAS_FEATURE_NOT_IMPLEMENTED")
  assert.doesNotMatch(multiple, /postgres|AUTH_CLIENT|DATABASE_URL/iu)
  await failedStartup({
    SAAS_ACCOUNTS_ENABLED: "true",
    SAAS_DATABASE_ENABLED: "true",
    SAAS_SAVED_RESUMES_ENABLED: "true",
  }, "SAAS_FEATURE_NOT_IMPLEMENTED")
})

test("parsing and dependency errors take precedence over implementation locking", async () => {
  await failedStartup({
    SAAS_ACCOUNTS_ENABLED: "invalid-value",
    SAAS_SAVED_RESUMES_ENABLED: "true",
  }, "CONFIG_INVALID_BOOLEAN")
  await failedStartup({ SAAS_SAVED_RESUMES_ENABLED: "true" }, "SAAS_FEATURE_DEPENDENCY_ERROR")
})
