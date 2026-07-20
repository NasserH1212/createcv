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
    implementationStatus: "connection_foundation",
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

const PREREQUISITE_NAMES = Object.freeze({
  [AUTHORIZATION_PREREQUISITE]: "Authorization implementation",
})

const PROVIDER_PRESENCE_FIELDS = Object.freeze([
  Object.freeze({ envName: "DATABASE_URL", key: "databaseConfigured" }),
  Object.freeze({ envName: "AUTH_PROVIDER", key: "authProviderConfigured" }),
  Object.freeze({ envName: "AUTH_CLIENT_ID", key: "authClientIdConfigured" }),
  Object.freeze({ envName: "AUTH_CLIENT_SECRET", key: "authClientSecretConfigured" }),
  Object.freeze({ envName: "AUTH_SESSION_SECRET", key: "authSessionSecretConfigured" }),
  Object.freeze({ envName: "EMAIL_PROVIDER", key: "emailProviderConfigured" }),
  Object.freeze({ envName: "EMAIL_API_KEY", key: "emailApiKeyConfigured" }),
  Object.freeze({ envName: "MONITORING_DSN", key: "monitoringConfigured" }),
])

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

function validateSaasDependencies(requested) {
  const byKey = new Map(SAAS_CAPABILITIES.map(capability => [capability.key, capability]))
  const failures = []

  for (const capability of SAAS_CAPABILITIES) {
    if (!requested.get(capability.key)) continue
    const missing = [
      ...capability.dependencies
        .filter(dependency => !requested.get(dependency))
        .map(dependency => Object.freeze({ key: dependency, name: byKey.get(dependency).name })),
      ...capability.prerequisites
        .map(prerequisite => Object.freeze({ key: prerequisite, name: PREREQUISITE_NAMES[prerequisite] })),
    ]
    if (missing.length) {
      failures.push(Object.freeze({
        capabilityKey: capability.key,
        capabilityName: capability.name,
        envFlag: capability.envFlag,
        missing: Object.freeze(missing),
      }))
    }
  }

  if (failures.length) {
    throw new AppError(500, "SAAS_FEATURE_DEPENDENCY_ERROR", "SaaS capability dependencies are not satisfied.", {
      expose: false,
      diagnostics: Object.freeze({ failures: Object.freeze(failures) }),
    })
  }
}

function lockUnimplementedCapabilities(requested) {
  const enabled = SAAS_CAPABILITIES
    .filter(capability => requested.get(capability.key) && capability.implementationStatus === "not_implemented")
    .map(capability => Object.freeze({
      key: capability.key,
      name: capability.name,
      envFlag: capability.envFlag,
      implementationStatus: capability.implementationStatus,
    }))
  if (enabled.length) {
    throw new AppError(500, "SAAS_FEATURE_NOT_IMPLEMENTED", "Enabled SaaS capabilities are not implemented.", {
      expose: false,
      diagnostics: Object.freeze({ enabled: Object.freeze(enabled) }),
    })
  }
}

function resolveSaasConfig(env) {
  const requested = new Map(SAAS_CAPABILITIES.map(capability => [
    capability.key,
    parseStrictBoolean(env, capability.envFlag),
  ]))
  validateSaasDependencies(requested)
  lockUnimplementedCapabilities(requested)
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

function resolveProviderPresence(env) {
  return Object.freeze(Object.fromEntries(PROVIDER_PRESENCE_FIELDS.map(({ envName, key }) => [
    key,
    typeof env[envName] === "string" && env[envName].trim().length > 0,
  ])))
}

function createSaasStartupDiagnostics(saas, providerPresence, database, databaseDiagnostics) {
  const capabilities = Object.freeze(SAAS_CAPABILITIES.map(capability => Object.freeze({
    key: capability.key,
    enabled: Boolean(saas[CONFIG_PROPERTY_BY_KEY[capability.key]]),
    implementationStatus: capability.implementationStatus,
    dependencyValidation: "passed",
  })))
  return Object.freeze({
    event: "saas_configuration",
    enabledCapabilityCount: capabilities.filter(capability => capability.enabled).length,
    capabilities,
    providerConfiguration: providerPresence,
    databaseEnabled: databaseDiagnostics.enabled,
    databaseState: database.state,
    databaseNetworkMode: databaseDiagnostics.networkMode,
    databaseSslMode: databaseDiagnostics.sslMode,
    databasePoolMax: databaseDiagnostics.poolMax,
  })
}

function getSaasCapabilityRegistry() {
  return SAAS_CAPABILITIES
}

module.exports = {
  AUTHORIZATION_PREREQUISITE,
  createSaasStartupDiagnostics,
  getSaasCapabilityRegistry,
  lockUnimplementedCapabilities,
  parseStrictBoolean,
  resolveSaasConfig,
  resolveProviderPresence,
  validateSaasDependencies,
}
