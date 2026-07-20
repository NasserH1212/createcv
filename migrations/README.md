# createCV PostgreSQL migrations

This directory is the reviewed source of PostgreSQL schema migrations. It currently contains no migration files and creates no product schema or data.

## Authoring contract

- A migration filename is `<UTC YYYYMMDDHHmmss>-<lowercase-kebab-name>.cjs`.
- Migrations use CommonJS and export explicit `up` and `down` functions.
- Each migration addresses one concern and must not read environment variables, import runtime application modules, contact external services, or log user data.
- Migrations run with ordering checks, one transaction, and PostgreSQL advisory locking in `fail` mode. These protections are fixed in code.
- Never edit a migration after it has been applied. Add a forward corrective migration instead.
- Prefer reversible changes. An irreversible migration must explain why in its review, provide a forward recovery plan, and receive explicit operational approval.
- Avoid long locks and unrelated destructive changes. Review indexes carefully; PostgreSQL concurrent indexes cannot run inside the default transaction and therefore require a separately approved migration-policy change before use.

## Integrity and review workflow

1. Create a file with `npm.cmd run migrate:create -- <safe-name>`. This command does not connect to a database and prints only its relative path.
2. Implement and review the migration. Do not modify the generated file after it has been applied anywhere shared.
3. Run the relevant isolated-database tests. No real or remote database is permitted by the default test suite.
4. After the migration content is final, run `npm.cmd run migrate:manifest` and commit the migration and updated `checksums.json` together.
5. Run `npm.cmd run migrate:check`. It verifies names, extensions, duplicate IDs, source policy, and exact SHA-256 checksums without a database.
6. Obtain database-owner and application-owner review before any database-affecting command.

The manifest is deterministic, contains repository-relative filenames only, and must never be updated merely to hide an unexpected checksum difference.

## Operational commands

Database-affecting commands require `MIGRATIONS_ENABLED=true` and the dedicated secret `MIGRATIONS_DATABASE_URL`. They never fall back to application `DATABASE_URL`.

| Variable | Default | Purpose |
|---|---|---|
| `MIGRATIONS_ENABLED` | `false` | Explicit gate for commands that require a database |
| `MIGRATIONS_DATABASE_URL` | none | Dedicated PostgreSQL URL; required for database commands |
| `MIGRATIONS_TARGET_ENV` | `development` | `development`, `test`, `staging`, or `production` |
| `MIGRATIONS_PRODUCTION_APPROVED` | `false` | First production approval gate |
| `MIGRATIONS_PRODUCTION_CONFIRM` | none | Must exactly equal `CREATECV_PRODUCTION_MIGRATIONS_APPROVED` for production |
| `MIGRATIONS_ALLOW_DOWN` | `false` | Allows exactly one down migration outside production |

- Integrity check, no database: `npm.cmd run migrate:check`
- Preview pending work: `npm.cmd run migrate:dry-run`
- Apply pending migrations: `npm.cmd run migrate:up`
- Development/test rollback of exactly one migration: set `MIGRATIONS_ALLOW_DOWN=true`, then run `npm.cmd run migrate:down -- --confirm-down-one`

`dry-run`, `up`, and `down` still require a valid integrity manifest. Production `up` additionally requires `MIGRATIONS_TARGET_ENV=production`, `MIGRATIONS_PRODUCTION_APPROVED=true`, and the exact documented confirmation token. Production down migrations are always prohibited. There is no bulk rollback, redo, fake, or mark-applied command.

## Backup, rollback, and irreversible work

Before a production migration, verify a recent backup, restoration evidence, RPO/RTO requirements, expected lock duration, and a reviewed rollback or forward-fix plan. A backup is not considered usable until restoration has been tested. A destructive or irreversible change must be isolated, explicitly approved, and accompanied by a tested forward recovery plan; never claim that an unsafe down migration is a rollback plan.

No product migration exists in this directory at this foundation stage.
