"use strict"

const { closeServices, createApp } = require("../../server/server.js")

module.exports = async function globalSetup() {
  const app = createApp({
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3101",
      PROXY_MODE: "direct",
      AI_QUOTA_STORE: "memory",
      ANTHROPIC_API_KEY: "",
    },
    logger: { info() {}, warn() {}, error() {} },
  })

  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(3101, "127.0.0.1", () => resolve(instance))
    instance.once("error", reject)
  })

  return async () => {
    await new Promise(resolve => server.close(resolve))
    await closeServices(app.locals.createcv)
  }
}
