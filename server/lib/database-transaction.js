"use strict"

const { isAppError } = require("./errors.js")
const { repositoryError } = require("./repository-errors.js")
const { requireQueryClient } = require("./repository-utils.js")

const activeClients = new WeakSet()

async function withTransaction(client, callback) {
  requireQueryClient(client)
  if (typeof callback !== "function") throw repositoryError("REPOSITORY_INVALID_INPUT", "Transaction callback is required.")
  if (activeClients.has(client)) throw repositoryError("REPOSITORY_TRANSACTION_FAILED", "Nested transactions are unsupported.")
  activeClients.add(client)
  let began = false
  try {
    await client.query("BEGIN")
    began = true
    const result = await callback(client)
    await client.query("COMMIT")
    return result
  } catch (error) {
    if (began) {
      try { await client.query("ROLLBACK") } catch { /* preserve original failure */ }
    }
    if (isAppError(error)) throw error
    throw repositoryError("REPOSITORY_TRANSACTION_FAILED", "Repository transaction failed.", error)
  } finally {
    activeClients.delete(client)
  }
}

module.exports = { withTransaction }
