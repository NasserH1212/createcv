"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

const ROOT = path.resolve(__dirname, "..")
const schemaUrl = pathToFileURL(path.join(ROOT, "src/modules/ResumeSchema.mjs")).href

test("canonical schema preserves every supported field and current flags", async () => {
  const Schema = await import(schemaUrl)
  const resume = {
    name: "Sara",
    role: "Engineer",
    email: "sara@example.com",
    phone: "+966500000000",
    location: "Riyadh",
    linkedin: "linkedin.com/in/sara",
    github: "github.com/sara",
    summary: "Summary",
    skills: "JavaScript, Accessibility",
    profileType: "experienced",
    lang: "ar",
    template: "executive",
    education: [{ degree: "BSc", university: "University", start: "2018", end: "2022", gpa: "4.8", current: false }],
    experience: [{ title: "Engineer", company: "Company", start: "2022", end: "", desc: "Built products", current: true }],
    projects: [{ name: "Portfolio", url: "example.com/work", desc: "Project" }],
    certifications: [{ name: "Certificate", issuer: "Issuer", date: "2024" }],
    languages: [{ language: "العربية", level: "اللغة الأم" }],
  }

  const normalized = Schema.normalizeResume(resume, { mode: "strict" })
  assert.equal(normalized.ok, true)
  assert.equal(normalized.data.experience[0].current, true)
  assert.equal(normalized.data.education[0].current, false)
  assert.equal(normalized.data.projects[0].url, "https://example.com/work")
  assert.equal(normalized.data.languages[0].language, "العربية")
})

test("compact share helpers preserve legacy aliases and booleans", async () => {
  const Schema = await import(schemaUrl)
  const legacy = {
    n: "Legacy",
    r: "Engineer",
    pt: "graduate",
    tmpl: "minimal",
    lang: "en",
    edu: [{ degree: "BSc", current: true, end: "Present" }],
    exp: [{ title: "Intern", current: false }],
    proj: [],
    cert: [],
    langs: [{ language: "Arabic", level: "Native" }],
  }

  const decoded = Schema.fromCompactShare(legacy, { mode: "recover" })
  assert.equal(decoded.ok, true)
  assert.equal(decoded.data.name, "Legacy")
  assert.equal(decoded.data.education[0].current, true)
  assert.equal(decoded.data.education[0].end, "")

  const encoded = Schema.toCompactShare(decoded.data)
  assert.equal(encoded.ok, true)
  assert.equal(encoded.data.n, "Legacy")
  assert.equal(encoded.data.edu[0].current, true)
  assert.equal(encoded.data.sv, Schema.SCHEMA_VERSION)
})

test("AI projections omit direct personal and link fields", async () => {
  const Schema = await import(schemaUrl)
  const state = {
    name: "Private Name",
    role: "Engineer",
    email: "private@example.com",
    phone: "+966500000000",
    location: "Private location",
    linkedin: "linkedin.com/in/private",
    github: "github.com/private",
    projects: [{ name: "Project", url: "https://private.example", desc: "Description" }],
  }

  for (const task of ["analysis", "optimize", "tailor"]) {
    const selected = Schema.selectAiPayload(task, state)
    assert.equal(selected.ok, true)
    assert.equal("name" in selected.data, false)
    assert.equal("email" in selected.data, false)
    assert.equal("phone" in selected.data, false)
    assert.equal("location" in selected.data, false)
    assert.equal("linkedin" in selected.data, false)
    assert.equal("github" in selected.data, false)
    assert.equal("url" in selected.data.projects[0], false)
  }

  const onboarding = Schema.selectAiPayload(state, "onboarding")
  assert.deepEqual(onboarding.data, { role: "Engineer", profileType: "experienced", lang: "en" })
})

test("current/end conflicts fail strictly and recover with an explicit warning", async () => {
  const Schema = await import(schemaUrl)
  const input = { experience: [{ title: "Engineer", current: true, end: "2025" }] }

  const strict = Schema.validateResume(input)
  assert.equal(strict.ok, false)
  assert.ok(strict.errors.some(error => error.code === "current-end-conflict"))
  assert.equal(strict.data.experience[0].end, "2025")

  const recovered = Schema.normalizeResume(input, { mode: "recover" })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.data.experience[0].end, "")
  assert.ok(recovered.warnings.some(warning => warning.code === "cleared-current-end"))
})
