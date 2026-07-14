/**
 * Ai.js — AI Resume Analysis Client
 *
 * Sends resumeData + lang to /api/analyze-resume (the prompt is built
 * server-side) and renders the result into the AI panel.
 *
 * Safety: one request in flight at a time, the trigger buttons are disabled
 * while pending, and closing the panel aborts the request.
 */

"use strict"

import { escapeHtml, $id }      from "./Utils.js"
import { currentLang, t }       from "./I18n.js"
import { showToast }            from "./Ui.js"
import { openModal, closeModal, createFocusTrap, prepareModal } from "./Ui.js"
import { postJson, cancelRequest, isRequestPending } from "./ApiClient.js"
import { selectAiPayload } from "./Schema.js"
import { getResumeRevision } from "./StateCoordinator.js"

const ANALYZE_KEY = "/api/analyze-resume"

// ─── DOM Elements ─────────────────────────────────────────────────────────────

const getEl = {
  panel:      () => $id("aiPanel"),
  overlay:    () => $id("aiOverlay"),
  openBtn:    () => $id("aiBtn"),
  closeBtn:   () => $id("aiCloseBtn"),
  loading:    () => $id("aiLoading"),
  result:     () => $id("aiResult"),
  empty:      () => $id("aiEmpty"),
  analyzeBtn: () => $id("aiAnalyzeBtn"),
}

let focusTrap = null
let initialized = false

// ─── Panel Open / Close ───────────────────────────────────────────────────────

export function openAIPanel() {
  const panel   = getEl.panel()
  const overlay = getEl.overlay()
  const closeBtn = getEl.closeBtn()

  if (!panel) return

  if (!focusTrap) focusTrap = createFocusTrap(panel)
  focusTrap.activate()
  openModal(panel, overlay, closeBtn)
}

export function closeAIPanel() {
  const panel   = getEl.panel()
  const overlay = getEl.overlay()

  cancelRequest(ANALYZE_KEY, "AI panel closed") // pending result has no home
  setBusy(false)
  focusTrap?.deactivate()
  closeModal(panel, overlay, getEl.openBtn())
}

export function resetAIState() {
  cancelRequest(ANALYZE_KEY, "Resume session reset")
  setBusy(false)
  focusTrap?.deactivate()

  const loading = getEl.loading()
  const result = getEl.result()
  const empty = getEl.empty()
  loading?.classList.add("hidden")
  if (result) {
    result.replaceChildren()
    result.classList.add("hidden")
    result.removeAttribute("aria-live")
  }
  empty?.classList.remove("hidden")
  closeModal(getEl.panel(), getEl.overlay(), null)
}

function setBusy(busy) {
  const analyzeBtn = getEl.analyzeBtn()
  const openBtn = getEl.openBtn()
  if (analyzeBtn) analyzeBtn.disabled = busy
  openBtn?.setAttribute("aria-busy", String(busy))
  const reanalyze = $id("reanalyzeBtn")
  if (reanalyze) reanalyze.disabled = busy
}

// ─── Analyze ──────────────────────────────────────────────────────────────────

/**
 * Sends resumeData to the server and renders the analysis result.
 * Duplicate clicks abort the previous request instead of stacking.
 *
 * @param {object} resumeData — the current collected form data
 */
export async function analyzeResume(resumeData) {
  const loading = getEl.loading()
  const result  = getEl.result()
  const empty   = getEl.empty()

  const selected = selectAiPayload("analysis", resumeData, { mode: "strict" })
  const aiData = selected.data
  const meaningful = aiData && Boolean(
    aiData.role || aiData.summary || aiData.skills || aiData.education?.length ||
    aiData.experience?.length || aiData.projects?.length ||
    aiData.certifications?.length || aiData.languages?.length
  )
  if (!selected.ok || !meaningful) {
    showToast(t().toastAnalysisNeedsContent, "warn", 5000)
    return
  }

  const requestRevision = getResumeRevision()

  setBusy(true)

  loading?.classList.remove("hidden")
  result?.classList.add("hidden")
  empty?.classList.add("hidden")

  try {
    const { data } = await postJson(ANALYZE_KEY, {
      lang: currentLang,
      resumeData: aiData,
    }, { key: ANALYZE_KEY })

    if (requestRevision !== getResumeRevision()) {
      showToast(t().toastAnalysisStale, "info", 5000)
      return
    }
    renderAIResult(data)

  } catch (err) {
    loading?.classList.add("hidden")
    empty?.classList.remove("hidden")
    if (err.code === "REQUEST_CANCELLED") return // deliberate — no error UI
    if (err.code === "REQUEST_IN_PROGRESS") return // duplicate click — first request continues
    console.error("[AI]", err.code ?? "", err.message)
    showToast(err.status === 429 ? err.message : t().toastAnalysisError, "error", 5000)
  } finally {
    setBusy(isRequestPending(ANALYZE_KEY))
  }
}

// ─── Result Renderer ──────────────────────────────────────────────────────────

function renderAIResult(result) {
  const loading = getEl.loading()
  const resultEl = getEl.result()
  const empty   = getEl.empty()

  loading?.classList.add("hidden")
  empty?.classList.add("hidden")

  if (!resultEl) return

  const isAr = currentLang === "ar"
  const score = result.overallScore ?? 0
  const isDemo = result.mode === "demo"

  let scoreClass = "ai-score-circle--poor"
  if (score >= 80)      scoreClass = "ai-score-circle--great"
  else if (score >= 60) scoreClass = "ai-score-circle--good"

  const makeList = (items) =>
    items?.length
      ? `<ul>${items.map(s => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
      : ""

  const copyLabel = isAr ? "نسخ النص المحسّن" : "Copy improved text"

  const makeRewrites = (rewrites) => {
    if (!rewrites?.length) return ""
    return rewrites.map((r, i) => `
      <div class="ai-rewrite-card">
        <div class="ai-rewrite-before">
          <span class="ai-rewrite-label">${isAr ? "الأصلي:" : "Before:"}</span>
          <span class="ai-rewrite-text ai-rewrite-text--old">${escapeHtml(r.original)}</span>
        </div>
        <div class="ai-rewrite-after">
          <span class="ai-rewrite-label">${isAr ? "المحسّن:" : "After:"}</span>
          <span class="ai-rewrite-text ai-rewrite-text--new">${escapeHtml(r.improved)}</span>
        </div>
        <button type="button" class="btn btn-copy-rewrite" data-copy-idx="${i}">
          ${copyLabel}
        </button>
      </div>
    `).join("")
  }

  resultEl.innerHTML = `
    ${isDemo ? `
    <div class="ai-demo-notice" role="note">
      <strong>${isAr ? "وضع تجريبي" : "Demo mode"}</strong>
      <span>${isAr ? "هذه ملاحظات نموذجية وليست تحليلاً فعلياً لسيرتك. أضف مفتاح API لتفعيل التحليل." : "This is sample feedback, not a live analysis of your resume. Add the API key to enable analysis."}</span>
    </div>` : ""}

    ${isDemo ? "" : `
    <div class="ai-score-display">
      <div class="ai-score-circle ${scoreClass}" aria-label="${isAr ? "النتيجة" : "Score"}: ${score}%">
        ${score}%
      </div>
      <div class="ai-score-text">
        <strong>${isAr ? "النقاط الإجمالية" : "Overall Score"}</strong>
        <span>${escapeHtml(result.scoreComment || "")}</span>
      </div>
    </div>`}

    ${result.rewrites?.length ? `
    <div class="ai-section">
      <div class="ai-section-head ai-section-head--green">
        ${isAr ? "إعادة كتابة مقترحة — انسخ مباشرة" : "Suggested Rewrites — Copy & Paste"}
      </div>
      <div class="ai-section-body ai-rewrites-body">${makeRewrites(result.rewrites)}</div>
    </div>` : ""}

    ${result.strengths?.length ? `
    <div class="ai-section">
      <div class="ai-section-head ai-section-head--green">
        ${isAr ? "نقاط القوة" : "Strengths"}
      </div>
      <div class="ai-section-body">${makeList(result.strengths)}</div>
    </div>` : ""}

    ${result.improvements?.length ? `
    <div class="ai-section">
      <div class="ai-section-head ai-section-head--yellow">
        ${isAr ? "نقاط تحتاج تحسين" : "Needs Improvement"}
      </div>
      <div class="ai-section-body">${makeList(result.improvements)}</div>
    </div>` : ""}

    ${result.atsIssues?.length ? `
    <div class="ai-section">
      <div class="ai-section-head ai-section-head--blue">
        ${isAr ? "مشاكل ATS" : "ATS Issues"}
      </div>
      <div class="ai-section-body">${makeList(result.atsIssues)}</div>
    </div>` : ""}

    ${result.suggestions?.length ? `
    <div class="ai-section">
      <div class="ai-section-head ai-section-head--purple">
        ${isAr ? "اقتراحات عملية" : "Actionable Suggestions"}
      </div>
      <div class="ai-section-body">${makeList(result.suggestions)}</div>
    </div>` : ""}

    <button type="button" class="btn btn-ai-main ai-reanalyze" id="reanalyzeBtn">
      ${isAr ? "إعادة التحليل" : "Re-analyze"}
    </button>
  `

  // Copy buttons for rewrites
  resultEl.querySelectorAll(".btn-copy-rewrite").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.copyIdx)
      const text = result.rewrites?.[idx]?.improved
      if (!text) return
      navigator.clipboard.writeText(text).then(() => {
        btn.textContent = isAr ? "تم النسخ" : "Copied"
        setTimeout(() => { btn.textContent = copyLabel }, 2000)
      }).catch(() => {
        showToast(isAr ? "تعذر النسخ إلى الحافظة" : "Could not copy to clipboard", "error")
      })
    })
  })

  resultEl.classList.remove("hidden")

  // Re-analyze (result is re-rendered, so re-bind each time)
  $id("reanalyzeBtn")?.addEventListener("click", () => {
    resultEl.dispatchEvent(new CustomEvent("reanalyze", { bubbles: true }))
  })

  resultEl.setAttribute("aria-live", "polite")
}

// ─── Init ─────────────────────────────────────────────────────────────────────

export function initAIPanel() {
  if (initialized) return
  initialized = true

  prepareModal(getEl.panel())
  getEl.openBtn()?.addEventListener("click",  openAIPanel)
  getEl.closeBtn()?.addEventListener("click", closeAIPanel)
  getEl.overlay()?.addEventListener("click",  closeAIPanel)
}
