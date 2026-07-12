/**
 * Validation.js — friendly client-side validation for export-critical fields.
 *
 * Validation is deliberately quiet while users type. Errors appear on blur,
 * then update live until corrected. Export performs a final readiness check.
 */

"use strict"

import { safeHttpUrl } from "./Utils.js"
import { currentLang } from "./I18n.js"
import {
  isValidEmail,
  isValidPhone,
  normalizeDigits,
  validateResume,
} from "./Schema.js"

const FIELD_RULES = {
  fullName: "required",
  targetRole: "required",
  email: "email",
  phone: "phone",
  linkedin: "url",
  github: "url",
}

const messages = {
  en: {
    required: "This field is required before export.",
    email: "Enter a valid email address.",
    phone: "Enter a valid phone number with at least 7 digits.",
    url: "Enter a valid web address, such as linkedin.com/in/name.",
    content: "Add a summary, skills, education, experience, or a project before export.",
    summaryTitle: "Fix these before printing:",
    date: "Enter a date containing a four-digit year, such as Jan 2024.",
    schema: "This value is not accepted by the resume data rules.",
    currentEnd: "Remove the end date or turn off the current option.",
    tooMany: "This section contains more entries than the supported limit.",
  },
  ar: {
    required: "هذا الحقل مطلوب قبل التصدير.",
    email: "أدخل بريداً إلكترونياً صحيحاً.",
    phone: "أدخل رقم هاتف صحيحاً يحتوي على 7 أرقام على الأقل.",
    url: "أدخل رابطاً صحيحاً، مثل linkedin.com/in/name.",
    content: "أضف ملخصاً أو مهارات أو تعليماً أو خبرة أو مشروعاً قبل التصدير.",
    summaryTitle: "أصلح ما يلي قبل الطباعة:",
    date: "أدخل تاريخاً يتضمن سنة من أربعة أرقام، مثل يناير ٢٠٢٤.",
    schema: "هذه القيمة غير مقبولة وفق قواعد بيانات السيرة الذاتية.",
    currentEnd: "احذف تاريخ الانتهاء أو ألغِ خيار العمل الحالي.",
    tooMany: "يحتوي هذا القسم على عناصر أكثر من الحد المسموح.",
  },
}

const FIELD_LABEL_IDS = {
  fullName: "labelFullName",
  targetRole: "labelTargetRole",
  email: "labelEmail",
  phone: "labelPhone",
  linkedin: "labelLinkedin",
  github: "labelGithub",
}

const STATE_TO_INPUT_ID = {
  name: "fullName",
  role: "targetRole",
  email: "email",
  phone: "phone",
  location: "location",
  linkedin: "linkedin",
  github: "github",
  summary: "summary",
  skills: "skills",
  profileType: "profileType",
  template: "templateSelect",
}

const SECTION_TO_CARD_TYPE = {
  education: "education",
  experience: "experience",
  projects: "project",
  certifications: "certification",
  languages: "language",
}

const SECTION_TO_ADD_BUTTON = {
  education: "addEducationBtn",
  experience: "addExperienceBtn",
  projects: "addProjectBtn",
  certifications: "addCertificationBtn",
  languages: "addLanguageBtn",
}

function message(key) {
  return (messages[currentLang] ?? messages.en)[key]
}

function ruleError(input, rule) {
  const value = input.value.trim()
  if (rule === "required") return value ? "" : message("required")
  if (!value) return ""
  if (rule === "email") return isValidEmail(value) ? "" : message("email")
  if (rule === "phone") return isValidPhone(value) ? "" : message("phone")
  if (rule === "url") return safeHttpUrl(value) ? "" : message("url")
  return ""
}

function errorElement(input) {
  const ids = (input.getAttribute("aria-describedby") ?? "").split(/\s+/)
  const errorId = ids.find(id => id.endsWith("Error"))
  return errorId ? document.getElementById(errorId) : null
}

function ensureDynamicErrorElement(input) {
  if (!input?.id) return null
  const errorId = `${input.id}Error`
  let target = document.getElementById(errorId)
  if (!target) {
    target = document.createElement("small")
    target.id = errorId
    target.className = "field-error"
    target.dataset.validationError = "dynamic"
    target.setAttribute("aria-live", "polite")
    input.insertAdjacentElement("afterend", target)
  }

  const describedBy = new Set((input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean))
  describedBy.add(errorId)
  input.setAttribute("aria-describedby", [...describedBy].join(" "))
  return target
}

function setDynamicFieldError(input, error) {
  if (!input) return
  input.setAttribute("aria-invalid", String(Boolean(error)))
  input.classList.toggle("field-control--invalid", Boolean(error))
  const target = ensureDynamicErrorElement(input)
  if (target) target.textContent = error
}

function inputForSchemaPath(path) {
  const rootId = STATE_TO_INPUT_ID[path]
  if (rootId) return document.getElementById(rootId)

  const collectionOnly = /^(education|experience|projects|certifications|languages)$/u.exec(path)
  if (collectionOnly) return document.getElementById(SECTION_TO_ADD_BUTTON[collectionOnly[1]])

  const itemOnly = /^(education|experience|projects|certifications|languages)\[(\d+)\]$/u.exec(path)
  if (itemOnly) {
    const cards = document.querySelectorAll(`.item-card[data-type="${SECTION_TO_CARD_TYPE[itemOnly[1]]}"]`)
    return cards[Number(itemOnly[2])]?.querySelector("input, textarea, select") ?? null
  }

  const match = /^(education|experience|projects|certifications|languages)\[(\d+)\]\.([A-Za-z]+)$/u.exec(path)
  if (!match) return null
  const [, section, rawIndex, field] = match
  const cards = document.querySelectorAll(`.item-card[data-type="${SECTION_TO_CARD_TYPE[section]}"]`)
  return cards[Number(rawIndex)]?.querySelector(`[data-field="${field}"]`) ?? null
}

function labelIdForInput(input) {
  if (!input) return ""
  if (FIELD_LABEL_IDS[input.id]) return FIELD_LABEL_IDS[input.id]
  const label = document.querySelector(`label[for="${input.id}"]`)
  return label?.id ?? ""
}

function schemaIssueMessage(schemaIssue) {
  if (schemaIssue.code === "current-end-conflict") return message("currentEnd")
  if (schemaIssue.code === "too-many-items") return message("tooMany")
  return message("schema")
}

function isValidDateText(value) {
  if (typeof value !== "string" || !value.trim()) return true
  return /(?:19|20)\d{2}/u.test(normalizeDigits(value))
}

export function validateField(input) {
  if (!input) return true
  const rule = FIELD_RULES[input.id]
  if (!rule) return true

  const error = ruleError(input, rule)
  input.setAttribute("aria-invalid", String(Boolean(error)))
  input.classList.toggle("field-control--invalid", Boolean(error))
  const target = errorElement(input)
  if (target) target.textContent = error
  return !error
}

/**
 * Clears stale validation state after bulk data changes
 * (clear all, sample load, importing a shared copy).
 */
export function resetValidationState() {
  Object.keys(FIELD_RULES).forEach(id => {
    const input = document.getElementById(id)
    if (!input) return
    input.removeAttribute("aria-invalid")
    input.classList.remove("field-control--invalid")
    const target = errorElement(input)
    if (target) target.textContent = ""
  })

  clearDynamicValidationState()
}

function clearDynamicValidationState() {
  document.querySelectorAll("[data-validation-error='dynamic']").forEach(error => {
    const input = document.querySelector(`[aria-describedby~="${error.id}"]`)
    if (input) {
      const ids = (input.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter(id => id && id !== error.id)
      if (ids.length) input.setAttribute("aria-describedby", ids.join(" "))
      else input.removeAttribute("aria-describedby")
      input.removeAttribute("aria-invalid")
      input.classList.remove("field-control--invalid")
    }
    error.remove()
  })
}

export function initValidation() {
  Object.keys(FIELD_RULES).forEach(id => {
    const input = document.getElementById(id)
    if (!input) return
    input.addEventListener("blur", () => validateField(input))
    input.addEventListener("input", () => {
      if (input.getAttribute("aria-invalid") === "true") validateField(input)
    })
  })
}

/**
 * Validates EVERY rule field in one pass (it does not stop at the first
 * failure) plus the minimum-content requirement, so the user sees the
 * complete list of problems at once.
 *
 * Invalid populated optional fields (email, phone, URLs) block export:
 * a resume with a broken email helps nobody.
 *
 * @returns {{ valid: boolean, errors: Array<{id: string, labelId: string, message: string}>, focusTarget: HTMLElement|null, summaryTitle: string }}
 */
export function validateExportReadiness(state) {
  clearDynamicValidationState()
  const errors = []
  const seen = new Set()

  const addError = ({ id, labelId = "", message: errorMessage, code = "invalid", path = id }) => {
    const key = `${path}:${code}`
    if (!id || seen.has(key)) return
    seen.add(key)
    errors.push({ id, labelId, message: errorMessage, code, path })
  }

  Object.entries(FIELD_RULES).forEach(([id, rule]) => {
    const input = document.getElementById(id)
    if (!input) return
    validateField(input) // updates aria-invalid + inline message
    const error = ruleError(input, rule)
    if (error) addError({ id, labelId: FIELD_LABEL_IDS[id], message: error, code: rule, path: id })
  })

  const schema = validateResume(state, { mode: "strict" })
  schema.errors.forEach(schemaIssue => {
    const input = inputForSchemaPath(schemaIssue.path)
    if (!input) return
    const errorMessage = schemaIssueMessage(schemaIssue)
    if (input.matches("input, textarea, select")) setDynamicFieldError(input, errorMessage)
    addError({
      id: input.id,
      labelId: labelIdForInput(input),
      message: errorMessage,
      code: schemaIssue.code,
      path: schemaIssue.path,
    })
  })

  document.querySelectorAll(".item-card[data-type='education'], .item-card[data-type='experience']").forEach(card => {
    for (const field of ["start", "end"]) {
      const input = card.querySelector(`[data-field="${field}"]`)
      if (!input || input.disabled || isValidDateText(input.value)) continue
      const errorMessage = message("date")
      setDynamicFieldError(input, errorMessage)
      addError({
        id: input.id,
        labelId: labelIdForInput(input),
        message: errorMessage,
        code: "date",
        path: input.id,
      })
    }
  })

  const hasContent = Boolean(
    state.summary?.trim().length >= 20 ||
    state.skills?.trim() ||
    state.education?.some(item => item.degree || item.university) ||
    state.experience?.some(item => item.title || item.company) ||
    state.projects?.some(item => item.name)
  )
  if (!hasContent) {
    addError({ id: "summary", labelId: "labelSummary", message: message("content"), code: "content", path: "summary-content" })
  }

  const focusTarget = errors.length ? document.getElementById(errors[0].id) : null
  return {
    valid: errors.length === 0,
    errors,
    focusTarget,
    summaryTitle: message("summaryTitle"),
  }
}
