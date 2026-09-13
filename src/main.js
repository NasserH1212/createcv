/**
 * main.js — Application Entry Point
 *
 * Wires all modules together. This file should remain thin:
 * - Import modules
 * - Initialize event listeners
 * - Orchestrate data flow between form → preview → session cleanup
 *
 * No business logic lives here. Each module owns its domain.
 */

"use strict"

import { $id, $all, debounce, splitComma } from "./modules/Utils.js"
import { normalizeResumeState, hasResumeContent } from "./modules/Schema.js"
import { t, currentLang, setLang }       from "./modules/I18n.js"
import { showToast, showConfirm, updateATSBar, openModal, closeModal, createFocusTrap } from "./modules/Ui.js"
import { clearData } from "./modules/Storage.js"
import { postJson, cancelRequest, cancelAllRequests } from "./modules/ApiClient.js"
import {
  markResumeChanged,
  captureResumeSnapshot,
  getSnapshotConflicts,
  resetResumeStateCoordinator,
} from "./modules/StateCoordinator.js"
import { renderFullPreview, invalidatePreviewCache } from "./modules/Preview.js"
import { calculateATSScore }             from "./modules/Ats.js"
import { exportPDF }                     from "./modules/Pdf.js"
import { initAIPanel, analyzeResume, closeAIPanel, resetAIState } from "./modules/Ai.js"
import { initShare, decodeShareLink }    from "./modules/Share.js"
import { initJobTailor, tailorResume, closeTailorModal, resetJobTailorState } from "./modules/JobTailor.js"
import { resetAiWriterState } from "./modules/AiWriter.js"
import { hasCompletedOnboarding, initOnboarding } from "./modules/Onboarding.js"
import { getTheme, initTheme }           from "./modules/Theme.js"
import { initValidation, validateExportReadiness, resetValidationState } from "./modules/Validation.js"
import {
  createEducation, createExperience, createProject, createCertification, createLanguageItem,
  getEducationData, getExperienceData, getProjectsData, getCertificationsData, getLanguagesData,
  rebuildDynamicLabels, loadSampleCards,
} from "./modules/form.js"

// ─── Static Input Elements ────────────────────────────────────────────────────

const inputs = {
  name:        $id("fullName"),
  role:        $id("targetRole"),
  email:       $id("email"),
  phone:       $id("phone"),
  location:    $id("location"),
  linkedin:    $id("linkedin"),
  github:      $id("github"),
  summary:     $id("summary"),
  skills:      $id("skills"),
  profileType: $id("profileType"),
}

const templateSelect  = $id("templateSelect")
const resumePreview   = $id("resumePreview")
const atsBar          = $id("atsBar")
const atsValue        = $id("atsValue")
const atsHint         = $id("atsHint")
const scoreBox        = document.querySelector(".score-box")

let isSharedView = false

// ─── State Collector ──────────────────────────────────────────────────────────

/**
 * Collects the full current resume state from all inputs and dynamic sections.
 * This is the single source of truth for state.
 * @returns {object}
 */
function getState() {
  return {
    name:        inputs.name?.value        ?? "",
    role:        inputs.role?.value        ?? "",
    email:       inputs.email?.value       ?? "",
    phone:       inputs.phone?.value       ?? "",
    location:    inputs.location?.value    ?? "",
    linkedin:    inputs.linkedin?.value    ?? "",
    github:      inputs.github?.value      ?? "",
    summary:     inputs.summary?.value     ?? "",
    skills:      inputs.skills?.value      ?? "",
    profileType: inputs.profileType?.value ?? "experienced",
    lang:        currentLang,
    template:    templateSelect?.value     ?? "classic",
    education:       getEducationData(),
    experience:      getExperienceData(),
    projects:        getProjectsData(),
    certifications:  getCertificationsData(),
    languages:       getLanguagesData(),
  }
}

// ─── Progress Bar ─────────────────────────────────────────────────────────────

const progressBar      = $id("progressBar")
const progressValue    = $id("progressValue")
const progressHintText = $id("progressHintText")
const progressChecklist = $id("progressChecklist")
const progressLabel    = $id("progressLabel")

/**
 * Calculates resume completion and returns { percent, checks, hint }.
 * Each section has a weight — total = 100%.
 */
function calculateProgress(state) {
  const tr = t()

  const isGraduate = state.profileType === "graduate"
  const careerCheck = isGraduate
    ? {
        key: "projects",
        label: tr.progressProjects,
        done: state.projects?.some(item => item?.name || item?.desc) || false,
      }
    : {
        key: "experience",
        label: tr.progressExperience,
        done: state.experience?.some(item => item?.title || item?.company) || false,
      }

  const checks = [
    { key: "name",       label: tr.progressName,       done: !!state.name?.trim() },
    { key: "role",       label: tr.progressRole,       done: !!state.role?.trim() },
    { key: "summary",    label: tr.progressSummary,    done: (state.summary?.trim().length || 0) >= 20 },
    { key: "education",  label: tr.progressEducation,  done: state.education?.some(item => item?.degree || item?.university) || false },
    careerCheck,
    { key: "skills",     label: tr.progressSkills,     done: splitComma(state.skills ?? "").length >= 3 },
  ]

  const doneCount = checks.filter(c => c.done).length
  const percent = Math.round((doneCount / checks.length) * 100)

  // Smart hint — suggest next incomplete section
  let hint = tr.progressHintComplete
  if (!checks[0].done || !checks[1].done) hint = tr.progressHintStart
  else if (!checks[2].done) hint = tr.progressHintSummary
  else if (!checks[3].done) hint = tr.progressHintEducation
  else if (!checks[4].done) hint = isGraduate ? tr.progressHintProjects : tr.progressHintExperience
  else if (!checks[5].done) hint = tr.progressHintSkills
  else if (percent < 100)   hint = tr.progressHintAlmost

  return { percent, checks, hint, doneCount }
}

function updateProgressBar(state) {
  const { percent, checks, hint, doneCount } = calculateProgress(state)
  const tr = t()

  // Update label
  if (progressLabel) progressLabel.textContent = tr.progressLabel

  // Update percentage
  if (progressValue) {
    progressValue.textContent = `${doneCount}/${checks.length}`
    progressValue.className = "progress-value" + (
      percent >= 80 ? " progress-value--great" :
      percent >= 50 ? " progress-value--good" :
      " progress-value--poor"
    )
  }

  // Update bar
  if (progressBar) {
    progressBar.style.width = `${percent}%`
    progressBar.className = "progress-fill" + (
      percent >= 80 ? " progress-fill--great" :
      percent >= 50 ? " progress-fill--good" :
      " progress-fill--poor"
    )
  }

  // Update hint
  if (progressHintText) progressHintText.textContent = hint

  // Update checklist
  if (progressChecklist) {
    progressChecklist.innerHTML = checks.map(c =>
      `<span class="progress-check ${c.done ? "progress-check--done" : "progress-check--pending"}">${c.done ? "✓" : "○"} ${c.label}</span>`
    ).join("")
  }
}

// ─── Core Update Cycle ────────────────────────────────────────────────────────

/**
 * Main render cycle: collect state → render preview → update ATS bar → update progress.
 * Called on every user input (debounced).
 */
function updateAll() {
  const state = getState()
  renderFullPreview(state)
  const score = calculateATSScore(state)
  updateATSBar(score, atsBar, atsValue, atsHint, scoreBox)
  updateProgressBar(state)
}

// Debounce coalesces bursts of keystrokes; rAF aligns the DOM write to the
// next frame so typing never forces mid-frame layout.
const updateAllDebounced = debounce(() => requestAnimationFrame(updateAll), 120)

function handleStateMutation(changedPaths = ["*"]) {
  const paths = Array.isArray(changedPaths) ? changedPaths : ["*"]
  markResumeChanged(paths)
  cancelRequest("/api/analyze-resume", "Resume changed")
  cancelRequest("/api/tailor-resume", "Resume changed")
  updateAllDebounced()
}

// ─── Template ─────────────────────────────────────────────────────────────────

function applyTemplate(name) {
  if (!resumePreview) return
  resumePreview.classList.remove("template-classic", "template-executive", "template-minimal")
  resumePreview.classList.add(`template-${name}`)
}

// ─── Language Switch ──────────────────────────────────────────────────────────

/**
 * Updates all static UI text and rebuilds dynamic card labels.
 * @param {"en"|"ar"} lang
 */
function applyTranslation(lang) {
  setLang(lang)
  const tr = t()

  // Update all elements that have a matching i18n key as their ID
  const staticIds = [
    "brandSubtitle","heroBadge","heroTitle","heroDescription",
    "heroFeature1","heroFeature2","heroFeature3","heroFeature4","heroFeature5",
    "statTemplates","statFree","statAI",
    "editorEyebrow","editorTitle","editorSubtitle","previewTitle","previewSubtitle",
    "liveBadgeLabel","privacyLinkLabel","termsLinkLabel",
    "atsLabel","atsHint",
    "sectionPersonal","sectionEducation","sectionExperience","sectionProjects",
    "sectionCertifications","sectionSkillsLanguages",
    "personalSectionHint","educationSectionHint","experienceSectionHint",
    "projectsSectionHint","certificationsSectionHint","skillsSectionHint",
    "educationEmptyTitle","educationEmptyText","experienceEmptyTitle","experienceEmptyText",
    "projectsEmptyTitle","projectsEmptyText","certificationsEmptyTitle","certificationsEmptyText",
    "navPersonal","navEducation","navExperience","navProjects","navSkills",
    "labelEmail","labelPhone",
    "labelLocation","labelProfileType","labelLinkedin","labelGithub",
    "labelSummary","summaryHint","labelSkills","skillsHint",
    "labelLanguages","languagesHint",
    "cvSummaryHeading","cvEducationHeading","cvExperienceHeading",
    "cvProjectsHeading","cvSkillsHeading","cvCertificationsHeading","cvLanguagesHeading",
    "aiPanelTitle","aiLoadingText","aiEmptyText","aiEmptyDescription",
    "tailorActionLabel","shareActionLabel","aiActionLabel","exportActionLabel",
    "sampleMenuLabel","clearMenuLabel",
    "sharedViewTitle","sharedViewDescription","wizardPrivacyNote",
    "skipLinkLabel","exitSharedBtnLabel","makeCopyBtnLabel",
    "previewZoomOutLabel","previewZoomInLabel",
    "shareNativeLabel","shareEmailLabel",
    "validationSummaryTitle","validationSummaryMessage","requiredFieldsNoteText",
  ]

  staticIds.forEach(id => {
    const el = $id(id)
    if (el && tr[id] !== undefined) el.textContent = tr[id]
  })

  const structuredLabelMap = {
    labelFullNameText: "labelFullName",
    labelTargetRoleText: "labelTargetRole",
  }
  Object.entries(structuredLabelMap).forEach(([id, key]) => {
    if ($id(id)) $id(id).textContent = tr[key]
  })

  // Placeholder updates
  const placeholderMap = {
    name:       "fullNamePlaceholder",
    role:       "targetRolePlaceholder",
    email:      "emailPlaceholder",
    phone:      "phonePlaceholder",
    location:   "locationPlaceholder",
    summary:    "summaryPlaceholder",
    skills:     "skillsPlaceholder",
  }
  Object.entries(placeholderMap).forEach(([inputKey, trKey]) => {
    if (inputs[inputKey]) inputs[inputKey].placeholder = tr[trKey]
  })

  // Button text updates — always target the label SPAN, never the button
  // itself, so embedded SVG icons survive language switches.
  const buttonMap = {
    addEducationBtnLabel:    "addEducation",
    addExperienceBtnLabel:   "addExperience",
    addProjectBtnLabel:      "addProject",
    addCertificationBtnLabel:"addCertification",
    addLanguageBtnLabel:     "addLanguage",
    aiAnalyzeBtn:            "analyzeBtn", // no icon inside — safe
  }
  Object.entries(buttonMap).forEach(([id, trKey]) => {
    const el = $id(id)
    if (el) el.textContent = tr[trKey]
  })

  // Repeated "Add" buttons need names that say WHAT they add.
  const addButtonAria = {
    addEducationBtn:     tr.addEducationAria,
    addExperienceBtn:    tr.addExperienceAria,
    addProjectBtn:       tr.addProjectAria,
    addCertificationBtn: tr.addCertificationAria,
    addLanguageBtn:      tr.addLanguageAria,
  }
  Object.entries(addButtonAria).forEach(([id, label]) => {
    if (label) $id(id)?.setAttribute("aria-label", label)
  })

  const templateLabels = [tr.templateClassic, tr.templateExecutive, tr.templateMinimal]
  Array.from(templateSelect?.options ?? []).forEach((option, index) => {
    if (templateLabels[index]) option.textContent = templateLabels[index]
  })

  const profileOptions = inputs.profileType?.options
  if (profileOptions?.[0]) profileOptions[0].textContent = tr.profileGraduate
  if (profileOptions?.[1]) profileOptions[1].textContent = tr.profileExperienced

  const accessibleLabels = {
    tailorBtn: tr.actionTailor,
    shareBtn: tr.actionShare,
    pdfBtn: tr.actionExport,
    aiBtn: tr.actionAI,
    themeToggle: tr.actionTheme,
    moreMenuBtn: tr.actionMore,
    mobilePreviewClose: tr.previewClose,
    previewZoomOut: tr.previewZoomOutLabel,
    previewZoomReset: tr.previewZoomFitLabel,
    previewZoomIn: tr.previewZoomInLabel,
    shareNative: tr.shareNativeLabel,
    shareEmail: tr.shareEmailLabel,
  }
  Object.entries(accessibleLabels).forEach(([id, label]) => {
    $id(id)?.setAttribute("aria-label", label)
  })

  const selectorLabels = {
    ".topbar-actions": tr.resumeToolsLabel,
    ".lang-switch": tr.languageSelectionLabel,
    ".editor-panel": tr.editorRegionLabel,
    ".quality-overview": tr.qualityOverviewLabel,
    "#progressChecklist": tr.essentialsLabel,
    ".section-nav": tr.sectionsNavLabel,
    "#resumePreview": tr.resumeDocumentLabel,
    "#cvContact": tr.contactInfoLabel,
    "#languagesContainer": tr.languagesListLabel,
    ".footer-links": tr.footerLinksLabel,
  }
  Object.entries(selectorLabels).forEach(([selector, label]) => {
    document.querySelector(selector)?.setAttribute("aria-label", label)
  })

  templateSelect?.setAttribute("aria-label", tr.templateSelectLabel)
  $id("aiCloseBtn")?.setAttribute("aria-label", tr.closeAiLabel)
  $id("tailorCloseBtn")?.setAttribute("aria-label", tr.closeTailorLabel)
  $id("shareCloseBtn")?.setAttribute("aria-label", tr.closeShareLabel)
  const previewCloseLabel = $id("mobilePreviewCloseLabel")
  if (previewCloseLabel) previewCloseLabel.textContent = tr.previewClose

  // Direction & lang attribute
  document.documentElement.lang = lang
  document.documentElement.dir  = lang === "ar" ? "rtl" : "ltr"
  if (mobilePreviewVisible) {
    document.querySelector(".preview-panel")?.setAttribute("aria-label", tr.previewRegionLabel)
  }

  // Language toggle button states
  $all(".lang-btn").forEach(btn => {
    const isActive = btn.dataset.lang === lang
    btn.classList.toggle("active", isActive)
    btn.setAttribute("aria-pressed", String(isActive))
  })

  // Rebuild dynamic card labels
  rebuildDynamicLabels()
  updateThemeControl()
  const mobilePreviewLabel = $id("mobilePreviewLabel")
  if (mobilePreviewLabel) {
    mobilePreviewLabel.textContent = mobilePreviewVisible ? tr.previewToggleHide : tr.previewToggleShow
  }
  applyPreviewZoom(previewZoom)
}

function updateThemeControl() {
  const theme = getTheme()
  const tr = t()
  const toggle = $id("themeToggle")
  const label = $id("themeLabel")
  if (label) label.textContent = theme === "dark" ? tr.themeLight : tr.themeDark
  // Semantics shared with Theme.js: pressed = dark mode is active.
  toggle?.setAttribute("aria-pressed", String(theme === "dark"))
  toggle?.setAttribute("title", theme === "dark" ? tr.themeLight : tr.themeDark)
}

// ─── Data Load/Restore ────────────────────────────────────────────────────────

/**
 * Restores state from an explicit share-link payload.
 * @param {object} data
 */
function restoreState(data, onCardChange = handleStateMutation) {
  // One normalization path for stored data, share links, and legacy shapes.
  const { state: norm, issues } = normalizeResumeState(data)
  if (issues.length) console.warn("[Restore] Data adjusted during normalization:", issues)

  const simpleKeys = ["name","role","email","phone","location","linkedin","github","summary","skills"]
  simpleKeys.forEach(key => {
    if (inputs[key]) inputs[key].value = norm[key] ?? ""
  })
  if (inputs.profileType) inputs.profileType.value = norm.profileType

  if (templateSelect) {
    templateSelect.value = norm.template
    applyTemplate(norm.template)
  }
  applyTranslation(norm.lang)

  norm.education.forEach(item      => createEducation(item, onCardChange))
  norm.experience.forEach(item     => createExperience(item, onCardChange))
  norm.projects.forEach(item       => createProject(item, onCardChange))
  norm.certifications.forEach(item => createCertification(item, onCardChange))
  norm.languages.forEach(l         => createLanguageItem(l.language, l.level, onCardChange))
}

// ─── Mobile Preview Toggle ────────────────────────────────────────────────────

let mobilePreviewVisible = false
let setMobilePreviewVisibility = () => {}

// A4 paper is 210mm ≈ 794px at 96dpi. The mobile preview scales the paper
// continuously to fit the viewport instead of jumping between breakpoint
// steps, with a floor that keeps 11pt body text legible; below the floor
// the preview pans horizontally rather than shrinking further.
const PREVIEW_ZOOM_LEVELS = [72, 85, 100]
let previewZoom = 85
let previewZoomUserSet = false

function defaultPreviewZoom() {
  return window.innerWidth < 1200 ? 72 : 85
}

function applyPreviewZoom(value, { user = false } = {}) {
  const shell = document.querySelector(".preview-shell")
  if (!shell) return
  const next = PREVIEW_ZOOM_LEVELS.includes(value) ? value : defaultPreviewZoom()
  PREVIEW_ZOOM_LEVELS.forEach(level => shell.classList.remove(`preview-zoom--${level}`))
  shell.classList.add(`preview-zoom--${next}`)
  previewZoom = next
  if (user) previewZoomUserSet = true

  const label = $id("previewZoomLabel")
  if (label) label.textContent = `${t().previewZoomFitLabel} · ${next}%`
  const index = PREVIEW_ZOOM_LEVELS.indexOf(next)
  const outButton = $id("previewZoomOut")
  const inButton = $id("previewZoomIn")
  if (outButton) outButton.disabled = index <= 0
  if (inButton) inButton.disabled = index >= PREVIEW_ZOOM_LEVELS.length - 1
}

function initPreviewZoomControls() {
  $id("previewZoomOut")?.addEventListener("click", () => {
    const index = Math.max(0, PREVIEW_ZOOM_LEVELS.indexOf(previewZoom) - 1)
    applyPreviewZoom(PREVIEW_ZOOM_LEVELS[index], { user: true })
  })
  $id("previewZoomIn")?.addEventListener("click", () => {
    const index = Math.min(PREVIEW_ZOOM_LEVELS.length - 1, PREVIEW_ZOOM_LEVELS.indexOf(previewZoom) + 1)
    applyPreviewZoom(PREVIEW_ZOOM_LEVELS[index], { user: true })
  })
  $id("previewZoomReset")?.addEventListener("click", () => {
    previewZoomUserSet = false
    applyPreviewZoom(defaultPreviewZoom())
  })
  applyPreviewZoom(defaultPreviewZoom())
}

function initMobilePreviewToggle() {
  const toggleBtn    = $id("mobilePreviewToggle")
  const label        = $id("mobilePreviewLabel")
  const closeBtn     = $id("mobilePreviewClose")
  const previewPanel = document.querySelector(".preview-panel")
  if (!toggleBtn || !previewPanel) return

  // On mobile the preview is a full-screen dialog and uses the shared modal
  // system (focus trap, inert background, scroll lock, focus restoration).
  // On desktop it is ordinary page content, so every dialog attribute must
  // be removed again on close.
  const focusTrap = createFocusTrap(previewPanel)

  setMobilePreviewVisibility = visible => {
    mobilePreviewVisible = visible
    document.body.classList.toggle("mobile-preview-open", visible)
    toggleBtn.setAttribute("aria-expanded", String(visible))
    if (label) label.textContent = visible ? t().previewToggleHide : t().previewToggleShow

    if (visible) {
      previewPanel.setAttribute("role", "dialog")
      previewPanel.setAttribute("aria-modal", "true")
      previewPanel.setAttribute("aria-label", t().previewRegionLabel)
      openModal(previewPanel, null, closeBtn ?? previewPanel, "preview-panel--mobile-visible")
      focusTrap.activate()
      if (!previewZoomUserSet) applyPreviewZoom(defaultPreviewZoom())
    } else {
      focusTrap.deactivate()
      closeModal(previewPanel, null, toggleBtn, "preview-panel--mobile-visible")
      // Restore plain-content semantics for desktop layouts.
      previewPanel.setAttribute("role", "region")
      previewPanel.removeAttribute("aria-modal")
      previewPanel.removeAttribute("aria-label")
      previewPanel.setAttribute("aria-labelledby", "previewTitle")
      previewPanel.removeAttribute("aria-hidden")
      previewPanel.inert = false
      previewPanel.removeAttribute("inert")
    }
  }

  initPreviewZoomControls()
  toggleBtn.addEventListener("click", () => setMobilePreviewVisibility(!mobilePreviewVisible))
  closeBtn?.addEventListener("click", () => setMobilePreviewVisibility(false))
  window.addEventListener("resize", debounce(() => {
    if (!previewZoomUserSet) applyPreviewZoom(defaultPreviewZoom())
  }, 150))

  // Leaving the mobile breakpoint while the dialog is open must release
  // the scroll lock and modal isolation.
  const wideViewport = window.matchMedia("(min-width: 960px)")
  wideViewport.addEventListener?.("change", event => {
    if (event.matches && mobilePreviewVisible) setMobilePreviewVisibility(false)
  })
}

// ─── Escape Key Handler ───────────────────────────────────────────────────────
// Single unified handler — no duplicate listeners.

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return
  const aiPanel     = $id("aiPanel")
  const shareModal  = $id("shareModal")
  const tailorModal = $id("tailorModal")
  // Confirm dialog handles its own Escape key internally — no need to handle it here
  if (mobilePreviewVisible)                              { setMobilePreviewVisibility(false); return }
  if (aiPanel?.classList.contains("open"))           { closeAIPanel(); return }
  if (!tailorModal?.classList.contains("hidden"))     { closeTailorModal(); return }
  if (!shareModal?.classList.contains("hidden"))      { $id("shareCloseBtn")?.click(); return }
})

// ─── Onboarding AI Helper ─────────────────────────────────────────────────────

async function handleOnboardingAI(data) {
  const { name, role, profileType, lang } = data

  if (!role?.trim()) {
    handleOnboardingScratch(data)
    showToast(lang === "ar" ? "أضف المسمى الوظيفي أولاً لاستخدام اقتراحات الذكاء الاصطناعي." : "Add a target role before using AI suggestions.", "info")
    return
  }

  // Fill basic fields immediately
  if (inputs.name && name) inputs.name.value = name
  if (inputs.role && role) inputs.role.value = role
  if (inputs.profileType) inputs.profileType.value = profileType

  applyTranslation(lang)
  showToast(lang === "ar" ? "جاري إنشاء محتوى بالذكاء الاصطناعي..." : "AI is generating your starter content...", "info", 4000)

  // Snapshot the destination fields so a slow response can never
  // silently overwrite text the user typed while waiting.
  const starterSnapshot = captureResumeSnapshot(getState(), ["summary", "skills"])

  // Record the non-AI onboarding changes before starting the network call.
  markResumeChanged(["name", "role", "profileType", "lang"])
  updateAll()

  try {
    const { data: result } = await postJson("/api/generate-onboarding", {
      lang,
      onboardingData: { role, profileType },
    }, { key: "/api/generate-onboarding" })

    const conflicts = new Set(getSnapshotConflicts(starterSnapshot, getState()))
    let skippedAny = false
    if (inputs.summary && result.summary) {
      if (!conflicts.has("summary")) inputs.summary.value = result.summary
      else skippedAny = true
    }
    if (inputs.skills && result.skills) {
      if (!conflicts.has("skills")) inputs.skills.value = result.skills
      else skippedAny = true
    }

    updateSummaryCounter()
    updateAll()

    if (skippedAny) {
      showToast(t().onboardingAiSkipped, "info", 6000)
    } else {
      const onboardingMessage = result.mode === "demo"
        ? (lang === "ar" ? "اقتراح تجريبي: استبدل كل نص بين أقواس بمعلوماتك الموثقة." : "Demo suggestion: replace every bracketed detail with verified information.")
        : (lang === "ar" ? "تم اقتراح ملخص ومهارات أولية. راجعهما وعدّلهما قبل الاستخدام." : "Starter summary and skills suggested. Review and edit them before use.")
      showToast(onboardingMessage, result.mode === "demo" ? "info" : "success", 6000)
    }

  } catch (err) {
    if (err?.code === "REQUEST_CANCELLED") return
    console.error("[Onboarding AI]", err)
    updateAll()
    showToast(t().toastAnalysisError, "error")
  }
}

function handleOnboardingScratch(data) {
  const { name, role, profileType, lang } = data

  if (inputs.name && name) inputs.name.value = name
  if (inputs.role && role) inputs.role.value = role
  if (inputs.profileType) inputs.profileType.value = profileType

  applyTranslation(lang)

  updateAll()
  showToast(lang === "ar" ? "مرحباً! ابدأ بملء بياناتك" : "Welcome! Start filling in your details.", "success")
}

function clearEditorFields() {
  Object.values(inputs).forEach(input => {
    if (input) input.value = ""
  })
  if (inputs.profileType) inputs.profileType.value = "experienced"
  ;["educationContainer", "experienceContainer", "projectsContainer", "certificationsContainer", "languagesContainer"]
    .forEach(id => {
      const container = $id(id)
      if (container) container.innerHTML = ""
    })
}

/**
 * Finishes an open onboarding flow without retaining its form/profile state.
 * The pre-existing completion preference is restored because a session reset
 * must not silently count an interrupted wizard as completed.
 */
function closeOnboardingForReset() {
  const overlay = $id("onboardingOverlay")
  if (!overlay || overlay.classList.contains("hidden")) return

  const name = $id("wizardName")
  const role = $id("wizardRole")
  if (name) name.value = ""
  if (role) role.value = ""

  // Reset the sensitive profile choice before Onboarding releases its focus
  // trap, document listener, and closure state through its normal finish path.
  overlay.querySelector('[data-profile="experienced"]')?.click()

  const key = "createcv_onboarded"
  let preference = null
  let preferenceReadable = false
  try {
    preference = localStorage.getItem(key)
    preferenceReadable = true
  } catch {
    // The wizard already tolerates storage being unavailable.
  }

  $id("wizardSkipBtn")?.click()

  if (!preferenceReadable) return
  try {
    if (preference === null) localStorage.removeItem(key)
    else localStorage.setItem(key, preference)
  } catch {
    // Preference restoration is best-effort in restricted browser contexts.
  }
}

/** Destroys all resume-related state owned by the current page session. */
function resetResumeSession({ removeSharedUrl = false } = {}) {
  // Resolve any pending destructive/AI-apply promise as cancelled before its
  // captured value could be applied to the freshly cleared session.
  $id("confirmCancelBtn")?.click()
  cancelAllRequests("Resume session reset")
  resetAIState()
  resetAiWriterState()
  resetJobTailorState()
  resetResumeStateCoordinator()

  $id("shareCloseBtn")?.click()
  const shareLink = $id("shareLinkInput")
  if (shareLink) shareLink.value = ""
  $id("shareEmail")?.setAttribute("href", "#")
  $id("shareCopied")?.classList.add("hidden")
  const wizardName = $id("wizardName")
  const wizardRole = $id("wizardRole")
  if (wizardName) wizardName.value = ""
  if (wizardRole) wizardRole.value = ""
  closeOnboardingForReset()
  if (mobilePreviewVisible) setMobilePreviewVisibility(false)

  clearEditorFields()
  for (const id of ["addEducationBtn", "addExperienceBtn", "addProjectBtn", "addCertificationBtn", "addLanguageBtn"]) {
    const button = $id(id)
    if (!button) continue
    button.disabled = false
    button.setAttribute("aria-disabled", "false")
    button.removeAttribute("title")
  }
  resetValidationState()
  hideValidationSummary()
  if (templateSelect) {
    templateSelect.value = "classic"
    applyTemplate("classic")
  }
  invalidatePreviewCache()
  updateSummaryCounter()
  updateAll()

  if (removeSharedUrl && isSharedView) leaveSharedView()
  return clearData()
}

function removeShareParameter() {
  const url = new URL(window.location.href)
  url.searchParams.delete("cv")
  url.searchParams.delete("shared")
  const fragment = new URLSearchParams(url.hash.replace(/^#/u, ""))
  if (fragment.has("cv")) {
    fragment.delete("cv")
    const remainingFragment = fragment.toString()
    url.hash = remainingFragment ? `#${remainingFragment}` : ""
  }
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`)
}

function enterSharedView() {
  isSharedView = true
  document.body.classList.add("shared-view")
  $id("sharedViewBanner")?.classList.remove("hidden")

  // Belt-and-braces with the server's X-Robots-Tag: shared views are
  // never indexable, even when served from a non-Express host.
  if (!document.querySelector('meta[name="robots"][data-shared-view]')) {
    const meta = document.createElement("meta")
    meta.name = "robots"
    meta.content = "noindex, nofollow, noarchive"
    meta.dataset.sharedView = "true"
    document.head.appendChild(meta)
  }
}

function leaveSharedView() {
  isSharedView = false
  document.body.classList.remove("shared-view")
  $id("sharedViewBanner")?.classList.add("hidden")
  removeShareParameter()
}

function initSharedViewActions() {
  $id("makeCopyBtn")?.addEventListener("click", () => {
    leaveSharedView()
    resetValidationState()
    hideValidationSummary()
    showToast(t().toastCopyCreated, "success")
  })

  $id("exitSharedBtn")?.addEventListener("click", () => {
    resetResumeSession({ removeSharedUrl: true })
    showToast(t().toastNoSavedResume, "info")
  })
}

function addCard(createCard) {
  const card = createCard()
  handleStateMutation()
  requestAnimationFrame(() => card?.querySelector("input, textarea, select")?.focus())
}

function initSectionNavigation() {
  $all(".section-nav-btn").forEach(button => {
    button.addEventListener("click", () => {
      const target = $id(button.dataset.sectionTarget)
      if (!target) return
      $all(".section-nav-btn").forEach(item => {
        const isActive = item === button
        item.classList.toggle("active", isActive)
        if (isActive) item.setAttribute("aria-current", "true")
        else item.removeAttribute("aria-current")
      })
      target.scrollIntoView({ behavior: "smooth", block: "start" })
      requestAnimationFrame(() => target.querySelector("input, textarea, select, button")?.focus({ preventScroll: true }))
    })
  })
}

// ─── Validation Summary (failed export) ──────────────────────────────────────

/**
 * Renders the complete list of validation problems with links that move
 * focus to the offending field, then moves focus to the summary itself
 * so screen readers announce it.
 */
function renderValidationSummary(readiness) {
  const summary = $id("validationSummary")
  const heading = $id("validationSummaryTitle")
  const description = $id("validationSummaryMessage")
  const list = $id("validationSummaryList")
  if (!summary || !heading || !description || !list) return

  heading.textContent = readiness.summaryTitle || t().validationSummaryTitle
  description.textContent = readiness.summaryMessage || t().validationSummaryMessage
  list.innerHTML = ""
  ;(readiness.errors || []).forEach(({ id, labelId, message }) => {
    const item = document.createElement("li")
    const link = document.createElement("button")
    link.type = "button"
    const fieldLabel = (labelId && $id(labelId)?.textContent) || id
    link.textContent = fieldLabel
    link.addEventListener("click", () => {
      const field = $id(id)
      field?.scrollIntoView({ behavior: "smooth", block: "center" })
      requestAnimationFrame(() => field?.focus())
    })
    item.appendChild(link)
    item.appendChild(document.createTextNode(` — ${message}`))
    list.appendChild(item)
  })
  summary.classList.remove("hidden")
  summary.scrollIntoView({ behavior: "smooth", block: "center" })
  requestAnimationFrame(() => summary.focus())
}

function hideValidationSummary() {
  const summary = $id("validationSummary")
  if (!summary) return
  summary.classList.add("hidden")
  const list = $id("validationSummaryList")
  if (list) list.innerHTML = ""
}

function updateSummaryCounter() {
  const summary = inputs.summary
  const counter = $id("summaryCounter")
  if (!summary || !counter) return
  counter.textContent = `${summary.value.length} / ${summary.maxLength}`
}

function initSummaryCounter() {
  inputs.summary?.addEventListener("input", updateSummaryCounter)
  updateSummaryCounter()
}

function initMoreMenu() {
  const button = $id("moreMenuBtn")
  const menu = $id("moreMenu")
  if (!button || !menu) return

  const items = () => $all("[role='menuitem']", menu).filter(item => !item.disabled)
  const close = (restoreFocus = false) => {
    menu.classList.add("hidden")
    button.setAttribute("aria-expanded", "false")
    if (restoreFocus) button.focus()
  }
  const open = () => {
    menu.classList.remove("hidden")
    button.setAttribute("aria-expanded", "true")
  }

  button.addEventListener("click", event => {
    event.stopPropagation()
    if (menu.classList.contains("hidden")) open()
    else close()
  })
  button.addEventListener("keydown", event => {
    if (!["ArrowDown", "Enter", " "].includes(event.key)) return
    event.preventDefault()
    open()
    items()[0]?.focus()
  })
  menu.addEventListener("keydown", event => {
    const menuItems = items()
    const index = menuItems.indexOf(document.activeElement)
    if (event.key === "Escape") { event.preventDefault(); close(true); return }
    if (!menuItems.length || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const nextIndex = event.key === "Home" ? 0
      : event.key === "End" ? menuItems.length - 1
      : event.key === "ArrowDown" ? (index + 1 + menuItems.length) % menuItems.length
      : (index - 1 + menuItems.length) % menuItems.length
    menuItems[nextIndex]?.focus()
  })
  menu.addEventListener("click", () => close())
  document.addEventListener("click", event => {
    if (!menu.contains(event.target) && event.target !== button) close()
  })
}

async function applyTailorChange(field, value, expectedCurrent = "") {
  let target = null
  if (field === "summary") target = inputs.summary
  if (field === "skills") target = inputs.skills
  if (field === "experience") {
    target = document.querySelector(".item-card[data-type='experience'] [data-field='desc']")
    if (!target) {
      // The destination section was removed while the suggestion was pending.
      showToast(t().tailorAddExperienceFirst, "info")
      return false
    }
  }
  if (!target) return false

  // If the user edited the field after the suggestion was generated,
  // warn explicitly that newer edits would be replaced.
  const stale = expectedCurrent !== "" && target.value.trim() !== expectedCurrent.trim()

  const verified = await showConfirm({
    title: t().confirmAiApplyTitle,
    body: stale ? t().confirmAiStaleBody : t().confirmAiApplyBody,
    confirmLabel: t().confirmAiApplyYes,
    cancelLabel: t().confirmClearNo,
    variant: stale ? "danger" : "primary",
  })
  if (!verified) return false

  target.value = value
  target.dispatchEvent(new Event("input", { bubbles: true }))
  return true
}

// ─── Application Bootstrap ────────────────────────────────────────────────────

function init() {
  // Purge resume data left by every earlier persistent-storage release before
  // reading or rendering application state.
  const storageCleared = clearData()
  // Browser form restoration/autofill can happen before DOMContentLoaded.
  // Clear it before applying an explicit shared-link payload, if any.
  clearEditorFields()
  initTheme()
  initValidation()
  initSummaryCounter()
  initSectionNavigation()
  initMoreMenu()
  initSharedViewActions()
  document.addEventListener("createcv:theme", updateThemeControl)

  // Shared links are isolated from the user's temporary editing session.
  const shared = decodeShareLink()
  if (shared) {
    restoreState(shared, updateAllDebounced)
    enterSharedView()
    showToast(t().toastSharedLoaded, "success")
  } else {
    if (!storageCleared) showToast(t().toastStorageLoadError, "error", 6000)
    if (!hasCompletedOnboarding()) {
      initOnboarding({
        onComplete(data) {
          if (data.useAI) {
            handleOnboardingAI(data)
          } else {
            handleOnboardingScratch(data)
          }
        },
      })
    }
  }

  applyTranslation(currentLang)
  updateAll()
  updateSummaryCounter()

  Object.values(inputs).forEach(input => {
    input?.addEventListener("input", handleStateMutation)
  })

  $id("addEducationBtn")?.addEventListener("click", () => addCard(() => createEducation({}, handleStateMutation)))
  $id("addExperienceBtn")?.addEventListener("click", () => addCard(() => createExperience({}, handleStateMutation)))
  $id("addProjectBtn")?.addEventListener("click", () => addCard(() => createProject({}, handleStateMutation)))
  $id("addCertificationBtn")?.addEventListener("click", () => addCard(() => createCertification({}, handleStateMutation)))
  $id("addLanguageBtn")?.addEventListener("click", () => addCard(() => createLanguageItem(undefined, undefined, handleStateMutation)))

  templateSelect?.addEventListener("change", () => {
    applyTemplate(templateSelect.value)
  })

  $all(".lang-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      applyTranslation(btn.dataset.lang)
      updateAll()
    })
  })

  $id("clearBtn")?.addEventListener("click", async () => {
    const tr = t()
    const confirmed = await showConfirm({
      title:        tr.confirmClearTitle,
      body:         tr.confirmClearBody,
      confirmLabel: tr.confirmClearYes,
      cancelLabel:  tr.confirmClearNo,
      variant:      "danger",
      returnFocusTarget: $id("moreMenuBtn"),
    })
    if (confirmed) {
      const cleared = resetResumeSession({ removeSharedUrl: true })
      if (!cleared) {
        showToast(tr.saveStatusError, "error", 5000)
        return
      }
      showToast(cleared ? tr.toastCleared : tr.saveStatusError, cleared ? "info" : "error")
    }
  })

  $id("sampleBtn")?.addEventListener("click", async () => {
    if (hasResumeContent(getState())) {
      const confirmed = await showConfirm({
        title: t().confirmSampleTitle,
        body: t().confirmSampleBody,
        confirmLabel: t().confirmSampleYes,
        cancelLabel: t().confirmClearNo,
        variant: "primary",
        returnFocusTarget: $id("moreMenuBtn"),
      })
      if (!confirmed) return
    }
    resetValidationState()
    hideValidationSummary()

    if (inputs.name)     inputs.name.value     = "Nasser Al-Tamimi"
    if (inputs.role)     inputs.role.value     = "Full-Stack Software Engineer"
    if (inputs.email)    inputs.email.value    = "nasser@example.com"
    if (inputs.phone)    inputs.phone.value    = "+966 50 123 4567"
    if (inputs.location) inputs.location.value = "Riyadh, Saudi Arabia"
    if (inputs.linkedin) inputs.linkedin.value = "linkedin.com/in/nasser-altamimi"
    if (inputs.github)   inputs.github.value   = "github.com/nasser-dev"
    if (inputs.summary)  inputs.summary.value  = "Results-driven Full-Stack Engineer with 4+ years of experience building scalable web applications. Proficient in React, Node.js, and cloud technologies."
    if (inputs.skills)   inputs.skills.value   = "JavaScript, TypeScript, React, Next.js, Node.js, Express, Python, PostgreSQL, MongoDB, Docker, AWS, Git, REST APIs, GraphQL"
    if (inputs.profileType) inputs.profileType.value = "experienced"

    loadSampleCards(handleStateMutation)
    updateAll()
    updateSummaryCounter()
    showToast(t().toastSampleLoaded, "info")
  })

  $id("pdfBtn")?.addEventListener("click", async () => {
    const tr = t()
    const readiness = validateExportReadiness(getState())
    if (!readiness.valid) {
      renderValidationSummary(readiness)
      return
    }
    hideValidationSummary()

    const button = $id("pdfBtn")
    button?.setAttribute("aria-busy", "true")
    if (button) button.disabled = true
    showToast(tr.toastPdf, "info", 4000)
    try {
      const filename = `CreateCV-${inputs.name?.value || "Resume"}.pdf`
      await exportPDF(resumePreview, filename)
      showToast(tr.toastPdfSuccess, "success")
    } catch (err) {
      console.error("[PDF]", err)
      showToast(tr.toastPdfError, "error")
    } finally {
      button?.removeAttribute("aria-busy")
      if (button) button.disabled = false
    }
  })

  initAIPanel()

  // Wire up the re-analyze event from ai.js result panel
  $id("aiResult")?.addEventListener("reanalyze", () => {
    analyzeResume(getState())
  })
  $id("aiAnalyzeBtn")?.addEventListener("click", () => {
    analyzeResume(getState())
  })
  initJobTailor()
  $id("tailorAnalyzeBtn")?.addEventListener("click", () => {
    tailorResume(getState(), applyTailorChange)
  })

  initShare(getState)
  initMobilePreviewToggle()
}

// Boot when DOM is ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init)
} else {
  init()
}

// A bfcache restore can revive a populated DOM without running module boot.
window.addEventListener("pageshow", event => {
  if (event.persisted) resetResumeSession({ removeSharedUrl: true })
})

// Clear before a page can be snapshotted into bfcache. This also ensures that
// leaving or refreshing never preserves the live resume DOM for restoration.
window.addEventListener("pagehide", () => {
  resetResumeSession()
})
