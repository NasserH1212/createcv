"use strict"
/* global localStorage, window */

const { test, expect } = require("@playwright/test")

async function bypassOnboarding(page) {
  await page.addInitScript(() => {
    localStorage.setItem("createcv_onboarded", "1")
    localStorage.removeItem("createcv_resume")
    localStorage.removeItem("createcv_resume_backup")
  })
}

async function openCleanApp(page) {
  await bypassOnboarding(page)
  await page.goto("/")
  await expect(page.locator("#mainApp")).toBeVisible()
}

test("onboarding completes and preserves basic details when AI fails", async ({ page }) => {
  await page.route("**/api/generate-onboarding", route => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({
      error: "AI is temporarily unavailable.",
      code: "AI_PROVIDER_UNAVAILABLE",
      status: 503,
      requestId: "test-request-1234",
    }),
  }))

  await page.goto("/")
  await expect(page.locator("#onboardingOverlay")).toBeVisible()
  await page.locator('[data-wizard-lang="en"]').click()
  await page.locator("#wizardName").fill("Sara Example")
  await page.locator("#wizardRole").fill("Software Engineer")
  await page.locator('[data-profile="graduate"]').click()
  await page.locator("#wizardNextBtn").click()
  await page.locator("#wizardStartAI").click()

  await expect(page.locator("#onboardingOverlay")).toBeHidden()
  await expect(page.locator("#fullName")).toHaveValue("Sara Example")
  await expect(page.locator("#targetRole")).toHaveValue("Software Engineer")
  await expect(page.locator("#profileType")).toHaveValue("graduate")
  await expect(page.locator(".toast--error")).toBeVisible()
})

test("export reports all invalid fields and moves focus to the summary", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#email").fill("invalid-email")
  await page.locator("#phone").fill("123")
  await page.locator("#linkedin").fill("javascript:alert(1)")
  await page.locator("#pdfBtn").click()

  const summary = page.locator("#validationSummary")
  await expect(summary).toBeVisible()
  await expect(summary.locator("li")).toHaveCount(6)
  await expect(summary).toBeFocused()
  await expect(page.locator("#fullName")).toHaveAttribute("aria-invalid", "true")
  await expect(page.locator("#targetRole")).toHaveAttribute("aria-invalid", "true")
  await expect(page.locator("#email")).toHaveAttribute("aria-invalid", "true")
  await expect(page.locator("#phone")).toHaveAttribute("aria-invalid", "true")
})

test("Arabic validation accepts Arabic-Indic phone digits and language toggles preserve icons", async ({ page }) => {
  await openCleanApp(page)
  const iconCount = await page.locator("svg use").count()

  await page.locator('[data-lang="ar"]').click()
  await expect(page.locator("html")).toHaveAttribute("lang", "ar")
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl")
  await page.locator("#fullName").fill("سارة المثال")
  await page.locator("#targetRole").fill("مهندسة برمجيات")
  await page.locator("#phone").fill("+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧")
  await page.locator("#summary").fill("ملخص مهني موثق يوضح الخبرة والمهارات ذات الصلة بالدور المستهدف.")
  await page.evaluate(() => { window.print = () => {} })
  await page.locator("#pdfBtn").click()
  await expect(page.locator("#phone")).not.toHaveAttribute("aria-invalid", "true")

  await page.locator('[data-lang="en"]').click()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(page.locator("svg use")).toHaveCount(iconCount)
})

test("share dialog traps focus, closes with Escape, and restores its trigger", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Sara Example")
  await page.locator("#targetRole").fill("Engineer")
  await page.locator("#summary").fill("A factual professional summary that is long enough to share safely.")
  await page.locator("#shareBtn").click()

  const dialog = page.locator("#shareModal")
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute("aria-modal", "true")
  await expect(page.locator("#shareCloseBtn")).toBeFocused()

  await page.keyboard.press("Shift+Tab")
  await expect(page.locator("#shareLinkedin")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page.locator("#shareBtn")).toBeFocused()
})

test("shared resumes are read-only until Make Copy is explicitly chosen", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Shared Person")
  await page.locator("#targetRole").fill("Product Designer")
  await page.locator("#summary").fill("A factual professional summary for a shared resume preview.")
  await page.locator("#shareBtn").click()
  const shareUrl = await page.locator("#shareLinkInput").inputValue()

  await page.evaluate(() => {
    localStorage.setItem("createcv_resume", JSON.stringify({ schemaVersion: 4, state: { name: "Local Owner" } }))
  })
  await page.goto(shareUrl)
  await expect(page.locator("body")).toHaveClass(/shared-view/)
  await expect(page.locator("#sharedViewBanner")).toBeVisible()
  await expect(page.locator(".editor-panel")).toBeHidden()
  await expect(page.locator("#cvName")).toHaveText("Shared Person")

  await page.locator("#makeCopyBtn").click()
  await expect(page.locator("body")).not.toHaveClass(/shared-view/)
  await expect(page.locator(".editor-panel")).toBeVisible()
  await expect(page.locator("#fullName")).toBeEnabled()
  await expect(page.locator("#fullName")).toHaveValue("Shared Person")
})

test("removing an experience destination cancels a pending AI writer result without charging it", async ({ page }) => {
  await openCleanApp(page)
  await page.route("**/api/generate-description", async route => {
    await new Promise(resolve => setTimeout(resolve, 1500))
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ mode: "demo", bullets: ["Safe generated result"] }),
    }).catch(() => {})
  })

  await page.locator("#addExperienceBtn").click()
  const card = page.locator('.item-card[data-type="experience"]')
  await card.locator('[data-field="title"]').fill("Engineer")
  await card.locator(".ai-write-btn").click()
  await Promise.all([
    page.waitForRequest("**/api/generate-description"),
    card.locator(".ai-write-generate").click(),
  ])
  await card.locator(".remove-btn").click()

  await expect(card).toHaveCount(0)
  await page.waitForTimeout(1700)
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cv_ai_writes"))).toBeNull()
})

test("mobile preview is an accessible dialog with readable zoom controls", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await openCleanApp(page)
  await page.locator("#mobilePreviewToggle").click()

  const preview = page.locator("#previewPanel")
  await expect(preview).toBeVisible()
  await expect(preview).toHaveAttribute("role", "dialog")
  await expect(preview).toHaveAttribute("aria-modal", "true")
  await expect(page.locator("#mobilePreviewClose")).toBeFocused()
  await expect(page.locator("#previewZoomReset")).toContainText("72%")

  await page.keyboard.press("Escape")
  await expect(preview).not.toHaveClass(/preview-panel--mobile-visible/)
  await expect(preview).toHaveAttribute("role", "region")
  await expect(page.locator("#mobilePreviewToggle")).toBeFocused()
})
