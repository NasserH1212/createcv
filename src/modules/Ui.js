/**
 * ui.js — UI utilities
 * Toast notifications, custom confirm dialog, modal open/close helpers.
 * No business logic — purely presentation layer.
 */

"use strict"

import { $id, escapeHtml } from "./Utils.js"
import { t }        from "./I18n.js"

// ─── Toast System ─────────────────────────────────────────────────────────────

let toastContainer
let activeConfirmCleanup = null

function getToastContainer() {
  if (!toastContainer) toastContainer = $id("toastContainer")
  return toastContainer
}

/**
 * Shows a temporary toast notification.
 * @param {string} message
 * @param {"success"|"error"|"info"|"warn"} [type]
 * @param {number} [duration] ms
 */
export function showToast(message, type = "success", duration = 3200) {
  const container = getToastContainer()
  if (!container) return

  const toast = document.createElement("div")
  toast.className = `toast toast--${type}`
  const assertive = type === "error"
  toast.setAttribute("role", assertive ? "alert" : "status")
  toast.setAttribute("aria-live", assertive ? "assertive" : "polite")
  toast.textContent = message
  container.appendChild(toast)

  // Trigger enter animation on next frame
  requestAnimationFrame(() => toast.classList.add("toast--visible"))

  setTimeout(() => {
    toast.classList.remove("toast--visible")
    toast.addEventListener("transitionend", () => toast.remove(), { once: true })
  }, duration)
}

// ─── Custom Confirm Dialog ────────────────────────────────────────────────────

/**
 * Shows a custom, accessible confirmation dialog.
 * Returns a Promise that resolves to true (confirmed) or false (cancelled).
 * Replaces the native browser confirm() for a consistent UI.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.body
 * @param {string} [options.confirmLabel]
 * @param {string} [options.cancelLabel]
 * @param {"danger"|"primary"} [options.variant]
 * @param {HTMLElement|null} [options.returnFocusTarget]
 * @returns {Promise<boolean>}
 */
export function showConfirm({
  title,
  body,
  confirmLabel,
  cancelLabel,
  variant = "danger",
  returnFocusTarget,
}) {
  return new Promise(resolve => {
    // Resolve and clean up an existing confirmation before opening another one.
    activeConfirmCleanup?.(false)

    const opener = returnFocusTarget instanceof HTMLElement
      ? returnFocusTarget
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
      : null

    const overlay = document.createElement("div")
    overlay.id = "confirmOverlay"
    overlay.className = "confirm-overlay"

    const dialog = document.createElement("div")
    dialog.id = "confirmDialog"
    dialog.className = "confirm-dialog"
    dialog.setAttribute("role", "alertdialog")
    dialog.setAttribute("aria-modal", "true")
    dialog.setAttribute("aria-labelledby", "confirmTitle")
    dialog.setAttribute("aria-describedby", "confirmBody")

    dialog.innerHTML = `
      <h3 id="confirmTitle" class="confirm-title">${escapeHtml(title)}</h3>
      <p id="confirmBody" class="confirm-body">${escapeHtml(body)}</p>
      <div class="confirm-actions">
        <button type="button" id="confirmCancelBtn" class="btn btn-soft">${escapeHtml(cancelLabel ?? "Cancel")}</button>
        <button type="button" id="confirmOkBtn" class="btn btn--${variant === "primary" ? "primary" : "danger"}">${escapeHtml(confirmLabel ?? "Confirm")}</button>
      </div>
    `

    document.body.appendChild(overlay)
    document.body.appendChild(dialog)

    const okBtn     = $id("confirmOkBtn")
    const cancelBtn = $id("confirmCancelBtn")
    const focusTrap = createFocusTrap(dialog)
    let settled = false

    function onKey(e) {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopImmediatePropagation()
      cleanup(false)
    }

    const cleanup = (result) => {
      if (settled) return
      settled = true
      activeConfirmCleanup = null
      document.removeEventListener("keydown", onKey, true)
      focusTrap.deactivate()
      closeModal(dialog, overlay, opener)
      overlay.remove()
      dialog.remove()
      resolve(result)
    }

    activeConfirmCleanup = cleanup

    okBtn.addEventListener("click",     () => cleanup(true))
    cancelBtn.addEventListener("click", () => cleanup(false))
    overlay.addEventListener("click",   () => cleanup(false))
    document.addEventListener("keydown", onKey, true)

    // Focus the cancel button by default (safer UX for destructive actions)
    focusTrap.activate()
    openModal(dialog, overlay, cancelBtn)
  })
}

// ─── Modal Helpers ────────────────────────────────────────────────────────────

const modalStack = []
const modalOpeners = new WeakMap()
const isolationSnapshot = new Map()

let bodyLockDepth = 0
let bodyOverflowBeforeLock = ""
let restoringIsolation = false

function safeFocus(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected) return false
  if (element.closest("[inert], [aria-hidden='true']")) return false
  try {
    element.focus({ preventScroll: true })
    return document.activeElement === element
  } catch {
    element.focus()
    return document.activeElement === element
  }
}

function readIsolationState(element) {
  return {
    inert: Boolean(element.inert),
    hasInertAttribute: element.hasAttribute("inert"),
    ariaHidden: element.getAttribute("aria-hidden"),
  }
}

function applyIsolationState(element, state) {
  element.inert = state.inert
  if (state.hasInertAttribute) element.setAttribute("inert", "")
  else element.removeAttribute("inert")

  if (state.ariaHidden === null) element.removeAttribute("aria-hidden")
  else element.setAttribute("aria-hidden", state.ariaHidden)
}

function setRawModalState(element, isOpen) {
  if (!(element instanceof HTMLElement)) return
  element.inert = !isOpen
  if (isOpen) element.removeAttribute("inert")
  else element.setAttribute("inert", "")
  element.setAttribute("aria-hidden", String(!isOpen))
}

function setModalState(element, isOpen) {
  setRawModalState(element, isOpen)

  // A modal can be initialized while another modal has isolated the page.
  // Keep the stored baseline in sync so closing the outer modal cannot undo it.
  if (!restoringIsolation && isolationSnapshot.has(element)) {
    isolationSnapshot.set(element, readIsolationState(element))
  }
}

/**
 * Marks a modal/panel as closed before its first use.
 * This is especially important for off-canvas panels that remain display:block.
 * @param {HTMLElement|null} panelEl
 */
export function prepareModal(panelEl) {
  if (panelEl) setModalState(panelEl, false)
}

function restoreIsolatedElements(clear = false) {
  restoringIsolation = true
  isolationSnapshot.forEach((state, element) => {
    if (element.isConnected) applyIsolationState(element, state)
  })
  restoringIsolation = false
  if (clear) isolationSnapshot.clear()
}

function refreshPageIsolation() {
  restoreIsolatedElements(false)

  const active = modalStack.at(-1)
  if (!active) {
    isolationSnapshot.clear()
    return
  }

  Array.from(document.body.children).forEach(child => {
    if (!(child instanceof HTMLElement)) return

    const containsPanel = child === active.panel || child.contains(active.panel)
    const containsOverlay = active.overlay && (child === active.overlay || child.contains(active.overlay))
    const isLiveRegion = child.matches("[aria-live], #toastContainer")
    if (containsPanel || containsOverlay || isLiveRegion) return

    if (!isolationSnapshot.has(child)) {
      isolationSnapshot.set(child, readIsolationState(child))
    }
    setRawModalState(child, false)
  })

  // Restoring a snapshot may restore an old closed state for a nested modal.
  // The top-most modal must always remain exposed and interactive.
  setRawModalState(active.panel, true)
}

function lockBodyScroll() {
  if (bodyLockDepth === 0) {
    bodyOverflowBeforeLock = document.body.style.overflow
    document.body.style.overflow = "hidden"
  }
  bodyLockDepth += 1
}

function unlockBodyScroll() {
  if (bodyLockDepth === 0) return
  bodyLockDepth -= 1
  if (bodyLockDepth === 0) {
    document.body.style.overflow = bodyOverflowBeforeLock
    bodyOverflowBeforeLock = ""
  }
}

function registerModal(panel, overlay) {
  if (modalStack.some(entry => entry.panel === panel)) return false
  modalStack.push({ panel, overlay })
  lockBodyScroll()
  refreshPageIsolation()
  return true
}

function unregisterModal(panel) {
  const index = modalStack.findIndex(entry => entry.panel === panel)
  if (index === -1) return false
  modalStack.splice(index, 1)
  unlockBodyScroll()
  refreshPageIsolation()
  return true
}

/**
 * Opens a modal panel or dialog by adding CSS classes and managing body scroll + focus.
 * @param {HTMLElement} panelEl — the panel/modal element
 * @param {HTMLElement} overlayEl
 * @param {HTMLElement} [focusTarget] — element to focus on open
 * @param {"open"|"visible"|null} [openClass] — null uses the shared .hidden pattern
 */
export function openModal(panelEl, overlayEl, focusTarget, openClass = "open") {
  if (!panelEl) return

  const alreadyOpen = modalStack.some(entry => entry.panel === panelEl)
  if (!alreadyOpen && document.activeElement instanceof HTMLElement) {
    modalOpeners.set(panelEl, document.activeElement)
  }

  if (openClass) panelEl.classList.add(openClass)
  else panelEl.classList.remove("hidden")
  overlayEl?.classList.remove("hidden")
  overlayEl?.setAttribute("aria-hidden", "true")
  setModalState(panelEl, true)

  const target = focusTarget ?? getFocusableElements(panelEl)[0] ?? panelEl
  safeFocus(target)
  registerModal(panelEl, overlayEl)
}

/**
 * Closes a modal panel.
 * @param {HTMLElement} panelEl
 * @param {HTMLElement} overlayEl
 * @param {HTMLElement} [returnFocusTarget] — element to return focus to
 * @param {"open"|"visible"|null} [openClass] — null uses the shared .hidden pattern
 */
export function closeModal(panelEl, overlayEl, returnFocusTarget, openClass = "open") {
  if (!panelEl) return

  unregisterModal(panelEl)
  if (openClass) panelEl.classList.remove(openClass)
  else panelEl.classList.add("hidden")
  overlayEl?.classList.add("hidden")
  overlayEl?.setAttribute("aria-hidden", "true")
  setModalState(panelEl, false)

  const target = returnFocusTarget ?? modalOpeners.get(panelEl)
  modalOpeners.delete(panelEl)
  safeFocus(target)
}

// ─── Focus Trap ───────────────────────────────────────────────────────────────

const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

function getFocusableElements(containerEl) {
  if (!containerEl) return []
  return Array.from(containerEl.querySelectorAll(FOCUSABLE)).filter(el => {
    if (!(el instanceof HTMLElement)) return false
    if (el.closest("[inert], [aria-hidden='true']")) return false
    return el.getClientRects().length > 0
  })
}

/**
 * Creates a keyboard focus trap within a container element.
 * Call activate() when the modal opens, deactivate() when it closes.
 * @param {HTMLElement} containerEl
 * @returns {{ activate: Function, deactivate: Function }}
 */
export function createFocusTrap(containerEl) {
  let active = false

  function onKeyDown(e) {
    if (e.key !== "Tab") return
    const focusable = getFocusableElements(containerEl)
    if (!focusable.length) {
      e.preventDefault()
      safeFocus(containerEl)
      return
    }
    const first = focusable[0]
    const last  = focusable[focusable.length - 1]

    if (e.shiftKey) {
      if (document.activeElement === first) { e.preventDefault(); last.focus() }
    } else {
      if (document.activeElement === last) { e.preventDefault(); first.focus() }
    }
  }

  return {
    activate() {
      if (active || !containerEl) return
      active = true
      containerEl.addEventListener("keydown", onKeyDown)
    },
    deactivate() {
      if (!active || !containerEl) return
      active = false
      containerEl.removeEventListener("keydown", onKeyDown)
    },
  }
}

// ─── ATS Score Bar ────────────────────────────────────────────────────────────

/**
 * Updates the ATS score bar UI.
 * @param {number} score — 0 to 100
 * @param {HTMLElement} barEl
 * @param {HTMLElement} valueEl
 * @param {HTMLElement} hintEl
 * @param {HTMLElement} scoreBoxEl
 */
export function updateATSBar(score, barEl, valueEl, hintEl, scoreBoxEl) {
  const tr = t()
  valueEl.textContent = score + "%"
  barEl.style.width   = score + "%"
  scoreBoxEl?.setAttribute("aria-valuenow", score)

  barEl.className = "score-fill"
  if (score >= 80) {
    barEl.classList.add("score-fill--great")
    hintEl.textContent = tr.atsHintGood
  } else if (score >= 55) {
    barEl.classList.add("score-fill--good")
    hintEl.textContent = tr.atsHintMedium
  } else {
    barEl.classList.add("score-fill--poor")
    hintEl.textContent = tr.atsHint
  }
}
