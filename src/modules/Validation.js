/**
 * Validation.js — friendly client-side validation for export-critical fields.
 *
 * Validation is deliberately quiet while users type. Errors appear on blur,
 * then update live until corrected. Export performs a final readiness check.
 */

"use strict"

import { safeHttpUrl } from "./Utils.js"
import { currentLang } from "./I18n.js"
import { isValidEmail, isValidPhone } from "./Schema.js"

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
  },
  ar: {
    required: "هذا الحقل مطلوب قبل التصدير.",
    email: "أدخل بريداً إلكترونياً صحيحاً.",
    phone: "أدخل رقم هاتف صحيحاً يحتوي على 7 أرقام على الأقل.",
    url: "أدخل رابطاً صحيحاً، مثل linkedin.com/in/name.",
    content: "أضف ملخصاً أو مهارات أو تعليماً أو خبرة أو مشروعاً قبل التصدير.",
    summaryTitle: "أصلح ما يلي قبل الطباعة:",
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
  const errors = []

  Object.entries(FIELD_RULES).forEach(([id, rule]) => {
    const input = document.getElementById(id)
    if (!input) return
    validateField(input) // updates aria-invalid + inline message
    const error = ruleError(input, rule)
    if (error) errors.push({ id, labelId: FIELD_LABEL_IDS[id], message: error })
  })

  const hasContent = Boolean(
    state.summary?.trim().length >= 20 ||
    state.skills?.trim() ||
    state.education?.some(item => item.degree || item.university) ||
    state.experience?.some(item => item.title || item.company) ||
    state.projects?.some(item => item.name)
  )
  if (!hasContent) {
    errors.push({ id: "summary", labelId: "labelSummary", message: message("content") })
  }

  const focusTarget = errors.length ? document.getElementById(errors[0].id) : null
  return {
    valid: errors.length === 0,
    errors,
    focusTarget,
    summaryTitle: message("summaryTitle"),
  }
}
