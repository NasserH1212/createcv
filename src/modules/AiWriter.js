/**
 * AiWriter.js — AI Experience Description Generator
 *
 * Adds an inline "✦ Write with AI" button below each Experience description textarea.
 * Generates professional ATS-friendly bullet points using the server-side AI endpoint.
 * Usage is limited to 3 generations per day (stored in localStorage).
 */

"use strict"

import { escapeHtml, uid } from "./Utils.js"
import { currentLang, t } from "./I18n.js"
import { showToast } from "./Ui.js"
import { cancelRequest, postJson } from "./ApiClient.js"
import { AI_INPUT_LIMITS } from "./Schema.js"

const WRITE_KEY = "/api/generate-description"

// ─── Daily Usage Limit ──────────────────────────────────────────────────────

const MAX_DAILY = 3
const STORAGE_KEY = "cv_ai_writes"
let volatileUsage = { date: "", count: 0 }

function todayKey() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function getUsageToday() {
  const today = todayKey()
  const volatileCount = volatileUsage.date === today ? volatileUsage.count : 0
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return volatileCount
    const { date, count } = JSON.parse(raw)
    if (date !== today) return volatileCount
    return Math.max(volatileCount, Number(count) || 0)
  } catch { return volatileCount }
}

function incrementUsage() {
  const today = todayKey()
  const count = getUsageToday() + 1
  volatileUsage = { date: today, count }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ date: today, count }))
  } catch {
    // Quota persistence failing must never discard the generated text —
    // the caller continues rendering the result regardless.
  }
  return count
}

function getRemainingUses() {
  return Math.max(0, MAX_DAILY - getUsageToday())
}

// ─── Create AI Write Button + Inline Form ────────────────────────────────────

/**
 * Creates the AI write button and inline form for an Experience card.
 * Preview/autosave updates flow through the textarea's bubbling `input`
 * event, so no update callback is needed here.
 * @param {HTMLTextAreaElement} descTextarea — the description textarea element
 * @param {{cardEl?: HTMLElement|null, titleInput?: HTMLInputElement|null}} [context]
 * @returns {HTMLElement} — container element to append after the textarea field
 */
export function createAiWriteButton(descTextarea, context = {}) {
  const container = document.createElement("div")
  container.className = "ai-write-container"

  const tr = t()
  const remaining = getRemainingUses()
  const instanceId = uid()
  const formId = `ai-write-form-${instanceId}`
  const jobTitleId = `ai-write-job-${instanceId}`
  const achievementId = `ai-write-achievement-${instanceId}`
  const yearsId = `ai-write-years-${instanceId}`

  // ── Main Button ──
  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = "btn btn-ai btn-sm ai-write-btn"
  btn.textContent = tr.aiWriteBtn
  btn.setAttribute("aria-controls", formId)
  btn.setAttribute("aria-expanded", "false")
  container.appendChild(btn)

  // ── Remaining counter ──
  const counter = document.createElement("span")
  counter.className = "ai-write-counter"
  counter.setAttribute("aria-live", "polite")
  updateCounter(counter, remaining)
  container.appendChild(counter)

  // ── Inline Form (hidden initially) ──
  const form = document.createElement("div")
  form.id = formId
  form.className = "ai-write-form hidden"
  form.setAttribute("role", "group")
  form.setAttribute("aria-label", tr.aiWriteBtn)
  form.setAttribute("aria-hidden", "true")
  form.setAttribute("aria-busy", "false")

  // The card is still being assembled when this helper runs, so the caller
  // supplies live references instead of relying on closest() too early.
  const cardEl = context.cardEl ?? descTextarea.closest(".item-card")
  const titleInput = context.titleInput ?? cardEl?.querySelector('[data-field="title"]')
  cardEl?.addEventListener("createcv:before-remove", () => {
    cancelRequest(WRITE_KEY, "Destination removed")
  }, { once: true })

  form.innerHTML = `
    <div class="ai-write-fields">
      <div class="field">
        <label for="${jobTitleId}">${escapeHtml(tr.aiWriteJobTitle)}</label>
        <input id="${jobTitleId}" type="text" class="ai-write-input" data-ai="jobTitle" maxlength="${AI_INPUT_LIMITS.jobTitle}"
               placeholder="${currentLang === "ar" ? "مثال: مهندس برمجيات" : "e.g. Software Engineer"}" />
      </div>
      <div class="field">
        <label for="${achievementId}">${escapeHtml(tr.aiWriteAchievement)}</label>
        <input id="${achievementId}" type="text" class="ai-write-input" data-ai="achievement" maxlength="${AI_INPUT_LIMITS.achievement}"
               placeholder="${currentLang === "ar" ? "مثال: بنيت نظام إدارة محتوى" : "e.g. Built a CMS from scratch"}" />
      </div>
      <div class="field">
        <label for="${yearsId}">${escapeHtml(tr.aiWriteYears)}</label>
        <input id="${yearsId}" type="text" class="ai-write-input" data-ai="years" maxlength="${AI_INPUT_LIMITS.years}"
               placeholder="${currentLang === "ar" ? "مثال: 3" : "e.g. 3"}" />
      </div>
    </div>
    <div class="ai-write-actions">
      <button type="button" class="btn btn-ai btn-sm ai-write-generate">${escapeHtml(tr.aiWriteGenerate)}</button>
      <button type="button" class="btn btn-soft btn-sm ai-write-cancel">${escapeHtml(tr.aiWriteCancel)}</button>
    </div>
    <div class="ai-write-loading hidden" role="status" aria-live="polite" aria-atomic="true"
         aria-hidden="true" tabindex="-1">
      <div class="ai-spinner" aria-hidden="true"></div>
      <span>${escapeHtml(tr.aiWriteLoading)}</span>
    </div>
    <div class="ai-write-result hidden" role="region" aria-live="polite" aria-atomic="true"
         aria-label="${escapeHtml(tr.aiWriteBtn)}" aria-hidden="true" tabindex="-1"></div>
  `
  container.appendChild(form)

  // User-controlled titles must be assigned as a DOM property, never parsed
  // inside an HTML attribute. This also protects legacy/shared resume titles.
  const initialJobTitle = form.querySelector('[data-ai="jobTitle"]')
  if (initialJobTitle) initialJobTitle.value = titleInput?.value || ""

  // ─── Event Handlers ──────────────────────────────────────

  // Open form
  btn.addEventListener("click", () => {
    if (getRemainingUses() <= 0) {
      showToast(tr.aiWriteLimitReached, "warn")
      return
    }
    // Sync job title from card if user typed it after page load
    const jtInput = form.querySelector('[data-ai="jobTitle"]')
    if (jtInput && titleInput?.value && !jtInput.value) {
      jtInput.value = titleInput.value
    }
    form.classList.remove("hidden")
    form.setAttribute("aria-hidden", "false")
    btn.classList.add("hidden")
    btn.setAttribute("aria-expanded", "true")
    form.querySelector('[data-ai="jobTitle"]')?.focus()
  })

  // Cancel
  form.querySelector(".ai-write-cancel")?.addEventListener("click", () => {
    form.classList.add("hidden")
    form.setAttribute("aria-hidden", "true")
    btn.classList.remove("hidden")
    btn.setAttribute("aria-expanded", "false")
    btn.focus()
  })

  // Generate
  form.querySelector(".ai-write-generate")?.addEventListener("click", () => {
    handleGenerate(form, descTextarea, counter, btn)
  })

  return container
}

// ─── Generate Handler ────────────────────────────────────────────────────────

async function handleGenerate(form, descTextarea, counter, mainBtn) {
  const tr = t()
  const jobTitle    = form.querySelector('[data-ai="jobTitle"]')?.value?.trim()
  const achievement = form.querySelector('[data-ai="achievement"]')?.value?.trim()
  const years       = form.querySelector('[data-ai="years"]')?.value?.trim()

  if (!jobTitle) {
    showToast(tr.aiWriteJobTitle, "warn")
    form.querySelector('[data-ai="jobTitle"]')?.focus()
    return
  }

  const loading  = form.querySelector(".ai-write-loading")
  const result   = form.querySelector(".ai-write-result")
  const actions  = form.querySelector(".ai-write-actions")
  const fields   = form.querySelector(".ai-write-fields")
  const generateBtn = form.querySelector(".ai-write-generate")

  if (generateBtn) generateBtn.disabled = true

  // Show loading
  form.setAttribute("aria-busy", "true")
  loading?.classList.remove("hidden")
  loading?.setAttribute("aria-hidden", "false")
  actions?.classList.add("hidden")
  actions?.setAttribute("aria-hidden", "true")
  fields?.classList.add("hidden")
  fields?.setAttribute("aria-hidden", "true")
  result?.classList.add("hidden")
  result?.setAttribute("aria-hidden", "true")
  requestAnimationFrame(() => loading?.focus({ preventScroll: true }))

  const restoreForm = () => {
    loading?.classList.add("hidden")
    loading?.setAttribute("aria-hidden", "true")
    actions?.classList.remove("hidden")
    actions?.setAttribute("aria-hidden", "false")
    fields?.classList.remove("hidden")
    fields?.setAttribute("aria-hidden", "false")
    form.setAttribute("aria-busy", "false")
  }

  try {
    const { data } = await postJson(WRITE_KEY, {
      lang: currentLang,
      descInput: { jobTitle, achievement, years },
    }, { key: WRITE_KEY })

    const bullets = data.bullets || []

    // The card may have been removed while the request was pending —
    // don't render into a detached DOM and don't charge the daily quota.
    if (!descTextarea.isConnected || !form.isConnected) return

    if (data.mode === "demo") {
      showToast(tr.aiWriteDemo, "info", 6000)
    }

    if (!bullets.length) {
      throw new Error("Empty response")
    }

    // Quota is only consumed for a result the user can actually use.
    incrementUsage()
    updateCounter(counter, getRemainingUses())

    loading?.classList.add("hidden")
    loading?.setAttribute("aria-hidden", "true")
    form.setAttribute("aria-busy", "false")
    renderResult(result, bullets, form, descTextarea, mainBtn)

  } catch (err) {
    if (err.code === "REQUEST_CANCELLED" || err.code === "REQUEST_IN_PROGRESS") {
      if (form.isConnected) restoreForm()
      return
    }
    console.error("[AiWriter]", err.code ?? "", err.message)
    if (!form.isConnected) return
    restoreForm()
    showToast(err.status === 429 ? err.message : tr.aiWriteError, "error", 5000)
    requestAnimationFrame(() => form.querySelector(".ai-write-generate")?.focus())
  } finally {
    if (generateBtn) generateBtn.disabled = false
  }
}

// ─── Result Renderer ─────────────────────────────────────────────────────────

function renderResult(resultEl, bullets, form, descTextarea, mainBtn) {
  const tr = t()

  const bulletsHtml = bullets
    .map(b => `<li>${escapeHtml(b)}</li>`)
    .join("")

  resultEl.innerHTML = `
    <ul class="ai-write-bullets">${bulletsHtml}</ul>
    <div class="ai-write-result-actions">
      <button type="button" class="btn btn-ai btn-sm ai-write-use">${escapeHtml(tr.aiWriteUse)}</button>
      <button type="button" class="btn btn-soft btn-sm ai-write-retry">${escapeHtml(tr.aiWriteRetry)}</button>
    </div>
  `
  resultEl.classList.remove("hidden")
  resultEl.setAttribute("aria-hidden", "false")
  requestAnimationFrame(() => resultEl.focus({ preventScroll: true }))

  // "Use This" — insert bullets into textarea
  resultEl.querySelector(".ai-write-use")?.addEventListener("click", () => {
    const text = bullets.map(b => `• ${b}`).join("\n")
    descTextarea.value = text
    descTextarea.dispatchEvent(new Event("input", { bubbles: true }))

    // Close form
    form.classList.add("hidden")
    form.setAttribute("aria-hidden", "true")
    form.setAttribute("aria-busy", "false")
    resultEl.classList.add("hidden")
    resultEl.setAttribute("aria-hidden", "true")
    mainBtn.classList.remove("hidden")
    mainBtn.setAttribute("aria-expanded", "false")

    showToast(t().aiWriteUse, "success", 1500)
    descTextarea.focus({ preventScroll: true })
  })

  // "Try Again" — go back to form
  resultEl.querySelector(".ai-write-retry")?.addEventListener("click", () => {
    if (getRemainingUses() <= 0) {
      showToast(t().aiWriteLimitReached, "warn")
      return
    }
    resultEl.classList.add("hidden")
    resultEl.setAttribute("aria-hidden", "true")
    const fields = form.querySelector(".ai-write-fields")
    const actions = form.querySelector(".ai-write-actions")
    fields?.classList.remove("hidden")
    fields?.setAttribute("aria-hidden", "false")
    actions?.classList.remove("hidden")
    actions?.setAttribute("aria-hidden", "false")
    form.setAttribute("aria-busy", "false")
    form.querySelector('[data-ai="jobTitle"]')?.focus({ preventScroll: true })
  })
}

// ─── Counter Helper ──────────────────────────────────────────────────────────

function updateCounter(counterEl, remaining) {
  const tr = t()
  counterEl.textContent = `${remaining}/${MAX_DAILY} ${tr.aiWriteRemaining}`
  counterEl.classList.toggle("ai-write-counter--empty", remaining === 0)
}
