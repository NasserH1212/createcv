/**
 * Onboarding.js — First-visit wizard
 * Shows a 3-step wizard for new users:
 *   Step 1: Choose language
 *   Step 2: Name + Role + Profile type
 *   Step 3: Start from scratch or with AI help
 */

"use strict"

import { $id } from "./Utils.js"
import { t, setLang } from "./I18n.js"
import { openModal, closeModal, createFocusTrap } from "./Ui.js"

const ONBOARDING_KEY = "createcv_onboarded"

/** Check if user has completed onboarding before */
export function hasCompletedOnboarding() {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === "1"
  } catch { return false }
}

/** Mark onboarding as done */
function markOnboardingDone() {
  try { localStorage.setItem(ONBOARDING_KEY, "1") } catch {
    // Private browsing or a restrictive policy can disable local storage.
  }
}

/**
 * Initializes and shows the onboarding wizard.
 * @param {object} callbacks
 * @param {Function} callbacks.onComplete — called with { name, role, profileType, lang, useAI }
 */
export function initOnboarding(callbacks = {}) {
  const overlay = $id("onboardingOverlay")
  const wizard = overlay?.querySelector(".onboarding-wizard")
  if (!overlay || !wizard) return

  let chosenLang = "en"
  let chosenProfile = "experienced"
  let currentStep = 1
  let finished = false

  const step1 = $id("wizardStep1")
  const step2 = $id("wizardStep2")
  const step3 = $id("wizardStep3")
  const steps = [step1, step2, step3]
  const langBtns = Array.from(overlay.querySelectorAll("[data-wizard-lang]"))
  const profileBtns = Array.from(overlay.querySelectorAll("[data-profile]"))
  const profileGroup = overlay.querySelector(".wizard-profile-buttons")
  const skipBtn = $id("wizardSkipBtn")
  const focusTrap = createFocusTrap(wizard)

  const step1Subtitle = step1?.querySelector(".wizard-subtitle")
  const step1SubtitleAr = step1?.querySelector(".wizard-subtitle-ar")
  if (step1Subtitle) step1Subtitle.id = "wizardStep1Subtitle"
  if (step1SubtitleAr) {
    step1SubtitleAr.id = "wizardStep1SubtitleAr"
    step1SubtitleAr.lang = "ar"
    step1SubtitleAr.dir = "rtl"
  }
  overlay.querySelector('[data-wizard-lang="ar"]')?.setAttribute("lang", "ar")

  const announcer = document.createElement("div")
  announcer.className = "sr-only"
  announcer.setAttribute("role", "status")
  announcer.setAttribute("aria-live", "polite")
  announcer.setAttribute("aria-atomic", "true")
  wizard.appendChild(announcer)

  if (profileGroup) {
    profileGroup.setAttribute("role", "group")
    profileGroup.setAttribute("aria-labelledby", "wizardLabelProfile")
  }

  function selectProfile(selectedBtn) {
    chosenProfile = selectedBtn.dataset.profile || "experienced"
    profileBtns.forEach(btn => {
      const selected = btn === selectedBtn
      btn.classList.toggle("wizard-profile-btn--active", selected)
      btn.setAttribute("aria-pressed", String(selected))
    })
  }

  profileBtns.forEach(btn => {
    btn.setAttribute(
      "aria-pressed",
      String(btn.classList.contains("wizard-profile-btn--active"))
    )
    btn.addEventListener("click", () => selectProfile(btn))
  })

  langBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      chosenLang = btn.dataset.wizardLang === "ar" ? "ar" : "en"
      goToStep(2)
    })
  })

  $id("wizardBackBtn")?.addEventListener("click", () => goToStep(1))
  $id("wizardNextBtn")?.addEventListener("click", () => goToStep(3))
  $id("wizardStartScratch")?.addEventListener("click", () => finish(false))
  $id("wizardStartAI")?.addEventListener("click", () => finish(true))
  skipBtn?.addEventListener("click", () => finish(false, { blank: true }))

  function onDocumentKeyDown(event) {
    if (event.key !== "Escape" || finished) return
    event.preventDefault()
    event.stopImmediatePropagation()
    finish(false, { blank: true })
  }
  document.addEventListener("keydown", onDocumentKeyDown, true)

  function focusCurrentStep() {
    const target = currentStep === 1
      ? langBtns[0]
      : currentStep === 2
        ? $id("wizardName")
        : $id("wizardStartScratch")
    target?.focus({ preventScroll: true })
  }

  function goToStep(step) {
    if (finished) return
    currentStep = Math.min(3, Math.max(1, step))

    steps.forEach((el, index) => {
      if (!el) return
      const active = index === currentStep - 1
      el.classList.toggle("wizard-step--active", active)
      el.setAttribute("aria-hidden", String(!active))
    })

    if (currentStep >= 2) applyWizardTranslations(chosenLang)

    const titleIds = ["wizardTitle", "wizardStep2Title", "wizardStep3Title"]
    const descriptionIds = [
      "wizardStep1Subtitle wizardStep1SubtitleAr",
      "wizardStep2Subtitle",
      "wizardStep3Subtitle",
    ]
    wizard.setAttribute("aria-labelledby", titleIds[currentStep - 1])
    wizard.setAttribute("aria-describedby", descriptionIds[currentStep - 1])

    const title = $id(titleIds[currentStep - 1])?.textContent || ""
    const stepLabel = chosenLang === "ar" ? "الخطوة" : "Step"
    announcer.textContent = `${stepLabel} ${currentStep} / 3. ${title}`
    requestAnimationFrame(focusCurrentStep)
  }

  function applyWizardTranslations(lang) {
    setLang(lang)
    const tr = t()
    const dir = lang === "ar" ? "rtl" : "ltr"

    document.documentElement.lang = lang
    document.documentElement.dir = dir
    wizard.style.direction = dir

    const updates = {
      wizardTitle:             "wizardTitle",
      wizardStep1Subtitle:     "wizardSubtitle",
      wizardStep2Title:        "wizardStep2Title",
      wizardStep2Subtitle:     "wizardStep2Subtitle",
      wizardLabelName:         "wizardLabelName",
      wizardLabelRole:         "wizardLabelRole",
      wizardLabelProfile:      "wizardLabelProfile",
      wizardProfileExp:        "wizardProfileExp",
      wizardProfileGrad:       "wizardProfileGrad",
      wizardStep3Title:        "wizardStep3Title",
      wizardStep3Subtitle:     "wizardStep3Subtitle",
      wizardStartScratchLabel: "wizardStartScratchLabel",
      wizardStartScratchDesc:  "wizardStartScratchDesc",
      wizardStartAILabel:      "wizardStartAILabel",
      wizardStartAIDesc:       "wizardStartAIDesc",
      wizardSkipBtn:           "wizardSkipBtn",
      wizardPrivacyNote:       "wizardPrivacyNote",
    }
    Object.entries(updates).forEach(([elId, trKey]) => {
      const el = $id(elId)
      if (el && tr[trKey]) el.textContent = tr[trKey]
    })

    const backBtn = $id("wizardBackBtn")
    const nextBtn = $id("wizardNextBtn")
    if (backBtn) backBtn.textContent = tr.wizardBackBtn
    if (nextBtn) nextBtn.textContent = tr.wizardNextBtn

    const nameInput = $id("wizardName")
    const roleInput = $id("wizardRole")
    if (nameInput) nameInput.placeholder = tr.wizardNamePlaceholder
    if (roleInput) roleInput.placeholder = tr.wizardRolePlaceholder
  }

  function finish(useAI, { blank = false } = {}) {
    if (finished) return
    finished = true

    const name = blank ? "" : ($id("wizardName")?.value?.trim() || "")
    const role = blank ? "" : ($id("wizardRole")?.value?.trim() || "")
    markOnboardingDone()

    document.removeEventListener("keydown", onDocumentKeyDown, true)
    focusTrap.deactivate()
    closeModal(overlay, null, $id("fullName"), null)

    callbacks.onComplete?.({
      name,
      role,
      profileType: chosenProfile,
      lang: chosenLang,
      useAI,
    })
  }

  focusTrap.activate()
  openModal(overlay, null, langBtns[0], null)
  goToStep(1)
}
