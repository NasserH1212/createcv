"use strict"

const { AppError, isAppError } = require("./errors.js")

class AiProvider {
  constructor({ apiKey, model, timeoutMs, fetchImpl = globalThis.fetch }) {
    this.apiKey = apiKey
    this.model = model
    this.timeoutMs = timeoutMs
    this.fetchImpl = fetchImpl
    this.activeControllers = new Set()
  }

  async request({ system, user, maxTokens, signal }) {
    const controller = new AbortController()
    const abortFromParent = () => controller.abort(signal.reason)
    if (signal?.aborted) abortFromParent()
    else signal?.addEventListener("abort", abortFromParent, { once: true })

    const timer = setTimeout(() => {
      controller.abort(new AppError(504, "AI_PROVIDER_TIMEOUT", "The AI provider timed out."))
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
          }),
        })
      } catch (error) {
        if (controller.signal.aborted) {
          const reason = controller.signal.reason
          if (isAppError(reason)) throw reason
          throw new AppError(504, "AI_PROVIDER_TIMEOUT", "The AI provider timed out.")
        }
        throw new AppError(502, "AI_PROVIDER_UNAVAILABLE", "The AI provider is temporarily unavailable.", { cause: error })
      }

      if (!response.ok) {
        try { await response.body?.cancel?.() } catch { /* response disposal is best-effort */ }
        throw new AppError(502, "AI_PROVIDER_ERROR", "The AI provider request failed.")
      }

      let payload
      try {
        const raw = await response.text()
        if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) {
          throw new AppError(502, "AI_PROVIDER_RESPONSE_TOO_LARGE", "The AI provider returned an invalid response.")
        }
        payload = JSON.parse(raw)
      } catch (error) {
        if (isAppError(error)) throw error
        if (controller.signal.aborted && isAppError(controller.signal.reason)) throw controller.signal.reason
        throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
      }

      const text = Array.isArray(payload?.content)
        ? payload.content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("")
        : ""
      if (!text) throw new AppError(502, "AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an invalid response.")
      return text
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
