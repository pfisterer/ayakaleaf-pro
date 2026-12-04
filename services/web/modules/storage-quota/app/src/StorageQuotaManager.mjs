import logger from '@overleaf/logger'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import mongoose from '../../../../app/src/infrastructure/Mongoose.mjs'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'

/**
 * A storage limit per person: the projects a person OWNS may hold at most features.storageQuotaMB MB (set by the access webhook, module access-hook). 0 or missing means no limit, which is the case for admins and without a webhook.
 *
 * What counts: the current size of every file and doc of the owned projects (trashed ones included, deleted ones not); the history (old versions) does not. File sizes come from the blob metadata of history-v1 in Mongo (projectHistoryBlobs, its sharded overflow, projectHistoryGlobalBlobs), doc sizes from the docs collection; nothing is read from S3. A doc archived to S3 (inS3) or a project whose history lives in Postgres counts what Mongo knows.
 *
 * The usage is kept per owner in Redis for USAGE_TTL_SECONDS; every upload adds its size to the kept value, deletions show after it expires.
 */

const MB = 1024 * 1024
export const USAGE_TTL_SECONDS = 60
const OBJECT_ID = /^[0-9a-f]{24}$/

let _rclient = null
function _redis() {
  if (!_rclient) _rclient = RedisWrapper.client('storageQuota')
  return _rclient
}

function _collection(name) {
  return mongoose.connection.db.collection(name)
}

export function usageKey(userId) {
  return `StorageQuota:{${userId}}`
}

/** The quota of a user in bytes; 0 means no limit. */
export async function quotaBytesOf(userId) {
  const user = await db.users.findOne(
    { _id: new ObjectId(userId.toString()) },
    { projection: { 'features.storageQuotaMB': 1 } }
  )
  const mb = user?.features?.storageQuotaMB
  return Number.isFinite(mb) && mb > 0 ? mb * MB : 0
}

/** The owner of a project, as a string. */
export async function ownerOf(projectId) {
  const project = await db.projects.findOne(
    { _id: new ObjectId(projectId.toString()) },
    { projection: { owner_ref: 1 } }
  )
  return project?.owner_ref?.toString()
}

/** The hashes of all files in a folder tree, one per file. */
export function fileHashes(folder, out = []) {
  if (!folder) return out
  for (const file of folder.fileRefs || []) {
    if (file?.hash) out.push(file.hash)
  }
  for (const sub of folder.folders || []) fileHashes(sub, out)
  return out
}

function _hex(binary) {
  if (!binary) return undefined
  if (typeof binary === 'string') return binary
  if (binary.buffer) return Buffer.from(binary.buffer).toString('hex')
  return binary.toString('hex')
}

function _collect(sizes, buckets, wanted) {
  for (const bucket of Object.values(buckets || {})) {
    for (const record of bucket || []) {
      const hash = _hex(record.h)
      if (wanted.has(hash) && Number.isFinite(record.b)) sizes.set(hash, record.b)
    }
  }
}

/** The byte length of each hash in the history blobs of a project (hash -> bytes); unknown hashes are left out. */
export async function blobSizes(historyId, hashes) {
  const wanted = new Set(hashes)
  const sizes = new Map()
  if (wanted.size === 0) return sizes
  if (OBJECT_ID.test(String(historyId))) {
    const projection = { _id: 0 }
    for (const hash of wanted) projection[`blobs.${hash.slice(0, 3)}`] = 1
    const doc = await _collection('projectHistoryBlobs').findOne(
      { _id: new ObjectId(String(historyId)) },
      { projection }
    )
    _collect(sizes, doc?.blobs, wanted)
    const missing = [...wanted].filter(h => !sizes.has(h))
    if (missing.length) {
      const shards = [...new Set(missing.map(h => h[0]))]
      const ids = shards.map(
        shard => new mongoose.mongo.Binary(Buffer.from(`${historyId}0${shard}`, 'hex'))
      )
      const docs = await _collection('projectHistoryShardedBlobs')
        .find({ _id: { $in: ids } })
        .toArray()
      for (const d of docs) _collect(sizes, d.blobs, wanted)
    }
  }
  const missing = [...wanted].filter(h => !sizes.has(h))
  if (missing.length) {
    const globals = await db.projectHistoryGlobalBlobs
      .find({ _id: { $in: missing } }, { projection: { byteLength: 1 } })
      .toArray()
    for (const g of globals) {
      if (Number.isFinite(g.byteLength)) sizes.set(g._id, g.byteLength)
    }
  }
  return sizes
}

/** Bytes of the files of a project (its rootFolder and history id). */
export async function fileBytes(project) {
  const hashes = fileHashes(project.rootFolder?.[0])
  if (hashes.length === 0) return 0
  const sizes = await blobSizes(project.overleaf?.history?.id, hashes)
  let total = 0
  for (const hash of hashes) total += sizes.get(hash) || 0
  return total
}

/** Bytes of the docs (text) of the given projects, as Mongo holds them. */
export async function docBytes(projectIds) {
  if (projectIds.length === 0) return 0
  const [row] = await db.docs
    .aggregate([
      { $match: { project_id: { $in: projectIds }, deleted: { $ne: true } } },
      {
        $project: {
          n: {
            $reduce: {
              input: { $ifNull: ['$lines', []] },
              initialValue: 0,
              in: { $add: ['$$value', { $strLenBytes: '$$this' }, 1] },
            },
          },
        },
      },
      { $group: { _id: null, n: { $sum: '$n' } } },
    ])
    .toArray()
  return row?.n || 0
}

/** Bytes of one project, files and docs. */
export async function projectBytes(project) {
  return (await fileBytes(project)) + (await docBytes([project._id]))
}

/** Bytes of all projects the user owns, computed from Mongo. */
export async function computeUsage(userId) {
  const projects = await db.projects
    .find(
      { owner_ref: new ObjectId(userId.toString()) },
      { projection: { rootFolder: 1, 'overleaf.history.id': 1 } }
    )
    .toArray()
  let total = await docBytes(projects.map(p => p._id))
  for (const project of projects) total += await fileBytes(project)
  return total
}

/** Bytes of all projects the user owns, kept briefly in Redis. */
export async function usageOf(userId) {
  const key = usageKey(userId)
  try {
    const kept = await _redis().get(key)
    if (kept != null && Number.isFinite(Number(kept))) return Number(kept)
  } catch (err) {
    logger.warn({ err, userId }, 'storage quota: kept usage unreadable')
  }
  const usage = await computeUsage(userId)
  try {
    await _redis().set(key, String(usage), 'EX', USAGE_TTL_SECONDS)
  } catch (err) {
    logger.warn({ err, userId }, 'storage quota: usage not kept')
  }
  return usage
}

const ADD_IF_KEPT = `if redis.call('exists', KEYS[1]) == 1 then return redis.call('incrby', KEYS[1], ARGV[1]) end return nil`

/** Adds bytes to the kept usage of the user, if it is kept. */
export async function added(userId, bytes) {
  if (!userId || !(bytes > 0)) return
  try {
    await _redis().eval(ADD_IF_KEPT, 1, usageKey(userId), Math.round(bytes))
  } catch (err) {
    logger.warn({ err, userId }, 'storage quota: usage not updated')
  }
}

/** The usage and quota of a user, for display: { usedBytes, quotaBytes } (quotaBytes 0 = no limit). */
export async function statusOf(userId) {
  const [usedBytes, quotaBytes] = await Promise.all([
    usageOf(userId),
    quotaBytesOf(userId),
  ])
  return { usedBytes, quotaBytes }
}

/** Throws StorageQuotaExceededError when adding bytes would take the user over the quota. */
export async function assertRoom(userId, bytes) {
  if (!userId) return
  const quotaBytes = await quotaBytesOf(userId)
  if (!quotaBytes) return
  const usedBytes = await usageOf(userId)
  if (usedBytes + Math.max(0, bytes || 0) > quotaBytes) {
    throw new Errors.StorageQuotaExceededError('storage quota exceeded', {
      userId: userId.toString(),
      usedBytes,
      quotaBytes,
      addBytes: bytes,
    })
  }
}

/** The choke point of every binary file added to a project (FileStoreHandler, hook preUploadFile): checks the quota of the project's owner. */
export async function preUploadFile({ projectId, size }) {
  const ownerId = await ownerOf(projectId)
  await assertRoom(ownerId, size)
}

/** After the upload (hook postUploadFile): adds its size to the owner's kept usage. */
export async function postUploadFile({ projectId, size }) {
  const ownerId = await ownerOf(projectId)
  await added(ownerId, size)
}

/** Duplicating a project copies its files without uploading them (hook preDuplicateProject): checks the new owner's quota for the whole project. */
export async function preDuplicateProject({ owner, originalProject }) {
  const ownerId = owner?._id?.toString()
  if (!ownerId || !(await quotaBytesOf(ownerId))) return
  const bytes = await projectBytes(originalProject)
  await assertRoom(ownerId, bytes)
  await added(ownerId, bytes)
}

export default {
  quotaBytesOf,
  ownerOf,
  usageOf,
  computeUsage,
  projectBytes,
  statusOf,
  assertRoom,
  added,
  preUploadFile,
  postUploadFile,
  preDuplicateProject,
}
