/**
 * AiWriter.js — AI Experience Description Generator
 *
 * Adds an inline "✦ Write with AI" button below each Experience description textarea.
 * Generates professional ATS-friendly bullet points using the server-side AI endpoint.
 * Usage is limited to 3 generations during the current memory-only session.
 */

"use strict"

import { escapeHtml, uid } from "./Utils.js"
import { currentLang, t } from "./I18n.js"
import { showToast } from "./Ui.js"
import { cancelRequest, postJson } from "./ApiClient.js"
import { AI_INPUT_LIMITS, ITEM_FIELDS } from "./Schema.js"

const WRITE_KEY = "/api/generate-description"

// ─── Daily Usage Limit ──────────────────────────────────────────────────────

const MAX_DAILY = 3
let volatileUsage = { date: "", count: 0 }

function comparableBullet(value) {
  return String(value || "")
    .replace(/^[\s\u2022*-]+/u, "")
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}%]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
}

export function mergeDescriptionBullets(existingValue, generatedBullets, maxLength) {
  if (typeof existingValue !== "string" || !Array.isArray(generatedBullets)) {
    return { status: "error", code: "invalid" }
  }
  const existingComparables = new Set(
    existingValue.split(/\r?\n/u).map(comparableBullet).filter(Boolean)
  )
  const generatedComparables = new Set()
  const appendable = []
  for (const bullet of generatedBullets) {
    if (typeof bullet !== "string") return { status: "error", code: "invalid" }
    const text = bullet.trim().replace(/^[\s\u2022*-]+/u, "").trim()
    const comparable = comparableBullet(text)
    if (!comparable) return { status: "error", code: "invalid" }
    if (existingComparables.has(comparable) || generatedComparables.has(comparable)) continue
    generatedComparables.add(comparable)
    appendable.push(`• ${text}`)
  }
  if (!appendable.length) return { status: "noop" }
  const separator = existingValue && !/\r?\n$/u.test(existingValue) ? "\n" : ""
  const value = `${existingValue}${separator}${appendable.join("\n")}`
  if (value.length > maxLength) return { status: "error", code: "too_long" }
  return { status: "success", value }
}

function todayKey() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function getUsageToday() {
  const today = todayKey()
  return volatileUsage.date === today ? volatileUsage.count : 0
}

function incrementUsage() {
  const today = todayKey()
  const count = getUsageToday() + 1
  volatileUsage = { date: today, count }
  return count
}

export function resetAiWriterState() {
  cancelRequest(WRITE_KEY, "Resume session reset")
  volatileUsage = { date: "", count: 0 }
  document.querySelectorAll(".ai-write-container").forEach(container => {
    container.querySelectorAll("input, textarea").forEach(input => { input.value = "" })
    container.querySelector(".ai-write-result")?.replaceChildren()
  })
}

function getRemainingUses() {
  return Math.max(0, MAX_DAILY - getUsageToday())
}

// ─── Create AI Write Button + Inline Form ────────────────────────────────────

/**
 * Creates the AI write button and inline form for an Experience card.
 * Preview updates flow through the textarea's bubbling `input`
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
        <input id="${jobTitleId}" type="text" class="ai-write-input" data-ai="jobTitle" maxlength="${AI_INPUT_LIMITS.jobTitle}" autocomplete="off"
               placeholder="${currentLang === "ar" ? "مثال: مهندس برمجيات" : "e.g. Software Engineer"}" />
      </div>
      <div class="field">
        <label for="${achievementId}">${escapeHtml(tr.aiWriteAchievement)}</label>
        <input id="${achievementId}" type="text" class="ai-write-input" data-ai="achievement" maxlength="${AI_INPUT_LIMITS.achievement}" autocomplete="off"
               placeholder="${currentLang === "ar" ? "مثال: بنيت نظام إدارة محتوى" : "e.g. Built a CMS from scratch"}" />
      </div>
      <div class="field">
        <label for="${yearsId}">${escapeHtml(tr.aiWriteYears)}</label>
        <input id="${yearsId}" type="text" class="ai-write-input" data-ai="years" maxlength="${AI_INPUT_LIMITS.years}" autocomplete="off"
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
    <div class="ai-write-message hidden" role="status" aria-live="polite" aria-atomic="true"></div>
    <div class="ai-write-result hidden" role="region" aria-live="polite" aria-atomic="true"
         aria-label="${escapeHtml(tr.aiWriteBtn)}" aria-hidden="true" tabindex="-1"></div>
  `
  container.appendChild(form)

  // User-controlled titles must be assigned as a DOM property, never parsed
  // inside an HTML attribute. This also protects legacy/shared resume titles.
  const initialJobTitle = form.querySelector('[data-ai="jobTitle"]')
  if (initialJobTitle) initialJobTitle.value = titleInput?.value || ""

  const setState = (state, { message = "", tone = "info" } = {}) => {
    const fields = form.querySelector(".ai-write-fields")
    const actions = form.querySelector(".ai-write-actions")
    const loading = form.querySelector(".ai-write-loading")
    const result = form.querySelector(".ai-write-result")
    const status = form.querySelector(".ai-write-message")
    const generate = form.querySelector(".ai-write-generate")
    const closed = state === "closed"
    const editing = ["editing", "needs_input", "error"].includes(state)
    form.dataset.state = state
    form.classList.toggle("hidden", closed)
    form.setAttribute("aria-hidden", String(closed))
    form.setAttribute("aria-busy", String(state === "loading"))
    btn.classList.toggle("hidden", !closed)
    btn.setAttribute("aria-expanded", String(!closed))
    fields?.classList.toggle("hidden", !editing)
    actions?.classList.toggle("hidden", !editing)
    loading?.classList.toggle("hidden", state !== "loading")
    loading?.setAttribute("aria-hidden", String(state !== "loading"))
    result?.classList.toggle("hidden", state !== "result")
    result?.setAttribute("aria-hidden", String(state !== "result"))
    status?.classList.toggle("hidden", !message)
    status?.classList.toggle("ai-write-message--error", tone === "error")
    if (status) status.textContent = message
    if (generate) generate.disabled = state === "loading"
  }
  setState("closed")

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
    setState("editing")
    form.querySelector('[data-ai="jobTitle"]')?.focus()
  })

  // Cancel
  form.querySelector(".ai-write-cancel")?.addEventListener("click", () => {
    cancelRequest(WRITE_KEY, "Writer closed")
    setState("closed")
    btn.focus()
  })

  // Generate
  form.querySelector(".ai-write-generate")?.addEventListener("click", () => {
    handleGenerate(form, descTextarea, counter, setState)
  })

  return container
}

// ─── Generate Handler ────────────────────────────────────────────────────────

async function handleGenerate(form, descTextarea, counter, setState) {
  const tr = t()
  const jobTitle    = form.querySelector('[data-ai="jobTitle"]')?.value?.trim()
  const achievement = form.querySelector('[data-ai="achievement"]')?.value?.trim()
  const years       = form.querySelector('[data-ai="years"]')?.value?.trim()
  const existingDescription = descTextarea.value.trim()

  if (!jobTitle) {
    showToast(tr.aiWriteJobTitle, "warn")
    form.querySelector('[data-ai="jobTitle"]')?.focus()
    return
  }

  const result   = form.querySelector(".ai-write-result")
  setState("loading")
  requestAnimationFrame(() => form.querySelector(".ai-write-loading")?.focus({ preventScroll: true }))

  try {
    const { data } = await postJson(WRITE_KEY, {
      lang: currentLang,
      descInput: { jobTitle, existingDescription, achievement, years },
    }, { key: WRITE_KEY })

    const bullets = Array.isArray(data.bullets) ? data.bullets : []

    // The card may have been removed while the request was pending —
    // don't render into a detached DOM and don't charge the daily quota.
    if (!descTextarea.isConnected || !form.isConnected) return

    if (descTextarea.value.trim() !== existingDescription) {
      setState("editing", { message: tr.aiWriteStale })
      return
    }

    if (data.state === "needs_input") {
      setState("needs_input", { message: data.message || tr.aiWriteNeedsInput })
      return
    }

    if (data.state !== "ready" || !bullets.length) throw new Error("Invalid Writer response")

    // Quota is only consumed for a result the user can actually use.
    renderResult(result, bullets, form, descTextarea, setState)
    if (!result?.querySelector(".ai-write-use") || !result.querySelector(".ai-write-retry")) {
      throw new Error("Writer result controls are unavailable")
    }
    setState("result")
    incrementUsage()
    updateCounter(counter, getRemainingUses())

  } catch (err) {
    if (err.code === "REQUEST_CANCELLED" || err.code === "REQUEST_IN_PROGRESS") {
      if (form.isConnected && form.dataset.state !== "closed") setState("editing")
      return
    }
    console.error("[AiWriter]", err.code ?? "", err.message)
    if (!form.isConnected) return
    const rejectedOutput = ["AI_PROVIDER_UNGROUNDED_RESPONSE", "AI_PROVIDER_UNCHANGED_RESPONSE"].includes(err.code)
    const safeMessage = rejectedOutput ? tr.aiWriteNeedsInput : tr.aiWriteError
    setState("error", { message: safeMessage, tone: "error" })
    showToast(err.status === 429 ? err.message : safeMessage, "error", 5000)
    requestAnimationFrame(() => form.querySelector(".ai-write-generate")?.focus())
  }
}

// ─── Result Renderer ─────────────────────────────────────────────────────────

function renderResult(resultEl, bullets, form, descTextarea, setState) {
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
  requestAnimationFrame(() => resultEl.focus({ preventScroll: true }))

  // "Use This" — insert bullets into textarea
  resultEl.querySelector(".ai-write-use")?.addEventListener("click", () => {
    let originalValue
    try {
      originalValue = descTextarea.value
      const textareaLimit = descTextarea.maxLength > 0 ? descTextarea.maxLength : ITEM_FIELDS.experience.desc.max
      const merge = mergeDescriptionBullets(originalValue, bullets, Math.min(textareaLimit, ITEM_FIELDS.experience.desc.max))
      if (merge.status === "noop") {
        setState("result", { message: t().aiWriteNothingNew })
        showToast(t().aiWriteNothingNew, "info", 5000)
        return
      }
      if (merge.status !== "success") {
        const message = merge.code === "too_long" ? t().aiWriteMergeTooLong : t().aiWriteMergeError
        setState("result", { message, tone: "error" })
        showToast(message, "error", 5000)
        return
      }
      descTextarea.value = merge.value
      descTextarea.dispatchEvent(new Event("input", { bubbles: true }))
    } catch {
      try {
        if (typeof originalValue === "string") descTextarea.value = originalValue
      } catch { /* Preserve the recoverable UI even if the detached control rejects restoration. */ }
      console.error("[AiWriter]", "MERGE_FAILED")
      setState("result", { message: t().aiWriteMergeError, tone: "error" })
      showToast(t().aiWriteMergeError, "error", 5000)
      return
    }

    // Close form
    setState("closed")

    showToast(t().aiWriteUse, "success", 1500)
    descTextarea.focus({ preventScroll: true })
  })

  // "Try Again" — go back to form
  resultEl.querySelector(".ai-write-retry")?.addEventListener("click", () => {
    if (getRemainingUses() <= 0) {
      showToast(t().aiWriteLimitReached, "warn")
      return
    }
    setState("editing")
    form.querySelector('[data-ai="jobTitle"]')?.focus({ preventScroll: true })
  })
}

// ─── Counter Helper ──────────────────────────────────────────────────────────

function updateCounter(counterEl, remaining) {
  const tr = t()
  counterEl.textContent = `${remaining}/${MAX_DAILY} ${tr.aiWriteRemaining}`
  counterEl.classList.toggle("ai-write-counter--empty", remaining === 0)
}
