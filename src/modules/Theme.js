/**
 * Theme.js — explicit light/dark theme preference.
 *
 * The preference is device-local and intentionally independent from resume
 * content so shared resumes never change the viewer's interface theme.
 */

"use strict"

const STORAGE_KEY = "createcv_theme"
const THEMES = new Set(["light", "dark"])

function preferredTheme() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (THEMES.has(saved)) return saved
  } catch {
    // localStorage can be unavailable in privacy-restricted browser contexts.
  }

  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

function applyTheme(theme) {
  const nextTheme = THEMES.has(theme) ? theme : preferredTheme()
  document.documentElement.dataset.theme = nextTheme
  document.documentElement.style.colorScheme = nextTheme

  // Ember palette: warm parchment / warm charcoal
  const themeColor = document.querySelector('meta[name="theme-color"]:not([media])')
    || document.querySelector('meta[name="theme-color"]')
  themeColor?.setAttribute("content", nextTheme === "light" ? "#FBF7F1" : "#14110E")

  // Swap the topbar sun/moon glyph to match the *incoming* state.
  const toggle = document.getElementById("themeToggle")
  const useEl = toggle?.querySelector("svg use")
  if (useEl) {
    useEl.setAttribute("href", nextTheme === "dark" ? "#i-sun" : "#i-moon")
  }
  toggle?.setAttribute("aria-pressed", String(nextTheme === "dark"))

  return nextTheme
}

export function getTheme() {
  return THEMES.has(document.documentElement.dataset.theme)
    ? document.documentElement.dataset.theme
    : preferredTheme()
}

export function setTheme(theme) {
  const nextTheme = applyTheme(theme)
  try {
    localStorage.setItem(STORAGE_KEY, nextTheme)
  } catch {
    // The visual preference still applies for the current session.
  }
  document.dispatchEvent(new CustomEvent("createcv:theme", { detail: { theme: nextTheme } }))
  return nextTheme
}

export function toggleTheme() {
  return setTheme(getTheme() === "dark" ? "light" : "dark")
}

export function initTheme() {
  const theme = applyTheme(preferredTheme())
  const toggle = document.getElementById("themeToggle")
  toggle?.addEventListener("click", toggleTheme)
  return theme
}
