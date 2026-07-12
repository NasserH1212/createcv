/**
 * Applies the saved interface theme before the stylesheet paints.
 * Kept as a local external script so the CSP does not need inline-script access.
 */
(() => {
  "use strict"

  const root = document.documentElement
  const systemTheme = window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light"
  let theme = systemTheme

  try {
    const savedTheme = window.localStorage.getItem("createcv_theme")
    if (savedTheme === "light" || savedTheme === "dark") theme = savedTheme
  } catch {
    // A blocked storage API should never prevent the page from painting.
  }

  root.dataset.theme = theme
  root.style.colorScheme = theme
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#14110E" : "#FBF7F1")
})()
