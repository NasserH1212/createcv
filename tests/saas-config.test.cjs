"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const {
  AUTHORIZATION_PREREQUISITE,
  createSaasStartupDiagnostics,
  getSaasCapabilityRegistry,
  lockUnimplementedCapabilities,
  parseStrictBoolean,
  resolveSaasConfig,
  resolveProviderPresence,
  validateSaasDependencies,
} = require("../server/lib/saas-config.js")
const { readConfig } = require("../server/lib/config.js")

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

test("SaaS registry defines six unique immutable capabilities with one connection foundation", () => {
  const registry = getSaasCapabilityRegistry()
  assert.equal(registry.length, 6)
  assert.equal(new Set(registry.map(item => item.key)).size, 6)
  assert.equal(new Set(registry.map(item => item.envFlag)).size, 6)
  assert.deepEqual(registry.map(item => item.envFlag).sort(), [...EXPECTED_FLAGS].sort())
  assert.equal(registry.find(item => item.key === "database").implementationStatus, "connection_foundation")
  assert.ok(registry.filter(item => item.key !== "database").every(item => item.implementationStatus === "not_implemented"))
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

test("strict SaaS Boolean parsing accepts only trimmed true and false strings", () => {
  for (const value of [undefined, "", "   ", "false", " FALSE "]) {
    assert.equal(parseStrictBoolean({ FLAG: value }, "FLAG"), false)
  }
  for (const value of ["true", " TRUE ", "TrUe"]) {
    assert.equal(parseStrictBoolean({ FLAG: value }, "FLAG"), true)
  }
})

test("strict SaaS Boolean parsing rejects coercions without reflecting supplied values", () => {
  const invalidValues = [
    "yes", "no", "on", "off", "1", "0", "enabled", "disabled", "null", "undefined",
    "tru", "true false", "[]", "{}", 1, 0, true, false, ["true"], { value: "true" },
  ]
  for (const value of invalidValues) {
    assert.throws(
      () => parseStrictBoolean({ SAAS_ACCOUNTS_ENABLED: value }, "SAAS_ACCOUNTS_ENABLED"),
      error => {
        assert.equal(error.code, "CONFIG_INVALID_BOOLEAN")
        assert.equal(error.expose, false)
        assert.match(error.message, /SAAS_ACCOUNTS_ENABLED/u)
        assert.match(error.message, /Boolean/u)
        assert.doesNotMatch(error.message, new RegExp(String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"))
        return true
      },
    )
  }
})

test("resolved SaaS configuration is frozen, disabled by default, and implementation-locked", () => {
  const expected = {
    accountsEnabled: false,
    databaseEnabled: false,
    savedResumesEnabled: false,
    subscriptionsEnabled: false,
    fileStorageEnabled: false,
    adminEnabled: false,
  }
  assert.deepEqual(resolveSaasConfig({}), expected)
  assert.throws(
    () => resolveSaasConfig(flags("SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED")),
    error => error.code === "SAAS_FEATURE_NOT_IMPLEMENTED",
  )
  assert.ok(Object.isFrozen(resolveSaasConfig({})))
  assert.throws(() => { resolveSaasConfig({}).accountsEnabled = true }, TypeError)
})

test("existing configuration resolves SaaS flags once without NODE_ENV inference", () => {
  const config = readConfig({ NODE_ENV: "production" })
  assert.ok(Object.isFrozen(config))
  assert.ok(Object.isFrozen(config.saas))
  assert.deepEqual(config.saas, resolveSaasConfig({}))
  assert.throws(
    () => readConfig({ SAAS_DATABASE_ENABLED: "enabled" }),
    error => error.code === "CONFIG_INVALID_BOOLEAN" && error.expose === false,
  )
})

function flags(...enabled) {
  return Object.fromEntries(EXPECTED_FLAGS.map(flag => [flag, enabled.includes(flag) ? "true" : "false"]))
}

function dependencyFailure(env) {
  try {
    resolveSaasConfig(env)
    assert.fail("Expected dependency validation to fail")
  } catch (error) {
    assert.equal(error.code, "SAAS_FEATURE_DEPENDENCY_ERROR")
    assert.equal(error.expose, false)
    return error
  }
}

test("dependent SaaS capabilities fail with deterministic missing dependencies", () => {
  const cases = [
    ["SAAS_SAVED_RESUMES_ENABLED", ["accounts", "database"]],
    ["SAAS_SUBSCRIPTIONS_ENABLED", ["accounts", "database"]],
    ["SAAS_FILE_STORAGE_ENABLED", ["accounts", "database"]],
    ["SAAS_ADMIN_ENABLED", ["accounts", "database", AUTHORIZATION_PREREQUISITE]],
  ]
  for (const [flag, expected] of cases) {
    const error = dependencyFailure(flags(flag))
    assert.deepEqual(error.diagnostics.failures[0].missing.map(item => item.key), expected)
  }
})

test("partially satisfied and multiple dependency failures retain registry ordering", () => {
  const partial = dependencyFailure(flags("SAAS_ACCOUNTS_ENABLED", "SAAS_SAVED_RESUMES_ENABLED"))
  assert.deepEqual(partial.diagnostics.failures[0].missing.map(item => item.key), ["database"])

  const multiple = dependencyFailure(flags(
    "SAAS_SAVED_RESUMES_ENABLED",
    "SAAS_SUBSCRIPTIONS_ENABLED",
    "SAAS_FILE_STORAGE_ENABLED",
  ))
  assert.deepEqual(multiple.diagnostics.failures.map(item => item.capabilityKey), [
    "savedResumes", "subscriptions", "fileStorage",
  ])
  assert.ok(Object.isFrozen(multiple.diagnostics))
  assert.ok(Object.isFrozen(multiple.diagnostics.failures))
  assert.ok(multiple.diagnostics.failures.every(failure => Object.isFrozen(failure) && Object.isFrozen(failure.missing)))
})

test("dependency errors contain safe registry metadata and no environment values", () => {
  const syntheticSecret = "postgres://user:päss@host/db?token=سري\r\nINJECTED"
  const error = dependencyFailure({
    ...flags("SAAS_SAVED_RESUMES_ENABLED"),
    DATABASE_URL: syntheticSecret,
    UNRECOGNIZED_INPUT: syntheticSecret,
  })
  const serialized = JSON.stringify({ message: error.message, diagnostics: error.diagnostics })
  assert.doesNotMatch(serialized, /postgres|päss|token=|سري|INJECTED/iu)
  assert.deepEqual(Object.keys(error.diagnostics.failures[0]).sort(), [
    "capabilityKey", "capabilityName", "envFlag", "missing",
  ])
})

test("valid dependency combinations pass dependency validation before implementation locking", () => {
  const requested = new Map([
    ["accounts", true],
    ["database", true],
    ["savedResumes", true],
    ["subscriptions", false],
    ["fileStorage", false],
    ["admin", false],
  ])
  assert.doesNotThrow(() => validateSaasDependencies(requested))
  assert.throws(() => lockUnimplementedCapabilities(requested), error => {
    assert.equal(error.code, "SAAS_FEATURE_NOT_IMPLEMENTED")
    assert.deepEqual(error.diagnostics.enabled.map(item => item.key), ["accounts", "savedResumes"])
    return true
  })
})

test("all-disabled SaaS configuration succeeds and request data cannot bypass dependencies", () => {
  assert.doesNotThrow(() => resolveSaasConfig(flags()))
  const requestData = {
    headers: { SAAS_ACCOUNTS_ENABLED: "true", SAAS_DATABASE_ENABLED: "true" },
    query: { SAAS_ACCOUNTS_ENABLED: "true" },
    cookies: { SAAS_DATABASE_ENABLED: "true" },
    body: { SAAS_ACCOUNTS_ENABLED: "true", SAAS_DATABASE_ENABLED: "true" },
    SAAS_SAVED_RESUMES_ENABLED: "true",
  }
  const error = dependencyFailure(requestData)
  assert.deepEqual(error.diagnostics.failures[0].missing.map(item => item.key), ["accounts", "database"])
})

test("SaaS startup diagnostics expose only safe Boolean presence indicators", () => {
  const syntheticSecret = " postgres://user:päss@host/db?token=سري\r\nINJECTED "
  const presence = resolveProviderPresence({
    DATABASE_URL: syntheticSecret,
    AUTH_PROVIDER: syntheticSecret,
    AUTH_CLIENT_ID: syntheticSecret,
    AUTH_CLIENT_SECRET: syntheticSecret,
    AUTH_SESSION_SECRET: syntheticSecret,
    EMAIL_PROVIDER: syntheticSecret,
    EMAIL_API_KEY: syntheticSecret,
    MONITORING_DSN: syntheticSecret,
  })
  assert.ok(Object.values(presence).every(value => value === true))
  assert.ok(Object.isFrozen(presence))

  const diagnostics = createSaasStartupDiagnostics(
    resolveSaasConfig({}),
    presence,
    { state: "disabled" },
    { enabled: false, networkMode: "private", sslMode: "disable", poolMax: 5 },
  )
  assert.equal(diagnostics.event, "saas_configuration")
  assert.equal(diagnostics.enabledCapabilityCount, 0)
  assert.equal(diagnostics.capabilities.length, 6)
  assert.ok(diagnostics.capabilities.every(capability => (
    capability.enabled === false
    && capability.dependencyValidation === "passed"
  )))
  assert.equal(diagnostics.capabilities.find(item => item.key === "database").implementationStatus, "connection_foundation")
  const serialized = JSON.stringify(diagnostics)
  assert.doesNotMatch(serialized, /postgres|päss|token=|سري|INJECTED|DATABASE_URL|AUTH_CLIENT_SECRET/iu)
})

test("SaaS validation contract is identical across development, test, and production", () => {
  const environments = ["development", "test", "production"]
  const disabled = {
    accountsEnabled: false,
    databaseEnabled: false,
    savedResumesEnabled: false,
    subscriptionsEnabled: false,
    fileStorageEnabled: false,
    adminEnabled: false,
  }
  for (const nodeEnv of environments) {
    assert.deepEqual(readConfig({ NODE_ENV: nodeEnv }).saas, disabled, `${nodeEnv}: absent`)
    assert.deepEqual(readConfig({ NODE_ENV: nodeEnv, ...flags() }).saas, disabled, `${nodeEnv}: false`)
    assert.deepEqual(readConfig({
      NODE_ENV: nodeEnv,
      ...Object.fromEntries(EXPECTED_FLAGS.map(flag => [flag, " \t "])),
    }).saas, disabled, `${nodeEnv}: empty`)

    assert.throws(
      () => readConfig({ NODE_ENV: nodeEnv, SAAS_ACCOUNTS_ENABLED: " TrUe " }),
      error => error.code === "SAAS_FEATURE_NOT_IMPLEMENTED",
      `${nodeEnv}: case and whitespace`,
    )
    assert.throws(
      () => readConfig({
        NODE_ENV: nodeEnv,
        SAAS_ACCOUNTS_ENABLED: "invalid",
        SAAS_SAVED_RESUMES_ENABLED: "true",
      }),
      error => error.code === "CONFIG_INVALID_BOOLEAN",
      `${nodeEnv}: parsing precedence`,
    )
    assert.throws(
      () => readConfig({ NODE_ENV: nodeEnv, SAAS_SAVED_RESUMES_ENABLED: "true" }),
      error => error.code === "SAAS_FEATURE_DEPENDENCY_ERROR",
      `${nodeEnv}: dependency precedence`,
    )
    assert.throws(
      () => readConfig({
        NODE_ENV: nodeEnv,
        SAAS_ACCOUNTS_ENABLED: "true",
        SAAS_DATABASE_ENABLED: "true",
        SAAS_SAVED_RESUMES_ENABLED: "true",
      }),
      error => error.code === "SAAS_FEATURE_NOT_IMPLEMENTED",
      `${nodeEnv}: implementation lock`,
    )
  }
})

test("dependency and implementation matrix covers every capability combination", () => {
  const dependencyCases = [
    ["SAAS_SAVED_RESUMES_ENABLED"],
    ["SAAS_SUBSCRIPTIONS_ENABLED"],
    ["SAAS_FILE_STORAGE_ENABLED"],
    ["SAAS_ADMIN_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_SAVED_RESUMES_ENABLED"],
    ["SAAS_DATABASE_ENABLED", "SAAS_SUBSCRIPTIONS_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED", "SAAS_ADMIN_ENABLED"],
  ]
  for (const enabled of dependencyCases) {
    assert.throws(() => resolveSaasConfig(flags(...enabled)), error => error.code === "SAAS_FEATURE_DEPENDENCY_ERROR")
  }

  const implementationCases = [
    ["SAAS_ACCOUNTS_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED", "SAAS_SAVED_RESUMES_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED", "SAAS_SUBSCRIPTIONS_ENABLED"],
    ["SAAS_ACCOUNTS_ENABLED", "SAAS_DATABASE_ENABLED", "SAAS_FILE_STORAGE_ENABLED"],
  ]
  for (const enabled of implementationCases) {
    assert.throws(() => resolveSaasConfig(flags(...enabled)), error => error.code === "SAAS_FEATURE_NOT_IMPLEMENTED")
  }
  assert.equal(resolveSaasConfig(flags("SAAS_DATABASE_ENABLED")).databaseEnabled, true)
})

test("future provider placeholders never enable SaaS capabilities in any environment", () => {
  const futureValues = {
    DATABASE_URL: " configured ",
    AUTH_PROVIDER: "configured",
    AUTH_CLIENT_ID: "configured",
    AUTH_CLIENT_SECRET: "configured",
    AUTH_SESSION_SECRET: "configured",
    EMAIL_PROVIDER: "configured",
    EMAIL_API_KEY: "configured",
    MONITORING_DSN: "configured",
  }
  for (const nodeEnv of ["development", "test", "production"]) {
    const config = readConfig({ NODE_ENV: nodeEnv, ...flags(), ...futureValues })
    assert.ok(Object.values(config.saas).every(value => value === false))
    assert.ok(Object.values(config.saasProviderPresence).every(value => value === true))
  }
})
