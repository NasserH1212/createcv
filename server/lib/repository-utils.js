"use strict"

const { repositoryError } = require("./repository-errors.js")

function requireQueryClient(client) {
  if (!client || typeof client.query !== "function") throw repositoryError("REPOSITORY_CLIENT_REQUIRED", "A repository query client is required.")
  return client
}

function requireString(value) {
  if (typeof value !== "string" || value.length === 0) throw repositoryError("REPOSITORY_INVALID_INPUT", "Repository input is invalid.")
  return value
}

function immutableRecord(row, fields) {
  if (!row || typeof row !== "object") throw repositoryError("REPOSITORY_INVALID_INPUT", "Repository row is invalid.")
  const record = {}
  for (const [target, source, validate = value => value !== undefined && value !== null] of fields) {
    const value = row[source]
    if (!validate(value)) throw repositoryError("REPOSITORY_INVALID_INPUT", "Repository row is invalid.")
    record[target] = value
  }
  return Object.freeze(record)
}

module.exports = { immutableRecord, requireQueryClient, requireString }
