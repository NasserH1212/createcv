"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")

const originalApiKey = process.env.ANTHROPIC_API_KEY
delete process.env.ANTHROPIC_API_KEY

const { app } = require("../server/server.js")

let server
let baseUrl

test.before(async () => {
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address()
      baseUrl = `http://127.0.0.1:${address.port}`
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

test("health endpoint reports service readiness without exposing secrets", async () => {
  const response = await fetch(`${baseUrl}/api/health`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-security-policy") || "", /default-src 'self'/)
  const body = await response.json()
  assert.deepEqual(body, { status: "ok", version: "3.0.0", ai: false })
})

test("static legal pages are real documents", async () => {
  const response = await fetch(`${baseUrl}/privacy.html`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") || "", /text\/html/)
  assert.match(await response.text(), /Privacy at CreateCV/)
})

test("unknown API routes return JSON 404", async () => {
  const response = await fetch(`${baseUrl}/api/does-not-exist`)
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: "Not found." })
})

test("job matching fails honestly when AI is not configured", async () => {
  const response = await fetch(`${baseUrl}/api/tailor-resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lang: "en",
      jobDescription: "We need a product designer with research and prototyping skills.",
      jobTitle: "Product Designer",
      resumeData: {
        name: "Alex",
        role: "Product Designer",
        summary: "",
        skills: "Research, Prototyping",
        profileType: "experienced",
        education: [],
        experience: [],
        projects: [],
        certifications: [],
        languages: [],
      },
    }),
  })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: "AI job matching is not configured." })
})
