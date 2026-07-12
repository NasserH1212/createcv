"use strict"
/* global localStorage */

const { test, expect } = require("@playwright/test")
const AxeBuilder = require("@axe-core/playwright").default

async function prepare(page, { lang = "en", theme = "light" } = {}) {
  await page.addInitScript(({ selectedLang, selectedTheme }) => {
    localStorage.setItem("createcv_onboarded", "1")
    localStorage.setItem("cv_lang", selectedLang)
    localStorage.setItem("cv_theme", selectedTheme)
  }, { selectedLang: lang, selectedTheme: theme })
  await page.goto("/")
  await expect(page.locator("#mainApp")).toBeVisible()
}

for (const settings of [
  { lang: "en", theme: "light" },
  { lang: "ar", theme: "dark" },
]) {
  test(`has no automatically detectable WCAG A/AA violations (${settings.lang}, ${settings.theme})`, async ({ page }) => {
    await prepare(page, settings)
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze()

    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
  })
}

test("share modal has no automatically detectable accessibility violations", async ({ page }) => {
  await prepare(page)
  await page.locator("#fullName").fill("Accessible User")
  await page.locator("#targetRole").fill("Engineer")
  await page.locator("#summary").fill("A complete professional summary used for accessibility verification.")
  await page.locator("#shareBtn").click()
  // Axe must sample the final opaque colors, not WebKit's in-progress dialog
  // entrance animation where every color is temporarily blended together.
  await expect(page.locator("#shareModal .share-modal-box")).toHaveCSS("opacity", "1")

  const results = await new AxeBuilder({ page })
    .include("#shareModal")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze()
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
})
