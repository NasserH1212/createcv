"use strict"
/* global document, localStorage, window */

const { test, expect } = require("@playwright/test")

async function bypassOnboarding(page) {
  await page.addInitScript(() => {
    localStorage.setItem("createcv_onboarded", "1")
  })
}

async function openCleanApp(page) {
  await bypassOnboarding(page)
  await page.goto("/")
  await expect(page.locator("#mainApp")).toBeVisible()
}

const RESUME_STORAGE_KEYS = [
  "createcv_data_v3",
  "createcv_backup_v1",
  "createcv_quarantine_v1",
  "createcv_data_v2",
  "createcv_data_v1",
  "createcv_data",
  "createcv_resume",
  "createcv_resume_backup",
  "cv_ai_writes",
]

test("startup deletes prior resume storage but preserves allowed preferences", async ({ page }) => {
  await page.addInitScript(keys => {
    keys.forEach(key => localStorage.setItem(key, JSON.stringify({ name: "Prior User" })))
    localStorage.setItem("createcv_onboarded", "1")
    localStorage.setItem("cv_lang", "en")
    localStorage.setItem("createcv_theme", "dark")
  }, RESUME_STORAGE_KEYS)
  await page.goto("/")

  await expect(page.locator("#fullName")).toHaveValue("")
  const stored = await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), RESUME_STORAGE_KEYS)
  expect(Object.values(stored)).toEqual(RESUME_STORAGE_KEYS.map(() => null))
  await expect.poll(() => page.evaluate(() => localStorage.getItem("createcv_onboarded"))).toBe("1")
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cv_lang"))).toBe("en")
  await expect.poll(() => page.evaluate(() => localStorage.getItem("createcv_theme"))).toBe("dark")
})

test("refresh starts a new empty memory-only resume session", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Refresh Me")
  await page.locator("#summary").fill("Sensitive resume content that must not survive a refresh.")
  await page.locator("#addExperienceBtn").click()
  await page.locator("#tailorBtn").click()
  await page.locator("#tailorJobDesc").fill("Sensitive job description that must also be cleared on refresh.")

  await page.reload()

  await expect(page.locator("#fullName")).toHaveValue("")
  await expect(page.locator("#summary")).toHaveValue("")
  await expect(page.locator("#tailorJobDesc")).toHaveValue("")
  await expect(page.locator('.item-card[data-type="experience"]')).toHaveCount(0)
  const storedValues = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), RESUME_STORAGE_KEYS)
  expect(storedValues).toEqual(RESUME_STORAGE_KEYS.map(() => null))
})

test("Clear all destroys form, dynamic, AI, and tailoring state", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Temporary Person")
  await page.locator("#summary").fill("Temporary summary content")
  await page.locator("#addExperienceBtn").click()
  await page.locator("#tailorBtn").click()
  await page.locator("#tailorJobTitle").fill("Temporary role")
  await page.locator("#tailorJobDesc").fill("Temporary job description containing enough text")
  await page.locator("#tailorCloseBtn").click()
  await page.evaluate(() => {
    document.querySelector("#aiResult").textContent = "Sensitive AI result"
    document.querySelector("#tailorResult").textContent = "Sensitive tailoring result"
    document.querySelector("#shareEmail").href = "mailto:?body=sensitive"
    const addButton = document.querySelector("#addExperienceBtn")
    addButton.disabled = true
    addButton.setAttribute("aria-disabled", "true")
    addButton.title = "Maximum 10 items"
  })

  await page.locator("#moreMenuBtn").click()
  await page.locator("#clearBtn").click()
  await page.locator("#confirmOkBtn").click()

  await expect(page.locator("#fullName")).toHaveValue("")
  await expect(page.locator("#summary")).toHaveValue("")
  await expect(page.locator("#tailorJobTitle")).toHaveValue("")
  await expect(page.locator("#tailorJobDesc")).toHaveValue("")
  await expect(page.locator('.item-card[data-type="experience"]')).toHaveCount(0)
  await expect(page.locator("#aiResult")).toBeEmpty()
  await expect(page.locator("#tailorResult")).toBeEmpty()
  await expect(page.locator("#shareEmail")).toHaveAttribute("href", "#")
  await expect(page.locator("#addExperienceBtn")).toBeEnabled()
  await expect(page.locator("#addExperienceBtn")).toHaveAttribute("aria-disabled", "false")
  await expect(page.locator("#addExperienceBtn")).not.toHaveAttribute("title", /.+/)
  await expect(page.locator("#aiPanel")).not.toHaveClass(/open/)
  await expect(page.locator("#aiPanel")).toHaveAttribute("aria-hidden", "true")
  await expect(page.locator("#aiPanel")).toHaveAttribute("inert", "")
  await expect(page.locator("#tailorModal")).toBeHidden()
})

test("back-forward cache restoration destroys the restored resume DOM", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Cached Person")
  await page.locator("#summary").fill("Content restored from bfcache must be destroyed.")

  await page.evaluate(() => {
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }))
  })

  await expect(page.locator("#fullName")).toHaveValue("")
  await expect(page.locator("#summary")).toHaveValue("")

  await page.locator("#fullName").fill("History Person")
  await page.goto("/privacy.html")
  await page.goBack()
  await expect(page.locator("#fullName")).toHaveValue("")
})

test("session reset closes sensitive dialogs and releases an interrupted onboarding flow", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator("#onboardingOverlay")).toBeVisible()
  await page.locator('[data-wizard-lang="en"]').click()
  await page.locator("#wizardName").fill("Cached Wizard Person")
  await page.locator("#wizardRole").fill("Cached Wizard Role")
  await page.locator('[data-profile="graduate"]').click()
  await page.locator("#wizardNextBtn").click()

  await page.evaluate(() => {
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }))
  })

  await expect(page.locator("#onboardingOverlay")).toBeHidden()
  await expect(page.locator("#wizardName")).toHaveValue("")
  await expect(page.locator("#wizardRole")).toHaveValue("")
  await expect(page.locator("#fullName")).toHaveValue("")
  await expect(page.locator("#targetRole")).toHaveValue("")
  await expect(page.locator("#profileType")).toHaveValue("experienced")
  await expect.poll(() => page.evaluate(() => localStorage.getItem("createcv_onboarded"))).toBeNull()

  await page.keyboard.press("Escape")
  await expect(page.locator("#profileType")).toHaveValue("experienced")
})

test("session reset closes open AI, sharing, tailoring, and confirmation dialogs", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#fullName").fill("Temporary Dialog Person")
  await page.locator("#targetRole").fill("Temporary Dialog Role")

  await page.locator("#aiBtn").click()
  await page.evaluate(() => {
    document.querySelector("#shareBtn").click()
    document.querySelector("#tailorBtn").click()
  })
  await expect(page.locator("#aiPanel")).toHaveClass(/open/)
  await expect(page.locator("#shareModal")).toBeVisible()
  await expect(page.locator("#tailorModal")).toBeVisible()

  await page.evaluate(() => {
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }))
  })

  await expect(page.locator("#aiPanel")).not.toHaveClass(/open/)
  await expect(page.locator("#shareModal")).toBeHidden()
  await expect(page.locator("#tailorModal")).toBeHidden()
  await expect(page.locator("#shareLinkInput")).toHaveValue("")
  await expect(page.locator("#fullName")).toHaveValue("")

  // A pending confirmation must resolve as cancelled; otherwise its awaiting
  // handler could repopulate the newly-cleared session after reset.
  await page.locator("#fullName").fill("Confirmation Race")
  await page.locator("#moreMenuBtn").click()
  await page.locator("#sampleBtn").click()
  await expect(page.locator("#confirmDialog")).toBeVisible()

  await page.evaluate(() => {
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }))
  })

  await expect(page.locator("#confirmDialog")).toHaveCount(0)
  await expect(page.locator("#fullName")).toHaveValue("")
  await expect(page.locator('.item-card[data-type="experience"]')).toHaveCount(0)
})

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
  await expect(page.locator("#shareEmail")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page.locator("#shareBtn")).toBeFocused()
})

test("native sharing never constructs or navigates to a third-party resume query", async ({ page }) => {
  const requestUrls = []
  page.on("request", request => requestUrls.push(request.url()))
  await page.addInitScript(() => {
    window.__nativeShareCalls = []
    Object.defineProperty(window.navigator, "share", {
      configurable: true,
      value: async data => { window.__nativeShareCalls.push(data) },
    })
  })

  await openCleanApp(page)
  await page.locator("#fullName").fill("Native Share Candidate")
  await page.locator("#targetRole").fill("Security Engineer")
  await page.locator("#summary").fill("Synthetic resume content for native sharing verification only.")
  await page.locator("#shareBtn").click()

  const shareUrl = await page.locator("#shareLinkInput").inputValue()
  const payload = new URLSearchParams(new URL(shareUrl).hash.slice(1)).get("cv")
  await expect(page.locator("#shareNative")).toBeVisible()
  await expect(page.locator("#shareNative")).not.toHaveAttribute("href", /.+/u)
  await expect(page.locator("#shareWhatsapp, #shareLinkedin")).toHaveCount(0)

  await page.locator("#shareNative").click()
  await expect.poll(() => page.evaluate(() => window.__nativeShareCalls.length)).toBe(1)
  const shared = await page.evaluate(() => window.__nativeShareCalls[0])
  expect(shared.url).toBe(shareUrl)
  expect(shared.text).toContain("CreateCV")
  expect(page.url()).not.toContain("wa.me")
  expect(page.url()).not.toContain("linkedin.com/sharing")

  for (const requestUrl of requestUrls) {
    expect(requestUrl).not.toContain("wa.me")
    expect(requestUrl).not.toContain("linkedin.com/sharing")
    expect(requestUrl).not.toContain(payload)
    expect(requestUrl.toLowerCase()).not.toContain("%23cv%3d")
  }
})

test("copy link is the fallback when native sharing is unavailable or fails", async ({ page }) => {
  const requestUrls = []
  page.on("request", request => requestUrls.push(request.url()))
  await page.addInitScript(() => {
    window.__copiedShareLinks = []
    Object.defineProperty(window.navigator, "share", { configurable: true, value: undefined })
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async value => { window.__copiedShareLinks.push(value) } },
    })
  })

  await openCleanApp(page)
  await page.locator("#fullName").fill("Copy Fallback Candidate")
  await page.locator("#targetRole").fill("Engineer")
  await page.locator("#summary").fill("Synthetic resume content for copy fallback verification only.")
  await page.locator("#shareBtn").click()

  const shareUrl = await page.locator("#shareLinkInput").inputValue()
  const payload = new URLSearchParams(new URL(shareUrl).hash.slice(1)).get("cv")
  await expect(page.locator("#shareNative")).toBeHidden()
  await expect(page.locator("#copyLinkBtnLabel")).toHaveText("Copy link")
  await page.locator("#copyLinkBtn").click()
  await expect.poll(() => page.evaluate(() => window.__copiedShareLinks.length)).toBe(1)
  expect(await page.evaluate(() => window.__copiedShareLinks[0])).toBe(shareUrl)

  await page.evaluate(() => {
    Object.defineProperty(window.navigator, "share", {
      configurable: true,
      value: async () => { throw new Error("synthetic native share failure") },
    })
    window.__copiedShareLinks.length = 0
  })
  await page.locator("#shareCloseBtn").click()
  await page.locator("#shareBtn").click()
  await expect(page.locator("#shareNative")).toBeVisible()
  await page.locator("#shareNative").click()
  await expect.poll(() => page.evaluate(() => window.__copiedShareLinks.length)).toBe(1)
  expect(await page.evaluate(() => window.__copiedShareLinks[0])).toBe(shareUrl)

  await page.evaluate(() => {
    Object.defineProperty(window.navigator, "share", {
      configurable: true,
      value: async () => {
        const error = new Error("synthetic user cancellation")
        error.name = "AbortError"
        throw error
      },
    })
    window.__copiedShareLinks.length = 0
  })
  await page.locator("#shareNative").click()
  await page.waitForTimeout(50)
  expect(await page.evaluate(() => window.__copiedShareLinks.length)).toBe(0)

  for (const requestUrl of requestUrls) {
    expect(requestUrl).not.toContain("wa.me")
    expect(requestUrl).not.toContain("linkedin.com/sharing")
    expect(requestUrl).not.toContain(payload)
    expect(requestUrl.toLowerCase()).not.toContain("%23cv%3d")
  }
})

test("fragment share data never reaches request URLs and is not restored by navigation", async ({ page }) => {
  const requestUrls = []
  const consoleMessages = []
  page.on("request", request => requestUrls.push(request.url()))
  page.on("console", message => consoleMessages.push(message.text()))

  await openCleanApp(page)
  await page.locator("#fullName").fill("Fragment Test Person")
  await page.locator("#targetRole").fill("Security Engineer")
  await page.locator("#summary").fill("Synthetic resume content used only for fragment security verification.")
  await page.locator("#shareBtn").click()

  const shareUrl = await page.locator("#shareLinkInput").inputValue()
  const parsed = new URL(shareUrl)
  const payload = new URLSearchParams(parsed.hash.slice(1)).get("cv")
  expect(parsed.searchParams.get("shared")).toBe("1")
  expect(parsed.searchParams.has("cv")).toBe(false)
  expect(payload).toMatch(/^v1\.[A-Za-z0-9_-]+$/u)

  const invalidMarkerUrl = new URL(shareUrl)
  invalidMarkerUrl.search = "?shared=0"
  await page.goto(invalidMarkerUrl.toString())
  await expect(page.locator("body")).not.toHaveClass(/shared-view/u)
  await expect.poll(() => new URL(page.url()).hash).toBe("")

  const shareResponse = await page.goto(shareUrl)
  expect(await shareResponse.headerValue("x-robots-tag")).toBe("noindex, nofollow, noarchive")
  expect(await shareResponse.headerValue("cache-control")).toContain("no-store")
  expect(await shareResponse.headerValue("referrer-policy")).toBe("no-referrer")
  await expect(page.locator("body")).toHaveClass(/shared-view/u)
  await expect(page.locator("#cvName")).toHaveText("Fragment Test Person")
  await expect.poll(() => {
    const current = new URL(page.url())
    return `${current.search}|${current.hash}`
  }).toBe("|")

  for (const requestUrl of requestUrls) {
    const requested = new URL(requestUrl)
    expect(requested.searchParams.has("cv")).toBe(false)
    expect(requested.hash).toBe("")
    expect(requestUrl.includes(payload)).toBe(false)
  }
  expect(consoleMessages.some(message => message.includes(payload))).toBe(false)

  await page.goBack()
  await expect(page.locator("body")).not.toHaveClass(/shared-view/u)
  await expect(page.locator("#fullName")).not.toHaveValue("Fragment Test Person")
  await page.goForward()
  await expect(page.locator("body")).not.toHaveClass(/shared-view/u)
  await expect(page.locator("#fullName")).not.toHaveValue("Fragment Test Person")
  await page.reload()
  await expect(page.locator("body")).not.toHaveClass(/shared-view/u)
  await expect(page.locator("#fullName")).not.toHaveValue("Fragment Test Person")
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
  await expect.poll(() => page.evaluate(() => localStorage.getItem("createcv_resume"))).toBeNull()
})

test("removing an experience destination cancels a pending AI writer result without charging it", async ({ page }) => {
  await openCleanApp(page)
  await page.route("**/api/generate-description", async route => {
    await new Promise(resolve => setTimeout(resolve, 1500))
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ mode: "live", state: "ready", bullets: ["Safe generated result"], message: "" }),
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
  await page.locator("#addExperienceBtn").click()
  await expect(page.locator('.item-card[data-type="experience"] .ai-write-counter')).toContainText("3/3")
})

test("AI Writer states recover from cancel, needs-input, HTTP failure, and success", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#addExperienceBtn").click()
  const card = page.locator('.item-card[data-type="experience"]')
  await card.locator('[data-field="title"]').fill("Engineer")
  await card.locator('[data-field="desc"]').fill("Built a verified customer portal.")

  await card.locator(".ai-write-btn").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "editing")
  await card.locator(".ai-write-cancel").click()
  await expect(card.locator(".ai-write-btn")).toBeVisible()
  await expect(card.locator(".ai-write-form")).toBeHidden()

  let mode = "needs_input"
  await page.route("**/api/generate-description", route => {
    if (mode === "error") return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ code: "AI_PROVIDER_REFUSED", error: "Unable to write." }) })
    if (mode === "ready") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "live", state: "ready", bullets: ["Improved verified customer portal reliability."], message: "" }) })
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "live", state: "needs_input", bullets: [], message: "Add one verified outcome." }) })
  })

  await card.locator(".ai-write-btn").click()
  await card.locator(".ai-write-generate").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "needs_input")
  await expect(card.locator(".ai-write-message")).toContainText("Add one verified outcome")
  await expect(card.locator(".ai-write-counter")).toContainText("3/3")
  await expect(card.locator(".ai-write-generate")).toBeEnabled()

  mode = "error"
  await card.locator(".ai-write-generate").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "error")
  await expect(card.locator(".ai-write-message")).toBeVisible()
  await expect(card.locator(".ai-write-counter")).toContainText("3/3")
  await expect(card.locator(".ai-write-generate")).toBeEnabled()

  mode = "ready"
  await card.locator(".ai-write-generate").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "result")
  await expect(card.locator(".ai-write-use")).toBeVisible()
  await expect(card.locator(".ai-write-retry")).toBeVisible()
  await expect(card.locator(".ai-write-counter")).toContainText("2/3")
  await card.locator(".ai-write-retry").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "editing")
  await expect(card.locator('[data-field="desc"]')).toHaveValue("Built a verified customer portal.")
  await card.locator(".ai-write-generate").click()
  await card.locator(".ai-write-use").click()
  await expect(card.locator('[data-field="desc"]')).toHaveValue("Built a verified customer portal.\n• Improved verified customer portal reliability.")
  await expect(card.locator(".ai-write-btn")).toBeVisible()
})

test("AI Writer failures, malformed output, timeout, and cancellation never change the description", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#addExperienceBtn").click()
  const card = page.locator('.item-card[data-type="experience"]')
  const desc = card.locator('[data-field="desc"]')
  const original = "• Original description remains unchanged."
  await card.locator('[data-field="title"]').fill("Engineer")
  await desc.fill(original)
  let mode = "http"
  await page.route("**/api/generate-description", async route => {
    if (mode === "cancel") {
      await new Promise(resolve => setTimeout(resolve, 800))
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "live", state: "ready", bullets: ["Late result."], message: "" }) }).catch(() => {})
    }
    if (mode === "malformed") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "live", state: "ready", message: "" }) })
    const failures = {
      http: [502, "AI_PROVIDER_ERROR"],
      refusal: [502, "AI_PROVIDER_REFUSED"],
      timeout: [504, "AI_PROVIDER_TIMEOUT"],
    }
    const [status, code] = failures[mode]
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code, error: "Unable to write." }) })
  })

  await card.locator(".ai-write-btn").click()
  for (const failureMode of ["http", "refusal", "timeout", "malformed"]) {
    mode = failureMode
    await card.locator(".ai-write-generate").click()
    await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "error")
    await expect(desc).toHaveValue(original)
    await expect(card.locator(".ai-write-counter")).toContainText("3/3")
  }

  mode = "cancel"
  await card.locator(".ai-write-generate").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "loading")
  await card.locator(".ai-write-cancel").evaluate(button => button.click())
  await expect(card.locator(".ai-write-form")).toBeHidden()
  await page.waitForTimeout(900)
  await expect(desc).toHaveValue(original)
  await expect(card.locator(".ai-write-counter")).toContainText("3/3")
})

test("AI Writer preserves existing formatting and appends unique bullets only to the selected experience", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#addExperienceBtn").click()
  await page.locator("#addExperienceBtn").click()
  const cards = page.locator('.item-card[data-type="experience"]')
  const selected = cards.nth(0)
  const other = cards.nth(1)
  const original = "• First achievement!\n\n- Second   result\nFree-form third outcome."
  const otherOriginal = "* Other experience remains byte-for-byte unchanged."
  await selected.locator('[data-field="title"]').fill("Engineer")
  await selected.locator('[data-field="desc"]').fill(original)
  await other.locator('[data-field="title"]').fill("Designer")
  await other.locator('[data-field="desc"]').fill(otherOriginal)
  await selected.locator('[data-field="desc"]').evaluate(element => {
    element.addEventListener("input", () => { element.dataset.mergeInputEvents = String(Number(element.dataset.mergeInputEvents || 0) + 1) })
    element.dataset.mergeInputEvents = "0"
  })
  await page.route("**/api/generate-description", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      mode: "live",
      state: "ready",
      bullets: [
        "first achievement",
        "* SECOND result!!!",
        "Free form third outcome",
        "New fourth achievement.",
        "new fourth achievement!!!",
        "New fifth achievement.",
      ],
      message: "",
    }),
  }))

  await selected.locator(".ai-write-btn").click()
  await selected.locator(".ai-write-generate").click()
  await expect(selected.locator(".ai-write-counter")).toContainText("2/3")
  await selected.locator(".ai-write-use").click()

  const expected = `${original}\n• New fourth achievement.\n• New fifth achievement.`
  await expect(selected.locator('[data-field="desc"]')).toHaveValue(expected)
  await expect(other.locator('[data-field="desc"]')).toHaveValue(otherOriginal)
  await expect(selected.locator('[data-field="desc"]')).toHaveAttribute("data-merge-input-events", "1")
  await expect(selected.locator(".ai-write-counter")).toContainText("2/3")
  await expect.poll(() => page.locator("#cvExperience .resume-item-desc").nth(0).evaluate(element => element.innerHTML.replaceAll("<br>", "\n"))).toBe(expected)
})

test("AI Writer merge no-op, length failure, and exception preserve the original description", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#addExperienceBtn").click()
  const card = page.locator('.item-card[data-type="experience"]')
  const desc = card.locator('[data-field="desc"]')
  await card.locator('[data-field="title"]').fill("Engineer")
  await desc.fill("• Existing achievement.")
  let bullets = ["existing achievement!!!"]
  await page.route("**/api/generate-description", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ mode: "live", state: "ready", bullets, message: "" }),
  }))

  await card.locator(".ai-write-btn").click()
  await card.locator(".ai-write-generate").click()
  await card.locator(".ai-write-use").click()
  await expect(desc).toHaveValue("• Existing achievement.")
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "result")
  await expect(card.locator(".ai-write-message")).toContainText("Nothing new was added")
  await expect(card.locator(".ai-write-counter")).toContainText("2/3")

  await card.locator(".ai-write-retry").click()
  const nearLimit = "x".repeat(1995)
  await desc.fill(nearLimit)
  bullets = ["A new verified result."]
  await card.locator(".ai-write-generate").click()
  await card.locator(".ai-write-use").click()
  await expect(desc).toHaveValue(nearLimit)
  await expect(card.locator(".ai-write-message")).toContainText("too long")
  await expect(card.locator(".ai-write-counter")).toContainText("1/3")

  await card.locator(".ai-write-retry").click()
  const beforeException = "• Preserved when input dispatch fails."
  await desc.fill(beforeException)
  bullets = ["A second verified result."]
  await card.locator(".ai-write-generate").click()
  await desc.evaluate(element => {
    const dispatch = element.dispatchEvent.bind(element)
    element.dispatchEvent = event => {
      if (event.type === "input") throw new Error("simulated merge dispatch failure")
      return dispatch(event)
    }
  })
  await card.locator(".ai-write-use").click()
  await expect(desc).toHaveValue(beforeException)
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "result")
  await expect(card.locator(".ai-write-message")).toContainText("existing description was preserved")
  await expect(card.locator(".ai-write-counter")).toContainText("0/3")
})

test("AI Writer render failure and stale response do not consume allowance", async ({ page }) => {
  await openCleanApp(page)
  await page.locator("#addExperienceBtn").click()
  const card = page.locator('.item-card[data-type="experience"]')
  const desc = card.locator('[data-field="desc"]')
  await card.locator('[data-field="title"]').fill("Engineer")
  await desc.fill("Built a verified portal.")
  let delayed = false
  await page.route("**/api/generate-description", async route => {
    if (delayed) await new Promise(resolve => setTimeout(resolve, 500))
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ mode: "live", state: "ready", bullets: ["Built and maintained a verified portal."], message: "" }) })
  })

  await card.locator(".ai-write-btn").click()
  await page.evaluate(() => {
    const result = document.querySelector('.item-card[data-type="experience"] .ai-write-result')
    Object.defineProperty(result, "innerHTML", { configurable: true, set() { throw new Error("simulated render failure") } })
  })
  await card.locator(".ai-write-generate").click()
  await expect(card.locator(".ai-write-form")).toHaveAttribute("data-state", "error")
  await expect(card.locator(".ai-write-counter")).toContainText("3/3")
  await expect(card.locator(".ai-write-generate")).toBeEnabled()

  await page.reload()
  await page.locator("#addExperienceBtn").click()
  const activeCard = page.locator('.item-card[data-type="experience"]')
  await activeCard.locator('[data-field="title"]').fill("Engineer")
  await activeCard.locator('[data-field="desc"]').fill("Built a verified portal.")
  delayed = true
  await activeCard.locator(".ai-write-btn").click()
  await activeCard.locator(".ai-write-generate").click()
  await activeCard.locator('[data-field="desc"]').fill("User edited this description while waiting.")
  await expect(activeCard.locator(".ai-write-form")).toHaveAttribute("data-state", "editing")
  await expect(activeCard.locator(".ai-write-counter")).toContainText("3/3")
  await expect(activeCard.locator(".ai-write-message")).toBeVisible()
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
