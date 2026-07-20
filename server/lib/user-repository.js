"use strict"
const { QUALIFIED_TABLES } = require("./database-schema.js")
const { mapRepositoryError, repositoryError } = require("./repository-errors.js")
const { immutableRecord, requireQueryClient, requireString } = require("./repository-utils.js")
const T = QUALIFIED_TABLES.users
const FIELDS = "id, status, created_at, updated_at, disabled_at, deletion_requested_at, scheduled_deletion_at, deleted_at"
const TRANSITIONS = Object.freeze({ active: ["disabled", "deletion_pending"], disabled: ["active", "deletion_pending"], deletion_pending: ["active"], deleted: [] })
function mapUser(row) { return immutableRecord(row, [["id","id"],["status","status"],["createdAt","created_at"],["updatedAt","updated_at"],["disabledAt","disabled_at",()=>true],["deletionRequestedAt","deletion_requested_at",()=>true],["scheduledDeletionAt","scheduled_deletion_at",()=>true],["deletedAt","deleted_at",()=>true]]) }
function repo(client) {
  requireQueryClient(client)
  async function one(sql, values) { try { const r=await client.query(sql,values); return r.rows[0] ? mapUser(r.rows[0]) : null } catch(e){ throw mapRepositoryError(e) } }
  return Object.freeze({
    async createUser({ id }) { requireString(id); return one(`INSERT INTO ${T} (id) VALUES ($1) RETURNING ${FIELDS}`, [id]) },
    async findUserById(id) { requireString(id); return one(`SELECT ${FIELDS} FROM ${T} WHERE id = $1`, [id]) },
    async transitionStatus(id, from, to) { requireString(id); if (!TRANSITIONS[from]?.includes(to)) throw repositoryError("REPOSITORY_INVALID_INPUT","Invalid user status transition."); const disabled=to==="disabled"; const r=await one(`UPDATE ${T} SET status = $2, disabled_at = CASE WHEN $3 THEN CURRENT_TIMESTAMP ELSE NULL END, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status = $4 RETURNING ${FIELDS}`,[id,to,disabled,from]); if(!r) throw repositoryError("REPOSITORY_CONFLICT","User state changed."); return r },
    async requestDeletion(id, scheduledAt, now=new Date()) { requireString(id); const scheduled=new Date(scheduledAt), requested=new Date(now); if(!Number.isFinite(scheduled.valueOf())||scheduled<requested) throw repositoryError("REPOSITORY_INVALID_INPUT","Invalid deletion schedule."); const r=await one(`UPDATE ${T} SET status = 'deletion_pending', deletion_requested_at = $2, scheduled_deletion_at = $3, updated_at = $2 WHERE id = $1 AND status IN ('active','disabled') RETURNING ${FIELDS}`,[id,requested,scheduled]); if(!r) throw repositoryError("REPOSITORY_CONFLICT","User state changed."); return r },
    async cancelDeletion(id, now=new Date()) { const r=await one(`UPDATE ${T} SET status = 'active', deletion_requested_at = NULL, scheduled_deletion_at = NULL, updated_at = $2 WHERE id = $1 AND status = 'deletion_pending' RETURNING ${FIELDS}`,[id,new Date(now)]); if(!r) throw repositoryError("REPOSITORY_CONFLICT","User state changed."); return r },
    async finalizeDeletion(id, now=new Date()) { const r=await one(`UPDATE ${T} SET status = 'deleted', deleted_at = $2, updated_at = $2 WHERE id = $1 AND status = 'deletion_pending' AND scheduled_deletion_at <= $2 RETURNING ${FIELDS}`,[id,new Date(now)]); if(!r) throw repositoryError("REPOSITORY_CONFLICT","User deletion is not due."); return r },
  })
}
module.exports={ TRANSITIONS, createUserRepository:repo, mapUser }
