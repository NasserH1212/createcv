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

async function loadAiWriter() {
  const utilsStub = moduleUrl('export const escapeHtml = value => String(value); export const uid = () => "test";')
  const i18nStub = moduleUrl('export const currentLang = "en"; export const t = () => ({});')
  const uiStub = moduleUrl("export function showToast() {}")
  const apiStub = moduleUrl("export function cancelRequest() {} export async function postJson() {}")
  const schemaStub = moduleUrl(`
    export const AI_INPUT_LIMITS = { jobTitle: 120, achievement: 300, years: 10 };
    export const ITEM_FIELDS = { experience: { desc: { max: 2000 } } };
  `)
  const source = readSource("src/modules/AiWriter.js")
    .replace("./Utils.js", utilsStub)
    .replace("./I18n.js", i18nStub)
    .replace("./Ui.js", uiStub)
    .replace("./ApiClient.js", apiStub)
    .replace("./Schema.js", schemaStub)
  return import(moduleUrl(source))
}

async function loadShare() {
  const i18nUrl = moduleUrl(`
    export const currentLang = "en";
    export const t = () => ({
      shareModalTitle: "Share", shareModalDesc: "Share",
      shareCopiedText: "Copied", shareNote: "Note",
      copyBtnLabel: "Copy", copyBtnCopied: "Copied",
      whatsappMsg: "Resume", emailBody: "Resume", emailSubject: "Resume",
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

test("AI Writer preserves existing bullets and appends only stable unique additions", async () => {
  const writer = await loadAiWriter()
  const existing = "• First result.\n- Second result."
  const merge = writer.mergeDescriptionBullets(existing, [
    "first result",
    " New third result. ",
    "new third result!!!",
    "نتيجة رابعة جديدة",
    " نتيجة رابعة جديدة ",
  ], 2000)

  assert.deepEqual(merge, {
    status: "success",
    value: `${existing}\n• New third result.\n• نتيجة رابعة جديدة`,
  })
  assert.equal(writer.mergeDescriptionBullets(existing, ["FIRST RESULT!!!"], 2000).status, "noop")
  assert.deepEqual(writer.mergeDescriptionBullets(existing, ["New result"], 10), {
    status: "error", code: "too_long",
  })
})

test("AI Writer rejected-output paths retain controls and do not consume successful usage", () => {
  const writer = readSource("src/modules/AiWriter.js")
  const i18n = readSource("src/modules/I18n.js")
  const needsInputBranch = writer.slice(writer.indexOf('if (data.state === "needs_input")'), writer.indexOf('if (data.state !== "ready"'))
  const catchBranch = writer.slice(writer.indexOf("} catch (err)"), writer.indexOf("// ─── Result Renderer"))

  assert.doesNotMatch(needsInputBranch, /incrementUsage/u)
  assert.match(writer, /renderResult\([\s\S]*setState\("result"\)[\s\S]*incrementUsage\(\)/u)
  assert.equal((writer.match(/^\s{4}incrementUsage\(\)$/gmu) || []).length, 1)
  assert.match(catchBranch, /setState\("error"/u)
  assert.match(writer, /const editing = \["editing", "needs_input", "error"\]\.includes\(state\)/u)
  assert.match(writer, /if \(generate\) generate\.disabled = state === "loading"/u)
  assert.match(writer, /descTextarea\.value\.trim\(\) !== existingDescription/u)
  assert.match(writer, /AI_PROVIDER_UNGROUNDED_RESPONSE[\s\S]*aiWriteNeedsInput/u)
  assert.match(i18n, /aiWriteNeedsInput:\s+"The suggestion did not meaningfully improve[^\n]+responsibility[^\n]+tool[^\n]+scope[^\n]+measurable result/u)
  assert.match(i18n, /aiWriteNeedsInput:\s+"لم يُحسّن الاقتراح[^\n]+مسؤولية[^\n]+أداة[^\n]+نطاق عمل[^\n]+قابلة للقياس/u)
})

test("Job Match separates skill labels from normalized apply data and preserves stale protection", () => {
  const tailor = readSource("src/modules/JobTailor.js")
  const main = readSource("src/main.js")
  const i18n = readSource("src/modules/I18n.js")

  assert.match(tailor, /class="tailor-old"[^>]*><strong[^>]*>\$\{escapeHtml\(tr\.tailorCurrentLabel\)\}/u)
  assert.match(tailor, /class="tailor-new"[^>]*><strong[^>]*>\$\{escapeHtml\(tr\.tailorSuggestedLabel\)\}/u)
  assert.match(tailor, /data-tailor-value="\$\{escapeHtml\(suggested\)\}"/u)
  assert.doesNotMatch(tailor, /data-tailor-value="[^\n]*(?:tailorCurrentLabel|tailorSuggestedLabel)/u)
  assert.match(tailor, /split\(\/\[,،;؛\\r\\n\]\+\/u\)/u)
  assert.match(tailor, /seen\.has\(comparable\)/u)
  assert.match(tailor, /requestRevision\s*!==\s*getResumeRevision\(\)/u)
  assert.match(main, /if \(field === "skills"\) target = inputs\.skills/u)
  assert.match(main, /if \(field === "experience"\)[\s\S]*data-type='experience'/u)
  assert.match(i18n, /tailorCurrentLabel:\s+"Current"[\s\S]*tailorSuggestedLabel:\s+"Suggested"/u)
  assert.match(i18n, /tailorCurrentLabel:\s+"الحالي"[\s\S]*tailorSuggestedLabel:\s+"المقترح"/u)
})

test("share v1 round-trips Arabic/emoji with URL-safe encoding", async () => {
  global.__shareToasts = []
  global.window = {
    location: { origin: "https://createcv.test", pathname: "/", search: "" },
  }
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
  const param = parsed.searchParams.get("cv")
  assert.match(param, /^v1\.[A-Za-z0-9_-]+$/)
  assert.doesNotMatch(param, /[+/=]/)

  global.window.location.search = parsed.search
  const decoded = share.decodeShareLink()
  assert.equal(decoded.name, state.name)
  assert.equal(decoded.projects[0].url, "https://example.com/work")
  assert.equal(decoded.education[0].current, false)
  assert.equal(global.__shareToasts.length, 0)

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
  const { i18n } = await import(moduleUrl(readSource("src/modules/I18n.js")))
  const noticeIndex = html.indexOf('id="shareNote"')
  const linkIndex = html.indexOf('id="shareLinkInput"')
  const actionsIndex = html.indexOf('class="share-actions"')

  assert.ok(noticeIndex >= 0, "share privacy notice must exist")
  assert.match(html, /class="share-note share-privacy-notice"\s+id="shareNote"/u)
  assert.ok(noticeIndex < linkIndex, "notice must precede the copy control")
  assert.ok(noticeIndex < actionsIndex, "notice must precede social sharing controls")
  assert.match(shareSource, /el\.note\.textContent\s*=\s*tr\.shareNote/u)

  for (const lang of ["en", "ar"]) {
    assert.equal(typeof i18n[lang].shareNote, "string")
    assert.ok(i18n[lang].shareNote.trim().length > 0)
  }
  assert.match(i18n.en.shareNote, /reversible copy/u)
  assert.match(i18n.en.shareNote, /Anyone with the link can view it/u)
  assert.match(i18n.ar.shareNote, /[\u0600-\u06FF]/u)
  assert.doesNotMatch(`${i18n.en.shareNote}\n${i18n.ar.shareNote}`, /ط§|ظ„|ظ…|Ø|Ù|â€¢|â€”|ï¿½|\uFFFD/u)
})

test("editor presents a localized temporary-session notice before CV fields", async () => {
  const html = readSource("public/index.html")
  const mainSource = readSource("src/main.js")
  const { i18n } = await import(moduleUrl(readSource("src/modules/I18n.js")))
  const editorStart = html.indexOf('class="editor-panel"')
  const noticeIndex = html.indexOf('class="session-data-notice"')
  const firstFieldIndex = html.indexOf('id="personalSection"')
  const previewStart = html.indexOf('id="previewPanel"')
  const printableStart = html.indexOf('id="resumePreview"')

  assert.ok(editorStart >= 0 && noticeIndex > editorStart, "notice must be inside the editor")
  assert.ok(noticeIndex < firstFieldIndex, "notice must precede the first editable section")
  assert.ok(noticeIndex < previewStart && noticeIndex < printableStart, "notice must remain outside preview content")
  assert.match(html, /<p id="editorSubtitle" class="session-data-notice">/u)
  assert.match(mainSource, /"editorEyebrow","editorTitle","editorSubtitle"/u)

  for (const lang of ["en", "ar"]) {
    assert.equal(typeof i18n[lang].editorSubtitle, "string")
    assert.ok(i18n[lang].editorSubtitle.trim().length > 0)
  }
  assert.match(i18n.en.editorSubtitle, /not automatically saved permanently/iu)
  assert.match(i18n.en.editorSubtitle, /Refreshing or closing/iu)
  assert.match(i18n.en.editorSubtitle, /export your CV|keep a copy/iu)
  assert.match(i18n.ar.editorSubtitle, /[\u0600-\u06FF]/u)
  assert.match(i18n.ar.editorSubtitle, /لا يتم حفظ|بشكل دائم/u)
  assert.match(i18n.ar.editorSubtitle, /تحديث الصفحة|إغلاقها/u)
  assert.match(i18n.ar.editorSubtitle, /صدّر|احتفظ بنسخة/u)
  assert.doesNotMatch(`${i18n.en.editorSubtitle}\n${i18n.ar.editorSubtitle}`, /ط§|ظ„|ظ…|Ø|Ù|â€¢|â€”|ï¿½|\uFFFD/u)
})

test("share decoder safely supports legacy base64 and rejects bad data", async () => {
  global.__shareToasts = []
  global.window = {
    location: { origin: "https://createcv.test", pathname: "/", search: "" },
  }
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
  global.window.location.search = `?cv=${legacyBase64}`
  assert.match(share.decodeShareLink().name, /^سارة/)

  const originalError = console.error
  console.error = () => {}
  try {
    global.__shareToasts.length = 0
    global.window.location.search = "?cv=v2.invalid"
    assert.equal(share.decodeShareLink(), null)
    assert.equal(global.__shareToasts.at(-1)[1], "error")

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
  const listeners = new Map()
  global.window = {
    addEventListener(type, listener) {
      listeners.set(type, listener)
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type)
    },
    print() {
      stateDuringPrint = {
        title: global.document.title,
        panelDisplay: panel.style.display,
        headerDisplay: header.style.display,
      }
      listeners.get("afterprint")?.()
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
  assert.equal(listeners.size, 0)
})

test("print export normalizes filenames and restores state after failures and repeated calls", async () => {
  const pdf = await import(moduleUrl(readSource("src/modules/Pdf.js")))
  assert.equal(pdf.normalizePrintTitle("  Sara: CV?.PDF  "), "Sara- CV-")
  assert.equal(pdf.normalizePrintTitle("<>|.pdf"), "-")
  assert.equal(pdf.normalizePrintTitle(""), "CreateCV-Resume")

  const header = { style: { display: "grid" } }
  const panel = { style: { display: "none" }, querySelector: () => header }
  const preview = { closest: () => panel }
  const listeners = new Map()
  global.document = { title: "Original title" }
  global.window = {
    addEventListener(type, listener) {
      listeners.set(type, listener)
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type)
    },
    print() {
      throw new Error("print failed")
    },
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(pdf.exportPDF(preview, "Unsafe/File.pdf"), /print failed/u)
    assert.equal(global.document.title, "Original title")
    assert.equal(panel.style.display, "none")
    assert.equal(header.style.display, "grid")
    assert.equal(listeners.size, 0)
  }
})

test("print CSS isolates the existing resume preview from application UI", () => {
  const css = readSource("public/styles/main.css")
  const pdfSource = readSource("src/modules/Pdf.js")
  const printCss = css.slice(css.indexOf("@media print"))

  assert.match(printCss, /#mainApp\s*>\s*:not\(#previewPanel\)\s*\{\s*display:\s*none\s*!important;/u)
  assert.match(printCss, /\.topbar[^}]*\.editor-panel[^}]*\.toast-container[^}]*display:\s*none\s*!important;/su)
  assert.match(printCss, /\.panel-header[\s\S]*?display:\s*none\s*!important;/u)
  assert.match(printCss, /\.resume-paper\s*\{[\s\S]*?display:\s*block\s*!important;/u)
  assert.match(printCss, /\.resume-paper\s*\{[\s\S]*?box-shadow:\s*none\s*!important;/u)
  assert.match(printCss, /html, body\s*\{[\s\S]*?background:\s*#fff\s*!important;/u)
  assert.doesNotMatch(pdfSource, /\.remove\(|removeChild\(|replaceChildren\(/u)
})

test("print CSS uses an A4 multi-page model without clipping long entries", () => {
  const css = readSource("public/styles/main.css")
  const pageCss = css.slice(css.indexOf("@page"), css.indexOf("@media print"))
  const printCss = css.slice(css.indexOf("@media print"))
  const paperRule = printCss.match(/\.resume-paper\s*\{([\s\S]*?)\n\s*\}/u)?.[1] || ""

  assert.match(pageCss, /size:\s*A4\s*;/u)
  assert.match(pageCss, /margin:\s*18mm\s+18mm\s+16mm\s*;/u)
  assert.match(paperRule, /height:\s*auto\s*!important;/u)
  assert.match(paperRule, /max-height:\s*none\s*!important;/u)
  assert.match(paperRule, /overflow:\s*visible\s*!important;/u)
  assert.match(paperRule, /transform:\s*none\s*!important;/u)
  assert.match(paperRule, /zoom:\s*1\s*!important;/u)
  assert.doesNotMatch(paperRule, /297mm/u)
  assert.match(printCss, /\.resume-section\s+h3\s*\{[^}]*break-after:\s*avoid/u)
  assert.match(printCss, /\.resume-item\s*\{[^}]*break-inside:\s*auto/u)
  assert.match(printCss, /\.resume-item-head\s*\{[^}]*break-after:\s*avoid/u)
  assert.match(printCss, /\.tag-list\s*\{[^}]*break-inside:\s*avoid/u)
  assert.match(printCss, /\.resume-paper\s*,\s*\.resume-paper\s+\*\s*\{\s*overflow-wrap:\s*anywhere/u)
})

test("export control has complete localized browser-print guidance outside the resume", () => {
  const html = readSource("public/index.html")
  const css = readSource("public/styles/main.css")
  const i18n = readSource("src/modules/I18n.js")
  const main = readSource("src/main.js")
  const printCss = css.slice(css.indexOf("@media print"))
  const noticeIndex = html.indexOf('id="exportPrintGuidance"')

  assert.match(html, /id="pdfBtn"[^>]*aria-describedby="exportPrintGuidance"/u)
  assert.ok(noticeIndex > html.indexOf('id="pdfBtn"'))
  assert.ok(noticeIndex < html.indexOf('id="mainApp"'))
  assert.ok(noticeIndex < html.indexOf('id="resumePreview"'))
  assert.match(html, /id="exportPrintGuidance"[^>]*>Export note:[^<]*A4[^<]*Headers and footers[^<]*<\/p>/u)
  assert.match(i18n, /exportPrintGuidance:\s+"Export note:[^"]+A4[^"]+Headers and footers[^"]+"/u)
  assert.match(i18n, /exportPrintGuidance:\s+"ملاحظة التصدير:[^"]+A4[^"]+الرؤوس والتذييلات[^"]+"/u)
  assert.match(i18n, /[\u0600-\u06FF]/u)
  assert.doesNotMatch(i18n.match(/exportPrintGuidance:[^\n]+/gu)?.join("\n") || "", /ط§|ظ„|ظ…|Ø|Ù|â€¢|â€”|ï¿½/u)
  assert.match(main, /"exportPrintGuidance"/u)
  assert.match(printCss, /\.export-print-guidance[^}]*display:\s*none\s*!important;/su)
})
