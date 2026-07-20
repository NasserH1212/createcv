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
  const normalized = String(value || "")
    .replace(/[٠-٩]/gu, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/gu, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/،/gu, ",")
  return new Set(normalized.match(/\d+(?:[.,]\d+)*(?:\s*%)?/gu) || [])
}

const DISTINCTIVE_CLAIM_TERMS = Object.freeze([
  "agile", "angular", "ansible", "aws", "azure", "c#", "c++", "cissp", "cobit",
  "docker", "dotnet", "figma", "firebase", "git", "github", "gitlab", "graphql",
  "html", "iso 27001", "itil", "java", "javascript", "jira", "kubernetes", "linux",
  "mongodb", "mysql", "next.js", "node.js", "oracle", "php", "postgresql", "power bi",
  "python", "react", "redis", "rest api", "salesforce", "sap", "scrum", "six sigma",
  "snowflake", "sql", "swift", "tableau", "terraform", "typescript", "vue",
  "أجايل", "أوراكل", "جافا", "جافاسكربت", "دوكر", "سكرم", "سيجما", "كوبيرنيتس",
  "لينكس", "منهجية أجايل",
])

function groundingText(value) {
  return String(value || "")
    .toLocaleLowerCase("en")
    .replace(/\.net/gu, " dotnet ")
    .replace(/c\+\+/gu, " cplusplus ")
    .replace(/c#/gu, " csharp ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
}

function groundingTokens(value) {
  return groundingText(value).split(" ").filter(Boolean).map(token => {
    if (!/^[a-z]+$/u.test(token) || token.length < 4) return token
    if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`
    if (token.endsWith("es") && token.length > 4) return token.slice(0, -2)
    if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1)
    return token
  })
}

function includesGroundingTerm(value, term) {
  const haystack = ` ${groundingTokens(value).join(" ")} `
  const needle = groundingTokens(term).join(" ")
  return Boolean(needle) && haystack.includes(` ${needle} `)
}

function collectText(value, output = []) {
  if (typeof value === "string") output.push(value)
  else if (Array.isArray(value)) value.forEach(item => collectText(item, output))
  else if (value && typeof value === "object") Object.values(value).forEach(item => collectText(item, output))
  return output
}

function distinctiveJobTerms(jobDescription) {
  const terms = new Set(DISTINCTIVE_CLAIM_TERMS.filter(term => includesGroundingTerm(jobDescription, term)))
  const rawTokens = String(jobDescription || "").match(/[\p{L}\p{N}.+#-]+/gu) || []
  rawTokens.forEach(token => {
    const latin = /[A-Za-z]/u.test(token)
    const acronym = latin && /^[A-Z][A-Z0-9.+#-]{1,}$/u.test(token)
    const productStyle = latin && (/[a-z][A-Z]/u.test(token) || /[.+#]/u.test(token) || /\d/u.test(token))
    if (acronym || productStyle) terms.add(token)
  })
  return terms
}

function assertGroundedClaims({ resume, jobDescription = "", claims, missingTerms = [] }) {
  const resumeText = collectText(resume).join("\n")
  const claimText = collectText(claims).join("\n")
  const resumeNumbers = numericClaims(resumeText)
  const unsupportedNumber = [...numericClaims(claimText)].some(number => !resumeNumbers.has(number))
  if (unsupportedNumber) {
    throw new AppError(502, "AI_PROVIDER_UNGROUNDED_RESPONSE", "The AI provider returned an unsupported response.")
  }

  const protectedTerms = new Set([
    ...DISTINCTIVE_CLAIM_TERMS.filter(term => includesGroundingTerm(claimText, term)),
    ...[...distinctiveJobTerms(jobDescription)].filter(term => includesGroundingTerm(claimText, term)),
    ...missingTerms.filter(term => includesGroundingTerm(claimText, term)),
  ])
  const unsupportedTerm = [...protectedTerms].some(term => (
    !includesGroundingTerm(resumeText, term)
  ))
  if (unsupportedTerm) {
    throw new AppError(502, "AI_PROVIDER_UNGROUNDED_RESPONSE", "The AI provider returned an unsupported response.")
  }
}

function normalizeSuggestedSkills(value, resume) {
  const raw = string(value, 500)
  if (!raw) return ""
  const resumeText = collectText(resume).join("\n")
  const seen = new Set()
  const skills = []
  for (const item of raw.split(/[,،;؛\r\n]+/u)) {
    const skill = item.trim().replace(/\s+/gu, " ")
    if (!skill) continue
    const comparable = groundingTokens(skill).join(" ")
    if (!comparable || seen.has(comparable)) continue
    if (!includesGroundingTerm(resumeText, skill)) {
      throw new AppError(502, "AI_PROVIDER_UNGROUNDED_RESPONSE", "The AI provider returned an unsupported response.")
    }
    seen.add(comparable)
    skills.push(skill)
  }
  return skills.join(resume?.lang === "ar" ? "، " : ", ")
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
    assertGroundedClaims({ resume: { sourceFacts: facts }, claims: bullet })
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
        ? "لم يُحسّن الاقتراح النص بشكل واضح. أضف إنجازاً أو مسؤولية أو أداة أو نطاق عمل أو نتيجة قابلة للقياس، ثم حاول مرة أخرى."
        : "The suggestion did not meaningfully improve your text. Add a specific achievement, responsibility, tool, scope, or measurable result, then try again.",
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

function normalizeOptimize(data, context = {}) {
  const result = {
    keywords: strings(data.keywords, { maxItems: 12, maxLength: 120 }),
    rewrites: rewrites(data.rewrites),
    missingSkills: strings(data.missingSkills, { maxItems: 12, maxLength: 120 }),
    summary: string(data.summary, 600),
  }
  assertGroundedClaims({
    resume: context.resume,
    jobDescription: context.jobDescription,
    claims: { summary: result.summary, rewrites: result.rewrites.map(item => item.improved) },
    missingTerms: result.missingSkills,
  })
  return result
}

function normalizeTailor(data, resume, context = {}) {
  const result = {
    matchScore: score(data.matchScore),
    missingKeywords: strings(data.missingKeywords, { maxItems: 10, maxLength: 120 }),
    presentKeywords: strings(data.presentKeywords, { maxItems: 10, maxLength: 120 }),
    suggestedSummary: string(data.suggestedSummary, 800),
    currentSummary: resume.summary,
    suggestedSkills: normalizeSuggestedSkills(data.suggestedSkills, resume),
    currentSkills: resume.skills,
    suggestedExperience: string(data.suggestedExperience, 2000),
    currentExperience: resume.experience?.[0]?.desc || "",
  }
  assertGroundedClaims({
    resume,
    jobDescription: context.jobDescription,
    claims: {
      suggestedSummary: result.suggestedSummary,
      suggestedSkills: result.suggestedSkills,
      suggestedExperience: result.suggestedExperience,
      presentKeywords: result.presentKeywords,
    },
    missingTerms: result.missingKeywords,
  })
  return result
}

module.exports = {
  normalizeAnalysis,
  normalizeDescription,
  normalizeOnboarding,
  normalizeOptimize,
  normalizeTailor,
  parseModelJson,
}
