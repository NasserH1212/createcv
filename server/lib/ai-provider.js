"use strict"

const { AppError, isAppError } = require("./errors.js")

const COMPLETE_STOP_REASONS = new Set(["end_turn"])

function safeHeader(value, max = 160) {
  const result = String(value || "").trim()
  return /^[A-Za-z0-9._:-]+$/u.test(result) ? result.slice(0, max) : ""
}

function diagnostics(stage, { requestId = "", stopReason = "", httpCategory = "" } = {}) {
  return Object.freeze({
    stage,
    stopReason: safeHeader(stopReason, 80),
    providerHttpCategory: safeHeader(httpCategory, 40),
    anthropicRequestId: safeHeader(requestId),
  })
}

function providerError(status, errorType, context) {
  const options = { diagnostics: diagnostics("provider_http", context) }
  switch (status) {
    case 400:
      return new AppError(502, "AI_PROVIDER_INVALID_REQUEST", "The AI service could not process this request.", options)
    case 401:
      return new AppError(502, "AI_PROVIDER_AUTHENTICATION_FAILED", "The AI service is temporarily unavailable.", options)
    case 402:
      return new AppError(503, "AI_PROVIDER_QUOTA_EXCEEDED", "The AI service is temporarily unavailable.", options)
    case 403:
      return new AppError(502, "AI_PROVIDER_PERMISSION_DENIED", "The AI service is temporarily unavailable.", options)
    case 404:
      return new AppError(502, "AI_PROVIDER_MODEL_UNAVAILABLE", "The configured AI model is unavailable.", options)
    case 429:
      return new AppError(429, "AI_PROVIDER_RATE_LIMITED", "The AI service is busy. Please try again shortly.", {
        ...options, retryAfter: context.retryAfter,
      })
    case 529:
      return new AppError(503, "AI_PROVIDER_OVERLOADED", "The AI service is busy. Please try again shortly.", options)
    case 504:
      return new AppError(504, "AI_PROVIDER_TIMEOUT", "The AI service took too long to respond. Please try again.", options)
    default:
      return new AppError(502, errorType === "billing_error" ? "AI_PROVIDER_QUOTA_EXCEEDED" : "AI_PROVIDER_ERROR", "The AI service is temporarily unavailable.", options)
  }
}

function responseError(code, message, stage, context) {
  return new AppError(502, code, message, { diagnostics: diagnostics(stage, context) })
}

class AiProvider {
  constructor({ apiKey, model, timeoutMs, fetchImpl = globalThis.fetch }) {
    this.apiKey = apiKey
    this.model = model
    this.timeoutMs = timeoutMs
    this.fetchImpl = fetchImpl
    this.activeControllers = new Set()
  }

  async request({ system, user, maxTokens, signal, outputSchema, disableThinking = false, includeMetadata = false }) {
    const controller = new AbortController()
    const abortFromParent = () => controller.abort(signal.reason)
    if (signal?.aborted) abortFromParent()
    else signal?.addEventListener("abort", abortFromParent, { once: true })

    const timer = setTimeout(() => {
      controller.abort(new AppError(504, "AI_PROVIDER_TIMEOUT", "The AI service took too long to respond. Please try again.", {
        diagnostics: diagnostics("timeout"),
      }))
    }, this.timeoutMs)
    timer.unref?.()
    this.activeControllers.add(controller)

    try {
      let response
      try {
        response = await this.fetchImpl("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": this.apiKey,
            "anthropic-version": "2023-06-01",
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.model,
            max_tokens: maxTokens,
            system,
            messages: [{ role: "user", content: user }],
            ...(disableThinking ? { thinking: { type: "disabled" } } : {}),
            ...(outputSchema ? {
              output_config: { format: { type: "json_schema", schema: outputSchema } },
            } : {}),
          }),
        })
      } catch (error) {
        if (controller.signal.aborted) {
          const reason = controller.signal.reason
          if (isAppError(reason)) throw reason
          throw new AppError(504, "AI_PROVIDER_TIMEOUT", "The AI service took too long to respond. Please try again.", {
            diagnostics: diagnostics("timeout"),
          })
        }
        throw new AppError(502, "AI_PROVIDER_UNAVAILABLE", "The AI service is temporarily unavailable.", {
          cause: error,
          diagnostics: diagnostics("network"),
        })
      }

      const requestId = safeHeader(response.headers?.get?.("request-id"))
      const httpCategory = `${Math.floor(response.status / 100)}xx`
      if (!response.ok) {
        let errorType = ""
        try {
          const raw = await response.text()
          if (Buffer.byteLength(raw, "utf8") <= 64 * 1024) {
            const payload = JSON.parse(raw)
            if (payload?.type === "error" && typeof payload?.error?.type === "string") errorType = payload.error.type
          }
        } catch { /* Provider error bodies are never required or logged. */ }
        const retryAfter = safeHeader(response.headers?.get?.("retry-after"), 20)
        throw providerError(response.status, errorType, { requestId, httpCategory, retryAfter })
      }

      let payload
      try {
        const raw = await response.text()
        if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) {
          throw responseError("AI_PROVIDER_RESPONSE_TOO_LARGE", "The AI service returned an invalid response.", "response_size", { requestId, httpCategory })
        }
        payload = JSON.parse(raw)
      } catch (error) {
        if (isAppError(error)) throw error
        if (controller.signal.aborted && isAppError(controller.signal.reason)) throw controller.signal.reason
        throw responseError("AI_PROVIDER_INVALID_RESPONSE", "The AI service returned an invalid response.", "provider_json", { requestId, httpCategory })
      }

      const stopReason = typeof payload?.stop_reason === "string" ? payload.stop_reason : ""
      const context = { requestId, stopReason, httpCategory }
      if (payload?.type !== "message" || payload?.role !== "assistant" || !Array.isArray(payload?.content) || !stopReason) {
        throw responseError("AI_PROVIDER_INVALID_RESPONSE", "The AI service returned an invalid response.", "response_envelope", context)
      }
      if (stopReason === "max_tokens") {
        throw responseError("AI_PROVIDER_TRUNCATED", "The AI response was incomplete. Please try again.", "stop_reason", context)
      }
      if (stopReason === "refusal") {
        throw responseError("AI_PROVIDER_REFUSED", "The AI service could not complete this analysis.", "stop_reason", context)
      }
      if (stopReason === "model_context_window_exceeded") {
        throw responseError("AI_PROVIDER_CONTEXT_EXCEEDED", "The resume is too large for AI analysis.", "stop_reason", context)
      }
      if (!COMPLETE_STOP_REASONS.has(stopReason)) {
        throw responseError("AI_PROVIDER_UNEXPECTED_STOP", "The AI service could not complete this analysis.", "stop_reason", context)
      }
      if (payload.content.some(block => block?.type !== "text" || typeof block.text !== "string")) {
        throw responseError("AI_PROVIDER_UNEXPECTED_CONTENT", "The AI service returned an invalid response.", "content_blocks", context)
      }
      const text = payload.content.map(block => block.text).join("")
      if (!text.trim()) throw responseError("AI_PROVIDER_EMPTY_RESPONSE", "The AI service returned an empty response.", "content_blocks", context)
      return includeMetadata ? {
        text,
        diagnostics: diagnostics("complete", context),
      } : text
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abortFromParent)
      this.activeControllers.delete(controller)
    }
  }

  abortAll(reason = new AppError(503, "SERVER_SHUTTING_DOWN", "The server is shutting down.")) {
    for (const controller of this.activeControllers) controller.abort(reason)
  }
}

module.exports = { AiProvider }
