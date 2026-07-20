"use strict"

const { AppError, isAppError } = require("./errors.js")

function repositoryError(code, message, cause) {
  return new AppError(500, code, message, { expose: false, cause })
}

function mapRepositoryError(error) {
  if (isAppError(error)) return error
  if (error?.code === "23505") return repositoryError("REPOSITORY_CONFLICT", "Repository conflict.", error)
  if (["23503", "23514", "23502"].includes(error?.code)) return repositoryError("REPOSITORY_CONSTRAINT_VIOLATION", "Repository constraint violation.", error)
  return repositoryError("REPOSITORY_CONSTRAINT_VIOLATION", "Repository operation failed.", error)
}

module.exports = { mapRepositoryError, repositoryError }
