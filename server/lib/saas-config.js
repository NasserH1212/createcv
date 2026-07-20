"use strict"

const { AppError } = require("./errors.js")

const AUTHORIZATION_PREREQUISITE = "authorization_implementation"

function freezeCapability(capability) {
  return Object.freeze({
    ...capability,
    dependencies: Object.freeze([...capability.dependencies]),
    prerequisites: Object.freeze([...capability.prerequisites]),
  })
}

const SAAS_CAPABILITIES = Object.freeze([
  freezeCapability({
    key: "accounts",
    envFlag: "SAAS_ACCOUNTS_ENABLED",
    name: "Accounts and authentication",
    implementationStatus: "not_implemented",
    dependencies: [],
    prerequisites: [],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
  freezeCapability({
    key: "database",
    envFlag: "SAAS_DATABASE_ENABLED",
    name: "Database-backed product data",
    implementationStatus: "not_implemented",
    dependencies: [],
    prerequisites: [],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
  freezeCapability({
    key: "savedResumes",
    envFlag: "SAAS_SAVED_RESUMES_ENABLED",
    name: "Saved resumes",
    implementationStatus: "not_implemented",
    dependencies: ["accounts", "database"],
    prerequisites: [],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
  freezeCapability({
    key: "subscriptions",
    envFlag: "SAAS_SUBSCRIPTIONS_ENABLED",
    name: "Subscriptions and billing",
    implementationStatus: "not_implemented",
    dependencies: ["accounts", "database"],
    prerequisites: [],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
  freezeCapability({
    key: "fileStorage",
    envFlag: "SAAS_FILE_STORAGE_ENABLED",
    name: "User file storage",
    implementationStatus: "not_implemented",
    dependencies: ["accounts", "database"],
    prerequisites: [],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
  freezeCapability({
    key: "admin",
    envFlag: "SAAS_ADMIN_ENABLED",
    name: "Administrative tools",
    implementationStatus: "not_implemented",
    dependencies: ["accounts", "database"],
    prerequisites: [AUTHORIZATION_PREREQUISITE],
    serverOnly: true,
    safeForStartupDiagnostics: true,
  }),
])

const CONFIG_PROPERTY_BY_KEY = Object.freeze({
  accounts: "accountsEnabled",
  database: "databaseEnabled",
  savedResumes: "savedResumesEnabled",
  subscriptions: "subscriptionsEnabled",
  fileStorage: "fileStorageEnabled",
  admin: "adminEnabled",
})

function invalidBoolean(name) {
  return new AppError(500, "CONFIG_INVALID_BOOLEAN", `Invalid ${name}. Expected a Boolean value.`, { expose: false })
}

function parseStrictBoolean(env, name) {
  const raw = env[name]
  if (raw === undefined) return false
  if (typeof raw !== "string") throw invalidBoolean(name)
  const value = raw.trim().toLowerCase()
  if (value === "") return false
  if (value === "true") return true
  if (value === "false") return false
  throw invalidBoolean(name)
}

function resolveSaasConfig(env) {
  const requested = new Map(SAAS_CAPABILITIES.map(capability => [
    capability.key,
    parseStrictBoolean(env, capability.envFlag),
  ]))
  const effective = new Map()

  function isEnabled(capability) {
    if (effective.has(capability.key)) return effective.get(capability.key)
    const enabled = requested.get(capability.key)
      && capability.implementationStatus !== "not_implemented"
      && capability.prerequisites.length === 0
      && capability.dependencies.every(dependency => isEnabled(SAAS_CAPABILITIES.find(item => item.key === dependency)))
    effective.set(capability.key, enabled)
    return enabled
  }

  return Object.freeze(Object.fromEntries(SAAS_CAPABILITIES.map(capability => [
    CONFIG_PROPERTY_BY_KEY[capability.key],
    isEnabled(capability),
  ])))
}

function getSaasCapabilityRegistry() {
  return SAAS_CAPABILITIES
}

module.exports = {
  AUTHORIZATION_PREREQUISITE,
  getSaasCapabilityRegistry,
  parseStrictBoolean,
  resolveSaasConfig,
}
