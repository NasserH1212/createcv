"use strict"

const path = require("node:path")
const { pathToFileURL } = require("node:url")
const { AppError } = require("./errors.js")

function safeDetails(errors) {
  if (!Array.isArray(errors)) return []
  return errors.slice(0, 25).map(error => ({
    path: Array.isArray(error?.path) ? error.path.join(".") : String(error?.path || ""),
    code: String(error?.code || "INVALID_VALUE"),
    message: String(error?.message || "Invalid value."),
  }))
}

function fallbackAiPayload(resume) {
  const cleanItem = (item, fields) => Object.fromEntries(fields.map(field => [field, item?.[field] ?? ""]))
  return {
    role: resume.role,
    summary: resume.summary,
    skills: resume.skills,
    profileType: resume.profileType,
    education: resume.education.map(item => ({ ...cleanItem(item, ["degree", "university", "start", "end", "gpa"]), current: item.current === true })),
    experience: resume.experience.map(item => ({ ...cleanItem(item, ["title", "company", "start", "end", "desc"]), current: item.current === true })),
    projects: resume.projects.map(item => cleanItem(item, ["name", "desc"])),
    certifications: resume.certifications.map(item => cleanItem(item, ["name", "issuer", "date"])),
    languages: resume.languages.map(item => cleanItem(item, ["language", "level"])),
  }
}

function createResumeSchemaService() {
  const moduleUrl = pathToFileURL(path.join(__dirname, "..", "..", "src", "modules", "ResumeSchema.mjs")).href
  let loadError = null
  const modulePromise = import(moduleUrl).catch(error => {
    loadError = error
    throw error
  })

  async function getModule() {
    try {
      const module = await modulePromise
      if (typeof module.validateResume !== "function") throw new TypeError("validateResume export is missing")
      return module
    } catch (error) {
      loadError = error
      throw new AppError(503, "RESUME_SCHEMA_UNAVAILABLE", "Resume validation is temporarily unavailable.", { cause: error })
    }
  }

  return {
    async validate(raw) {
      const module = await getModule()
      const result = module.validateResume(raw, { mode: "strict" })
      if (!result?.ok) {
        throw new AppError(422, "INVALID_RESUME", "Resume data is invalid.", { details: safeDetails(result?.errors) })
      }
      return result.data
    },

    async selectAiPayload(resume, task) {
      const module = await getModule()
      if (typeof module.selectAiPayload === "function") {
        const selected = module.selectAiPayload(task, resume)
        if (selected?.ok && selected.data && typeof selected.data === "object" && !Array.isArray(selected.data)) {
          return selected.data
        }
        if (selected && typeof selected === "object" && !Array.isArray(selected) && !("ok" in selected)) return selected
        if (Array.isArray(selected?.errors) && selected.errors.length) {
          throw new AppError(422, "INVALID_RESUME", "Resume data is invalid.", { details: safeDetails(selected.errors) })
        }
      }
      return fallbackAiPayload(resume)
    },

    async health() {
      try { await getModule(); return true } catch { return false }
    },

    get loadError() { return loadError },
  }
}

module.exports = { createResumeSchemaService, fallbackAiPayload }
