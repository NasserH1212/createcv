"use strict"

const { Pool } = require("pg")
const { AppError } = require("./errors.js")

const RETRYABLE_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN",
  "08000", "08001", "08003", "08004", "08006", "08007", "08P01", "53300", "57P03",
])

function errorCategory(error) {
  const code = typeof error?.code === "string" ? error.code.toUpperCase() : "UNKNOWN"
  if (RETRYABLE_CODES.has(code)) return "temporary_connection"
  if (code === "28P01" || code === "28000") return "authentication"
  return "permanent_connection"
}

function abortableDelay(ms, signal) {
  if (ms === 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AppError(500, "DATABASE_CONNECTION_FAILED", "Database startup was interrupted.", { expose: false }))
    const finish = () => {
      signal.removeEventListener("abort", abort)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(new AppError(500, "DATABASE_CONNECTION_FAILED", "Database startup was interrupted.", { expose: false }))
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

function createDatabase(config, options = {}) {
  const PoolConstructor = options.Pool || Pool
  const logger = options.logger || console
  const delay = options.delay || abortableDelay
  const shutdownRequested = options.shutdownRequested || (() => false)
  const controller = new AbortController()
  let state = config.enabled ? "idle" : "disabled"
  let attempts = 0
  let lastErrorCategory = "none"
  let pool = null
  let startPromise = null
  let closePromise = null
  let listenerAttached = false

  const poolErrorHandler = error => {
    lastErrorCategory = errorCategory(error)
    if (!["closing", "closed"].includes(state)) state = state === "ready" ? "degraded" : "failed"
    logger.error?.({ event: "database_pool_error", category: lastErrorCategory })
  }

  function snapshot() {
    return Object.freeze({
      enabled: config.enabled,
      state,
      attempts,
      errorCategory: lastErrorCategory,
    })
  }

  function ensurePool() {
    if (pool) return pool
    pool = new PoolConstructor({
      connectionString: config.connectionString,
      max: config.poolMax,
      connectionTimeoutMillis: config.connectionTimeoutMs,
      idleTimeoutMillis: config.idleTimeoutMs,
      statement_timeout: config.statementTimeoutMs,
      application_name: "createcv",
      ssl: config.sslMode === "require" ? { rejectUnauthorized: true } : false,
    })
    if (typeof pool.on === "function") {
      pool.on("error", poolErrorHandler)
      listenerAttached = true
    }
    return pool
  }

  async function probe() {
    const client = await ensurePool().connect()
    try {
      await client.query("SELECT 1")
    } finally {
      client.release()
    }
  }

  async function runStart() {
    state = "connecting"
    for (attempts = 1; attempts <= config.startupMaxAttempts; attempts += 1) {
      if (shutdownRequested() || controller.signal.aborted) {
        state = "failed"
        throw new AppError(500, "DATABASE_CONNECTION_FAILED", "Database startup was interrupted.", { expose: false })
      }
      try {
        await probe()
        state = "ready"
        lastErrorCategory = "none"
        return snapshot()
      } catch (error) {
        lastErrorCategory = errorCategory(error)
        const retryable = lastErrorCategory === "temporary_connection"
        logger.warn?.({ event: "database_startup_attempt_failed", attempt: attempts, category: lastErrorCategory })
        if (!retryable) {
          state = "failed"
          throw new AppError(500, "DATABASE_CONNECTION_FAILED", "Database startup failed.", { expose: false })
        }
        if (attempts >= config.startupMaxAttempts) {
          state = "failed"
          throw new AppError(500, "DATABASE_STARTUP_TIMEOUT", "Database startup attempts were exhausted.", { expose: false })
        }
        await delay(config.startupRetryMs, controller.signal)
      }
    }
    state = "failed"
    throw new AppError(500, "DATABASE_STARTUP_TIMEOUT", "Database startup attempts were exhausted.", { expose: false })
  }

  function start() {
    if (!config.enabled) return Promise.resolve(snapshot())
    if (["closing", "closed"].includes(state)) {
      return Promise.reject(new AppError(500, "DATABASE_CLOSED", "Database lifecycle is closed.", { expose: false }))
    }
    if (state === "ready") return Promise.resolve(snapshot())
    if (startPromise) return startPromise
    startPromise = runStart()
    return startPromise
  }

  function close() {
    if (closePromise) return closePromise
    if (!config.enabled) return Promise.resolve(snapshot())
    closePromise = (async () => {
      controller.abort()
      if (startPromise) await startPromise.catch(() => {})
      state = "closing"
      if (pool) {
        if (listenerAttached) {
          pool.off?.("error", poolErrorHandler)
          pool.removeListener?.("error", poolErrorHandler)
          listenerAttached = false
        }
        await pool.end()
      }
      state = "closed"
      return snapshot()
    })()
    return closePromise
  }

  return Object.freeze({
    close,
    health: async () => !config.enabled || state === "ready",
    snapshot,
    start,
  })
}

module.exports = { createDatabase }
