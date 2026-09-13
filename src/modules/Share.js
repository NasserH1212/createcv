/**
 * share.js — Versioned, validated share-link support.
 *
 * New links keep UTF-8 base64url data in the URL fragment
 * (`?shared=1#cv=v1.<payload>`), outside the HTTP request target. Legacy query
 * links remain readable once after strict validation, including links whose
 * `+` became spaces, and are then removed from the current history entry.
 */

"use strict"

import { $id }              from "./Utils.js"
import { currentLang, t }   from "./I18n.js"
import { showToast, createFocusTrap, openModal, closeModal, prepareModal } from "./Ui.js"
import { toCompactShare, fromCompactShare } from "./Schema.js"

const SHARE_VERSION = 1
const SHARE_PREFIX = `v${SHARE_VERSION}.`
const MAX_URL_LENGTH = 8000
const MAX_PARAM_LENGTH = 8000
const MAX_JSON_BYTES = 5600

let focusTrap = null

class ShareDataError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "ShareDataError"
    this.code = code
  }
}

/**
 * Validates and normalizes any share payload (compact or full keys)
 * through the canonical schema, returning canonical full-key state.
 * Throws only when the payload is not resume-shaped at all.
 */
function normalizePayload(raw) {
  const normalized = fromCompactShare(raw, { mode: "strict" })
  if (!normalized.ok) {
    throw new ShareDataError("invalid", normalized.errors[0]?.message || "Invalid shared resume")
  }
  return normalized.data
}

function utf8ToBase64Url(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ""
  bytes.forEach(byte => { binary += String.fromCharCode(byte) })
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function decodeBase64Utf8(value, urlSafe) {
  let base64 = value
  if (urlSafe) {
    if (!/^[A-Za-z0-9_-]+$/.test(base64)) throw new ShareDataError("invalid", "Invalid base64url")
    base64 = base64.replace(/-/g, "+").replace(/_/g, "/")
  } else {
    // URLSearchParams decodes '+' as a space in old links; repair it safely.
    base64 = base64.replace(/ /g, "+")
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new ShareDataError("invalid", "Invalid base64")
  }

  base64 += "=".repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(base64)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
}

function assertPayloadSize(json) {
  if (new TextEncoder().encode(json).length > MAX_JSON_BYTES) {
    throw new ShareDataError("too-large", "Shared resume is too large")
  }
}

function shareLocationParameters() {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/u, ""))
  const query = new URLSearchParams(window.location.search)
  const fragmentValues = fragment.getAll("cv")
  const queryValues = query.getAll("cv")
  const markerValues = query.getAll("shared")

  if (fragmentValues.length === 0 && queryValues.length === 0) return null
  if (fragmentValues.length !== 1 && fragmentValues.length !== 0) {
    throw new ShareDataError("invalid", "Ambiguous share fragment")
  }
  if (queryValues.length !== 1 && queryValues.length !== 0) {
    throw new ShareDataError("invalid", "Ambiguous legacy share query")
  }
  if (fragmentValues.length && queryValues.length) {
    throw new ShareDataError("invalid", "Conflicting share payloads")
  }
  if (fragmentValues.length && (markerValues.length !== 1 || markerValues[0] !== "1")) {
    throw new ShareDataError("invalid", "Missing or invalid share marker")
  }

  const param = fragmentValues[0] ?? queryValues[0]
  if (!param) throw new ShareDataError("invalid", "Empty share payload")
  return param
}

function scrubShareDataFromUrl() {
  if (!window.history?.replaceState) {
    throw new ShareDataError("invalid", "Unable to remove share data from browser history")
  }

  const url = new URL(window.location.href)
  url.searchParams.delete("cv")
  url.searchParams.delete("shared")

  const fragment = new URLSearchParams(url.hash.replace(/^#/u, ""))
  if (fragment.has("cv")) {
    fragment.delete("cv")
    const remainingFragment = fragment.toString()
    url.hash = remainingFragment ? `#${remainingFragment}` : ""
  }

  window.history.replaceState(
    window.history.state,
    "",
    `${url.pathname}${url.search}${url.hash}`
  )
}

function shareErrorMessage(code, action) {
  const isAr = currentLang === "ar"
  if (code === "too-large") {
    return isAr
      ? "السيرة كبيرة جداً لإنشاء رابط مشاركة. قلّل المحتوى وحاول مجدداً."
      : "This resume is too large for a share link. Shorten it and try again."
  }
  if (action === "encode") {
    return isAr
      ? "تعذر إنشاء رابط المشاركة بسبب بيانات غير صالحة."
      : "A share link could not be created because some resume data is invalid."
  }
  return isAr
    ? "رابط المشاركة غير صالح أو تالف."
    : "The share link is invalid or corrupted."
}

function notifyShareError(error, action) {
  showToast(shareErrorMessage(error?.code, action), "error", 5000)
}

/**
 * Generates a versioned UTF-8/base64url share link.
 * Returns an empty string after showing an error when data is invalid/too large.
 */
export function generateShareLink(state) {
  try {
    const normalized = toCompactShare(state, { mode: "strict" })
    if (!normalized.ok) {
      throw new ShareDataError("invalid", normalized.errors[0]?.message || "Invalid resume data")
    }
    const payload = normalized.data
    const json = JSON.stringify(payload)
    assertPayloadSize(json)

    const param = SHARE_PREFIX + utf8ToBase64Url(json)
    const url = `${window.location.origin}${window.location.pathname}?shared=1#cv=${param}`
    if (param.length > MAX_PARAM_LENGTH || url.length > MAX_URL_LENGTH) {
      throw new ShareDataError("too-large", "Share URL exceeds the safe limit")
    }
    return url
  } catch (error) {
    console.error("[Share] Encode error:", error)
    notifyShareError(error, "encode")
    return ""
  }
}

/**
 * Decodes and validates the current `#cv=` fragment. Existing `?cv=` links
 * remain a read-once compatibility path. Any recognized share data is removed
 * from the current history entry after the decode attempt.
 */
export function decodeShareLink() {
  const hasShareData = new URLSearchParams(window.location.hash.replace(/^#/u, "")).has("cv")
    || new URLSearchParams(window.location.search).has("cv")
  if (!hasShareData) return null

  let decoded = null
  try {
    const param = shareLocationParameters()
    if (param.length > MAX_PARAM_LENGTH) {
      throw new ShareDataError("too-large", "Share parameter exceeds the safe limit")
    }

    let json
    if (param.startsWith(SHARE_PREFIX)) {
      json = decodeBase64Utf8(param.slice(SHARE_PREFIX.length), true)
    } else {
      if (/^v\d+\./i.test(param)) throw new ShareDataError("invalid", "Unsupported share version")
      json = decodeBase64Utf8(param, false)
    }

    assertPayloadSize(json)
    decoded = normalizePayload(JSON.parse(json))
  } catch (error) {
    console.error("[Share] Decode error:", error)
    notifyShareError(error)
  }

  try {
    scrubShareDataFromUrl()
  } catch (error) {
    console.error("[Share] URL scrub error:", error)
    if (decoded) notifyShareError(error)
    return null
  }

  return decoded
}

function getEls() {
  return {
    modal:      $id("shareModal"),
    overlay:    $id("shareOverlay"),
    openBtn:    $id("shareBtn"),
    closeBtn:   $id("shareCloseBtn"),
    linkInput:  $id("shareLinkInput"),
    copyBtn:    $id("copyLinkBtn"),
    copyLabel:  $id("copyLinkBtnLabel"),
    copied:     $id("shareCopied"),
    copiedTxt:  $id("shareCopiedText"),
    title:      $id("shareModalTitle"),
    desc:       $id("shareModalDesc"),
    note:       $id("shareNote"),
    nativeShare:$id("shareNative"),
    email:      $id("shareEmail"),
  }
}

function openShareModal(state) {
  const el = getEls()
  const tr = t()
  const link = generateShareLink(state)
  if (!link) return

  if (el.title)     el.title.textContent     = tr.shareModalTitle
  if (el.desc)      el.desc.textContent      = tr.shareModalDesc
  if (el.copiedTxt) el.copiedTxt.textContent = tr.shareCopiedText
  if (el.note)      el.note.textContent      = tr.shareNote
  if (el.copyLabel) el.copyLabel.textContent = tr.copyBtnLabel
  if (el.linkInput) el.linkInput.value       = link
  if (el.copied)    el.copied.classList.add("hidden")

  const emailBody = encodeURIComponent(`${tr.emailBody}${link}`)
  if (el.email)    el.email.href    = `mailto:?subject=${encodeURIComponent(tr.emailSubject)}&body=${emailBody}`
  const nativeShareAvailable = typeof navigator.share === "function"
  if (el.nativeShare) {
    el.nativeShare.classList.toggle("hidden", !nativeShareAvailable)
    el.nativeShare.disabled = !nativeShareAvailable
  }

  if (!focusTrap && el.modal) focusTrap = createFocusTrap(el.modal)
  focusTrap?.activate()
  openModal(el.modal, el.overlay, el.closeBtn, null)
  showToast(tr.toastShareOpened, "info")
}

function closeShareModal() {
  const el = getEls()
  focusTrap?.deactivate()
  closeModal(el.modal, el.overlay, el.openBtn, null)
}

async function copyLink() {
  const el = getEls()
  const tr = t()
  const link = el.linkInput?.value
  if (!link) return

  try {
    await navigator.clipboard.writeText(link)
  } catch {
    el.linkInput?.select()
    let copied = false
    try {
      copied = document.execCommand("copy")
    } catch {
      copied = false
    }
    if (!copied) {
      notifyShareError(new ShareDataError("invalid", "Clipboard write failed"))
      return
    }
  }

  if (el.copied) el.copied.classList.remove("hidden")
  if (el.copyBtn) {
    // Update the label span only — the copy icon must survive.
    if (el.copyLabel) el.copyLabel.textContent = tr.copyBtnCopied
    el.copyBtn.classList.add("btn--copied")
    setTimeout(() => {
      if (el.copyLabel) el.copyLabel.textContent = tr.copyBtnLabel
      el.copyBtn.classList.remove("btn--copied")
      el.copied?.classList.add("hidden")
    }, 2500)
  }
}

async function shareNatively() {
  const el = getEls()
  const tr = t()
  const link = el.linkInput?.value
  if (!link) return

  if (typeof navigator.share !== "function") {
    await copyLink()
    return
  }

  try {
    await navigator.share({
      title: tr.shareModalTitle,
      text: tr.shareNativeText,
      url: link,
    })
  } catch (error) {
    if (error?.name === "AbortError") return
    await copyLink()
  }
}

/** Initializes share-modal event listeners. */
export function initShare(getState) {
  const el = getEls()
  prepareModal(el.modal)
  el.openBtn?.addEventListener("click",  () => openShareModal(getState()))
  el.closeBtn?.addEventListener("click", closeShareModal)
  el.overlay?.addEventListener("click",  closeShareModal)
  el.copyBtn?.addEventListener("click",  copyLink)
  el.nativeShare?.addEventListener("click", shareNatively)
}
