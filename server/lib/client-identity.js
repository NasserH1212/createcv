"use strict"

const crypto = require("node:crypto")
const net = require("node:net")
const { AppError } = require("./errors.js")

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/u
const SAFE_CLIENT_ID = /^[A-Za-z0-9_-]{16,128}$/u

function normalizeIp(raw) {
  if (typeof raw !== "string") return null
  let value = raw.trim()
  if (value.startsWith("::ffff:")) value = value.slice(7)
  return net.isIP(value) ? value.toLowerCase() : null
}

function socketIp(req) {
  return normalizeIp(req.socket?.remoteAddress) || "unknown"
}

function clientIp(req, proxyMode, { strict = true } = {}) {
  if (proxyMode !== "railway") return socketIp(req)
  const raw = req.get("x-real-ip")
  const value = raw && !raw.includes(",") ? normalizeIp(raw) : null
  if (value) return value
  if (!strict) return `railway-invalid:${socketIp(req)}`
  throw new AppError(503, "CLIENT_IDENTITY_UNAVAILABLE", "Client identity could not be verified. Please try again.")
}

function requestContext(config) {
  return function attachRequestContext(req, res, next) {
    const railwayId = config.proxyMode === "railway" ? req.get("x-railway-request-id") : ""
    req.requestId = SAFE_REQUEST_ID.test(railwayId || "") ? railwayId : crypto.randomUUID()
    res.setHeader("X-Request-Id", req.requestId)
    next()
  }
}

function parseCookies(header) {
  const result = new Map()
  String(header || "").split(";").forEach(part => {
    const index = part.indexOf("=")
    if (index < 1) return
    result.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  })
  return result
}

function anonymousClient(config) {
  return function attachAnonymousClient(req, res, next) {
    const cookies = parseCookies(req.get("cookie"))
    let clientId = cookies.get("createcv_anon") || ""
    if (!SAFE_CLIENT_ID.test(clientId)) {
      clientId = crypto.randomBytes(24).toString("base64url")
      const secure = config.isProduction ? "; Secure" : ""
      res.append("Set-Cookie", `createcv_anon=${clientId}; Path=/api; Max-Age=31536000; HttpOnly; SameSite=Strict${secure}`)
    }
    req.clientId = clientId
    next()
  }
}

module.exports = { anonymousClient, clientIp, normalizeIp, requestContext }
