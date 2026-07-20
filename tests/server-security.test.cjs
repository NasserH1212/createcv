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

function providerResponse(modelJson, status = 200, options = {}) {
  const payload = status === 200
    ? {
        type: "message",
        role: "assistant",
        content: options.content || [{ type: "text", text: typeof modelJson === "string" ? modelJson : JSON.stringify(modelJson) }],
        stop_reason: options.stopReason || "end_turn",
      }
    : options.errorPayload || { type: "error", error: { type: options.errorType || "api_error", message: "private provider failure" } }
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "request-id": options.requestId || "req_test_safe",
      ...(options.retryAfter ? { "retry-after": options.retryAfter } : {}),
    },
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
    assert.equal(providerRequest.model, "claude-sonnet-5")
    assert.deepEqual(providerRequest.thinking, { type: "disabled" })
    assert.equal(providerRequest.output_config.format.type, "json_schema")
    assert.equal(providerRequest.output_config.format.schema.additionalProperties, false)
    const allowedProviderSchemaKeywords = new Set([
      "type", "description", "properties", "required", "additionalProperties", "items",
    ])
    const assertProviderSchemaCompatible = (schema, path = "schema") => {
      assert.ok(schema && typeof schema === "object" && !Array.isArray(schema), `${path} must be a schema object`)
      for (const key of Object.keys(schema)) {
        assert.equal(allowedProviderSchemaKeywords.has(key), true, `unsupported provider schema keyword at ${path}.${key}`)
      }
      for (const [name, child] of Object.entries(schema.properties || {})) {
        assertProviderSchemaCompatible(child, `${path}.properties.${name}`)
      }
      if (schema.items) assertProviderSchemaCompatible(schema.items, `${path}.items`)
    }
    assertProviderSchemaCompatible(providerRequest.output_config.format.schema)
    assert.equal("temperature" in providerRequest, false)
    assert.equal("top_p" in providerRequest, false)
    assert.equal("top_k" in providerRequest, false)

    const sent = providerRequest.messages[0].content
    assert.doesNotMatch(sent, /Private Person|private@example\.com|966500000000|linkedin\.com|github\.com|secret\.example/u)
    assert.match(sent, /"current": true/u)
    assert.match(sent, /"certifications"/u)
    assert.equal(logs.length, 0)
  } finally {
    await fixture.close()
  }
})

test("resume review recognizes existing measurable achievements and uses multiple text blocks", async () => {
  let providerUser = ""
  const result = {
    overallScore: 92,
    scoreComment: "Strong quantified impact.",
    strengths: ["Demonstrates reach of more than 2 million users.", "Shows a verified 40% performance improvement."],
    improvements: ["Clarify the scope of one project."],
    atsIssues: [],
    suggestions: [],
    rewrites: [],
  }
  const serialized = JSON.stringify(result)
  const fixture = await startIsolated({
    fetchImpl: async (_url, options) => {
      providerUser = JSON.parse(options.body).messages[0].content
      return providerResponse(null, 200, { content: [
        { type: "text", text: serialized.slice(0, 40) },
        { type: "text", text: serialized.slice(40) },
      ] })
    },
  })
  try {
    const resumeData = {
      ...SAMPLE_RESUME,
      summary: "Built products serving more than 2 million users.",
      experience: [{ ...SAMPLE_RESUME.experience[0], desc: "Improved performance by 40%." }],
    }
    const response = await postJson(fixture.baseUrl, "/api/analyze-resume", { lang: "en", resumeData })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.mode, "live")
    assert.match(body.strengths.join(" "), /2 million users/u)
    assert.match(body.strengths.join(" "), /40%/u)
    assert.doesNotMatch(body.improvements.join(" "), /add measurable|quantif(?:y|ied) achievements/iu)
    assert.match(providerUser, /already contains measurable achievements/iu)
  } finally {
    await fixture.close()
  }
})

test("resume review classifies malformed, empty, stopped, and schema-invalid responses", async () => {
  const valid = {
    overallScore: 80, scoreComment: "Grounded.", strengths: [], improvements: [], atsIssues: [], suggestions: [], rewrites: [],
  }
  const cases = [
    {
      name: "malformed provider JSON",
      response: () => new Response("not-json", { status: 200, headers: { "request-id": "req_bad_json" } }),
      code: "AI_PROVIDER_INVALID_RESPONSE",
      stage: "provider_json",
    },
    {
      name: "malformed envelope",
      response: () => new Response(JSON.stringify({ content: [] }), { status: 200, headers: { "request-id": "req_bad_envelope" } }),
      code: "AI_PROVIDER_INVALID_RESPONSE",
      stage: "response_envelope",
    },
    { name: "empty content", response: () => providerResponse(null, 200, { content: [] }), code: "AI_PROVIDER_EMPTY_RESPONSE", stage: "content_blocks" },
    { name: "max tokens", response: () => providerResponse(valid, 200, { stopReason: "max_tokens" }), code: "AI_PROVIDER_TRUNCATED", stage: "stop_reason" },
    { name: "refusal", response: () => providerResponse(valid, 200, { stopReason: "refusal" }), code: "AI_PROVIDER_REFUSED", stage: "stop_reason" },
    { name: "context exceeded", response: () => providerResponse(valid, 200, { stopReason: "model_context_window_exceeded" }), code: "AI_PROVIDER_CONTEXT_EXCEEDED", stage: "stop_reason" },
    {
      name: "unexpected content block",
      response: () => providerResponse(null, 200, { content: [{ type: "tool_use", id: "tool_safe", name: "none", input: {} }] }),
      code: "AI_PROVIDER_UNEXPECTED_CONTENT",
      stage: "content_blocks",
    },
    {
      name: "schema invalid",
      response: () => providerResponse({ ...valid, overallScore: 101 }),
      code: "AI_PROVIDER_INVALID_RESPONSE",
      stage: "structured_output_validation",
    },
  ]

  for (const [index, item] of cases.entries()) {
    const logs = []
    const fixture = await startIsolated({
      logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
      fetchImpl: async () => item.response(),
    })
    try {
      const response = await postJson(fixture.baseUrl, "/api/analyze-resume", {
        lang: "en",
        resumeData: { ...SAMPLE_RESUME, summary: `${SAMPLE_RESUME.summary} case ${index}` },
      })
      assert.equal(response.status, 502, item.name)
      assert.equal((await response.json()).code, item.code, item.name)
      assert.equal(logs.at(-1)?.stage, item.stage, item.name)
      assert.ok(Object.hasOwn(logs.at(-1) || {}, "stopReason"), item.name)
      assert.ok(Object.hasOwn(logs.at(-1) || {}, "providerHttpCategory"), item.name)
      assert.ok(Object.hasOwn(logs.at(-1) || {}, "anthropicRequestId"), item.name)
    } finally {
      await fixture.close()
    }
  }
})

test("resume review maps Anthropic HTTP failures and preserves Retry-After safely", async () => {
  const cases = [
    [401, "authentication_error", "AI_PROVIDER_AUTHENTICATION_FAILED", 502],
    [400, "invalid_request_error", "AI_PROVIDER_INVALID_REQUEST", 502],
    [404, "not_found_error", "AI_PROVIDER_MODEL_UNAVAILABLE", 502],
    [402, "billing_error", "AI_PROVIDER_QUOTA_EXCEEDED", 503],
    [429, "rate_limit_error", "AI_PROVIDER_RATE_LIMITED", 429],
    [529, "overloaded_error", "AI_PROVIDER_OVERLOADED", 503],
  ]
  for (const [index, [providerStatus, errorType, code, expectedStatus]] of cases.entries()) {
    const fixture = await startIsolated({
      fetchImpl: async () => providerResponse(null, providerStatus, {
        errorType,
        retryAfter: providerStatus === 429 ? "17" : "",
        requestId: `req_http_${index}`,
      }),
    })
    try {
      const response = await postJson(fixture.baseUrl, "/api/analyze-resume", {
        lang: "en", resumeData: { ...SAMPLE_RESUME, summary: `${SAMPLE_RESUME.summary} http ${index}` },
      })
      assert.equal(response.status, expectedStatus, errorType)
      assert.equal((await response.json()).code, code, errorType)
      if (providerStatus === 429) assert.equal(response.headers.get("retry-after"), "17")
    } finally {
      await fixture.close()
    }
  }
})

test("AI diagnostics never log credentials, prompts, resume data, or generated content", async () => {
  const logs = []
  const secret = "test-only-key"
  const generated = "private generated content"
  const fixture = await startIsolated({
    logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
    fetchImpl: async () => providerResponse(generated),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/analyze-resume", { lang: "en", resumeData: SAMPLE_RESUME })
    assert.equal(response.status, 502)
    const serialized = JSON.stringify(logs)
    assert.doesNotMatch(serialized, new RegExp(secret, "u"))
    assert.doesNotMatch(serialized, /Private Person|private@example\.com|Product Designer|untrusted user data|private generated content/u)
    assert.match(serialized, /structured_output_validation/u)
    assert.match(serialized, /req_test_safe/u)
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

test("Job Match rejects unsupported claims while preserving grounded copy and recommendations", async () => {
  const baseTailor = {
    matchScore: 75,
    missingKeywords: [],
    presentKeywords: ["research"],
    suggestedSummary: "Product designer focused on clear research outcomes.",
    suggestedSkills: "Research, Prototyping",
    suggestedExperience: "Led verified research.",
  }
  const cases = [
    {
      name: "English tool claim",
      output: { ...baseTailor, missingKeywords: ["REST APIs"], suggestedExperience: "Built REST APIs for customers." },
      jobDescription: "Seeking a designer who has built REST APIs for customers.",
      status: 502,
    },
    {
      name: "English numeric claim",
      output: { ...baseTailor, suggestedExperience: "Improved research delivery by 37%." },
      jobDescription: "Seeking a designer who can improve research delivery outcomes.",
      status: 502,
    },
    {
      name: "Arabic unsupported tool claim",
      output: { ...baseTailor, suggestedSummary: "مصمم منتجات استخدم دوكر لتسليم الحلول." },
      jobDescription: "نبحث عن مصمم منتجات لديه خبرة عملية باستخدام دوكر ضمن فرق المنتجات.",
      status: 502,
      lang: "ar",
    },
    {
      name: "grounded technology",
      resume: { ...SAMPLE_RESUME, skills: "Research, Prototyping, Git" },
      output: { ...baseTailor, presentKeywords: ["Git"], suggestedSkills: "Research, Git" },
      jobDescription: "Seeking a designer with research and Git experience.",
      status: 200,
    },
    {
      name: "requirement as recommendation",
      output: { ...baseTailor, missingKeywords: ["SQL"] },
      jobDescription: "Seeking a designer with research and SQL experience.",
      status: 200,
    },
    {
      name: "requirement asserted as experience",
      output: { ...baseTailor, missingKeywords: ["SQL"], suggestedExperience: "Built SQL services for research teams." },
      jobDescription: "Seeking a designer with research and SQL experience.",
      status: 502,
    },
    {
      name: "generic language improvement",
      output: baseTailor,
      jobDescription: "Seeking a product designer with strong research communication.",
      status: 200,
    },
  ]

  for (const item of cases) {
    const fixture = await startIsolated({ fetchImpl: async () => providerResponse(item.output) })
    try {
      const response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
        lang: item.lang || "en",
        resumeData: item.resume || SAMPLE_RESUME,
        jobDescription: item.jobDescription,
      })
      assert.equal(response.status, item.status, item.name)
      const body = await response.json()
      if (item.status === 502) assert.equal(body.code, "AI_PROVIDER_UNGROUNDED_RESPONSE", item.name)
      else assert.equal(body.matchScore, 75, item.name)
    } finally {
      await fixture.close()
    }
  }
})

test("grounding failures expose no resume, job, provider output, or sensitive logs", async () => {
  const logs = []
  const privateOutput = "Built Snowflake pipelines for Private Falcon with 93% accuracy."
  const fixture = await startIsolated({
    logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
    fetchImpl: async () => providerResponse({
      matchScore: 90,
      missingKeywords: ["Snowflake"],
      presentKeywords: [],
      suggestedSummary: privateOutput,
      suggestedSkills: "Snowflake",
      suggestedExperience: privateOutput,
    }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
      lang: "en",
      resumeData: SAMPLE_RESUME,
      jobDescription: "Private Falcon requires Snowflake pipeline delivery experience.",
    })
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.equal(body.code, "AI_PROVIDER_UNGROUNDED_RESPONSE")
    assert.doesNotMatch(JSON.stringify(body), /Private Falcon|Snowflake|93%|Private Person|private@example/u)
    const serializedLogs = JSON.stringify(logs)
    assert.match(serializedLogs, /tailor_output_validation/u)
    assert.doesNotMatch(serializedLogs, /Private Falcon|Snowflake|93%|Private Person|private@example/u)
  } finally {
    await fixture.close()
  }
})

test("resume optimization rejects unsupported numeric claims", async () => {
  const fixture = await startIsolated({
    fetchImpl: async () => providerResponse({
      keywords: ["research"],
      rewrites: [{ original: "Led verified research.", improved: "Improved research outcomes by 61%." }],
      missingSkills: [],
      summary: "Product designer with verified research experience.",
    }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/optimize-resume", {
      lang: "en",
      resumeData: SAMPLE_RESUME,
      jobDescription: "Seeking a designer with strong research experience and communication.",
    })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).code, "AI_PROVIDER_UNGROUNDED_RESPONSE")
  } finally {
    await fixture.close()
  }
})

test("Job Match normalizes supported skill suggestions without promoting missing skills", async () => {
  const outputs = [
    {
      resume: SAMPLE_RESUME,
      suggested: " Research ، research;  Prototyping \n PROTOTYPING ",
      expected: "Research, Prototyping",
      lang: "en",
    },
    {
      resume: { ...SAMPLE_RESUME, lang: "ar", skills: "البحث، النماذج الأولية" },
      suggested: " البحث؛ البحث ،  النماذج الأولية ",
      expected: "البحث، النماذج الأولية",
      lang: "ar",
    },
  ]
  for (const item of outputs) {
    const fixture = await startIsolated({
      fetchImpl: async () => providerResponse({
        matchScore: 75,
        missingKeywords: [],
        presentKeywords: [],
        suggestedSummary: "",
        suggestedSkills: item.suggested,
        suggestedExperience: "",
      }),
    })
    try {
      const response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
        lang: item.lang,
        resumeData: item.resume,
        jobDescription: item.lang === "ar"
          ? "نبحث عن مصمم لديه خبرة في البحث وصناعة النماذج الأولية للمنتجات."
          : "Seeking a designer with research and prototyping experience.",
      })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).suggestedSkills, item.expected)
    } finally {
      await fixture.close()
    }
  }

  const fixture = await startIsolated({
    fetchImpl: async () => providerResponse({
      matchScore: 60,
      missingKeywords: ["Leadership"],
      presentKeywords: ["Research"],
      suggestedSummary: "",
      suggestedSkills: "Research, Leadership",
      suggestedExperience: "",
    }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
      lang: "en",
      resumeData: SAMPLE_RESUME,
      jobDescription: "Seeking a designer with research and leadership experience.",
    })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).code, "AI_PROVIDER_UNGROUNDED_RESPONSE")
  } finally {
    await fixture.close()
  }
})

test("Writer uses provider-compatible structured output and verified source facts", async () => {
  let providerRequest
  const fixture = await startIsolated({
    fetchImpl: async (_url, options) => {
      providerRequest = JSON.parse(options.body)
      return providerResponse({
        state: "ready",
        bullets: ["Built a customer portal serving two million users.", "Improved portal performance by 40 percent."],
        message: "",
      })
    },
  })
  try {
    const existingDescription = "Built a customer portal for two million users."
    const achievement = "Improved portal performance by 40 percent."
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Engineer", existingDescription, achievement, years: "3" },
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.state, "ready")
    assert.equal(body.bullets.length, 2)
    assert.deepEqual(providerRequest.thinking, { type: "disabled" })
    assert.equal(providerRequest.output_config.format.type, "json_schema")
    assert.equal("temperature" in providerRequest, false)
    assert.equal("top_p" in providerRequest, false)
    assert.equal("top_k" in providerRequest, false)
    const user = providerRequest.messages[0].content
    assert.match(user, /Built a customer portal for two million users/u)
    assert.match(user, /Improved portal performance by 40 percent/u)
    assert.match(user, /"contextOnly"/u)

    const allowed = new Set(["type", "description", "properties", "required", "additionalProperties", "items"])
    const validateSchema = (schema, path = "schema") => {
      for (const key of Object.keys(schema)) assert.equal(allowed.has(key), true, `${path}.${key}`)
      for (const [name, child] of Object.entries(schema.properties || {})) validateSchema(child, `${path}.properties.${name}`)
      if (schema.items) validateSchema(schema.items, `${path}.items`)
    }
    validateSchema(providerRequest.output_config.format.schema)
  } finally {
    await fixture.close()
  }
})

test("Writer returns needs_input without calling Claude when verified facts are absent", async () => {
  let providerCalls = 0
  const fixture = await startIsolated({ fetchImpl: async () => { providerCalls += 1; return providerResponse({}) } })
  try {
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Engineer", years: "3" },
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.state, "needs_input")
    assert.deepEqual(body.bullets, [])
    assert.ok(body.message)
    assert.equal(providerCalls, 0)
  } finally {
    await fixture.close()
  }
})

test("Writer filters unchanged and duplicate bullets while retaining materially new grounded bullets", async () => {
  const existingDescription = "Built a customer portal.\nImproved payment reliability."
  const achievement = "Reduced checkout abandonment by 18% by simplifying the payment flow."
  const fixture = await startIsolated({
    fetchImpl: async () => providerResponse({
      state: "ready",
      bullets: [
        "Built a customer portal.",
        "Improved payment reliability.",
        "Reduced checkout abandonment by 18% by simplifying the payment flow.",
        "Reduced checkout abandonment by 18% by simplifying the payment flow.",
      ],
      message: "",
    }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Engineer", existingDescription, achievement },
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      mode: "live",
      state: "ready",
      message: "",
      bullets: ["Reduced checkout abandonment by 18% by simplifying the payment flow."],
    })
  } finally {
    await fixture.close()
  }
})

test("Writer maps unchanged, duplicate, empty, and placeholder-only output to needs_input", async () => {
  const source = "Built a customer portal.\nImproved response time."
  const outputs = [
    ["Built a customer portal.", "Improved response time."],
    ["Built a customer portal.", "Built a customer portal.", ""],
    ["Built [verified outcome] for customers."],
    [],
  ]
  for (const bullets of outputs) {
    const fixture = await startIsolated({ fetchImpl: async () => providerResponse({ state: "ready", bullets, message: "" }) })
    try {
      const response = await postJson(fixture.baseUrl, "/api/generate-description", {
        lang: "en", descInput: { jobTitle: "Engineer", existingDescription: source },
      })
      assert.equal(response.status, 200)
      const body = await response.json()
      assert.equal(body.state, "needs_input")
      assert.deepEqual(body.bullets, [])
      assert.match(body.message, /did not meaningfully improve/u)
      assert.match(body.message, /achievement.*responsibility.*tool.*scope.*measurable result/u)
    } finally {
      await fixture.close()
    }
  }
})

test("Writer unchanged-output guidance is actionable in Arabic", async () => {
  const source = "أنشأت بوابة للعملاء."
  const fixture = await startIsolated({
    fetchImpl: async () => providerResponse({ state: "ready", bullets: [source], message: "" }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "ar", descInput: { jobTitle: "مهندس", existingDescription: source },
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.state, "needs_input")
    assert.match(body.message, /لم يُحسّن الاقتراح/u)
    assert.match(body.message, /إنجازاً.*مسؤولية.*أداة.*نطاق عمل.*قابلة للقياس/u)
  } finally {
    await fixture.close()
  }
})

test("Writer rejects detectably ungrounded bullets and unsupported numeric claims", async () => {
  const cases = [
    "Managed warehouse logistics.",
    "Built a customer portal that improved response time by 75%.",
  ]
  for (const bullet of cases) {
    const fixture = await startIsolated({ fetchImpl: async () => providerResponse({ state: "ready", bullets: [bullet], message: "" }) })
    try {
      const response = await postJson(fixture.baseUrl, "/api/generate-description", {
        lang: "en",
        descInput: {
          jobTitle: "Engineer",
          existingDescription: "Built a customer portal and improved response time.",
          achievement: "Reduced checkout abandonment by 18% by simplifying the payment flow.",
        },
      })
      assert.equal(response.status, 502)
      assert.equal((await response.json()).code, "AI_PROVIDER_UNGROUNDED_RESPONSE")
    } finally {
      await fixture.close()
    }
  }
})

test("AI grounding matrix aligns Writer and Job Match across tools, Arabic numbers, and recommendations", async () => {
  const writerCases = [
    {
      name: "Writer rejects an unsupported tool mixed into grounded copy",
      source: "Built a customer portal.",
      bullet: "Built a customer portal with Docker.",
      status: 502,
    },
    {
      name: "Writer accepts a tool stated in source facts",
      source: "Built a customer portal with Docker.",
      bullet: "Built and maintained a customer portal with Docker.",
      status: 200,
    },
    {
      name: "Writer rejects an unsupported Arabic numeric claim",
      source: "حسّنت سرعة تسليم الأبحاث.",
      bullet: "حسّنت سرعة تسليم الأبحاث بنسبة ٣٠٪.",
      status: 502,
      lang: "ar",
    },
  ]
  for (const item of writerCases) {
    const fixture = await startIsolated({
      fetchImpl: async () => providerResponse({ state: "ready", bullets: [item.bullet], message: "" }),
    })
    try {
      const response = await postJson(fixture.baseUrl, "/api/generate-description", {
        lang: item.lang || "en",
        descInput: { jobTitle: item.lang === "ar" ? "مصمم" : "Designer", existingDescription: item.source },
      })
      assert.equal(response.status, item.status, item.name)
      const body = await response.json()
      if (item.status === 502) assert.equal(body.code, "AI_PROVIDER_UNGROUNDED_RESPONSE", item.name)
      else assert.equal(body.state, "ready", item.name)
    } finally {
      await fixture.close()
    }
  }

  const tailorCases = [
    {
      name: "Job Match allows an unsupported number only as a recommendation",
      output: {
        matchScore: 65,
        missingKeywords: ["خبرة ٥ سنوات"],
        presentKeywords: ["البحث"],
        suggestedSummary: "مصمم منتجات يركز على نتائج البحث الواضحة.",
        suggestedSkills: "البحث",
        suggestedExperience: "قاد أبحاثاً موثقة.",
      },
      status: 200,
    },
    {
      name: "Job Match rejects the same number as claimed experience",
      output: {
        matchScore: 65,
        missingKeywords: ["خبرة ٥ سنوات"],
        presentKeywords: ["البحث"],
        suggestedSummary: "مصمم منتجات لديه خبرة ٥ سنوات في البحث.",
        suggestedSkills: "البحث",
        suggestedExperience: "قاد أبحاثاً موثقة.",
      },
      status: 502,
    },
  ]
  const arabicResume = {
    ...SAMPLE_RESUME,
    lang: "ar",
    summary: "مصمم منتجات لديه خبرة موثقة في البحث.",
    skills: "البحث، النماذج الأولية",
    experience: [{ ...SAMPLE_RESUME.experience[0], desc: "قاد أبحاثاً موثقة." }],
  }
  for (const item of tailorCases) {
    const fixture = await startIsolated({ fetchImpl: async () => providerResponse(item.output) })
    try {
      const response = await postJson(fixture.baseUrl, "/api/tailor-resume", {
        lang: "ar",
        resumeData: arabicResume,
        jobDescription: "نبحث عن مصمم منتجات لديه خبرة ٥ سنوات ومهارات قوية في البحث.",
      })
      assert.equal(response.status, item.status, item.name)
      const body = await response.json()
      if (item.status === 502) assert.equal(body.code, "AI_PROVIDER_UNGROUNDED_RESPONSE", item.name)
      else assert.deepEqual(body.missingKeywords, ["خبرة ٥ سنوات"], item.name)
    } finally {
      await fixture.close()
    }
  }
})

test("Writer rejects unknown structured output states", async () => {
  const fixture = await startIsolated({
    fetchImpl: async () => providerResponse({ state: "unknown", bullets: ["Built a customer portal."], message: "" }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Engineer", existingDescription: "Built a customer portal." },
    })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).code, "AI_PROVIDER_INVALID_RESPONSE")
  } finally {
    await fixture.close()
  }
})

test("Writer safely handles refusal, truncation, malformed envelope, and empty provider output", async () => {
  const cases = [
    [() => providerResponse({}, 200, { stopReason: "refusal" }), "AI_PROVIDER_REFUSED"],
    [() => providerResponse({}, 200, { stopReason: "max_tokens" }), "AI_PROVIDER_TRUNCATED"],
    [() => new Response(JSON.stringify({ content: [] }), { status: 200 }), "AI_PROVIDER_INVALID_RESPONSE"],
    [() => providerResponse(null, 200, { content: [] }), "AI_PROVIDER_EMPTY_RESPONSE"],
  ]
  for (const [makeResponse, code] of cases) {
    const fixture = await startIsolated({ fetchImpl: async () => makeResponse() })
    try {
      const response = await postJson(fixture.baseUrl, "/api/generate-description", {
        lang: "en", descInput: { jobTitle: "Engineer", achievement: "Built a verified portal" },
      })
      assert.equal(response.status, 502)
      assert.equal((await response.json()).code, code)
    } finally {
      await fixture.close()
    }
  }
})

test("Writer validation diagnostics never log secrets, source facts, prompts, or generated output", async () => {
  const logs = []
  const fixture = await startIsolated({
    logger: { info() {}, warn() {}, error(event) { logs.push(event) } },
    fetchImpl: async () => providerResponse({ state: "ready", bullets: ["Invented 99% private output"], message: "" }),
  })
  try {
    const response = await postJson(fixture.baseUrl, "/api/generate-description", {
      lang: "en", descInput: { jobTitle: "Private Role", existingDescription: "Private verified source fact" },
    })
    assert.equal(response.status, 502)
    const serialized = JSON.stringify(logs)
    assert.doesNotMatch(serialized, /test-only-key|Private Role|Private verified source fact|Invented 99% private output|sourceFacts/u)
    assert.match(serialized, /writer_output_validation/u)
  } finally {
    await fixture.close()
  }
})

test("configured provider failures return structured 502 responses on every AI route", async () => {
  const fixture = await startIsolated({ fetchImpl: async () => providerResponse("private provider body", 500) })
  const requests = [
    ["/api/analyze-resume", { lang: "en", resumeData: SAMPLE_RESUME }],
    ["/api/generate-description", { lang: "en", descInput: { jobTitle: "Engineer", achievement: "Built a verified service" } }],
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
      return providerResponse({ state: "ready", bullets: ["Delivered a verified result"], message: "" })
    },
  })
  const body = { lang: "en", descInput: { jobTitle: "Engineer", achievement: "Delivered a verified result" } }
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
    const payload = JSON.stringify({ lang: "en", descInput: { jobTitle: "Engineer", achievement: "Built a verified service" } })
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
