/**
 * ApiClient.js — consistent, cancellable JSON requests for application APIs.
 */

"use strict"

const DEFAULT_TIMEOUT_MS = 45_000
const inFlight = new Map()

export class ApiClientError extends Error {
  constructor(message, { code = "REQUEST_FAILED", status = 0, requestId = "", cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = "ApiClientError"
    this.code = code
    this.status = status
    this.requestId = requestId
  }
}

function abortError(reason = "Request cancelled") {
  return new ApiClientError(reason, { code: "REQUEST_CANCELLED" })
}

function forwardAbort(source, controller) {
  if (!source) return () => {}
  if (source.aborted) {
    controller.abort(source.reason)
    return () => {}
  }
  const onAbort = () => controller.abort(source.reason)
  source.addEventListener("abort", onAbort, { once: true })
  return () => source.removeEventListener("abort", onAbort)
}

async function readResponsePayload(response) {
  const contentType = response.headers.get("content-type") || ""
  if (!contentType.includes("application/json")) {
    const text = await response.text().catch(() => "")
    return text ? { error: text.slice(0, 300) } : {}
  }
  return response.json().catch(() => ({}))
}

/**
 * Sends a JSON POST request. A key may have only one active request at a time.
 */
export async function postJson(
  url,
  payload,
  { key = url, timeoutMs = DEFAULT_TIMEOUT_MS, signal, headers = {} } = {}
) {
  if (inFlight.has(key)) {
    throw new ApiClientError("This request is already in progress.", {
      code: "REQUEST_IN_PROGRESS",
    })
  }

  const controller = new AbortController()
  const detachAbort = forwardAbort(signal, controller)
  const safeTimeout = Number.isFinite(Number(timeoutMs))
    ? Math.min(120_000, Math.max(1_000, Number(timeoutMs)))
    : DEFAULT_TIMEOUT_MS
  const timeout = setTimeout(
    () => controller.abort(new DOMException("Request timed out", "TimeoutError")),
    safeTimeout
  )

  const request = (async () => {
    let response
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
        const reason = controller.signal.reason
        const timedOut = reason?.name === "TimeoutError" || error?.name === "TimeoutError"
        throw new ApiClientError(timedOut ? "The request timed out." : "The request was cancelled.", {
          code: timedOut ? "REQUEST_TIMEOUT" : "REQUEST_CANCELLED",
          cause: error,
        })
      }
      throw new ApiClientError("Unable to reach the service.", {
        code: "NETWORK_ERROR",
        cause: error,
      })
    }

    const data = await readResponsePayload(response)
    const requestId = response.headers.get("x-request-id") || data.requestId || ""
    if (!response.ok) {
      throw new ApiClientError(data.error || data.message || `HTTP ${response.status}`, {
        code: data.code || `HTTP_${response.status}`,
        status: response.status,
        requestId,
      })
    }
    return { data, requestId, status: response.status }
  })()

  inFlight.set(key, { controller, request })
  try {
    return await request
  } finally {
    clearTimeout(timeout)
    detachAbort()
    if (inFlight.get(key)?.request === request) inFlight.delete(key)
  }
}

export function cancelRequest(key, reason = "Request cancelled") {
  const active = inFlight.get(key)
  if (!active) return false
  active.controller.abort(abortError(reason))
  return true
}

export function cancelAllRequests(reason = "Requests cancelled") {
  Array.from(inFlight.keys()).forEach(key => cancelRequest(key, reason))
}

export function isRequestPending(key) {
  return inFlight.has(key)
}

