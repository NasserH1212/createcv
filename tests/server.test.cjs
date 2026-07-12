"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")

// Isolated test configuration: never read a developer's local .env,
// never use a real API key.
process.env.NODE_ENV = "test"
const originalApiKey = process.env.ANTHROPIC_API_KEY
delete process.env.ANTHROPIC_API_KEY

const { app } = require("../server/server.js")

let server
let baseUrl

const SAMPLE_RESUME = {
  name: "Alex",
  role: "Product Designer",
  summary: "Designer with research background.",
  skills: "Research, Prototyping",
  profileType: "experienced",
  education: [],
  experience: [],
  projects: [],
  certifications: [],
  languages: [],
}

function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

test.before(async () => {
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`
      resolve()
    })
    server.once("error", reject)
  })
})

test.after(async () => {
  await new Promise(resolve => server.close(resolve))
  if (originalApiKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = originalApiKey
})

// ─── Health, readiness, statics ───────────────────────────────────────────────

test("health endpoint reports service readiness without exposing secrets", async () => {
  const response = await fetch(`${baseUrl}/api/health`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-security-policy") || "", /default-src 'self'/)
  assert.ok(response.headers.get("x-request-id"))
  const body = await response.json()
  assert.deepEqual(body, { status: "ok", version: "3.0.0", ai: false })
})

test("readiness endpoint reports schema availability", async () => {
  const response = await fetch(`${baseUrl}/api/ready`)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.status, "ready")
  assert.equal(body.schema, true)
  assert.equal(body.missingFiles, 0)
})

test("static legal pages are real documents", async () => {
  const response = await fetch(`${baseUrl}/privacy.html`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") || "", /text\/html/)
  assert.match(await response.text(), /Privacy at CreateCV/)
})

test("unknown API routes return structured JSON 404", async () => {
  const response = await fetch(`${baseUrl}/api/does-not-exist`)
  assert.equal(response.status, 404)
  const body = await response.json()
  assert.equal(body.error, "Not found.")
  assert.equal(body.code, "NOT_FOUND")
  assert.ok(body.requestId)
})

test("missing static assets return real 404s, not index.html", async () => {
  const response = await fetch(`${baseUrl}/src/modules/DoesNotExist.js`)
  assert.equal(response.status, 404)
  assert.doesNotMatch(response.headers.get("content-type") || "", /text\/html/)
})

// ─── Request pipeline: malformed input ────────────────────────────────────────

test("malformed JSON returns 400 with a stable code, not 500", async () => {
  const response = await postJson(`${baseUrl}/api/analyze-resume`, "{not valid json")
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.code, "BAD_JSON")
  assert.ok(body.requestId)
})

test("unsupported content type returns 415", async () => {
  const response = await fetch(`${baseUrl}/api/analyze-resume`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "hello",
  })
  assert.equal(response.status, 415)
  assert.equal((await response.json()).code, "UNSUPPORTED_MEDIA_TYPE")
})

test("oversized payloads return 413", async () => {
  const huge = JSON.stringify({ lang: "en", resumeData: { summary: "x".repeat(400_000) } })
  const response = await postJson(`${baseUrl}/api/analyze-resume`, huge)
  assert.equal(response.status, 413)
  assert.equal((await response.json()).code, "PAYLOAD_TOO_LARGE")
})

test("empty and invalid bodies return 400/422 as appropriate", async () => {
  const missing = await postJson(`${baseUrl}/api/analyze-resume`, {})
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, "BAD_REQUEST")

  const emptyResume = await postJson(`${baseUrl}/api/analyze-resume`, {
    lang: "en",
    resumeData: { name: "", role: "", summary: "" },
  })
  assert.equal(emptyResume.status, 422)
  assert.equal((await emptyResume.json()).code, "EMPTY_RESUME")
})

test("a maximum-size Arabic resume fits inside the body limit", async () => {
  const ar = "خ".repeat(2000)
  const resumeData = {
    ...SAMPLE_RESUME,
    summary: "م".repeat(800),
    skills: "م، ".repeat(160),
    experience: Array.from({ length: 10 }, (_, i) => ({
      title: `مهندس ${i}`, company: "شركة", start: "2020", end: "2024", desc: ar, current: false,
    })),
    projects: Array.from({ length: 10 }, (_, i) => ({ name: `مشروع ${i}`, url: "", desc: ar })),
    education: Array.from({ length: 10 }, () => ({ degree: "بكالوريوس", university: "جامعة", start: "2016", end: "2020", gpa: "4.5", current: false })),
  }
  const response = await postJson(`${baseUrl}/api/analyze-resume`, { lang: "ar", resumeData })
  // No API key in tests → demo stub, but the body must be ACCEPTED (not 413).
  assert.equal(response.status, 200)
  assert.equal((await response.json()).mode, "demo")
})

// ─── AI endpoints without a key ───────────────────────────────────────────────

test("analysis falls back to a clearly-labelled demo without an API key", async () => {
  const response = await postJson(`${baseUrl}/api/analyze-resume`, {
    lang: "en",
    resumeData: SAMPLE_RESUME,
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.mode, "demo")
  assert.ok(body.fallbackReason)
})

test("job matching fails honestly when AI is not configured", async () => {
  const response = await postJson(`${baseUrl}/api/tailor-resume`, {
    lang: "en",
    jobDescription: "We need a product designer with research and prototyping skills.",
    jobTitle: "Product Designer",
    resumeData: SAMPLE_RESUME,
  })
  assert.equal(response.status, 503)
  const body = await response.json()
  assert.equal(body.error, "AI job matching is not configured.")
  assert.equal(body.code, "AI_NOT_CONFIGURED")
})

test("dead optimize endpoint is gone", async () => {
  const response = await postJson(`${baseUrl}/api/optimize-resume`, {
    lang: "en", resumeData: SAMPLE_RESUME, jobDescription: "x".repeat(40),
  })
  assert.equal(response.status, 404)
})

// ─── Proxy / rate-limit identity ──────────────────────────────────────────────

test("forged X-Forwarded-For cannot rotate rate-limit identity (trust proxy off)", async () => {
  // In tests trust proxy is false (dev default): req.ip is the socket address,
  // so a rotating XFF header must not create fresh identities.
  const first = await postJson(`${baseUrl}/api/generate-description`, {
    lang: "en", descInput: { jobTitle: "Engineer" },
  }, { "X-Forwarded-For": "1.1.1.1" })
  assert.equal(first.status, 200)

  let limited = null
  for (let i = 0; i < 12; i += 1) {
    const res = await postJson(`${baseUrl}/api/generate-description`, {
      lang: "en", descInput: { jobTitle: "Engineer" },
    }, { "X-Forwarded-For": `10.0.0.${i}` })
    if (res.status === 429) { limited = await res.json(); break }
  }
  assert.ok(limited, "rotating XFF should still hit the per-IP quota")
  assert.equal(limited.code, "AI_QUOTA_EXCEEDED")
})

test("CORS: preflight succeeds for allowed origins and is not rate-limited", async () => {
  for (let i = 0; i < 3; i += 1) {
    const response = await fetch(`${baseUrl}/api/analyze-resume`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:9999",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type",
      },
    })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:9999")
  }
})

test("CORS: disallowed origins receive a generic 403 without echoing the origin", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://evil.example.com" },
  })
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.code, "CORS_FORBIDDEN")
  assert.doesNotMatch(JSON.stringify(body), /evil\.example\.com/)
})
