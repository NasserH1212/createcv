"use strict"

const { AppError } = require("./errors.js")

function parseModelJson(text) {
  const cleaned = String(text).trim().replace(/^```json\s*/iu, "").replace(/```\s*$/u, "").trim()
  try {
    const parsed = JSON.parse(cleaned)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("Expected object")
    return parsed
  } catch {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
}

function string(value, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
    return ""
  }
  if (typeof value !== "string") throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  const result = value.trim()
  if (result.length > max || (required && !result)) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  return result
}

function score(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  return Math.round(value)
}

function strings(value, { maxItems, maxLength }) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  return value.map(item => string(item, maxLength, { required: true }))
}

function rewrites(value, maxItems = 8) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
    }
    return {
      original: string(item.original, 500, { required: true }),
      improved: string(item.improved, 500, { required: true }),
    }
  })
}

function normalizeAnalysis(data) {
  return {
    mode: "live",
    fallbackReason: "",
    overallScore: score(data.overallScore),
    scoreComment: string(data.scoreComment, 300),
    strengths: strings(data.strengths, { maxItems: 8, maxLength: 500 }),
    improvements: strings(data.improvements, { maxItems: 8, maxLength: 500 }),
    atsIssues: strings(data.atsIssues, { maxItems: 8, maxLength: 500 }),
    suggestions: strings(data.suggestions, { maxItems: 8, maxLength: 500 }),
    rewrites: rewrites(data.rewrites),
  }
}

function comparableText(value) {
  return String(value || "")
    .toLocaleLowerCase("en")
    .replace(/^[\s\u2022*-]+/gu, "")
    .replace(/[^\p{L}\p{N}%]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
}

function factTokens(value) {
  const ignored = new Set(["with", "from", "that", "this", "have", "using", "used", "work", "role", "years", "year"])
  return new Set(comparableText(value).split(" ").filter(token => token.length >= 4 && !ignored.has(token)))
}

function numericClaims(value) {
  return new Set(String(value || "").match(/\p{N}+(?:[.,]\p{N}+)*(?:\s*%)?/gu) || [])
}

function normalizeDescription(data, source = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  const state = string(data.state, 20, { required: true })
  const message = string(data.message, 300)
  if (!Array.isArray(data.bullets) || data.bullets.length > 5) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  const bullets = data.bullets.map(item => string(item, 300))
  if (state === "needs_input") {
    if (!message || bullets.length) throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
    return { mode: "live", state, message, bullets: [] }
  }
  if (state !== "ready") {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }

  const facts = `${source.existingDescription || ""}\n${source.achievement || ""}`.trim()
  if (!facts) throw new AppError(502, "AI_PROVIDER_UNGROUNDED_RESPONSE", "The AI provider returned an unsupported response.")
  const sourceComparable = comparableText(source.existingDescription)
  const existingLines = new Set(String(source.existingDescription || "").split(/\r?\n/u).map(comparableText).filter(Boolean))
  const sourceTokens = factTokens(facts)
  const sourceNumbers = numericClaims(facts)
  const seen = new Set()
  const usableBullets = []
  for (const bullet of bullets) {
    const comparable = comparableText(bullet)
    if (!comparable || seen.has(comparable)) continue
    seen.add(comparable)
    if (/\[[^\]\r\n]{1,100}\]/u.test(bullet)) continue
    if (comparable === sourceComparable || existingLines.has(comparable)) continue
    const hasSourceEvidence = [...factTokens(bullet)].some(token => sourceTokens.has(token))
    const unsupportedNumber = [...numericClaims(bullet)].some(number => !sourceNumbers.has(number))
    if (!hasSourceEvidence || unsupportedNumber) {
      throw new AppError(502, "AI_PROVIDER_UNGROUNDED_RESPONSE", "The AI provider returned an unsupported response.")
    }
    usableBullets.push(bullet)
  }
  if (!usableBullets.length) {
    return {
      mode: "live",
      state: "needs_input",
      message: source.lang === "ar"
        ? "لم يضف الاقتراح شيئاً جديداً. أضف إنجازاً موثقاً مختلفاً أو تفاصيل أكثر تحديداً."
        : "The suggestion did not add anything new. Add a different verified achievement or more specific details.",
      bullets: [],
    }
  }
  return { mode: "live", state, message: "", bullets: usableBullets }
}

function normalizeOnboarding(data) {
  const result = {
    mode: "live",
    summary: string(data.summary, 500),
    skills: string(data.skills, 500),
  }
  if (!result.summary && !result.skills) {
    throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  }
  return result
}

function normalizeOptimize(data) {
  return {
    keywords: strings(data.keywords, { maxItems: 12, maxLength: 120 }),
    rewrites: rewrites(data.rewrites),
    missingSkills: strings(data.missingSkills, { maxItems: 12, maxLength: 120 }),
    summary: string(data.summary, 600),
  }
}

function normalizeTailor(data, resume) {
  return {
    matchScore: score(data.matchScore),
    missingKeywords: strings(data.missingKeywords, { maxItems: 10, maxLength: 120 }),
    presentKeywords: strings(data.presentKeywords, { maxItems: 10, maxLength: 120 }),
    suggestedSummary: string(data.suggestedSummary, 800),
    currentSummary: resume.summary,
    suggestedSkills: string(data.suggestedSkills, 500),
    currentSkills: resume.skills,
    suggestedExperience: string(data.suggestedExperience, 2000),
    currentExperience: resume.experience?.[0]?.desc || "",
  }
}

module.exports = {
  normalizeAnalysis,
  normalizeDescription,
  normalizeOnboarding,
  normalizeOptimize,
  normalizeTailor,
  parseModelJson,
}
