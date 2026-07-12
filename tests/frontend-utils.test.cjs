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

function createWindowEvents() {
  const listeners = new Map()
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener)
    },
    dispatch(type) {
      listeners.get(type)?.forEach(listener => listener({ type }))
    },
  }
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

test("storage reports outcomes and autosave flushes/cancels safely", async () => {
  const events = createWindowEvents()
  global.window = events
  const values = new Map()
  global.localStorage = {
    setItem(key, value) { values.set(key, value) },
    getItem(key) { return values.get(key) ?? null },
    removeItem(key) { values.delete(key) },
  }

  const storage = await loadStorage()
  assert.equal(storage.saveData({ name: "Saved" }), true)

  let current = { name: "First" }
  const statuses = []
  const autosave = storage.createAutosave(() => current, status => statuses.push(status))
  autosave()
  assert.equal(autosave.flush(), true)
  assert.deepEqual(statuses, ["saving", "saved"])
  assert.equal(storage.loadData().state.name, "First")
  assert.equal(storage.loadData().migrated, false)

  current = { name: "Page hide" }
  autosave()
  events.dispatch("pagehide")
  assert.equal(storage.loadData().state.name, "Page hide")

  current = { name: "Cancelled" }
  autosave()
  autosave.cancel()
  events.dispatch("pagehide")
  assert.equal(storage.loadData().state.name, "Page hide")
  autosave.dispose()

  // Legacy bare v3 payloads migrate transparently.
  values.set("createcv_data_v3", JSON.stringify({ name: "Legacy", template: "executive" }))
  const migrated = storage.loadData()
  assert.equal(migrated.migrated, true)
  assert.equal(migrated.state.name, "Legacy")
  assert.equal(migrated.state.template, "executive")

  // Corrupt primary JSON is quarantined and recovered from last-known-good.
  values.set("createcv_data_v3", "{not json")
  const originalWarn2 = console.warn
  console.warn = () => {}
  try {
    const recovered = storage.loadData()
    assert.equal(recovered.recovered, true)
    assert.equal(recovered.state.name, "First")
  } finally {
    console.warn = originalWarn2
  }

  const originalWarn = console.warn
  console.warn = () => {}
  try {
    global.localStorage.setItem = () => { throw new Error("blocked") }
    const failedStatuses = []
    const failed = storage.createAutosave(() => ({ name: "Nope" }), status => failedStatuses.push(status))
    failed()
    assert.equal(failed.flush(), false)
    assert.deepEqual(failedStatuses, ["saving", "error"])
    assert.equal(failedStatuses.includes("saved"), false)
    failed.dispose()
    assert.equal(storage.saveData({ name: "Nope" }), false)
  } finally {
    console.warn = originalWarn
  }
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
