"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

const runner = require("../scripts/migrations/run.cjs")

const URL = "postgresql://user:p%40ss@private.invalid:5432/createcv?token=hidden"

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "createcv-migrations-"))
  const paths = runner.resolvePaths(root)
  fs.mkdirSync(paths.directory, { recursive: true })
  fs.mkdirSync(path.dirname(paths.template), { recursive: true })
  fs.writeFileSync(paths.template, '"use strict"\nexports.up = () => {}\nexports.down = () => {}\n')
  fs.writeFileSync(paths.manifest, `${JSON.stringify(runner.manifestDocument({}), null, 2)}\n`)
  return { root, paths, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

function migration(fx, name, source = '"use strict"\nexports.up = () => {}\nexports.down = () => {}\n') {
  fs.writeFileSync(path.join(fx.paths.directory, name), source)
}

function enabled(overrides = {}) {
  return { MIGRATIONS_ENABLED: "true", MIGRATIONS_DATABASE_URL: URL, MIGRATIONS_TARGET_ENV: "test", ...overrides }
}

test("only the six approved commands and exact arguments are accepted", () => {
  for (const command of ["check", "manifest", "dry-run", "up"]) assert.deepEqual(runner.parseCommand([command]), { command })
  assert.deepEqual(runner.parseCommand(["create", "safe name"]), { command: "create", name: "safe name" })
  assert.deepEqual(runner.parseCommand(["down", "--confirm-down-one"]), { command: "down" })
  for (const argv of [["redo"], ["fake"], ["up", "--no-lock"], ["down"], ["down", "all"], ["check", "extra"]]) {
    assert.throws(() => runner.parseCommand(argv), error => error.code === "MIGRATIONS_COMMAND_INVALID")
  }
})

test("migration names reject traversal and normalize safe spaces", () => {
  assert.equal(runner.normalizeName("add safe metadata"), "add-safe-metadata")
  for (const name of ["", "../escape", "a/b", "a\\b", "C:\\absolute", "bad_name", "bad\nname", "two..dots"]) {
    assert.throws(() => runner.normalizeName(name), error => error.code === "MIGRATIONS_COMMAND_INVALID")
  }
})

test("create writes only a timestamped CJS file from the template", () => {
  const fx = fixture()
  try {
    const result = runner.createMigration("safe change", fx.paths, { now: new Date("2026-07-20T12:34:56Z") })
    assert.equal(result, "migrations/20260720123456-safe-change.cjs")
    assert.equal(fs.readFileSync(path.join(fx.root, ...result.split("/")), "utf8"), fs.readFileSync(fx.paths.template, "utf8"))
    assert.deepEqual(JSON.parse(fs.readFileSync(fx.paths.manifest, "utf8")).migrations, {})
  } finally { fx.cleanup() }
})

test("file validation rejects duplicates, extensions, unsafe imports, secrets, and environment reads", () => {
  const cases = [
    { names: ["20260720120000-one.cjs", "20260720120000-two.cjs"] },
    { names: ["20260720120000-one.js"] },
    { name: "20260720120000-one.cjs", source: 'require("node:https")' },
    { name: "20260720120000-one.cjs", source: "process.env.SECRET" },
    { name: "20260720120000-one.cjs", source: 'const password = "x"' },
    { name: "20260720120000-one.cjs", source: "const noLock = true" },
  ]
  for (const spec of cases) {
    const fx = fixture()
    try {
      if (spec.names) for (const name of spec.names) migration(fx, name)
      else migration(fx, spec.name, spec.source)
      assert.throws(() => runner.migrationFiles(fx.paths), error => error.code === "MIGRATIONS_COMMAND_INVALID")
    } finally { fx.cleanup() }
  }
})

test("manifest generation is deterministic and uses relative sorted names", () => {
  const fx = fixture()
  try {
    migration(fx, "20260720120002-second.cjs")
    migration(fx, "20260720120001-first.cjs")
    const first = runner.writeManifest(fx.paths)
    const bytes = fs.readFileSync(fx.paths.manifest, "utf8")
    const second = runner.writeManifest(fx.paths)
    assert.deepEqual(first, second)
    assert.equal(fs.readFileSync(fx.paths.manifest, "utf8"), bytes)
    assert.deepEqual(Object.keys(first.migrations), ["20260720120001-first.cjs", "20260720120002-second.cjs"])
    assert.doesNotMatch(bytes, new RegExp(fx.root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"))
  } finally { fx.cleanup() }
})

test("integrity rejects mismatch, missing entries, and unexpected entries", () => {
  const fx = fixture()
  try {
    migration(fx, "20260720120000-one.cjs")
    runner.writeManifest(fx.paths)
    assert.deepEqual(runner.validateManifest(fx.paths).files, ["20260720120000-one.cjs"])
    fs.appendFileSync(path.join(fx.paths.directory, "20260720120000-one.cjs"), "// changed\n")
    assert.throws(() => runner.validateManifest(fx.paths))
    runner.writeManifest(fx.paths)
    const manifest = JSON.parse(fs.readFileSync(fx.paths.manifest, "utf8"))
    delete manifest.migrations["20260720120000-one.cjs"]
    fs.writeFileSync(fx.paths.manifest, JSON.stringify(manifest))
    assert.throws(() => runner.validateManifest(fx.paths))
    manifest.migrations["unexpected.cjs"] = "0".repeat(64)
    fs.writeFileSync(fx.paths.manifest, JSON.stringify(manifest))
    assert.throws(() => runner.validateManifest(fx.paths))
  } finally { fx.cleanup() }
})

test("dry-run and up inject fixed safe migration options without connecting", async () => {
  const fx = fixture()
  try {
    const calls = []
    for (const command of ["dry-run", "up"]) await runner.execute([command], { paths: fx.paths, env: enabled(), runner: async options => calls.push(options) })
    assert.equal(calls[0].dryRun, true)
    assert.equal(calls[0].createMigrationsSchema, false)
    assert.equal(calls[1].dryRun, false)
    assert.equal(calls[1].createMigrationsSchema, true)
    for (const options of calls) {
      assert.equal(options.noLock, false)
      assert.equal(options.advisoryLockMode, "fail")
      assert.equal(options.checkOrder, true)
      assert.equal(options.singleTransaction, true)
      assert.equal(options.migrationsSchema, "createcv_meta")
      assert.equal(options.migrationsTable, "schema_migrations")
      assert.equal(options.verbose, false)
    }
  } finally { fx.cleanup() }
})

test("down requires CLI, environment, count, and non-production guards", async () => {
  const fx = fixture()
  try {
    await assert.rejects(runner.execute(["down"], { paths: fx.paths, env: enabled(), runner: async () => {} }))
    await assert.rejects(runner.execute(["down", "--confirm-down-one"], { paths: fx.paths, env: enabled(), runner: async () => {} }), error => error.code === "MIGRATIONS_DOWN_DISABLED")
    let options
    await runner.execute(["down", "--confirm-down-one"], { paths: fx.paths, env: enabled({ MIGRATIONS_ALLOW_DOWN: "true" }), runner: async value => { options = value } })
    assert.equal(options.count, 1)
    assert.equal(options.direction, "down")
    await assert.rejects(runner.execute(["down", "--confirm-down-one"], {
      paths: fx.paths,
      env: enabled({ MIGRATIONS_TARGET_ENV: "production", MIGRATIONS_ALLOW_DOWN: "true", MIGRATIONS_PRODUCTION_APPROVED: "true", MIGRATIONS_PRODUCTION_CONFIRM: "CREATECV_PRODUCTION_MIGRATIONS_APPROVED" }),
      runner: async () => {},
    }), error => error.code === "MIGRATIONS_DOWN_DISABLED")
  } finally { fx.cleanup() }
})

test("failures redact URLs and the CLI returns a safe nonzero exit", () => {
  const fx = fixture()
  try {
    const script = path.join(__dirname, "..", "scripts", "migrations", "run.cjs")
    const result = spawnSync(process.execPath, [script, "up", "--no-lock"], {
      cwd: fx.root,
      env: { ...process.env, MIGRATIONS_ENABLED: "true", MIGRATIONS_DATABASE_URL: URL },
      encoding: "utf8",
      windowsHide: true,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /MIGRATIONS_COMMAND_INVALID/u)
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /p%40ss|private\.invalid|token=hidden/iu)
  } finally { fx.cleanup() }
})

test("server startup has no migration runner integration", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8")
  assert.doesNotMatch(source, /scripts[\\/]migrations|node-pg-migrate|MIGRATIONS_/u)
})

test("normal npm and install lifecycle scripts never invoke migrations", () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"))
  for (const name of ["start", "dev", "test", "check"]) {
    assert.equal(typeof packageJson.scripts[name], "string")
    assert.doesNotMatch(packageJson.scripts[name], /migrat|node-pg-migrate/iu)
  }
  for (const name of ["preinstall", "install", "postinstall", "prepare"]) {
    assert.equal(packageJson.scripts[name], undefined)
  }
})
