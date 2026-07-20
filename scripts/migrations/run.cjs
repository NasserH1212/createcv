"use strict"

const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { pathToFileURL } = require("node:url")

const { migrationConfigSummary, readMigrationConfig } = require("../../server/lib/migration-config.js")

const COMMANDS = new Set(["check", "create", "manifest", "dry-run", "up", "down"])
const MIGRATION_PATTERN = /^(\d{14})-([a-z0-9]+(?:-[a-z0-9]+)*)\.cjs$/u
const SAFE_FILES = new Set(["README.md", "checksums.json"])
const FORBIDDEN_SOURCE = [
  /process\.env/u,
  /\b(?:https?|net|tls|dns|undici|axios|node-fetch)\b/iu,
  /(?:postgres(?:ql)?|mysql|mongodb):\/\//iu,
  /\b(?:password|secret|api[_-]?key|private[_-]?key)\s*[:=]/iu,
  /\b(?:fake|noLock|no-lock|noCheckOrder|no-check-order|noSingleTransaction|no-single-transaction)\b/u,
]

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function resolvePaths(root = path.resolve(__dirname, "..", "..")) {
  return Object.freeze({
    root,
    directory: path.join(root, "migrations"),
    manifest: path.join(root, "migrations", "checksums.json"),
    template: path.join(root, "scripts", "migrations", "template.cjs"),
  })
}

function migrationFiles(paths, fsApi = fs) {
  if (!fsApi.existsSync(paths.directory) || !fsApi.statSync(paths.directory).isDirectory()) {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration directory is missing.")
  }
  const names = fsApi.readdirSync(paths.directory).sort()
  const migrations = []
  const ids = new Set()
  for (const name of names) {
    if (SAFE_FILES.has(name)) continue
    const match = MIGRATION_PATTERN.exec(name)
    if (!match) throw codedError("MIGRATIONS_COMMAND_INVALID", `Unexpected migration file: ${name}`)
    if (ids.has(match[1])) throw codedError("MIGRATIONS_COMMAND_INVALID", `Duplicate migration identifier: ${match[1]}`)
    ids.add(match[1])
    const source = fsApi.readFileSync(path.join(paths.directory, name), "utf8")
    for (const pattern of FORBIDDEN_SOURCE) {
      if (pattern.test(source)) throw codedError("MIGRATIONS_COMMAND_INVALID", `Unsafe migration source: ${name}`)
    }
    migrations.push(name)
  }
  return migrations
}

function checksumEntries(paths, fsApi = fs) {
  return Object.fromEntries(migrationFiles(paths, fsApi).map(name => [
    name,
    crypto.createHash("sha256").update(fsApi.readFileSync(path.join(paths.directory, name))).digest("hex"),
  ]))
}

function manifestDocument(entries) {
  return { version: 1, algorithm: "sha256", migrations: entries }
}

function validateManifest(paths, fsApi = fs) {
  let manifest
  try {
    manifest = JSON.parse(fsApi.readFileSync(paths.manifest, "utf8"))
  } catch {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration checksum manifest is missing or invalid.")
  }
  if (manifest?.version !== 1 || manifest?.algorithm !== "sha256" || !manifest.migrations || Array.isArray(manifest.migrations)) {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration checksum manifest has an invalid format.")
  }
  const actual = checksumEntries(paths, fsApi)
  if (JSON.stringify(manifest.migrations) !== JSON.stringify(actual)) {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration checksum manifest does not match migration files.")
  }
  return Object.freeze({ files: Object.keys(actual) })
}

function normalizeName(raw) {
  if (typeof raw !== "string" || raw.trim() === "" || /[\\/\x00-\x1f\x7f]/u.test(raw) || path.isAbsolute(raw) || raw.includes("..")) {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "A safe migration name is required.")
  }
  const name = raw.trim().toLowerCase().replace(/\s+/gu, "-")
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration name is invalid.")
  return name
}

function utcTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:T]/gu, "").slice(0, 14)
}

function createMigration(rawName, paths, options = {}) {
  const fsApi = options.fs || fs
  const name = normalizeName(rawName)
  const filename = `${utcTimestamp(options.now)}-${name}.cjs`
  const destination = path.join(paths.directory, filename)
  if (!path.resolve(destination).startsWith(`${path.resolve(paths.directory)}${path.sep}`)) {
    throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration path is invalid.")
  }
  if (!fsApi.existsSync(paths.template)) throw codedError("MIGRATIONS_COMMAND_INVALID", "Migration template is missing.")
  fsApi.copyFileSync(paths.template, destination, fs.constants.COPYFILE_EXCL)
  return path.posix.join("migrations", filename)
}

function writeManifest(paths, fsApi = fs) {
  const document = manifestDocument(checksumEntries(paths, fsApi))
  fsApi.writeFileSync(paths.manifest, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", flag: "w" })
  return document
}

async function defaultRunner(options) {
  const module = await import("node-pg-migrate")
  return module.default(options)
}

function runnerOptions(config, paths, command) {
  return Object.freeze({
    databaseUrl: config.connectionString,
    dir: paths.directory,
    direction: command === "down" ? "down" : "up",
    count: command === "down" ? 1 : undefined,
    dryRun: command === "dry-run",
    migrationsSchema: config.settings.schema,
    migrationsTable: config.settings.table,
    createMigrationsSchema: command !== "dry-run",
    checkOrder: true,
    singleTransaction: true,
    noLock: false,
    advisoryLockMode: "fail",
    verbose: false,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  })
}

function parseCommand(argv) {
  const [command, ...args] = argv
  if (!COMMANDS.has(command)) throw codedError("MIGRATIONS_COMMAND_INVALID", "Unsupported migration command.")
  if (command === "create") {
    if (args.length !== 1) throw codedError("MIGRATIONS_COMMAND_INVALID", "Create requires exactly one migration name.")
    return { command, name: args[0] }
  }
  if (command === "down") {
    if (args.length !== 1 || args[0] !== "--confirm-down-one") throw codedError("MIGRATIONS_COMMAND_INVALID", "Down requires --confirm-down-one.")
    return { command }
  }
  if (args.length !== 0) throw codedError("MIGRATIONS_COMMAND_INVALID", "Unexpected migration arguments.")
  return { command }
}

async function execute(argv, options = {}) {
  const parsed = parseCommand(argv)
  const paths = options.paths || resolvePaths()
  const env = options.env || process.env
  if (parsed.command === "check") {
    readMigrationConfig(env)
    return { command: "check", ...validateManifest(paths, options.fs) }
  }
  if (parsed.command === "create") return { command: "create", path: createMigration(parsed.name, paths, options) }
  if (parsed.command === "manifest") return { command: "manifest", manifest: writeManifest(paths, options.fs) }

  validateManifest(paths, options.fs)
  const direction = parsed.command === "down" ? "down" : "up"
  const config = readMigrationConfig(env, { requireDatabase: true, direction, count: direction === "down" ? 1 : undefined })
  const summary = migrationConfigSummary(config, env)
  const run = options.runner || defaultRunner
  await run(runnerOptions(config, paths, parsed.command))
  return { command: parsed.command, targetEnvironment: summary.targetEnvironment, direction, count: direction === "down" ? 1 : undefined }
}

async function main() {
  try {
    const result = await execute(process.argv.slice(2))
    if (result.path) process.stdout.write(`${result.path}\n`)
    else process.stdout.write(`${JSON.stringify({ ...result, manifest: result.manifest ? "updated" : undefined })}\n`)
  } catch (error) {
    process.stderr.write(`${error.code || "MIGRATIONS_COMMAND_INVALID"}: migration command failed\n`)
    process.exitCode = 1
  }
}

if (require.main === module) void main()

module.exports = {
  checksumEntries,
  createMigration,
  execute,
  manifestDocument,
  migrationFiles,
  normalizeName,
  parseCommand,
  resolvePaths,
  runnerOptions,
  validateManifest,
  writeManifest,
}
