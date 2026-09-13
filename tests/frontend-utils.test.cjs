"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

const ROOT = path.resolve(__dirname, "..")

function readSource(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8")
}

function moduleUrl(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
}

const schemaUrl = pathToFileURL(path.join(ROOT, "src/modules/ResumeSchema.mjs")).href
const utilsUrl = moduleUrl(
  readSource("src/modules/Utils.js").replace("./Schema.js", schemaUrl)
)

async function loadAts() {
  const source = readSource("src/modules/Ats.js")
    .replace("./Utils.js", utilsUrl)
    .replace("./Schema.js", schemaUrl)
  return import(moduleUrl(source))
}

async function loadStorage() {
  const source = readSource("src/modules/Storage.js")
    .replace("./Schema.js", schemaUrl)
  return import(moduleUrl(source))
}

async function loadShare() {
  const i18nUrl = moduleUrl(`
    export const currentLang = "en";
    export const t = () => ({
      shareModalTitle: "Share", shareModalDesc: "Share",
      shareCopiedText: "Copied", shareNote: "Note",
      copyBtnLabel: "Copy link", copyBtnCopied: "Copied",
      shareNativeText: "Resume", emailBody: "Resume", emailSubject: "Resume",
      toastShareOpened: "Opened"
    });
  `)
  const uiUrl = moduleUrl(`
    export function showToast(...args) { globalThis.__shareToasts.push(args); }
    export function createFocusTrap() {
      return { activate() {}, deactivate() {} };
    }
    export function openModal() {}
    export function closeModal() {}
    export function prepareModal() {}
  `)
  const source = readSource("src/modules/Share.js")
    .replace("./Utils.js", utilsUrl)
    .replace("./I18n.js", i18nUrl)
    .replace("./Ui.js", uiUrl)
    .replace("./Schema.js", schemaUrl)
  return import(moduleUrl(source))
}

function installShareWindow(url = "https://createcv.test/") {
  const replacements = []
  global.window = {
    location: new URL(url),
    history: {
      state: null,
      replaceState(state, _title, nextUrl) {
        this.state = state
        replacements.push(nextUrl)
        global.window.location = new URL(nextUrl, global.window.location.origin)
      },
    },
  }
  return replacements
}

test("splitComma supports Arabic and English separators", async () => {
  const { splitComma } = await import(utilsUrl)
  assert.deepEqual(
    splitComma("JavaScript، React; Node.js\nPython؛ SQL, Git"),
    ["JavaScript", "React", "Node.js", "Python", "SQL", "Git"]
  )
  assert.deepEqual(splitComma("  ، ;\n"), [])
})

test("safeHttpUrl normalizes domains and rejects unsafe protocols", async () => {
  const { safeHttpUrl } = await import(utilsUrl)
  assert.equal(safeHttpUrl("example.com/portfolio"), "https://example.com/portfolio")
  assert.equal(safeHttpUrl("example.com:8080/work"), "https://example.com:8080/work")
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/")
  assert.equal(safeHttpUrl("javascript:alert(1)"), null)
  assert.equal(safeHttpUrl("data:text/html,unsafe"), null)
  assert.equal(safeHttpUrl("/relative/path"), null)
})

test("graduate ATS scoring replaces required experience with projects", async () => {
  const { calculateATSScore } = await loadAts()
  const common = {
    name: "Sara", role: "Software Engineer", email: "sara@example.com",
    phone: "+966500000000", location: "Riyadh",
    linkedin: "linkedin.com/in/sara", github: "github.com/sara",
    summary: "A".repeat(130),
    skills: "JavaScript، React; Node.js\nPython, SQL, Git, Docker, AWS, HTML, CSS",
    education: [{ degree: "BSc", university: "University" }],
    languages: [{ language: "Arabic", level: "Native" }],
  }

  const graduateScore = calculateATSScore({
    ...common,
    profileType: "graduate",
    projects: [{ name: "Project 1" }, { name: "Project 2" }],
    experience: [],
  })
  const experiencedScore = calculateATSScore({
    ...common,
    profileType: "experienced",
    projects: [],
    experience: [],
  })

  assert.equal(graduateScore, 100)
  assert.equal(experiencedScore, 77)

  const invalidContactsScore = calculateATSScore({
    name: "Sara",
    role: "Engineer",
    email: "not-an-email",
    phone: "123",
    linkedin: "javascript:alert(1)",
    github: "/relative",
  })
  assert.equal(invalidContactsScore, 20)
})

test("resume storage API is deletion-only and preserves allowed preferences", async () => {
  const values = new Map()
  values.set("createcv_data_v3", JSON.stringify({ name: "Sensitive" }))
  values.set("createcv_backup_v1", JSON.stringify({ name: "Backup" }))
  values.set("createcv_theme", "dark")
  values.set("cv_lang", "ar")
  values.set("createcv_onboarded", "1")
  global.localStorage = {
    setItem() { throw new Error("resume storage must never write") },
    getItem(key) { return values.get(key) ?? null },
    removeItem(key) { values.delete(key) },
  }

  const storage = await loadStorage()
  assert.equal(typeof storage.saveData, "undefined")
  assert.equal(typeof storage.loadData, "undefined")
  assert.equal(typeof storage.createAutosave, "undefined")
  assert.equal(storage.clearData(), true)
  storage.RESUME_STORAGE_KEYS.forEach(key => assert.equal(values.has(key), false, key))
  assert.equal(values.get("createcv_theme"), "dark")
  assert.equal(values.get("cv_lang"), "ar")
  assert.equal(values.get("createcv_onboarded"), "1")
})

test("session reset invalidates value-identical async snapshots", async () => {
  const coordinator = await import(moduleUrl(readSource("src/modules/StateCoordinator.js")))
  const state = { summary: "", skills: "" }
  const snapshot = coordinator.captureResumeSnapshot(state, ["summary", "skills"])

  assert.deepEqual(coordinator.getSnapshotConflicts(snapshot, state), [])
  coordinator.resetResumeStateCoordinator()
  assert.deepEqual(coordinator.getSnapshotConflicts(snapshot, state), ["summary", "skills"])
})

test("canonical schema normalizes, clamps, and migrates consistently", async () => {
  const Schema = await import(schemaUrl)

  // Compact share keys and full keys resolve identically.
  const fromCompact = Schema.normalizeResumeState({ n: "Sara", pt: "graduate", tmpl: "minimal" }).state
  assert.equal(fromCompact.name, "Sara")
  assert.equal(fromCompact.profileType, "graduate")
  assert.equal(fromCompact.template, "minimal")

  // Truncation is reported, never silent.
  const { state, issues } = Schema.normalizeResumeState({
    name: "x".repeat(500),
    education: Array.from({ length: 15 }, () => ({ degree: "BSc" })),
  })
  assert.equal(state.name.length, Schema.LIMITS.name)
  assert.equal(state.education.length, Schema.MAX_SECTION_ITEMS)
  assert.ok(issues.some(i => i.code === "truncated" && i.path === "name"))
  assert.ok(issues.some(i => i.code === "list-truncated" && i.path === "education"))

  // Booleans preserved, non-booleans coerced safely.
  const flags = Schema.normalizeResumeState({
    experience: [{ title: "Dev", current: true }, { title: "Ops", current: "yes" }],
  }).state
  assert.equal(flags.experience[0].current, true)
  assert.equal(flags.experience[1].current, false)

  // Invalid enums fall back to defaults instead of leaking arbitrary values.
  const enums = Schema.normalizeResumeState({ template: "<script>", lang: "xx", profileType: "admin" }).state
  assert.equal(enums.template, "classic")
  assert.equal(enums.lang, "en")
  assert.equal(enums.profileType, "experienced")

  // Unsafe project URLs are stripped and reported.
  const urls = Schema.normalizeResumeState({
    projects: [{ name: "P", url: "javascript:alert(1)" }, { name: "Q", url: "example.com/x" }],
  })
  assert.equal(urls.state.projects[0].url, "")
  assert.equal(urls.state.projects[1].url, "https://example.com/x")
  assert.ok(urls.issues.some(i => i.code === "unsafe-url"))

  // Arabic-Indic digits count as digits for phone validation.
  assert.equal(Schema.isValidPhone("٠٥٠١٢٣٤٥٦٧"), true)
  assert.equal(Schema.isValidPhone("۰۵۰۱۲۳۴۵"), true)
  assert.equal(Schema.isValidPhone("abc"), false)

  // Envelope round trip + legacy migration.
  const envelope = Schema.toStorageEnvelope(Schema.normalizeResumeState({ name: "Env" }).state)
  assert.equal(envelope.v, Schema.SCHEMA_VERSION)
  assert.equal(Schema.migrateStoredData(envelope).migrated, false)
  assert.equal(Schema.migrateStoredData({ name: "Old" }).migrated, true)
  assert.equal(Schema.migrateStoredData("garbage"), null)

  // Future versions degrade gracefully instead of destroying data.
  const future = Schema.migrateStoredData({ v: 99, data: { name: "Future" } })
  assert.equal(future.state.name, "Future")
  assert.ok(future.issues.some(i => i.code === "newer-version"))

  // escapeHtml is attribute-safe (quotes escaped).
  const { escapeHtml } = await import(utilsUrl)
  assert.equal(escapeHtml(`a"b'c<d>&`), "a&quot;b&#39;c&lt;d&gt;&amp;")
})

test("canonical strict mode rejects without truncating while recover mode warns", async () => {
  const Schema = await import(schemaUrl)
  const tooLong = "x".repeat(Schema.LIMITS.name + 5)
  const oversized = Array.from({ length: Schema.MAX_SECTION_ITEMS + 1 }, (_, index) => ({ degree: `Degree ${index}` }))

  const strict = Schema.normalizeResume({ name: tooLong, education: oversized }, { mode: "strict" })
  assert.equal(strict.ok, false)
  assert.equal(strict.data.name, tooLong)
  assert.equal(strict.data.education.length, oversized.length)
  assert.ok(strict.errors.some(error => error.code === "too-long" && error.path === "name"))
  assert.ok(strict.errors.some(error => error.code === "too-many-items" && error.path === "education"))

  const recovered = Schema.normalizeResume({ name: tooLong, education: oversized }, { mode: "recover" })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.data.name.length, Schema.LIMITS.name)
  assert.equal(recovered.data.education.length, Schema.MAX_SECTION_ITEMS)
  assert.ok(recovered.warnings.some(warning => warning.code === "truncated"))
  assert.ok(recovered.warnings.some(warning => warning.code === "list-truncated"))
})

test("AI Writer assigns restored titles as a DOM property, never HTML markup", () => {
  const source = readSource("src/modules/AiWriter.js")
  assert.doesNotMatch(source, /value="\$\{escapeHtml\(titleInput/u)
  assert.match(source, /initialJobTitle\.value\s*=\s*titleInput\?\.value/u)
})

test("share v1 round-trips Arabic/emoji with URL-safe encoding", async () => {
  global.__shareToasts = []
  const replacements = installShareWindow()
  const share = await loadShare()
  const state = {
    name: "سارة 🚀", role: "مهندسة برمجيات", email: "sara@example.com",
    phone: "", location: "الرياض", linkedin: "", github: "",
    summary: "ملخص احترافي", skills: "JavaScript، React",
    profileType: "graduate", lang: "ar", template: "classic",
    education: [{ degree: "بكالوريوس", university: "جامعة", current: false }],
    experience: [],
    projects: [{ name: "آمن", url: "example.com/work", desc: "وصف" }],
    certifications: [], languages: [{ language: "العربية", level: "اللغة الأم" }],
  }

  const link = share.generateShareLink(state)
  const parsed = new URL(link)
  const param = new URLSearchParams(parsed.hash.slice(1)).get("cv")
  assert.equal(parsed.searchParams.get("shared"), "1")
  assert.equal(parsed.searchParams.has("cv"), false)
  assert.match(param, /^v1\.[A-Za-z0-9_-]+$/)
  assert.doesNotMatch(param, /[+/=]/)

  global.window.location = parsed
  const decoded = share.decodeShareLink()
  assert.equal(decoded.name, state.name)
  assert.equal(decoded.projects[0].url, "https://example.com/work")
  assert.equal(decoded.education[0].current, false)
  assert.equal(global.__shareToasts.length, 0)
  assert.equal(global.window.location.search, "")
  assert.equal(global.window.location.hash, "")
  assert.equal(replacements.at(-1), "/")

  // Strict mode REFUSES to encode unsafe URLs (clear error, no silent
  // stripping) — the user is told instead of losing data invisibly.
  const originalError = console.error
  console.error = () => {}
  try {
    const unsafe = share.generateShareLink({
      ...state,
      projects: [{ name: "غير آمن", url: "javascript:alert(1)", desc: "" }],
    })
    assert.equal(unsafe, "")
    assert.equal(global.__shareToasts.at(-1)[1], "error")
  } finally {
    console.error = originalError
  }
})

test("share modal presents a localized reversible-link privacy notice before sharing controls", async () => {
  const html = readSource("public/index.html")
  const shareSource = readSource("src/modules/Share.js")
  const privacy = readSource("public/privacy.html")
  const { i18n } = await import(moduleUrl(readSource("src/modules/I18n.js")))
  const noticeIndex = html.indexOf('id="shareNote"')
  const linkIndex = html.indexOf('id="shareLinkInput"')
  const actionsIndex = html.indexOf('class="share-actions"')

  assert.ok(noticeIndex >= 0, "share privacy notice must exist")
  assert.match(html, /class="share-note share-privacy-notice"\s+id="shareNote"/u)
  assert.ok(noticeIndex < linkIndex, "notice must precede the copy control")
  assert.ok(noticeIndex < actionsIndex, "notice must precede sharing controls")
  assert.match(shareSource, /el\.note\.textContent\s*=\s*tr\.shareNote/u)
  assert.match(html, /<button type="button" id="shareNative"/u)
  assert.doesNotMatch(html, /id="share(?:Whatsapp|Linkedin)"/u)
  assert.doesNotMatch(shareSource, /https:\/\/(?:wa\.me|www\.linkedin\.com\/sharing)/u)

  for (const lang of ["en", "ar"]) {
    assert.equal(typeof i18n[lang].shareNote, "string")
    assert.ok(i18n[lang].shareNote.trim().length > 0)
    assert.equal(typeof i18n[lang].shareNativeLabel, "string")
    assert.equal(typeof i18n[lang].shareNativeText, "string")
    assert.match(i18n[lang].copyBtnLabel, lang === "en" ? /Copy link/u : /نسخ الرابط/u)
  }
  assert.match(i18n.en.shareNote, /reversible copy/u)
  assert.match(i18n.en.shareNote, /Anyone with the link can view it/u)
  assert.match(i18n.en.shareNote, /app or recipient you choose receives the link/u)
  assert.match(i18n.ar.shareNote, /[\u0600-\u06FF]/u)
  assert.match(i18n.ar.shareNote, /التطبيق أو المستلم الذي تختاره الرابط/u)
  assert.doesNotMatch(`${i18n.en.shareNote}\n${i18n.ar.shareNote}`, /ط§|ظ„|ظ…|Ø|Ù|â€¢|â€”|ï¿½|\uFFFD/u)
  assert.match(privacy, /URL fragment[\s\S]*?do not send to CreateCV in the HTTP request target/u)
  assert.match(privacy, /older links[\s\S]*?\?cv=[\s\S]*?accepted once/u)
  assert.match(privacy, /جزء الرابط[\s\S]*?لا يرسله المتصفح إلى CreateCV ضمن طلب HTTP/u)
})

test("share decoder safely supports legacy base64 and rejects bad data", async () => {
  global.__shareToasts = []
  const replacements = installShareWindow("https://createcv.test/?utm=campaign#section")
  const share = await loadShare()

  let legacyJson
  let legacyBase64
  for (let i = 0; i < 100 && !legacyBase64?.includes("+"); i += 1) {
    legacyJson = JSON.stringify({
      n: `سارة 🚀 ${i}`, r: "Engineer", lang: "ar", tmpl: "classic",
      pt: "graduate", edu: [], exp: [], proj: [], cert: [], langs: [],
    })
    legacyBase64 = Buffer.from(legacyJson, "utf8").toString("base64")
  }
  assert.match(legacyBase64, /\+/)
  global.window.location.search = `?utm=campaign&cv=${legacyBase64}`
  assert.match(share.decodeShareLink().name, /^سارة/)
  assert.equal(global.window.location.search, "?utm=campaign")
  assert.equal(global.window.location.hash, "#section")
  assert.equal(replacements.at(-1), "/?utm=campaign#section")

  const originalError = console.error
  console.error = () => {}
  try {
    global.__shareToasts.length = 0
    global.window.location = new URL("https://createcv.test/?shared=1#cv=v2.invalid")
    assert.equal(share.decodeShareLink(), null)
    assert.equal(global.__shareToasts.at(-1)[1], "error")
    assert.equal(global.window.location.search, "")
    assert.equal(global.window.location.hash, "")

    global.window.location = new URL("https://createcv.test/?shared=1#cv=v1.invalid*")
    assert.equal(share.decodeShareLink(), null)
    assert.equal(global.window.location.hash, "")

    global.window.location = new URL(`https://createcv.test/?shared=1#cv=v1.${"a".repeat(8001)}`)
    assert.equal(share.decodeShareLink(), null)
    assert.equal(global.window.location.hash, "")

    global.window.location = new URL(`https://createcv.test/?cv=${legacyBase64}#cv=v1.invalid`)
    assert.equal(share.decodeShareLink(), null)
    assert.equal(global.window.location.search, "")
    assert.equal(global.window.location.hash, "")

    const canonical = new URL(share.generateShareLink({
      name: "Marker", role: "Engineer", profileType: "experienced",
      lang: "en", template: "classic", education: [], experience: [],
      projects: [], certifications: [], languages: [],
    }))
    const fragmentParam = new URLSearchParams(canonical.hash.slice(1)).get("cv")
    for (const markerCase of [
      `https://createcv.test/#cv=${fragmentParam}`,
      `https://createcv.test/?shared=0#cv=${fragmentParam}`,
      `https://createcv.test/?shared=1&shared=1#cv=${fragmentParam}`,
    ]) {
      global.window.location = new URL(markerCase)
      assert.equal(share.decodeShareLink(), null)
      assert.equal(global.window.location.search, "")
      assert.equal(global.window.location.hash, "")
    }

    const oversized = {
      name: "Large", role: "Role", profileType: "experienced", lang: "en", template: "classic",
      education: [], projects: [], certifications: [], languages: [],
      experience: Array.from({ length: 10 }, (_, i) => ({
        title: `Role ${i}`, company: "Company", start: "", end: "",
        desc: "x".repeat(2000), current: false,
      })),
    }
    assert.equal(share.generateShareLink(oversized), "")
    assert.equal(global.__shareToasts.at(-1)[1], "error")
  } finally {
    console.error = originalError
  }
})

test("print export preserves text flow and restores page state", async () => {
  const pdf = await import(moduleUrl(readSource("src/modules/Pdf.js")))
  const panel = { style: { display: "none" }, querySelector: () => header }
  const header = { style: { display: "flex" } }
  const preview = { closest: selector => selector === ".preview-panel" ? panel : null }
  global.document = { title: "CreateCV" }
  let stateDuringPrint
  global.window = {
    print() {
      stateDuringPrint = {
        title: global.document.title,
        panelDisplay: panel.style.display,
        headerDisplay: header.style.display,
      }
    },
  }

  await pdf.exportPDF(preview, "Sara/Resume.pdf")
  assert.deepEqual(stateDuringPrint, {
    title: "Sara-Resume",
    panelDisplay: "block",
    headerDisplay: "none",
  })
  assert.equal(global.document.title, "CreateCV")
  assert.equal(panel.style.display, "none")
  assert.equal(header.style.display, "flex")
})
