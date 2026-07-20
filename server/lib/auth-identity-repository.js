"use strict"
const { QUALIFIED_TABLES }=require("./database-schema.js")
const { mapRepositoryError, repositoryError }=require("./repository-errors.js")
const { immutableRecord, requireQueryClient, requireString }=require("./repository-utils.js")
const T=QUALIFIED_TABLES.authIdentities
const F="id, user_id, provider, provider_subject, email_normalized, email_verified, created_at, updated_at"
function providerName(v){requireString(v);const n=v.trim().toLowerCase();if(!n||n.length>100)throw repositoryError("REPOSITORY_INVALID_INPUT","Invalid identity provider.");return n}
function subject(v){requireString(v);if(!v.trim()||v.length>255)throw repositoryError("REPOSITORY_INVALID_INPUT","Invalid identity subject.");return v}
function email(v){if(v===null||v===undefined)return null;if(typeof v!=="string"||!v.trim()||v.length>320)throw repositoryError("REPOSITORY_INVALID_INPUT","Invalid mirrored email.");return v.trim().toLowerCase()}
function mapIdentity(r){return immutableRecord(r,[["id","id"],["userId","user_id"],["provider","provider"],["providerSubject","provider_subject"],["emailNormalized","email_normalized",()=>true],["emailVerified","email_verified",v=>typeof v==="boolean"],["createdAt","created_at"],["updatedAt","updated_at"]])}
function createAuthIdentityRepository(client){requireQueryClient(client);async function many(sql,values){try{return (await client.query(sql,values)).rows.map(mapIdentity)}catch(e){throw mapRepositoryError(e)}}return Object.freeze({
 async createIdentity(input){const values=[requireString(input.id),requireString(input.userId),providerName(input.provider),subject(input.providerSubject),email(input.emailNormalized),input.emailVerified===true];return (await many(`INSERT INTO ${T} (id, user_id, provider, provider_subject, email_normalized, email_verified) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${F}`,values))[0]},
 async findByProviderSubject(provider,providerSubject){return (await many(`SELECT ${F} FROM ${T} WHERE provider = $1 AND provider_subject = $2`,[providerName(provider),subject(providerSubject)]))[0]||null},
 async listForUser(userId){return many(`SELECT ${F} FROM ${T} WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,[requireString(userId)])},
 async updateMirroredEmail(id,userId,emailNormalized,emailVerified){const rows=await many(`UPDATE ${T} SET email_normalized = $3, email_verified = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 RETURNING ${F}`,[requireString(id),requireString(userId),email(emailNormalized),emailVerified===true]);if(!rows[0])throw repositoryError("REPOSITORY_NOT_FOUND","Identity not found.");return rows[0]},
})}
module.exports={createAuthIdentityRepository,mapIdentity,normalizeProvider:providerName}
