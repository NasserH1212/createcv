"use strict"

const { AppError } = require("./errors.js")
const { databaseConfigDiagnostics, readDatabaseConfig } = require("./database-config.js")
const { resolveProviderPresence, resolveSaasConfig } = require("./saas-config.js")
const { readSessionPolicy } = require("./session-policy.js")

function parseInteger(env, name, fallback, { min, max }) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  if (!/^\d+$/u.test(String(raw))) {
    throw new AppError(500, "INVALID_CONFIGURATION", `Invalid ${name}.`, { expose: false })
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AppError(500, "INVALID_CONFIGURATION", `Invalid ${name}.`, { expose: false })
  }
  return value
}

function parseEnum(env, name, fallback, allowed) {
  const value = String(env[name] || fallback).trim().toLowerCase()
  if (!allowed.includes(value)) {
    throw new AppError(500, "INVALID_CONFIGURATION", `Invalid ${name}.`, { expose: false })
  }
  return value
}

function parseBoolean(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === "") return fallback
  const value = String(raw).trim().toLowerCase()
  if (value === "true") return true
  if (value === "false") return false
  throw new AppError(500, "INVALID_CONFIGURATION", `Invalid ${name}.`, { expose: false })
}

function normalizeOrigin(value) {
  const url = new URL(value)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new TypeError("Origin must contain only scheme and host")
  }
  return url.origin
}

function parseOrigins(env, isDev) {
  const defaults = isDev
    ? ["http://localhost:3001", "http://127.0.0.1:3001"]
    : ["https://createcvpro.com", "https://www.createcvpro.com"]
  const raw = env.ALLOWED_ORIGINS
  const candidates = raw === undefined || raw.trim() === ""
    ? defaults
    : raw.split(",").map(value => value.trim()).filter(Boolean)

  if (env.RAILWAY_PUBLIC_DOMAIN) candidates.push(`https://${env.RAILWAY_PUBLIC_DOMAIN}`)

  try {
    return [...new Set(candidates.map(normalizeOrigin))]
  } catch (error) {
    throw new AppError(500, "INVALID_CONFIGURATION", "Invalid ALLOWED_ORIGINS.", { expose: false, cause: error })
  }
}

function readConfig(env = process.env) {
  const nodeEnv = parseEnum(env, "NODE_ENV", "development", ["development", "test", "production"])
  const isDev = nodeEnv !== "production"
  const isRailway = Boolean(env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PUBLIC_DOMAIN)
  const inferredProxy = isRailway ? "railway" : "direct"
  const proxyMode = parseEnum(env, "PROXY_MODE", inferredProxy, ["direct", "railway"])
  const quotaMode = parseEnum(env, "AI_QUOTA_STORE", env.REDIS_URL ? "redis" : "memory", ["memory", "redis"])

  if (quotaMode === "redis" && !env.REDIS_URL) {
    throw new AppError(500, "INVALID_CONFIGURATION", "REDIS_URL is required for the Redis quota store.", { expose: false })
  }

  const providerTimeoutMs = parseInteger(env, "AI_TIMEOUT_MS", 30000, { min: 5000, max: 120000 })
  const requestTimeoutMs = parseInteger(env, "AI_REQUEST_TIMEOUT_MS", Math.min(125000, providerTimeoutMs + 5000), { min: 5000, max: 125000 })
  if (requestTimeoutMs < providerTimeoutMs) {
    throw new AppError(500, "INVALID_CONFIGURATION", "AI_REQUEST_TIMEOUT_MS must be at least AI_TIMEOUT_MS.", { expose: false })
  }

  const aiMinuteLimit = parseInteger(env, "AI_RATE_LIMIT_PER_MINUTE", 5, { min: 1, max: 1000 })
  const aiHourLimit = parseInteger(env, "AI_RATE_LIMIT_PER_HOUR", 25, { min: 1, max: 10000 })
  const aiDayLimit = parseInteger(env, "AI_RATE_LIMIT_PER_DAY", 75, { min: 1, max: 100000 })
  const aiClientConcurrency = parseInteger(env, "AI_MAX_CONCURRENT_PER_CLIENT", 1, { min: 1, max: 20 })
  const aiGlobalConcurrency = parseInteger(env, "AI_MAX_CONCURRENT_GLOBAL", 8, { min: 1, max: 1000 })
  if (aiMinuteLimit > aiHourLimit || aiHourLimit > aiDayLimit || aiClientConcurrency > aiGlobalConcurrency) {
    throw new AppError(500, "INVALID_CONFIGURATION", "AI quota limits are inconsistent.", { expose: false })
  }
  if (quotaMode === "memory" && nodeEnv === "production" && (env.NODE_APP_INSTANCE !== undefined || Number(env.WEB_CONCURRENCY || 1) > 1)) {
    throw new AppError(500, "INVALID_CONFIGURATION", "A shared quota store is required for multi-process production.", { expose: false })
  }

  // Railway health checks reach the container through its public interface.
  // Always bind all interfaces there, even if NODE_ENV is unset or a local
  // HOST value was carried into the service configuration.
  const host = String(isRailway ? "0.0.0.0" : env.HOST || (nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1")).trim()
  if (!host || /[\r\n]/u.test(host)) {
    throw new AppError(500, "INVALID_CONFIGURATION", "Invalid HOST.", { expose: false })
  }
  const anthropicModel = String(env.ANTHROPIC_MODEL || "claude-sonnet-5").trim()
  if (!/^[A-Za-z0-9._:-]{1,120}$/u.test(anthropicModel)) {
    throw new AppError(500, "INVALID_CONFIGURATION", "Invalid ANTHROPIC_MODEL.", { expose: false })
  }
  const saas = resolveSaasConfig(env)
  const database = readDatabaseConfig(env, { enabled: saas.databaseEnabled, nodeEnv })
  const sessionPolicy = readSessionPolicy(env, nodeEnv)

  return Object.freeze({
    nodeEnv,
    isDev,
    isProduction: nodeEnv === "production",
    port: parseInteger(env, "PORT", 3001, { min: 1, max: 65535 }),
    host,
    proxyMode,
    allowedOrigins: parseOrigins(env, isDev),
    bodyLimitBytes: parseInteger(env, "API_BODY_LIMIT_BYTES", 256 * 1024, { min: 64 * 1024, max: 1024 * 1024 }),
    apiRatePerMinute: parseInteger(env, "API_RATE_LIMIT_PER_MINUTE", 120, { min: 10, max: 10000 }),
    aiMinuteLimit,
    aiHourLimit,
    aiDayLimit,
    aiClientConcurrency,
    aiGlobalConcurrency,
    aiRequestTimeoutMs: requestTimeoutMs,
    aiProviderTimeoutMs: providerTimeoutMs,
    shutdownGraceMs: parseInteger(env, "SHUTDOWN_GRACE_MS", 10000, { min: 1000, max: 60000 }),
    quotaMode,
    quotaMaxEntries: parseInteger(env, "AI_QUOTA_MAX_ENTRIES", 50000, { min: 1000, max: 1000000 }),
    redisUrl: env.REDIS_URL || "",
    quotaNamespace: String(env.AI_QUOTA_NAMESPACE || "createcv:quota").replace(/[^a-zA-Z0-9:_-]/gu, "").slice(0, 64) || "createcv:quota",
    anthropicApiKey: env.ANTHROPIC_API_KEY || "",
    anthropicModel,
    cspUnsafeInline: parseBoolean(env, "CSP_ALLOW_UNSAFE_INLINE", false),
    saas,
    saasProviderPresence: resolveProviderPresence(env),
    database,
    databaseDiagnostics: databaseConfigDiagnostics(database),
    sessionPolicy,
  })
}

module.exports = { readConfig }
