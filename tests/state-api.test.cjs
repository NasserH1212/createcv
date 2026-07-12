"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const ROOT = path.resolve(__dirname, "..")

function moduleUrl(relativePath) {
  const source = fs.readFileSync(path.join(ROOT, relativePath), "utf8")
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
}

test("state snapshots detect only relevant async conflicts", async () => {
  const state = await import(moduleUrl("src/modules/StateCoordinator.js"))
  const original = {
    summary: "Original",
    skills: "JavaScript",
    experience: [{ desc: "Built a service" }],
  }

  const snapshot = state.captureResumeSnapshot(original, ["summary", "skills"])
  state.markResumeChanged(["experience"])
  assert.equal(state.isSnapshotCurrent(snapshot, {
    ...original,
    experience: [{ desc: "Changed elsewhere" }],
  }), true)

  const changed = { ...original, summary: "Newer user edit" }
  assert.deepEqual(state.getSnapshotConflicts(snapshot, changed), ["summary"])
  assert.equal(state.isSnapshotCurrent(snapshot, changed), false)
})

test("API client rejects duplicate in-flight work and preserves structured errors", async () => {
  const api = await import(moduleUrl("src/modules/ApiClient.js"))
  const originalFetch = global.fetch
  let resolveFetch
  global.fetch = () => new Promise(resolve => { resolveFetch = resolve })

  try {
    const first = api.postJson("/api/test", { value: 1 }, { key: "same", timeoutMs: 5_000 })
    await assert.rejects(
      api.postJson("/api/test", { value: 2 }, { key: "same", timeoutMs: 5_000 }),
      error => error.code === "REQUEST_IN_PROGRESS"
    )

    resolveFetch(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json", "x-request-id": "req-ok" },
    }))
    const completed = await first
    assert.deepEqual(completed.data, { ok: true })
    assert.equal(completed.requestId, "req-ok")

    global.fetch = async () => new Response(JSON.stringify({
      error: "Resume is invalid.",
      code: "INVALID_RESUME",
      requestId: "req-bad",
    }), {
      status: 422,
      headers: { "content-type": "application/json" },
    })

    await assert.rejects(
      api.postJson("/api/test", {}, { key: "error", timeoutMs: 5_000 }),
      error => error.code === "INVALID_RESUME"
        && error.status === 422
        && error.requestId === "req-bad"
    )
  } finally {
    api.cancelAllRequests("test cleanup")
    global.fetch = originalFetch
  }
})

