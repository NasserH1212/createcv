"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

const ROOT = path.resolve(__dirname, "..")

function moduleUrl(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
}

async function loadStorage() {
  const schemaUrl = pathToFileURL(path.join(ROOT, "src/modules/ResumeSchema.mjs")).href
  const source = fs.readFileSync(path.join(ROOT, "src/modules/Storage.js"), "utf8")
    .replace("./Schema.js", schemaUrl)
  return import(moduleUrl(source))
}

function createWindowEvents() {
  return { addEventListener() {}, removeEventListener() {} }
}

test("storage verifies writes, recovers corrupt primary data, and clears every resume key", async () => {
  const values = new Map()
  global.window = createWindowEvents()
  global.localStorage = {
    getItem(key) { return values.get(key) ?? null },
    setItem(key, value) { values.set(key, value) },
    removeItem(key) { values.delete(key) },
  }

  const storage = await loadStorage()
  assert.equal(storage.saveDataResult({ name: "First" }).ok, true)
  assert.equal(storage.saveDataResult({ name: "Second" }).ok, true)
  assert.equal(storage.loadBackupResult().state.name, "First")

  values.set("createcv_data_v3", "{corrupt json")
  const recovered = storage.loadDataResult()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.state.name, "First")
  assert.ok(values.has("createcv_quarantine_v1"))

  values.set("createcv_data_v2", JSON.stringify({ name: "Legacy" }))
  values.set("createcv_data_v1", JSON.stringify({ name: "Older" }))
  values.set("createcv_data", JSON.stringify({ name: "Oldest" }))
  const cleared = storage.clearDataResult()
  assert.equal(cleared.ok, true)
  for (const key of [
    "createcv_data_v3",
    "createcv_backup_v1",
    "createcv_quarantine_v1",
    "createcv_data_v2",
    "createcv_data_v1",
    "createcv_data",
  ]) {
    assert.equal(values.has(key), false)
  }
})

test("storage never reports success when a write cannot be verified", async () => {
  const values = new Map()
  global.window = createWindowEvents()
  global.localStorage = {
    getItem(key) { return values.get(key) ?? null },
    setItem(key, value) {
      values.set(key, key === "createcv_data_v3" ? `${value}x` : value)
    },
    removeItem(key) { values.delete(key) },
  }

  const storage = await loadStorage()
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    const result = storage.saveDataResult({ name: "Unverified" })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, "write-failed")
    assert.equal(storage.saveData({ name: "Unverified" }), false)
  } finally {
    console.warn = originalWarn
  }
})
