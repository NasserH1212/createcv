"use strict"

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

function getSaasCapabilityRegistry() {
  return SAAS_CAPABILITIES
}

module.exports = {
  AUTHORIZATION_PREREQUISITE,
  getSaasCapabilityRegistry,
}
