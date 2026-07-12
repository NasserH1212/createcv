/**
 * share.js — Versioned, validated share-link support.
 *
 * New links use UTF-8 base64url (`v1.<payload>`). Legacy base64 links remain
 * readable after strict validation, including links whose `+` became spaces.
 */

"use strict"

import { $id, safeHttpUrl } from "./Utils.js"
import { currentLang, t }   from "./I18n.js"
import { showToast, createFocusTrap } from "./Ui.js"

const SHARE_VERSION = 1
const SHARE_PREFIX = `v${SHARE_VERSION}.`
const MAX_URL_LENGTH = 8000
const MAX_PARAM_LENGTH = 8000
const MAX_JSON_BYTES = 5600
const MAX_ARRAY_ITEMS = 10

const ITEM_SCHEMAS = {
  education: {
    degree: 150, university: 150, start: 20, end: 20, gpa: 20, current: "boolean",
  },
  experience: {
    title: 120, company: 120, start: 20, end: 20, desc: 2000, current: "boolean",
  },
  projects: { name: 150, url: 200, desc: 2000 },
  certifications: { name: 150, issuer: 150, date: 30 },
  languages: { language: 60, level: 30 },
}

let focusTrap = null

class ShareDataError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "ShareDataError"
    this.code = code
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function readString(source, key, maxLength) {
  const value = source[key]
  if (value === undefined || value === null) return ""
  if (typeof value !== "string" || value.length > maxLength) {
    throw new ShareDataError("invalid", `Invalid shared field: ${key}`)
  }
  return value
}

function readEnum(value, allowed, fallback, field) {
  if (value === undefined || value === null || value === "") return fallback
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new ShareDataError("invalid", `Invalid shared field: ${field}`)
  }
  return value
}

function normalizeItems(value, schema, { urlField } = {}) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS) {
    throw new ShareDataError("invalid", "Invalid shared list")
  }

  return value.map(item => {
    if (!isPlainObject(item)) throw new ShareDataError("invalid", "Invalid shared item")

    const normalized = {}
    Object.entries(schema).forEach(([key, rule]) => {
      if (rule === "boolean") {
        const fieldValue = item[key]
        if (fieldValue !== undefined && typeof fieldValue !== "boolean") {
          throw new ShareDataError("invalid", `Invalid shared field: ${key}`)
        }
        normalized[key] = fieldValue === true
      } else {
        normalized[key] = readString(item, key, rule)
      }
    })

    if (urlField && normalized[urlField]) {
      normalized[urlField] = safeHttpUrl(normalized[urlField]) ?? ""
    }
    return normalized
  })
}

/**
 * Validates both compact legacy payloads and full-key state objects, returning
 * the compact shape expected by main.js restoreState().
 */
function normalizePayload(raw) {
  if (!isPlainObject(raw)) throw new ShareDataError("invalid", "Invalid shared resume")

  const value = (compactKey, fullKey) => raw[compactKey] ?? raw[fullKey]
  const normalized = {
    n:    readString({ n: value("n", "name") }, "n", 100),
    r:    readString({ r: value("r", "role") }, "r", 100),
    e:    readString({ e: value("e", "email") }, "e", 120),
    p:    readString({ p: value("p", "phone") }, "p", 30),
    l:    readString({ l: value("l", "location") }, "l", 100),
    li:   readString({ li: value("li", "linkedin") }, "li", 200),
    g:    readString({ g: value("g", "github") }, "g", 200),
    s:    readString({ s: value("s", "summary") }, "s", 800),
    sk:   readString({ sk: value("sk", "skills") }, "sk", 500),
    pt:   readEnum(value("pt", "profileType"), ["graduate", "experienced"], "experienced", "profileType"),
    lang: readEnum(raw.lang, ["en", "ar"], "en", "lang"),
    tmpl: readEnum(value("tmpl", "template"), ["classic", "executive", "minimal"], "classic", "template"),
    edu:  normalizeItems(value("edu", "education"), ITEM_SCHEMAS.education),
    exp:  normalizeItems(value("exp", "experience"), ITEM_SCHEMAS.experience),
    proj: normalizeItems(value("proj", "projects"), ITEM_SCHEMAS.projects, { urlField: "url" }),
    cert: normalizeItems(value("cert", "certifications"), ITEM_SCHEMAS.certifications),
    langs:normalizeItems(value("langs", "languages") ?? raw.languagesData, ITEM_SCHEMAS.languages),
  }

  return normalized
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
    const payload = normalizePayload(state)
    const json = JSON.stringify(payload)
    assertPayloadSize(json)

    const param = SHARE_PREFIX + utf8ToBase64Url(json)
    const url = `${window.location.origin}${window.location.pathname}?cv=${param}`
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
 * Decodes and validates the current `?cv=` parameter.
 * Supports v1 base64url and structurally safe legacy base64 payloads.
 */
export function decodeShareLink() {
  const param = new URLSearchParams(window.location.search).get("cv")
  if (!param) return null

  try {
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
    return normalizePayload(JSON.parse(json))
  } catch (error) {
    console.error("[Share] Decode error:", error)
    notifyShareError(error)
    return null
  }
}

function getEls() {
  return {
    modal:      $id("shareModal"),
    overlay:    $id("shareOverlay"),
    openBtn:    $id("shareBtn"),
    closeBtn:   $id("shareCloseBtn"),
    linkInput:  $id("shareLinkInput"),
    copyBtn:    $id("copyLinkBtn"),
    copied:     $id("shareCopied"),
    copiedTxt:  $id("shareCopiedText"),
    title:      $id("shareModalTitle"),
    desc:       $id("shareModalDesc"),
    note:       $id("shareNote"),
    whatsapp:   $id("shareWhatsapp"),
    email:      $id("shareEmail"),
    linkedin:   $id("shareLinkedin"),
  }
}

function setModalAccessibility(modal, isOpen) {
  if (!modal) return
  modal.setAttribute("aria-hidden", String(!isOpen))
  modal.inert = !isOpen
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
  if (el.copyBtn)   el.copyBtn.textContent   = tr.copyBtnLabel
  if (el.linkInput) el.linkInput.value       = link
  if (el.copied)    el.copied.classList.add("hidden")

  const enc = encodeURIComponent(link)
  const wpTxt = encodeURIComponent(`${tr.whatsappMsg}\n${link}`)
  const emailBody = encodeURIComponent(`${tr.emailBody}${link}`)
  if (el.whatsapp) el.whatsapp.href = `https://wa.me/?text=${wpTxt}`
  if (el.email)    el.email.href    = `mailto:?subject=${encodeURIComponent(tr.emailSubject)}&body=${emailBody}`
  if (el.linkedin) el.linkedin.href = `https://www.linkedin.com/sharing/share-offsite/?url=${enc}`

  el.modal?.classList.remove("hidden")
  el.overlay?.classList.remove("hidden")
  setModalAccessibility(el.modal, true)

  if (!focusTrap && el.modal) focusTrap = createFocusTrap(el.modal)
  focusTrap?.activate()
  document.body.style.overflow = "hidden"
  requestAnimationFrame(() => (el.closeBtn ?? el.modal)?.focus())
  showToast(tr.toastShareOpened, "info")
}

function closeShareModal() {
  const el = getEls()
  focusTrap?.deactivate()
  el.modal?.classList.add("hidden")
  el.overlay?.classList.add("hidden")
  setModalAccessibility(el.modal, false)
  document.body.style.overflow = ""
  el.openBtn?.focus()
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
    el.copyBtn.textContent = tr.copyBtnCopied
    el.copyBtn.classList.add("btn--copied")
    setTimeout(() => {
      el.copyBtn.textContent = tr.copyBtnLabel
      el.copyBtn.classList.remove("btn--copied")
      el.copied?.classList.add("hidden")
    }, 2500)
  }
}

/** Initializes share-modal event listeners. */
export function initShare(getState) {
  const el = getEls()
  setModalAccessibility(el.modal, false)
  el.openBtn?.addEventListener("click",  () => openShareModal(getState()))
  el.closeBtn?.addEventListener("click", closeShareModal)
  el.overlay?.addEventListener("click",  closeShareModal)
  el.copyBtn?.addEventListener("click",  copyLink)
}
