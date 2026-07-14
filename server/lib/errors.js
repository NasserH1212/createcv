"use strict"

class AppError extends Error {
  constructor(status, code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined)
    this.name = "AppError"
    this.status = status
    this.code = code
    this.expose = options.expose !== false
    this.details = options.details
    this.diagnostics = options.diagnostics
    this.retryAfter = options.retryAfter
  }
}

function isAppError(error) {
  return error instanceof AppError
}

function toErrorPayload(error, requestId) {
  const safe = isAppError(error)
    ? error
    : new AppError(500, "INTERNAL_ERROR", "Internal server error.", { expose: false })

  const payload = {
    error: safe.expose ? safe.message : "Internal server error.",
    code: safe.code,
    status: safe.status,
    requestId,
  }

  if (safe.expose && Array.isArray(safe.details) && safe.details.length) {
    payload.details = safe.details.slice(0, 25).map(detail => ({
      path: typeof detail?.path === "string" ? detail.path : "",
      code: typeof detail?.code === "string" ? detail.code : "INVALID_VALUE",
      message: typeof detail?.message === "string" ? detail.message : "Invalid value.",
    }))
  }

  return { status: safe.status, payload }
}

function asyncRoute(handler) {
  return function wrappedAsyncRoute(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next)
  }
}

module.exports = { AppError, asyncRoute, isAppError, toErrorPayload }
