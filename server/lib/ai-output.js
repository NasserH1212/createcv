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

function normalizeDescription(data) {
  const bullets = strings(data.bullets, { maxItems: 5, maxLength: 300 })
  if (!bullets.length) throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
  return { mode: "live", bullets }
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
