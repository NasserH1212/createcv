/**
 * ats.js — ATS Score Calculator
 *
 * Computes a 0–100 score based on resume completeness.
 * Decoupled from UI — returns a number, doesn't touch the DOM.
 * The UI update is handled by ui.js (updateATSBar).
 */

"use strict"

import { splitComma } from "./Utils.js"
import { isValidEmail, isValidPhone, safeWebUrl } from "./Schema.js"

/**
 * Calculates an ATS completeness score from the form state.
 * @param {object} state — the current resume data snapshot
 * @returns {number} — 0 to 100
 */
export function calculateATSScore(state = {}) {
  let score = 0
  const isGraduate = state?.profileType === "graduate"

  // Personal info (35 points)
  if (state.name?.trim())     score += 10
  if (state.role?.trim())     score += 10
  if (isValidEmail(state.email?.trim())) score += 7
  if (isValidPhone(state.phone?.trim())) score += 5
  if (state.location?.trim()) score +=  3

  // Online presence (5 points)
  if (safeWebUrl(state.linkedin?.trim())) score += 3
  if (safeWebUrl(state.github?.trim()))   score += 2

  // Graduates are evaluated on education/projects instead of being required
  // to already have professional experience.
  const summaryMax = isGraduate ? 15 : 12
  const summaryLen = state.summary?.trim().length ?? 0
  if (summaryLen > 120) score += summaryMax
  else if (summaryLen > 60) score += isGraduate ? 9 : 7
  else if (summaryLen > 20) score += isGraduate ? 4 : 3

  // Skills breadth (12 experienced / 15 graduate points)
  const skillCount = splitComma(state.skills ?? "").length
  if (skillCount >= 10)     score += isGraduate ? 15 : 12
  else if (skillCount >= 6) score += isGraduate ? 10 : 8
  else if (skillCount >= 3) score += isGraduate ? 5 : 4

  // Education (8 experienced / 15 graduate points)
  const education = Array.isArray(state.education) ? state.education : []
  const eduValid = education.filter(e => e && (e.degree || e.university))
  if (eduValid.length > 0) score += isGraduate ? 15 : 8

  const experience = Array.isArray(state.experience) ? state.experience : []
  const expValid = experience.filter(e => e && (e.title || e.company))
  const hasDescriptions = expValid.some(e => e.desc?.trim().length > 30)

  if (isGraduate) {
    // Projects carry the weight that work history carries for experienced users.
    const projects = Array.isArray(state.projects) ? state.projects : []
    const projectCount = projects.filter(p => p && (p.name || p.desc)).length
    if (projectCount >= 2) score += 10
    else if (projectCount === 1) score += 6

    // Internships or part-time work are optional bonus evidence, never required.
    if (expValid.length > 0) score += hasDescriptions ? 8 : 5
  } else {
    // Experience (18 points)
    if (expValid.length >= 2) score += 18
    else if (expValid.length === 1) score += 10

    // Experience descriptions (5 bonus)
    if (hasDescriptions) score += 5
  }

  // Languages (5 points)
  if (Array.isArray(state.languages) && state.languages.some(l => l?.language)) score += 5

  return Math.min(100, score)
}
