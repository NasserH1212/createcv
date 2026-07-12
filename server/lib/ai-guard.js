"use strict"

const crypto = require("node:crypto")
const { AppError, asyncRoute } = require("./errors.js")
const { clientIp } = require("./client-identity.js")

function digest(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex")
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function quotaEntries(prefix, identities, limits) {
  const windows = [
    ["minute", 60 * 1000, limits.minute],
    ["hour", 60 * 60 * 1000, limits.hour],
    ["day", 24 * 60 * 60 * 1000, limits.day],
  ]
  return identities.flatMap(identity => windows.map(([label, windowMs, limit]) => ({
    key: `${prefix}:${identity}:${label}`,
    windowMs,
    limit,
  })))
}

function setRetryAfter(res, retryAfterMs) {
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))))
}

async function protectedStoreCall(operation) {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(503, "QUOTA_STORE_UNAVAILABLE", "AI request protection is temporarily unavailable.")
  }
}

function createEarlyApiGuard({ config, storePromise }) {
  return asyncRoute(async (req, res, next) => {
    if (req.method === "OPTIONS") return next()
    if (req.path === "/health" || req.path.startsWith("/health/") || req.path === "/ready") return next()
    const store = await storePromise
    const ip = clientIp(req, config.proxyMode, { strict: false })
    const result = await protectedStoreCall(() => store.consume([{
      key: `api:${digest(ip)}:minute`,
      windowMs: 60 * 1000,
      limit: config.apiRatePerMinute,
    }]))
    if (!result.allowed) {
      setRetryAfter(res, result.retryAfterMs)
      throw new AppError(429, "API_RATE_LIMITED", "Too many requests. Please slow down.")
    }
    next()
  })
}

function createAiGuard({ config, storePromise }) {
  return asyncRoute(async (req, res, next) => {
    const store = await storePromise
    const ip = clientIp(req, config.proxyMode)
    const clientId = req.clientId || "anonymous"
    const ipIdentity = `ip:${digest(ip)}`
    const clientIdentity = `client:${digest(clientId)}`
    const fingerprint = digest(`${req.path}\n${stableStringify(req.body)}`)
    const duplicateKey = `duplicate:${clientIdentity}:${fingerprint}`

    let duplicateHandle = null
    let concurrencyHandle = null
    let cleaned = false
    const controller = new AbortController()

    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      clearTimeout(timeout)
      req.off("aborted", abortDisconnected)
      res.off("close", abortDisconnected)
      await Promise.allSettled([
        store.release(concurrencyHandle),
        store.releaseDuplicate(duplicateHandle),
      ])
    }

    const abortDisconnected = () => {
      if (!res.writableEnded && !controller.signal.aborted) {
        controller.abort(new AppError(499, "CLIENT_DISCONNECTED", "The client disconnected."))
      }
    }

    const timeout = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new AppError(504, "AI_REQUEST_TIMEOUT", "The AI request timed out."))
      }
    }, config.aiRequestTimeoutMs)
    timeout.unref?.()

    try {
      duplicateHandle = await protectedStoreCall(() => store.claimDuplicate(duplicateKey, config.aiRequestTimeoutMs + 5000))
      if (!duplicateHandle) {
        throw new AppError(409, "DUPLICATE_AI_REQUEST", "An identical AI request is already in progress.")
      }

      const quota = await protectedStoreCall(() => store.consume(quotaEntries("ai", [ipIdentity, clientIdentity], {
        minute: config.aiMinuteLimit,
        hour: config.aiHourLimit,
        day: config.aiDayLimit,
      })))
      if (!quota.allowed) {
        setRetryAfter(res, quota.retryAfterMs)
        throw new AppError(429, "AI_QUOTA_EXCEEDED", "AI request limit reached. Please try again later.")
      }

      concurrencyHandle = await protectedStoreCall(() => store.acquire([
        { key: "concurrency:global", limit: config.aiGlobalConcurrency },
        { key: `concurrency:${ipIdentity}`, limit: config.aiClientConcurrency },
        { key: `concurrency:${clientIdentity}`, limit: config.aiClientConcurrency },
      ], config.aiRequestTimeoutMs + 5000))
      if (!concurrencyHandle) {
        throw new AppError(429, "AI_CONCURRENCY_LIMIT", "Another AI request is already in progress. Please wait for it to finish.")
      }

      req.aiContext = Object.freeze({ signal: controller.signal, ipIdentity, clientIdentity })
      req.once("aborted", abortDisconnected)
      res.once("close", abortDisconnected)
      res.once("finish", () => { void cleanup() })
      res.once("close", () => { void cleanup() })
      next()
    } catch (error) {
      await cleanup()
      throw error
    }
  })
}

module.exports = { createAiGuard, createEarlyApiGuard, digest, stableStringify }
