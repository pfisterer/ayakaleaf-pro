import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import { ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { Project } from '../../../../app/src/models/Project.mjs'
import { DeletedProject } from '../../../../app/src/models/DeletedProject.mjs'
import { User } from '../../../../app/src/models/User.mjs'
import ProjectDeleter from '../../../../app/src/Features/Project/ProjectDeleter.mjs'
import UserDeleter from '../../../../app/src/Features/User/UserDeleter.mjs'

// Why a project went: shown in deletedProjects next to core's own reasons (user, account-deletion, …)
export const INACTIVITY = 'inactivity'

function sameToken(given, expected) {
  const a = crypto.createHash('sha256').update(given).digest()
  const b = crypto.createHash('sha256').update(expected).digest()
  return crypto.timingSafeEqual(a, b)
}

function requireToken(token) {
  return (req, res, next) => {
    const header = req.headers.authorization || ''
    const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
    if (!given || !sameToken(given, token)) {
      return res.status(401).json({ status: 'unauthorized' })
    }
    next()
  }
}

function objectId(value) {
  return typeof value === 'string' && /^[0-9a-f]{24}$/.test(value) ? new ObjectId(value) : null
}

// The latest moment anybody touched the project: edited (lastUpdated) or opened the editor (lastOpened)
export function lastActivity(project) {
  const times = [project.lastUpdated, project.lastOpened].filter(Boolean).map(t => new Date(t).getTime()).filter(t => !Number.isNaN(t))
  return times.length ? Math.max(...times) : 0
}

async function deleteProject(req, res) {
  const projectId = objectId(req.params.projectId)
  if (!projectId) return res.status(404).json({ status: 'not_found' })
  const seen = Date.parse(req.body?.lastActivity || '')
  if (Number.isNaN(seen)) {
    return res.status(400).json({ status: 'bad_request', error: 'lastActivity (RFC 3339) is required' })
  }
  try {
    const project = await Project.findById(projectId, { lastUpdated: 1, lastOpened: 1 }).lean()
    if (!project) return res.status(404).json({ status: 'not_found' })
    // Somebody came back after the job looked: the project stays
    if (lastActivity(project) > seen) {
      return res.status(409).json({ status: 'active' })
    }
    await ProjectDeleter.promises.deleteProject(projectId, { deletedReason: INACTIVITY })
    logger.info({ projectId }, 'cleanup API: inactive project deleted')
    res.json({ status: 'deleted' })
  } catch (err) {
    logger.warn({ err, projectId }, 'cleanup API: deleting a project failed')
    res.status(500).json({ status: 'error' })
  }
}

// Owned projects in every state a person could still get back: active, archived or trashed (all in projects), and deleted but not yet expired
async function ownsProjects(userId) {
  if (await Project.exists({ owner_ref: userId })) return true
  return Boolean(await DeletedProject.exists({ 'deleterData.deletedProjectOwnerId': userId, project: { $type: 'object' } }))
}

async function deleteUser(req, res) {
  const userId = objectId(req.params.userId)
  if (!userId) return res.status(404).json({ status: 'not_found' })
  try {
    const user = await User.findById(userId, { isAdmin: 1 }).lean()
    if (!user) return res.status(404).json({ status: 'not_found' })
    if (user.isAdmin) return res.status(409).json({ status: 'admin' })
    if (await ownsProjects(userId)) return res.status(409).json({ status: 'owns_projects' })
    // force: a failed notice must not stop a deletion halfway (as the admin panel does it); no mail, the person has no access any more. The audit log entry needs an address: the job's, as the server-ce delete-user script passes one.
    await UserDeleter.promises.deleteUser(userId, { skipEmail: true, force: true, ipAddress: req.ip || '0.0.0.0' })
    logger.info({ userId }, 'cleanup API: account deleted')
    res.json({ status: 'deleted' })
  } catch (err) {
    logger.warn({ err, userId }, 'cleanup API: deleting an account failed')
    res.status(500).json({ status: 'error' })
  }
}

async function expire(req, res) {
  try {
    await ProjectDeleter.promises.expireDeletedProjectsAfterDuration()
    await UserDeleter.promises.expireDeletedUsersAfterDuration()
    res.json({ status: 'done' })
  } catch (err) {
    logger.warn({ err }, 'cleanup API: expiring deleted projects or users failed')
    res.status(500).json({ status: 'error' })
  }
}

export default {
  requireToken,
  deleteProject,
  deleteUser,
  expire,
}
