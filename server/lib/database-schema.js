"use strict"

const PRODUCT_SCHEMA = "createcv"
const TABLES = Object.freeze({
  users: "users",
  authIdentities: "auth_identities",
  userSessions: "user_sessions",
})
const QUALIFIED_TABLES = Object.freeze({
  users: `${PRODUCT_SCHEMA}.${TABLES.users}`,
  authIdentities: `${PRODUCT_SCHEMA}.${TABLES.authIdentities}`,
  userSessions: `${PRODUCT_SCHEMA}.${TABLES.userSessions}`,
})

module.exports = Object.freeze({ PRODUCT_SCHEMA, QUALIFIED_TABLES, TABLES })
