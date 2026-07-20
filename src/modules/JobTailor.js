/**
 * JobTailor.js — AI Job Tailoring Feature
 *
 * User pastes a job description → AI analyzes requirements →
 * suggests specific changes to summary, experience, skills.
 * User can apply changes with one click per section.
 */

"use strict"

import { escapeHtml, $id } from "./Utils.js"
import { currentLang, t }  from "./I18n.js"
import {
  showToast,
  openModal,
  closeModal,
  createFocusTrap,
  prepareModal,
} from "./Ui.js"
import { postJson, cancelRequest, isRequestPending } from "./ApiClient.js"
import { selectAiPayload } from "./Schema.js"
import { getResumeRevision } from "./StateCoordinator.js"

const TAILOR_KEY = "/api/tailor-resume"

export function normalizeTailorSkills(value) {
  const seen = new Set()
  const skills = []
  for (const item of String(value || "").split(/[,،;؛\r\n]+/u)) {
    const skill = item.trim().replace(/\s+/gu, " ")
    const comparable = skill.toLocaleLowerCase("en")
    if (!skill || seen.has(comparable)) continue
    seen.add(comparable)
    skills.push(skill)
  }
  return skills.join(currentLang === "ar" ? "، " : ", ")
}

// ─── DOM Elements ─────────────────────────────────────────────────────────────

const getEl = {
  modal:      () => $id("tailorModal"),
  overlay:    () => $id("tailorOverlay"),
  openBtn:    () => $id("tailorBtn"),
  closeBtn:   () => $id("tailorCloseBtn"),
  input:      () => $id("tailorInput"),
  loading:    () => $id("tailorLoading"),
  result:     () => $id("tailorResult"),
  analyzeBtn: () => $id("tailorAnalyzeBtn"),
  analyzeLabel:() => $id("tailorAnalyzeBtnLabel"),
  jobTitle:   () => $id("tailorJobTitle"),
  jobDesc:    () => $id("tailorJobDesc"),
}

let focusTrap = null
let initialized = false

// ─── Open / Close ─────────────────────────────────────────────────────────────

export function openTailorModal() {
  const modal   = getEl.modal()
  const overlay = getEl.overlay()

  if (!modal || !overlay) return

  if (!focusTrap) focusTrap = createFocusTrap(modal)
  focusTrap.activate()

  // Apply translations
  applyTailorTranslations()
  openModal(modal, overlay, getEl.jobDesc(), null)
}

export function closeTailorModal() {
  const modal   = getEl.modal()
  const overlay = getEl.overlay()

  cancelRequest(TAILOR_KEY, "Job match dialog closed")
  setTailorBusy(false)
  focusTrap?.deactivate()
  closeModal(modal, overlay, getEl.openBtn(), null)
}

export function resetJobTailorState() {
  cancelRequest(TAILOR_KEY, "Resume session reset")
  setTailorBusy(false)
  focusTrap?.deactivate()

  const jobTitle = getEl.jobTitle()
  const jobDesc = getEl.jobDesc()
  const result = getEl.result()
  if (jobTitle) jobTitle.value = ""
  if (jobDesc) jobDesc.value = ""
  if (result) {
    result.replaceChildren()
    result.classList.add("hidden")
  }
  getEl.loading()?.classList.add("hidden")
  getEl.input()?.classList.remove("hidden")
  closeModal(getEl.modal(), getEl.overlay(), null, null)
}

function setTailorBusy(busy) {
  const analyzeBtn = getEl.analyzeBtn()
  if (analyzeBtn) analyzeBtn.disabled = busy
  analyzeBtn?.setAttribute("aria-busy", String(busy))
}

function applyTailorTranslations() {
  const tr = t()
  const updates = {
    tailorModalTitle:  "tailorModalTitle",
    tailorDesc:        "tailorDesc",
    tailorJobTitleLabel: "tailorJobTitleLabel",
    tailorJobDescLabel: "tailorJobDescLabel",
    tailorLoadingText: "tailorLoadingText",
  }
  Object.entries(updates).forEach(([elId, trKey]) => {
    const el = $id(elId)
    if (el && tr[trKey]) el.textContent = tr[trKey]
  })

  const analyzeLabel = getEl.analyzeLabel()
  if (analyzeLabel) analyzeLabel.textContent = tr.tailorAnalyzeBtn

  const jobTitle = getEl.jobTitle()
  const jobDesc  = getEl.jobDesc()
  if (jobTitle) jobTitle.placeholder = tr.tailorJobTitlePlaceholder
  if (jobDesc)  jobDesc.placeholder  = tr.tailorJobDescPlaceholder
}

// ─── Tailor Request ───────────────────────────────────────────────────────────

/**
 * @param {object} resumeData — current resume state from getState()
 * @param {Function} onApply — callback when user applies a change: onApply(field, value)
 */
export async function tailorResume(resumeData, onApply) {
  const input   = getEl.input()
  const loading = getEl.loading()
  const result  = getEl.result()
  const tr      = t()

  const jobDescription = getEl.jobDesc()?.value?.trim()
  const jobTitle       = getEl.jobTitle()?.value?.trim()

  if (!jobDescription || jobDescription.length < 20) {
    showToast(tr.tailorEmpty, "warn")
    return
  }

  const selected = selectAiPayload("tailor", resumeData, { mode: "strict" })
  if (!selected.ok) {
    showToast(tr.tailorInvalidResume, "error", 5000)
    return
  }
  const requestRevision = getResumeRevision()

  setTailorBusy(true)

  // Show loading
  input?.classList.add("hidden")
  loading?.classList.remove("hidden")
  result?.classList.add("hidden")

  try {
    const { data } = await postJson(TAILOR_KEY, {
      lang: currentLang,
      resumeData: selected.data,
      jobDescription,
      jobTitle,
    }, { key: TAILOR_KEY })

    if (requestRevision !== getResumeRevision()) {
      input?.classList.remove("hidden")
      loading?.classList.add("hidden")
      showToast(tr.tailorStale, "info", 5000)
      return
    }
    renderTailorResult(data, onApply)

  } catch (err) {
    loading?.classList.add("hidden")
    input?.classList.remove("hidden")
    if (err.code === "REQUEST_CANCELLED" || err.code === "REQUEST_IN_PROGRESS") return
    console.error("[Tailor]", err.code ?? "", err.message)
    showToast(err.status === 429 || err.status === 503 ? err.message : tr.tailorError, "error", 5000)
  } finally {
    setTailorBusy(isRequestPending(TAILOR_KEY))
  }
}

// ─── Result Renderer ──────────────────────────────────────────────────────────

function renderTailorResult(data, onApply) {
  const loading  = getEl.loading()
  const result   = getEl.result()
  const input    = getEl.input()
  const tr       = t()

  loading?.classList.add("hidden")
  input?.classList.add("hidden")

  if (!result) return

  const score = Math.min(100, Math.max(0, data.matchScore || 0))

  // Keywords HTML
  const missingKeywords = (data.missingKeywords || []).map(k =>
    `<span class="tailor-keyword tailor-keyword--missing">${escapeHtml(k)}</span>`
  ).join("")
  const presentKeywords = (data.presentKeywords || []).map(k =>
    `<span class="tailor-keyword tailor-keyword--present">${escapeHtml(k)}</span>`
  ).join("")

  // Build suggestion sections
  const suggestions = []

  if (data.suggestedSummary) {
    suggestions.push(buildSuggestion(
      tr.tailorSummaryTitle,
      "summary",
      data.currentSummary,
      data.suggestedSummary,
      tr
    ))
  }

  if (data.suggestedExperience) {
    suggestions.push(buildSuggestion(
      tr.tailorExperienceTitle,
      "experience",
      data.currentExperience,
      data.suggestedExperience,
      tr
    ))
  }

  if (data.suggestedSkills) {
    const suggestedSkills = normalizeTailorSkills(data.suggestedSkills)
    if (suggestedSkills) {
      suggestions.push(buildSuggestion(
        tr.tailorSkillsTitle,
        "skills",
        data.currentSkills,
        suggestedSkills,
        tr
      ))
    }
  }

  result.innerHTML = `
    <div class="tailor-match">
      <div class="tailor-match-circle" aria-label="${escapeHtml(tr.tailorMatchLabel)}: ${score}%">${score}%</div>
      <div class="tailor-match-text">
        <strong>${escapeHtml(tr.tailorMatchLabel)}</strong>
        <span>${escapeHtml(tr.tailorMatchComment)}</span>
      </div>
    </div>

    ${(missingKeywords || presentKeywords) ? `
    <div class="tailor-suggestion">
      <div class="tailor-suggestion-head">${escapeHtml(tr.tailorKeywordsTitle)}</div>
      <div class="tailor-suggestion-body">
        ${missingKeywords ? `<div class="tailor-keyword-group tailor-keyword-group--spaced"><strong class="tailor-keyword-label tailor-keyword-label--missing">${escapeHtml(tr.tailorMissingLabel)}:</strong><div class="tailor-keywords">${missingKeywords}</div></div>` : ""}
        ${presentKeywords ? `<div class="tailor-keyword-group"><strong class="tailor-keyword-label tailor-keyword-label--present">${escapeHtml(tr.tailorPresentLabel)}:</strong><div class="tailor-keywords">${presentKeywords}</div></div>` : ""}
      </div>
    </div>` : ""}

    ${suggestions.join("")}

    <div class="tailor-actions">
      <button type="button" class="btn btn-ai-main" id="tailorRetryBtn">${escapeHtml(tr.tailorRetryBtn)}</button>
    </div>
  `

  result.classList.remove("hidden")

  // Wire apply buttons — expectedCurrent lets the applier detect that the
  // user edited the field while the suggestion was being generated.
  result.querySelectorAll("[data-tailor-apply]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const field = btn.dataset.tailorApply
      const value = btn.dataset.tailorValue
      const expectedCurrent = btn.dataset.tailorCurrent ?? ""
      if (field && value && onApply) {
        const applied = await onApply(field, value, expectedCurrent)
        if (!applied) return
        btn.textContent = tr.tailorApplied
        btn.classList.add("tailor-apply-btn--applied")
        showToast(tr.tailorToastSuccess, "success")
      }
    })
  })

  // Wire retry
  $id("tailorRetryBtn")?.addEventListener("click", () => {
    result.classList.add("hidden")
    input?.classList.remove("hidden")
  })
}

function buildSuggestion(title, field, current, suggested, tr) {
  const safeOld = escapeHtml(current || "—")
  const safeNew = escapeHtml(suggested || "")

  return `
    <div class="tailor-suggestion">
      <div class="tailor-suggestion-head">
        ${escapeHtml(title)}
        <button type="button" class="tailor-apply-btn"
                data-tailor-apply="${field}"
                data-tailor-value="${escapeHtml(suggested)}"
                data-tailor-current="${escapeHtml(current || "")}">
          ${escapeHtml(tr.tailorApplyBtn)}
        </button>
      </div>
      <div class="tailor-suggestion-body">
        <div class="tailor-old"><strong class="tailor-value-label">${escapeHtml(tr.tailorCurrentLabel)}:</strong> ${safeOld}</div>
        <div class="tailor-new"><strong class="tailor-value-label">${escapeHtml(tr.tailorSuggestedLabel)}:</strong> ${safeNew}</div>
      </div>
    </div>
  `
}

// ─── Init ─────────────────────────────────────────────────────────────────────

export function initJobTailor() {
  if (initialized) return
  initialized = true

  prepareModal(getEl.modal())
  getEl.openBtn()?.addEventListener("click",  openTailorModal)
  getEl.closeBtn()?.addEventListener("click", closeTailorModal)
  getEl.overlay()?.addEventListener("click",  closeTailorModal)
}
