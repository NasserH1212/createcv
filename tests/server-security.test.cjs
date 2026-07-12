"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")

process.env.NODE_ENV = "test"

const { createApp } = require("../server/server.js")
const { AiProvider } = require("../server/lib/ai-provider.js")
const { readConfig } = require("../server/lib/config.js")
const { MemoryQuotaStore, RedisQuotaStore, UnavailableQuotaStore } = require("../server/lib/quota-store.js")

const BASE_ENV = Object.freeze({
  NODE_ENV: "test",
  ANTHROPIC_API_KEY: "test-only-key",
  API_RATE_LIMIT_PER_MINUTE: "1000",
  AI_RATE_LIMIT_PER_MINUTE: "100",
  AI_RATE_LIMIT_PER_HOUR: "100",
  AI_RATE_LIMIT_PER_DAY: "100",
  AI_MAX_CONCURRENT_PER_CLIENT: "2",
  AI_MAX_CONCURRENT_GLOBAL: "10",
})

const SAMPLE_RESUME = Object.freeze({
  name: "Private Person",
  role: "Product Designer",
  email: "private@example.com",
  phone: "+966500000000",
  location: "Riyadh",
  linkedin: "https://linkedin.com/in/private-person",
  github: "https://github.com/private-person",
  summary: "Product designer with verified research experience.",
  skills: "Research, Prototyping",
  profileType: "experienced",
  lang: "en",
  template: "classic",
  education: [{ degree: "BSc", university: "University", start: "2018", end: "2022", gpa: "4.5", current: false }],
  experience: [{ title: "Designer", company: "Company", start: "2022", end: "", desc: "Led verified research.", current: true }],
  projects: [{ name: "Portfolio", url: "https://secret.example/private", desc: "Built a research repository." }],
  certifications: [{ name: "Research", issuer: "Institute", date: "2024" }],
  languages: [{ language: "Arabic", level: "Native" }],
})

function providerResponse(modelJson, status = 200) {
  const payload = status === 200
    ? { content: [{ type: "text", text: typeof modelJson === "string" ? modelJson : JSON.stringify(modelJson) }] }
    : modelJson
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

async function startIsolated({ env = {}, fetchImpl, quotaStore, logger } = {}) {
  const store = quotaStore || new MemoryQuotaStore({ maxEntries: 5000 })
  const app = createApp({
    env: { ...BASE_ENV, ...env },
    fetchImpl,
    quotaStore: store,
    logger: logger || { info() {}, warn() {}, error() {} },
  })
  const server = await new Promise((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate))
    candidate.once("error", reject)
  })
  return {
    app,
    server,
    store,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise(resolve => server.close(resolve))
      await store.close()
    },
  }
}

function postJson(baseUrl, route, body, headers = {}) {
  return fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

test("live analysis uses a system prompt and excludes direct identifiers", async () => {
  let providerRequest
  const logs = []
  const fixture = await startIsolated({
    logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
    fetchImpl: async (_url, options) => {
      providerRequest = JSON.parse(options.body)
      return providerResponse({
        overallScore: 80,
        scoreComment: "Strong factual resume.",
        strengths: ["Research"],
        improvements: ["Add verified metrics"],
        atsIssues: [],
        suggestions: [],
        rewrites: [],
      })
    },
  })

  try {
    const response = await postJson(fixture.baseUrl, "/api/analyze-resume", { lang: "en", resumeData: SAMPLE_RESUME })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).mode, "live")
    assert.match(providerRequest.system, /untrusted user data/i)
    assert.equal(providerRequest.messages[0].role, "user")

    const sent = providerRequest.messages[0].content
    assert.doesNotMatch(sent, /Private Person|private@example\.com|966500000000|linkedin\.com|github\.com|secret\.example/u)
    assert.match(sent, /"current": true/u)
    assert.match(sent, /"certifications"/u)
    assert.equal(logs.length, 0)
  } finally {
    await fixture.close()
  }
})

test("provider bodies and malformed model output never enter logs", async () => {
  const logs = []
  const privateProviderText = "Private Person private@example.com raw provider failure"
  let mode = "provider-error"
  const fixture = await startIsolated({
    logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
    fetchImpl: async () => mode === "provider-error"
      ? providerResponse(privateProviderText, 500)
      : providerResponse("not-json"),
  })

  try {
    let response = await postJson(fixture.baseUrl, "/api/analyze-resume", { lang: "en", resumeData: SAMPLE_RESUME })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).code, "AI_PROVIDER_ERROR")

    mode = "bad-json"
    response = await postJson(fixture.baseUrl, "/api/analyze-resume", {
      lang: "en",
      resumeData: { ...SAMPLE_RESUME, summary: `${SAMPLE_RESUME.summary} second request` },
    })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).code, "AI_PROVIDER_INVALID_RESPONSE")

    const serializedLogs = JSON.stringify(logs)
    assert.doesNotMatch(serializedLogs, /Private Person|private@example\.com|raw provider failure|not-json/u)
    assert.match(serializedLogs, /AI_PROVIDER_ERROR/u)
  } finally {
    await fixture.close()
  }
})

test("onboarding, optimization, and tailoring validate live provider output", async () => {
  const providerUsers = []
  const fixture = await startIsolated({
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body)
      providerUsers.push(request.messages[0].content)
      if (/neutral resume starter/u.test(request.system)) {
        return providerResponse({ summary: "Verified starter summary.", skills: "Research, Prototyping" })
      }
      if (/optimization for a job/u.test(request.system)) {
        return providerResponse({
          keywords: ["research"], rewrites: [], missingSkills: ["testing"], summary: "Tailored factual summary.",
        })
      }
      return providerResponse({
        matchScore: 75,
        missingKeywords: ["testing"],
        presentKeywords: ["research"],
        suggestedSummary: "Suggested factual summary.",
        suggestedSkills: "Research, Prototyping",
        suggestedExperience: "Led verified research.",
      })
    },
  })

  try {
    let response = await postJson(fixture.baseUrl, "/api/generate-onboarding", {
      lang: "en", onboardingData: { name: "Private Person", role: "Designer", profileType: "experienced" },
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).mode, "live")

    response = await postJson(fixture.baseUrl, "/api/optimize-resume", {
      lang: "en", resumeData: SAMPLE_RESUME, jobDescription: "Seeking a designer with research and testing experience.",
    })
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).keywords, ["research"])

    response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
      lang: "en", resumeData: SAMPLE_RESUME, jobTitle: "Designer", jobDescription: "Seeking a designer with research and testing experience.",
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).matchScore, 75)

    assert.equal(providerUsers.length, 3)
    assert.doesNotMatch(providerUsers.join("\n"), /Private Person|private@example\.com|secret\.example/u)
  } finally {
    await fixture.close()
  }
})

test("configured provider failures return structured 502 responses on every AI route", async () => {
  const fixture = await startIsolated({ fetchImpl: async () => providerResponse("private provider body", 500) })
  const requests = [
    ["/api/analyze-resume", { lang: "en", resumeData: SAMPLE_RESUME }],
    ["/api/generate-description", { lang: "en", descInput: { jobTitle: "Engineer" } }],
    ["/api/generate-onboarding", { lang: "en", onboardingData: { role: "Engineer", profileType: "experienced" } }],
    ["/api/optimize-resume", { lang: "en", resumeData: SAMPLE_RESUME, jobDescription: "Seeking a designer with research experience." }],
    ["/api/tailor-resume", { lang: "en", resumeData: SAMPLE_RESUME, jobDescription: "Seeking a designer with research experience." }],
  ]
  try {
    for (const [route, body] of requests) {
      const response = await postJson(fixture.baseUrl, route, body)
      assert.equal(response.status, 502, route)
      const error = await response.json()
      assert.equal(error.code, "AI_PROVIDER_ERROR", route)
      assert.ok(error.requestId)
    }
  } finally {
    await fixture.close()
  }
})

test("Railway mode trusts validated X-Real-IP and ignores rotating X-Forwarded-For", async () => {
  const fixture = await startIsolated({
    env: {
      ...BASE_ENV,
      ANTHROPIC_API_KEY: "",
      PROXY_MODE: "railway",
      RAILWAY_ENVIRONMENT_ID: "test-environment",
      AI_RATE_LIMIT_PER_MINUTE: "2",
    },
  })
  const body = { lang: "en", descInput: { jobTitle: "Engineer" } }

  try {
    const missing = await postJson(fixture.baseUrl, "/api/generate-description", body)
    assert.equal(missing.status, 503)
    assert.equal((await missing.json()).code, "CLIENT_IDENTITY_UNAVAILABLE")

    for (let i = 0; i < 2; i += 1) {
      const response = await postJson(fixture.baseUrl, "/api/generate-description", body, {
        "X-Real-IP": "203.0.113.10",
        "X-Forwarded-For": `198.51.100.${i + 1}`,
      })
      assert.equal(response.status, 200)
    }
    const limited = await postJson(fixture.baseUrl, "/api/generate-description", body, {
      "X-Real-IP": "203.0.113.10",
      "X-Forwarded-For": "198.51.100.99",
    })
    assert.equal(limited.status, 429)
    assert.equal((await limited.json()).code, "AI_QUOTA_EXCEEDED")

    const otherClient = await postJson(fixture.baseUrl, "/api/generate-description", body, {
      "X-Real-IP": "203.0.113.11",
      "X-Forwarded-For": "198.51.100.99",
    })
    assert.equal(otherClient.status, 200)
  } finally {
    await fixture.close()
  }
})

test("identical concurrent AI submissions are rejected without a second provider call", async () => {
  let releaseProvider
  let providerCalls = 0
  const providerResult = new Promise(resolve => { releaseProvider = resolve })
  const fixture = await startIsolated({
    fetchImpl: async () => {
      providerCalls += 1
      await providerResult
      return providerResponse({ bullets: ["Delivered a verified result"] })
    },
  })
  const body = { lang: "en", descInput: { jobTitle: "Engineer" } }
  const headers = { Cookie: "createcv_anon=abcdefghijklmnop1234567890" }

  try {
    const firstPromise = postJson(fixture.baseUrl, "/api/generate-description", body, headers)
    while (providerCalls === 0) await new Promise(resolve => setImmediate(resolve))

    const duplicate = await postJson(fixture.baseUrl, "/api/generate-description", body, headers)
    assert.equal(duplicate.status, 409)
    assert.equal((await duplicate.json()).code, "DUPLICATE_AI_REQUEST")
    assert.equal(providerCalls, 1)

    releaseProvider()
    assert.equal((await firstPromise).status, 200)
  } finally {
    releaseProvider?.()
    await fixture.close()
  }
})

test("disconnecting the HTTP client aborts the upstream provider signal", async () => {
  let observedSignal
  let providerStarted
  const started = new Promise(resolve => { providerStarted = resolve })
  const fixture = await startIsolated({
    fetchImpl: async (_url, options) => {
      observedSignal = options.signal
      providerStarted()
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })
      })
    },
  })

  try {
    const payload = JSON.stringify({ lang: "en", descInput: { jobTitle: "Engineer" } })
    const request = http.request(`${fixture.baseUrl}/api/generate-description`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
    })
    request.on("error", () => {})
    request.end(payload)
    await started
    request.destroy()

    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(observedSignal.aborted, true)
  } finally {
    await fixture.close()
  }
})

test("AI provider timeout is classified without leaking the underlying error", async () => {
  const provider = new AiProvider({
    apiKey: "test",
    model: "test-model",
    timeoutMs: 20,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("private transport detail")), { once: true })
    }),
  })

  await assert.rejects(
    provider.request({ system: "system", user: "user", maxTokens: 10, signal: new AbortController().signal }),
    error => error?.status === 504 && error?.code === "AI_PROVIDER_TIMEOUT"
  )
})

test("quota-store failure blocks AI safely while liveness remains available", async () => {
  const fixture = await startIsolated({
    env: { ...BASE_ENV, ANTHROPIC_API_KEY: "" },
    quotaStore: new UnavailableQuotaStore(),
  })

  try {
    const live = await fetch(`${fixture.baseUrl}/api/health/live`)
    assert.equal(live.status, 200)

    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Engineer" },
    })
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, "QUOTA_STORE_UNAVAILABLE")
  } finally {
    await fixture.close()
  }
})

test("memory quota store enforces minute/hour/day windows atomically", async () => {
  let now = 1000
  const store = new MemoryQuotaStore({ maxEntries: 100, now: () => now })
  const entries = [
    { key: "client:minute", windowMs: 60_000, limit: 2 },
    { key: "client:hour", windowMs: 3_600_000, limit: 3 },
    { key: "client:day", windowMs: 86_400_000, limit: 4 },
  ]
  try {
    assert.equal((await store.consume(entries)).allowed, true)
    assert.equal((await store.consume(entries)).allowed, true)
    assert.equal((await store.consume(entries)).allowed, false)
    now += 60_001
    assert.equal((await store.consume(entries)).allowed, true)
    assert.equal((await store.consume(entries)).allowed, false, "hour quota remains in force after minute reset")
  } finally {
    await store.close()
  }
})

test("stale concurrency cleanup cannot release a newer holder", async () => {
  let now = 1000
  const store = new MemoryQuotaStore({ maxEntries: 100, now: () => now })
  try {
    const oldHandle = await store.acquire([{ key: "global", limit: 1 }], 10)
    assert.ok(oldHandle)
    now += 11
    const newHandle = await store.acquire([{ key: "global", limit: 1 }], 100)
    assert.ok(newHandle)
    await store.release(oldHandle)
    assert.equal(await store.acquire([{ key: "global", limit: 1 }], 100), null)
    await store.release(newHandle)
    assert.ok(await store.acquire([{ key: "global", limit: 1 }], 100))
  } finally {
    await store.close()
  }
})

test("configuration rejects inconsistent quotas and multi-process memory limits", () => {
  assert.throws(
    () => readConfig({ NODE_ENV: "test", AI_RATE_LIMIT_PER_MINUTE: "10", AI_RATE_LIMIT_PER_HOUR: "5" }),
    error => error?.code === "INVALID_CONFIGURATION"
  )
  assert.throws(
    () => readConfig({ NODE_ENV: "production", NODE_APP_INSTANCE: "0", AI_QUOTA_STORE: "memory" }),
    error => error?.code === "INVALID_CONFIGURATION"
  )
})

test("Railway binds its injected port on all interfaces and serves readiness", async () => {
  const localConfig = readConfig({ NODE_ENV: "development" })
  assert.equal(localConfig.host, "127.0.0.1")
  assert.equal(localConfig.port, 3001)

  const store = new MemoryQuotaStore({ maxEntries: 5000 })
  const app = createApp({
    env: {
      ...BASE_ENV,
      NODE_ENV: "development",
      RAILWAY_ENVIRONMENT_ID: "test-railway-environment",
      HOST: "127.0.0.1",
      PORT: "8080",
    },
    quotaStore: store,
    logger: { info() {}, warn() {}, error() {} },
  })
  const config = app.locals.createcv.config
  assert.equal(config.host, "0.0.0.0")
  assert.equal(config.port, 8080)

  const server = await new Promise((resolve, reject) => {
    const candidate = app.listen(0, config.host, () => resolve(candidate))
    candidate.once("error", reject)
  })

  try {
    assert.equal(server.address().address, "0.0.0.0")
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health/ready`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: "ready", version: "3.0.0" })
  } finally {
    await new Promise(resolve => server.close(resolve))
    await store.close()
  }
})

test("Redis quota adapter uses atomic scripts and namespaced keys", async () => {
  const calls = []
  const client = {
    isOpen: true,
    async eval(script, options) {
      calls.push({ script, options })
      if (script.includes("PTTL")) return [1, 60000]
      return 1
    },
    async set(key, value, options) {
      calls.push({ set: { key, value, options } })
      return "OK"
    },
    async ping() { return "PONG" },
    async quit() { this.isOpen = false },
  }
  const store = new RedisQuotaStore(client, "test:quota")

  assert.deepEqual(await store.consume([{ key: "client:minute", limit: 2, windowMs: 60000 }]), {
    allowed: true,
    retryAfterMs: 60000,
  })
  const concurrency = await store.acquire([{ key: "global", limit: 3 }], 5000)
  assert.ok(concurrency)
  await store.release(concurrency)
  const duplicate = await store.claimDuplicate("same-request", 5000)
  assert.ok(duplicate)
  await store.releaseDuplicate(duplicate)
  assert.equal(await store.health(), true)
  assert.ok(calls.every(call => !JSON.stringify(call).includes("REDIS_URL")))
  assert.match(calls[0].options.keys[0], /^test:quota:/u)
  await store.close()
})
