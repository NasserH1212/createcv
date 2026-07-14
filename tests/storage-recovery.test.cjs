"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const ROOT = path.resolve(__dirname, "..")

function moduleUrl(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
}

async function loadStorage() {
  const source = fs.readFileSync(path.join(ROOT, "src/modules/Storage.js"), "utf8")
  return import(moduleUrl(source))
}

function fakeStorage(values, { blocked = false } = {}) {
  return {
    getItem(key) {
      if (blocked) throw new Error("blocked")
      return values.get(key) ?? null
    },
    setItem() { throw new Error("resume cleanup must never write") },
    removeItem(key) {
      if (blocked) throw new Error("blocked")
      values.delete(key)
    },
  }
}

test("memory-only storage cleanup removes every current and legacy resume key", async () => {
  const storage = await loadStorage()
  const values = new Map(storage.RESUME_STORAGE_KEYS.map(key => [key, `sensitive:${key}`]))
  values.set("createcv_theme", "dark")
  values.set("cv_lang", "ar")
  values.set("createcv_onboarded", "1")
  global.localStorage = fakeStorage(values)

  const result = storage.clearDataResult()
  assert.equal(result.ok, true)
  assert.equal(result.code, "cleared")
  storage.RESUME_STORAGE_KEYS.forEach(key => assert.equal(values.has(key), false, key))
  assert.equal(values.get("createcv_theme"), "dark")
  assert.equal(values.get("cv_lang"), "ar")
  assert.equal(values.get("createcv_onboarded"), "1")
})

test("resume cleanup reports blocked storage without claiming success", async () => {
  const storage = await loadStorage()
  global.localStorage = fakeStorage(new Map(), { blocked: true })

  const originalWarn = console.warn
  console.warn = () => {}
  try {
    const result = storage.clearDataResult()
    assert.equal(result.ok, false)
    assert.equal(result.errors.length, storage.RESUME_STORAGE_KEYS.length)
    assert.equal(storage.clearData(), false)
  } finally {
    console.warn = originalWarn
  }
})
