"use strict"

const { AppError } = require("./errors.js")

const PRODUCTION_CONFIRMATION = "CREATECV_PRODUCTION_MIGRATIONS_APPROVED"
const TARGET_ENVIRONMENTS = Object.freeze(["development", "test", "staging", "production"])
const SETTINGS = Object.freeze({
  directory: "migrations",
  extension: ".cjs",
  schema: "createcv_meta",
  table: "schema_migrations",
  filenameFormat: "utc-timestamp",
  checkOrder: true,
  singleTransaction: true,
  advisoryLock: true,
  lockMode: "fail",
  verbose: false,
  fake: false,
})

function migrationError(code, message) {
  return new AppError(500, code, message, { expose: false })
}

function strictBoolean(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  if (typeof raw !== "string") throw migrationError("MIGRATIONS_COMMAND_INVALID", `Invalid ${name}.`)
  const value = raw.trim().toLowerCase()
  if (value === "true") return true
  if (value === "false") return false
  throw migrationError("MIGRATIONS_COMMAND_INVALID", `Invalid ${name}.`)
}

function targetEnvironment(env) {
  const raw = env.MIGRATIONS_TARGET_ENV
  const value = raw === undefined || raw.trim() === "" ? "development" : raw.trim().toLowerCase()
  if (!TARGET_ENVIRONMENTS.includes(value)) {
    throw migrationError("MIGRATIONS_TARGET_ENV_INVALID", "Invalid MIGRATIONS_TARGET_ENV.")
  }
  return value
}

function migrationUrl(env) {
  const raw = env.MIGRATIONS_DATABASE_URL
  if (typeof raw !== "string" || raw.trim() === "") {
    throw migrationError("MIGRATIONS_DATABASE_URL_REQUIRED", "MIGRATIONS_DATABASE_URL is required.")
  }
  const value = raw.trim()
  try {
    const parsed = new URL(value)
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) throw new TypeError("unsupported")
  } catch (error) {
    throw new AppError(500, "MIGRATIONS_DATABASE_URL_INVALID", "MIGRATIONS_DATABASE_URL must be a valid PostgreSQL URL.", {
      expose: false,
      cause: error,
    })
  }
  return value
}

function validateDownCount(count) {
  if (count === undefined) return 1
  if (!Number.isSafeInteger(count) || count !== 1) {
    throw migrationError("MIGRATIONS_COMMAND_INVALID", "Down migration count must be exactly one.")
  }
  return count
}

function readMigrationConfig(env = process.env, options = {}) {
  const enabled = strictBoolean(env, "MIGRATIONS_ENABLED", false)
  const targetEnv = targetEnvironment(env)
  const productionApproved = strictBoolean(env, "MIGRATIONS_PRODUCTION_APPROVED", false)
  const allowDown = strictBoolean(env, "MIGRATIONS_ALLOW_DOWN", false)
  const requireDatabase = options.requireDatabase === true
  const direction = options.direction || "none"

  if (requireDatabase && !enabled) throw migrationError("MIGRATIONS_DISABLED", "Migration execution is disabled.")
  const connectionString = requireDatabase ? migrationUrl(env) : ""

  if (requireDatabase && targetEnv === "production") {
    if (!productionApproved || env.MIGRATIONS_PRODUCTION_CONFIRM !== PRODUCTION_CONFIRMATION) {
      throw migrationError("MIGRATIONS_PRODUCTION_CONFIRMATION_REQUIRED", "Production migration approval is required.")
    }
  }
  if (direction === "down") {
    validateDownCount(options.count)
    if (targetEnv === "production") throw migrationError("MIGRATIONS_DOWN_DISABLED", "Production down migrations are disabled.")
    if (!allowDown) throw migrationError("MIGRATIONS_DOWN_DISABLED", "Down migrations are disabled.")
  } else if (direction !== "none" && direction !== "up") {
    throw migrationError("MIGRATIONS_COMMAND_INVALID", "Invalid migration direction.")
  }

  return Object.freeze({
    enabled,
    connectionString,
    targetEnv,
    productionApproved,
    allowDown,
    settings: SETTINGS,
  })
}

function migrationConfigSummary(config, env = process.env) {
  return Object.freeze({
    enabled: config.enabled,
    targetEnvironment: config.targetEnv,
    productionApproved: config.productionApproved,
    downEnabled: config.allowDown,
    urlPresent: typeof env.MIGRATIONS_DATABASE_URL === "string" && env.MIGRATIONS_DATABASE_URL.trim() !== "",
    migrationSchema: config.settings.schema,
    migrationTable: config.settings.table,
    lockMode: config.settings.lockMode,
    transactionMode: config.settings.singleTransaction ? "single" : "none",
  })
}

module.exports = {
  PRODUCTION_CONFIRMATION,
  SETTINGS,
  TARGET_ENVIRONMENTS,
  migrationConfigSummary,
  readMigrationConfig,
  validateDownCount,
}
