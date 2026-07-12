/**
 * utils.js — Shared utility functions
 * XSS protection, debouncing, string helpers.
 */

"use strict"

/**
 * Escapes HTML special characters to prevent XSS.
 * Used whenever user-supplied text is injected into innerHTML.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (!str) return ""
  const div = document.createElement("div")
  div.textContent = String(str)
  return div.innerHTML
}

/**
 * Creates a debounced version of a function.
 * The returned function delays invoking `fn` until after `ms` milliseconds
 * have elapsed since the last time it was called.
 * @param {Function} fn
 * @param {number} ms
 * @returns {Function}
 */
export function debounce(fn, ms) {
  let timer
  return function (...args) {
    clearTimeout(timer)
    timer = setTimeout(() => fn.apply(this, args), ms)
  }
}

/**
 * Splits a human-entered list into trimmed values, removing empty entries.
 * Supports English/Arabic commas, English/Arabic semicolons, and new lines.
 * @param {string} text
 * @returns {string[]}
 */
export function splitComma(text) {
  if (typeof text !== "string" || !text.trim()) return []
  return text.split(/[,\u060c;\u061b\r\n]+/u).map(v => v.trim()).filter(Boolean)
}

/**
 * Normalizes a user-entered web URL and rejects unsafe protocols.
 * Bare domains are treated as HTTPS URLs.
 *
 * @param {unknown} value
 * @returns {string|null} A normalized http(s) URL, otherwise null.
 */
export function safeHttpUrl(value) {
  if (typeof value !== "string") return null

  const raw = value.trim()
  if (!raw) return null

  const isBareHostWithPort = /^(?:(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d-]+|localhost|127(?:\.\d{1,3}){3}|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(raw)
  const hasExplicitScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) && !isBareHostWithPort
  const candidate = raw.startsWith("//")
    ? `https:${raw}`
    : hasExplicitScheme
      ? raw
      : `https://${raw}`

  try {
    const parsed = new URL(candidate)
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return null
    const hasWebPrefix = raw.startsWith("//") || hasExplicitScheme
    const isBareWebHost = parsed.hostname === "localhost"
      || parsed.hostname.includes(".")
      || parsed.hostname.includes(":")
    if (!hasWebPrefix && !isBareWebHost) return null
    return parsed.href
  } catch {
    return null
  }
}

/**
 * Returns a unique ID string, useful for generating input IDs in dynamic cards.
 * @returns {string}
 */
export function uid() {
  return Math.random().toString(36).slice(2, 9)
}

/**
 * Safely gets an element by ID, returns null without throwing if missing.
 * @param {string} id
 * @returns {HTMLElement|null}
 */
export function $id(id) {
  return document.getElementById(id)
}

/**
 * Queries a single element within a parent (defaults to document).
 * @param {string} selector
 * @param {Element} [parent]
 * @returns {Element|null}
 */
export function $qs(selector, parent = document) {
  return parent.querySelector(selector)
}

/**
 * Queries all matching elements within a parent.
 * @param {string} selector
 * @param {Element} [parent]
 * @returns {Element[]}
 */
export function $all(selector, parent = document) {
  return Array.from(parent.querySelectorAll(selector))
}
