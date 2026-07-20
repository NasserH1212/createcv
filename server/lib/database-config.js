"use strict"

const { AppError } = require("./errors.js")

const DEFAULTS = Object.freeze({
  networkMode: "private",
  poolMax: 5,
  connectionTimeoutMs: 5000,
  idleTimeoutMs: 30000,
  statementTimeoutMs: 15000,
  startupMaxAttempts: 3,
  startupRetryMs: 500,
})

function safeError(code, name, guidance) {
  return new AppError(500, code, `Invalid ${name}. ${guidance}`, { expose: false })
}

function strictInteger(env, name, fallback, min, max) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  if (typeof raw !== "string" || !/^\d+$/u.test(raw)) {
    throw safeError("INVALID_CONFIGURATION", name, "Expected an integer within the documented range.")
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw safeError("INVALID_CONFIGURATION", name, "Expected an integer within the documented range.")
  }
  return value
}

function strictEnum(env, name, fallback, allowed, code) {
  const raw = env[name]
  const value = raw === undefined || (typeof raw === "string" && raw.trim() === "")
    ? fallback
    : typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (!allowed.includes(value)) throw safeError(code, name, `Expected one of: ${allowed.join(", ")}.`)
  return value
}

function validateDatabaseUrl(env) {
  const raw = env.DATABASE_URL
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new AppError(500, "DATABASE_URL_REQUIRED", "DATABASE_URL is required when database connectivity is enabled.", { expose: false })
  }
  const value = raw.trim()
  try {
    const parsed = new URL(value)
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) throw new TypeError("Unsupported protocol")
  } catch (error) {
    throw new AppError(500, "DATABASE_URL_INVALID", "DATABASE_URL must be a valid PostgreSQL connection URL.", {
      expose: false,
      cause: error,
    })
  }
  return value
}

function readDatabaseConfig(env, { enabled, nodeEnv }) {
  if (!enabled) {
    return Object.freeze({
      enabled: false,
      connectionString: "",
      networkMode: DEFAULTS.networkMode,
      sslMode: nodeEnv === "production" ? "unset" : "disable",
      poolMax: DEFAULTS.poolMax,
      connectionTimeoutMs: DEFAULTS.connectionTimeoutMs,
      idleTimeoutMs: DEFAULTS.idleTimeoutMs,
      statementTimeoutMs: DEFAULTS.statementTimeoutMs,
      startupMaxAttempts: DEFAULTS.startupMaxAttempts,
      startupRetryMs: DEFAULTS.startupRetryMs,
    })
  }

  const connectionString = validateDatabaseUrl(env)
  const networkMode = strictEnum(
    env, "DATABASE_NETWORK_MODE", DEFAULTS.networkMode, ["private", "public"], "DATABASE_NETWORK_MODE_INVALID",
  )
  const sslRaw = env.DATABASE_SSL_MODE
  if (nodeEnv === "production" && (typeof sslRaw !== "string" || sslRaw.trim() === "")) {
    throw new AppError(500, "DATABASE_SSL_MODE_REQUIRED", "DATABASE_SSL_MODE is required in production.", { expose: false })
  }
  const sslMode = strictEnum(
    env, "DATABASE_SSL_MODE", "disable", ["disable", "require"], "DATABASE_SSL_MODE_INVALID",
  )
  if (nodeEnv === "production" && networkMode === "public" && sslMode !== "require") {
    throw new AppError(500, "DATABASE_PUBLIC_TLS_REQUIRED", "Public production database connectivity requires TLS.", { expose: false })
  }

  return Object.freeze({
    enabled: true,
    connectionString,
    networkMode,
    sslMode,
    poolMax: strictInteger(env, "DATABASE_POOL_MAX", DEFAULTS.poolMax, 1, 20),
    connectionTimeoutMs: strictInteger(env, "DATABASE_CONNECTION_TIMEOUT_MS", DEFAULTS.connectionTimeoutMs, 1000, 30000),
    idleTimeoutMs: strictInteger(env, "DATABASE_IDLE_TIMEOUT_MS", DEFAULTS.idleTimeoutMs, 1000, 300000),
    statementTimeoutMs: strictInteger(env, "DATABASE_STATEMENT_TIMEOUT_MS", DEFAULTS.statementTimeoutMs, 1000, 120000),
    startupMaxAttempts: strictInteger(env, "DATABASE_STARTUP_MAX_ATTEMPTS", DEFAULTS.startupMaxAttempts, 1, 10),
    startupRetryMs: strictInteger(env, "DATABASE_STARTUP_RETRY_MS", DEFAULTS.startupRetryMs, 0, 10000),
  })
}

function databaseConfigDiagnostics(config) {
  return Object.freeze({
    enabled: config.enabled,
    networkMode: config.networkMode,
    sslMode: config.sslMode,
    poolMax: config.poolMax,
    connectionTimeoutMs: config.connectionTimeoutMs,
    idleTimeoutMs: config.idleTimeoutMs,
    statementTimeoutMs: config.statementTimeoutMs,
    startupMaxAttempts: config.startupMaxAttempts,
    startupRetryMs: config.startupRetryMs,
    urlPresent: Boolean(config.connectionString),
  })
}

module.exports = { databaseConfigDiagnostics, readDatabaseConfig }
