"use strict"

// UUIDs have no database default: future application code owns identifier creation.
// Managed authentication owns passwords, so createCV stores no password hash.
// Email is mirrored metadata, not an identity key, and therefore is not unique.
// Raw session tokens never enter PostgreSQL; only 32-byte SHA-256 hashes are stored.
// This foundation intentionally contains no resume, file, billing, or plan tables.

exports.up = pgm => {
  pgm.createSchema("createcv")

  pgm.createTable({ schema: "createcv", name: "users" }, {
    id: { type: "uuid", notNull: true },
    status: { type: "text", notNull: true, default: "active" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
    disabled_at: { type: "timestamptz" },
    deletion_requested_at: { type: "timestamptz" },
    scheduled_deletion_at: { type: "timestamptz" },
    deleted_at: { type: "timestamptz" },
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_pkey", { primaryKey: "id" })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_status_check", {
    check: "status IN ('active', 'disabled', 'deletion_pending', 'deleted')",
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_scheduled_deletion_request_check", {
    check: "scheduled_deletion_at IS NULL OR deletion_requested_at IS NOT NULL",
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_deleted_state_check", {
    check: "(status = 'deleted') = (deleted_at IS NOT NULL)",
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_deletion_pending_state_check", {
    check: "status <> 'deletion_pending' OR (deletion_requested_at IS NOT NULL AND scheduled_deletion_at IS NOT NULL)",
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_deletion_schedule_order_check", {
    check: "scheduled_deletion_at IS NULL OR scheduled_deletion_at >= deletion_requested_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "users" }, "users_timestamp_order_check", {
    check: "updated_at >= created_at",
  })

  pgm.createTable({ schema: "createcv", name: "auth_identities" }, {
    id: { type: "uuid", notNull: true },
    user_id: { type: "uuid", notNull: true },
    provider: { type: "varchar(100)", notNull: true },
    provider_subject: { type: "varchar(255)", notNull: true },
    email_normalized: { type: "varchar(320)" },
    email_verified: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_pkey", { primaryKey: "id" })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_user_id_fkey", {
    foreignKeys: { columns: "user_id", references: "createcv.users(id)", onDelete: "CASCADE" },
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_provider_subject_key", {
    unique: ["provider", "provider_subject"],
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_provider_check", {
    check: "btrim(provider) <> ''",
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_subject_check", {
    check: "btrim(provider_subject) <> ''",
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_email_check", {
    check: "email_normalized IS NULL OR btrim(email_normalized) <> ''",
  })
  pgm.addConstraint({ schema: "createcv", name: "auth_identities" }, "auth_identities_timestamp_order_check", {
    check: "updated_at >= created_at",
  })
  pgm.createIndex({ schema: "createcv", name: "auth_identities" }, "user_id", { name: "auth_identities_user_id_idx" })

  pgm.createTable({ schema: "createcv", name: "user_sessions" }, {
    id: { type: "uuid", notNull: true },
    user_id: { type: "uuid", notNull: true },
    token_hash: { type: "bytea", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
    last_seen_at: { type: "timestamptz", notNull: true, default: pgm.func("current_timestamp") },
    idle_expires_at: { type: "timestamptz", notNull: true },
    absolute_expires_at: { type: "timestamptz", notNull: true },
    revoked_at: { type: "timestamptz" },
    revocation_reason: { type: "varchar(100)" },
    rotated_from_session_id: { type: "uuid" },
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_pkey", { primaryKey: "id" })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_user_id_fkey", {
    foreignKeys: { columns: "user_id", references: "createcv.users(id)", onDelete: "CASCADE" },
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_rotated_from_fkey", {
    foreignKeys: { columns: "rotated_from_session_id", references: "createcv.user_sessions(id)", onDelete: "SET NULL" },
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_token_hash_key", { unique: "token_hash" })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_token_hash_length_check", {
    check: "octet_length(token_hash) = 32",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_last_seen_check", {
    check: "last_seen_at >= created_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_idle_expiry_check", {
    check: "idle_expires_at > created_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_absolute_expiry_check", {
    check: "absolute_expires_at > created_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_expiry_order_check", {
    check: "idle_expires_at <= absolute_expires_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_revoked_at_check", {
    check: "revoked_at IS NULL OR revoked_at >= created_at",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_revocation_reason_check", {
    check: "revoked_at IS NOT NULL OR revocation_reason IS NULL",
  })
  pgm.addConstraint({ schema: "createcv", name: "user_sessions" }, "user_sessions_rotation_self_check", {
    check: "rotated_from_session_id IS NULL OR rotated_from_session_id <> id",
  })
  pgm.createIndex({ schema: "createcv", name: "user_sessions" }, "user_id", { name: "user_sessions_user_id_idx" })
  pgm.createIndex({ schema: "createcv", name: "user_sessions" }, ["user_id", "revoked_at", "absolute_expires_at"], {
    name: "user_sessions_active_listing_idx",
  })
  pgm.createIndex({ schema: "createcv", name: "user_sessions" }, ["absolute_expires_at", "idle_expires_at"], {
    name: "user_sessions_expiration_cleanup_idx",
  })
}

exports.down = pgm => {
  pgm.dropTable({ schema: "createcv", name: "user_sessions" })
  pgm.dropTable({ schema: "createcv", name: "auth_identities" })
  pgm.dropTable({ schema: "createcv", name: "users" })
  pgm.dropSchema("createcv", { ifExists: true })
}
