/**
 * ApiClient.js — the single client-side gateway to /api.
 *
 * Every AI feature calls the server through here, so abort handling,
 * duplicate-submission prevention, and structured-error parsing exist
 * exactly once.
 */

"use strict"

export class ApiError extends Error {
  /**
   * @param {string} message — safe, user-facing message from the server
   * @param {string} code — stable error code (e.g. "AI_QUOTA_EXCEEDED")
   * @param {number} status — HTTP status
   * @param {string} [requestId]
   */
  constructor(message, code, status, requestId) {
    super(message)
    this.name = "ApiError"
    this.code = code || "UNKNOWN"
    this.status = status || 0
    this.requestId = requestId
  }
}

/** True when the failure was a deliberate cancellation, not an error. */
export function isAbortError(err) {
  return err?.name === "AbortError"
}

/**
 * POSTs JSON to an /api endpoint and returns the parsed response body.
 * Throws ApiError on non-2xx (with the server's code/message/requestId)
 * and lets AbortError propagate untouched.
 *
 * @param {string} endpoint — e.g. "/api/analyze-resume"
 * @param {object} payload
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function postApi(endpoint, payload, { signal } = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  })

  let body = null
  try {
    body = await response.json()
  } catch {
    // Non-JSON body (proxy error page etc.) — fall through to status check.
  }

  if (!response.ok) {
    throw new ApiError(
      body?.error || `Request failed (HTTP ${response.status})`,
      body?.code,
      response.status,
      body?.requestId
    )
  }

  return body ?? {}
}

/**
 * Wraps an async action so only one instance runs at a time per key.
 * A second call while pending aborts the first (last-write-wins) and
 * takes over — callers never stack duplicate submissions.
 */
export function createSingleFlight() {
  let controller = null

  return {
    /** Starts a new attempt, aborting any previous one. Returns its signal. */
    begin() {
      controller?.abort()
      controller = new AbortController()
      return controller.signal
    },
    /** Aborts the in-flight attempt, if any. */
    cancel() {
      controller?.abort()
      controller = null
    },
    get pending() {
      return Boolean(controller && !controller.signal.aborted)
    },
  }
}
