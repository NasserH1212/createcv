"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const {
  AUTHORIZATION_PREREQUISITE,
  getSaasCapabilityRegistry,
} = require("../server/lib/saas-config.js")

const EXPECTED_FLAGS = [
  "SAAS_ACCOUNTS_ENABLED",
  "SAAS_DATABASE_ENABLED",
  "SAAS_SAVED_RESUMES_ENABLED",
  "SAAS_SUBSCRIPTIONS_ENABLED",
  "SAAS_FILE_STORAGE_ENABLED",
  "SAAS_ADMIN_ENABLED",
]

function collectFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name)
    return entry.isDirectory() ? collectFiles(target) : [target]
  })
}

test("SaaS registry defines six unique immutable unimplemented capabilities", () => {
  const registry = getSaasCapabilityRegistry()
  assert.equal(registry.length, 6)
  assert.equal(new Set(registry.map(item => item.key)).size, 6)
  assert.equal(new Set(registry.map(item => item.envFlag)).size, 6)
  assert.deepEqual(registry.map(item => item.envFlag).sort(), [...EXPECTED_FLAGS].sort())
  assert.ok(registry.every(item => item.implementationStatus === "not_implemented"))
  assert.ok(registry.every(item => item.serverOnly && item.safeForStartupDiagnostics))
  assert.ok(Object.isFrozen(registry))
  assert.ok(registry.every(item => Object.isFrozen(item) && Object.isFrozen(item.dependencies) && Object.isFrozen(item.prerequisites)))
  assert.throws(() => registry.push({}), TypeError)
  assert.throws(() => { registry[0].name = "changed" }, TypeError)
  assert.throws(() => registry[0].dependencies.push("admin"), TypeError)
})

test("SaaS registry dependency graph is valid and acyclic", () => {
  const registry = getSaasCapabilityRegistry()
  const keys = new Set(registry.map(item => item.key))
  for (const item of registry) {
    assert.ok(item.dependencies.every(dependency => keys.has(dependency)))
  }

  const visiting = new Set()
  const visited = new Set()
  const byKey = new Map(registry.map(item => [item.key, item]))
  function visit(key) {
    assert.ok(!visiting.has(key), `Circular dependency at ${key}`)
    if (visited.has(key)) return
    visiting.add(key)
    for (const dependency of byKey.get(key).dependencies) visit(dependency)
    visiting.delete(key)
    visited.add(key)
  }
  for (const key of keys) visit(key)

  assert.deepEqual(byKey.get("admin").prerequisites, [AUTHORIZATION_PREREQUISITE])
})

test("client input cannot alter the server registry", () => {
  const attemptedRequestData = {
    SAAS_ACCOUNTS_ENABLED: "true",
    body: { implementationStatus: "implemented" },
  }
  const before = JSON.stringify(getSaasCapabilityRegistry())
  assert.equal(getSaasCapabilityRegistry(attemptedRequestData), getSaasCapabilityRegistry())
  assert.equal(JSON.stringify(getSaasCapabilityRegistry()), before)
})

test("SaaS registry contains metadata only and no secret values", () => {
  const serialized = JSON.stringify(getSaasCapabilityRegistry())
  assert.doesNotMatch(serialized, /(?:api[_-]?key|credential|dsn|password|secret|token|https?:\/\/)/iu)
})

test("SaaS environment flags do not appear in client files", () => {
  const roots = [path.join(__dirname, "..", "src"), path.join(__dirname, "..", "public")]
  for (const file of roots.flatMap(collectFiles)) {
    const content = fs.readFileSync(file, "utf8")
    for (const flag of EXPECTED_FLAGS) assert.doesNotMatch(content, new RegExp(flag, "u"), file)
  }
})
