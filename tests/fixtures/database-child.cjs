"use strict"

const { EventEmitter } = require("node:events")

const { MemoryQuotaStore } = require("../../server/lib/quota-store.js")
const { createApp, startServer } = require("../../server/server.js")

class FakePool extends EventEmitter {
  async connect() {
    return {
      query: async sql => {
        if (sql !== "SELECT 1") throw new Error("Unexpected query")
        return { rows: [{ value: 1 }] }
      },
      release() {},
    }
  }

  async end() {
    process.stdout.write("DATABASE_POOL_CLOSED\n")
  }
}

const logger = {
  info(event) { process.stdout.write(`${JSON.stringify(event)}\n`) },
  warn(event) { process.stdout.write(`${JSON.stringify(event)}\n`) },
  error(event) { process.stderr.write(`${JSON.stringify(event)}\n`) },
}

const app = createApp({
  env: process.env,
  DatabasePool: FakePool,
  logger,
  quotaStore: new MemoryQuotaStore({ maxEntries: 1000 }),
})

process.on("message", message => {
  if (message === "SIGTERM" || message === "SIGINT") process.emit(message)
})

void startServer(app).then(server => {
  process.send?.({ ready: true, port: server.address().port })
}).catch(error => {
  process.stderr.write(`${JSON.stringify({ event: "fixture_start_failed", code: error.code || "UNKNOWN" })}\n`)
  process.exitCode = 1
})
