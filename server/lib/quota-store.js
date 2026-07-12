"use strict"

const crypto = require("node:crypto")
const { AppError } = require("./errors.js")

class QuotaStore {
  async consume(_entries) { throw new Error("Not implemented") }
  async acquire(_entries, _ttlMs) { throw new Error("Not implemented") }
  async release(_handle) {}
  async claimDuplicate(_key, _ttlMs) { throw new Error("Not implemented") }
  async releaseDuplicate(_handle) {}
  async health() { return false }
  async close() {}
}

class MemoryQuotaStore extends QuotaStore {
  constructor({ maxEntries = 50000, now = Date.now } = {}) {
    super()
    this.maxEntries = maxEntries
    this.now = now
    this.counters = new Map()
    this.concurrent = new Map()
    this.duplicates = new Map()
    this.timer = setInterval(() => this.prune(), 60000)
    this.timer.unref?.()
  }

  prune() {
    const now = this.now()
    for (const [key, entry] of this.counters) if (entry.expiresAt <= now) this.counters.delete(key)
    for (const [key, entry] of this.concurrent) {
      for (const [token, expiresAt] of entry.holders) if (expiresAt <= now) entry.holders.delete(token)
      if (entry.holders.size === 0) this.concurrent.delete(key)
    }
    for (const [key, entry] of this.duplicates) if (entry.expiresAt <= now) this.duplicates.delete(key)
  }

  ensureCapacity(extra) {
    this.prune()
    const size = this.counters.size + this.concurrent.size + this.duplicates.size
    if (size + extra > this.maxEntries) {
      throw new AppError(503, "QUOTA_STORE_UNAVAILABLE", "AI request protection is temporarily unavailable.")
    }
  }

  async consume(entries) {
    const now = this.now()
    this.prune()
    const missing = entries.reduce((count, entry) => count + (this.counters.has(entry.key) ? 0 : 1), 0)
    this.ensureCapacity(missing)

    for (const entry of entries) {
      const current = this.counters.get(entry.key)
      if (current && current.expiresAt > now && current.count >= entry.limit) {
        return { allowed: false, retryAfterMs: current.expiresAt - now }
      }
    }

    let retryAfterMs = 0
    for (const entry of entries) {
      let current = this.counters.get(entry.key)
      if (!current || current.expiresAt <= now) {
        current = { count: 0, expiresAt: now + entry.windowMs }
        this.counters.set(entry.key, current)
      }
      current.count += 1
      retryAfterMs = Math.max(retryAfterMs, current.expiresAt - now)
    }
    return { allowed: true, retryAfterMs }
  }

  async acquire(entries, ttlMs) {
    const now = this.now()
    this.prune()
    const missing = entries.reduce((count, entry) => count + (this.concurrent.has(entry.key) ? 0 : 1), 0)
    this.ensureCapacity(missing)

    for (const entry of entries) {
      const current = this.concurrent.get(entry.key)
      if (current && current.holders.size >= entry.limit) return null
    }

    const keys = []
    const token = crypto.randomUUID()
    for (const entry of entries) {
      const current = this.concurrent.get(entry.key) || { holders: new Map() }
      current.holders.set(token, now + ttlMs)
      this.concurrent.set(entry.key, current)
      keys.push(entry.key)
    }
    return { keys, token }
  }

  async release(handle) {
    for (const key of handle?.keys || []) {
      const current = this.concurrent.get(key)
      if (!current) continue
      current.holders.delete(handle.token)
      if (current.holders.size === 0) this.concurrent.delete(key)
    }
  }

  async claimDuplicate(key, ttlMs) {
    const now = this.now()
    this.prune()
    if (this.duplicates.has(key)) return null
    this.ensureCapacity(1)
    const token = crypto.randomUUID()
    this.duplicates.set(key, { token, expiresAt: now + ttlMs })
    return { key, token }
  }

  async releaseDuplicate(handle) {
    const current = handle && this.duplicates.get(handle.key)
    if (current?.token === handle.token) this.duplicates.delete(handle.key)
  }

  async health() { return true }

  async close() {
    clearInterval(this.timer)
    this.counters.clear()
    this.concurrent.clear()
    this.duplicates.clear()
  }
}

const CONSUME_SCRIPT = `
for i, key in ipairs(KEYS) do
  local count = tonumber(redis.call('GET', key) or '0')
  local limit = tonumber(ARGV[(i - 1) * 2 + 1])
  if count >= limit then
    return {0, redis.call('PTTL', key)}
  end
end
local retry = 0
for i, key in ipairs(KEYS) do
  local ttl = tonumber(ARGV[(i - 1) * 2 + 2])
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('PEXPIRE', key, ttl) end
  local remaining = redis.call('PTTL', key)
  if remaining > retry then retry = remaining end
end
return {1, retry}
`

const ACQUIRE_SCRIPT = `
local now = tonumber(ARGV[1])
local token = ARGV[2]
local ttl = tonumber(ARGV[3])
for i, key in ipairs(KEYS) do
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  local count = redis.call('ZCARD', key)
  local limit = tonumber(ARGV[i + 3])
  if count >= limit then return 0 end
end
for _, key in ipairs(KEYS) do
  redis.call('ZADD', key, now + ttl, token)
  redis.call('PEXPIRE', key, ttl)
end
return 1
`

const RELEASE_SCRIPT = `
for _, key in ipairs(KEYS) do
  redis.call('ZREM', key, ARGV[1])
  if redis.call('ZCARD', key) == 0 then redis.call('DEL', key) end
end
return 1
`

const RELEASE_DUPLICATE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`

class RedisQuotaStore extends QuotaStore {
  constructor(client, namespace) {
    super()
    this.client = client
    this.namespace = namespace
  }

  static async create({ url, namespace, logger }) {
    const redisModule = await import("@redis/client")
    const createClient = redisModule.createClient || redisModule.default?.createClient
    if (typeof createClient !== "function") throw new Error("Redis client module is incompatible")
    const client = createClient({ url })
    client.on("error", () => logger?.error?.({ event: "quota_store_error", store: "redis" }))
    await client.connect()
    return new RedisQuotaStore(client, namespace)
  }

  key(value) { return `${this.namespace}:${value}` }

  async consume(entries) {
    const keys = entries.map(entry => this.key(entry.key))
    const args = entries.flatMap(entry => [String(entry.limit), String(entry.windowMs)])
    const result = await this.client.eval(CONSUME_SCRIPT, { keys, arguments: args })
    return { allowed: Number(result?.[0]) === 1, retryAfterMs: Math.max(0, Number(result?.[1]) || 0) }
  }

  async acquire(entries, ttlMs) {
    const keys = entries.map(entry => this.key(entry.key))
    const token = crypto.randomUUID()
    const result = await this.client.eval(ACQUIRE_SCRIPT, {
      keys,
      arguments: [String(Date.now()), token, String(ttlMs), ...entries.map(entry => String(entry.limit))],
    })
    return Number(result) === 1 ? { keys, token } : null
  }

  async release(handle) {
    if (handle?.keys?.length && handle.token) {
      await this.client.eval(RELEASE_SCRIPT, { keys: handle.keys, arguments: [handle.token] })
    }
  }

  async claimDuplicate(key, ttlMs) {
    const redisKey = this.key(key)
    const token = crypto.randomUUID()
    const result = await this.client.set(redisKey, token, { NX: true, PX: ttlMs })
    return result === "OK" ? { key: redisKey, token } : null
  }

  async releaseDuplicate(handle) {
    if (handle) {
      await this.client.eval(RELEASE_DUPLICATE_SCRIPT, { keys: [handle.key], arguments: [handle.token] })
    }
  }

  async health() {
    try { return await this.client.ping() === "PONG" } catch { return false }
  }

  async close() {
    if (this.client.isOpen) await this.client.quit()
  }
}

class UnavailableQuotaStore extends QuotaStore {
  unavailable() {
    throw new AppError(503, "QUOTA_STORE_UNAVAILABLE", "AI request protection is temporarily unavailable.")
  }
  async consume() { this.unavailable() }
  async acquire() { this.unavailable() }
  async claimDuplicate() { this.unavailable() }
  async health() { return false }
}

async function createQuotaStore(config, logger = console) {
  if (config.quotaMode === "memory") return new MemoryQuotaStore({ maxEntries: config.quotaMaxEntries })
  try {
    return await RedisQuotaStore.create({ url: config.redisUrl, namespace: config.quotaNamespace, logger })
  } catch {
    logger.error?.({ event: "quota_store_unavailable", store: "redis" })
    return new UnavailableQuotaStore()
  }
}

module.exports = { createQuotaStore, MemoryQuotaStore, QuotaStore, RedisQuotaStore, UnavailableQuotaStore }
