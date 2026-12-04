import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const base = path.join(import.meta.dirname, '../../../../../app/src')
const controllerPath = path.join(import.meta.dirname, '../../../app/src/CleanupApiController.mjs')
const routerPath = path.join(import.meta.dirname, '../../../app/src/CleanupApiRouter.mjs')

const TOKEN = 'x'.repeat(40)
const projectId = '64b7f0c2a1b2c3d4e5f60718'
const userId = '64b7f0c2a1b2c3d4e5f60719'

function lean(value) {
  return { lean: vi.fn(async () => value) }
}

function response() {
  const res = {
    statusCode: 200,
    body: undefined,
    status: vi.fn(code => {
      res.statusCode = code
      return res
    }),
    json: vi.fn(body => {
      res.body = body
      return res
    }),
  }
  return res
}

describe('cleanup-api', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.settings = { cleanupApi: { token: TOKEN } }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.settings }))
    vi.doMock('@overleaf/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
    vi.doMock(path.join(base, 'infrastructure/mongodb.mjs'), () => ({
      ObjectId: class {
        constructor(id) {
          this.id = id
        }
        toString() {
          return this.id
        }
      },
    }))
    ctx.project = { lastUpdated: new Date('2026-09-01T10:00:00Z'), lastOpened: new Date('2026-08-01T10:00:00Z') }
    ctx.user = { isAdmin: false }
    ctx.ownsProject = null
    ctx.ownsDeleted = null
    vi.doMock(path.join(base, 'models/Project.mjs'), () => ({
      Project: {
        findById: vi.fn(() => lean(ctx.project)),
        exists: vi.fn(async () => ctx.ownsProject),
      },
    }))
    ctx.deletedExists = vi.fn(async () => ctx.ownsDeleted)
    vi.doMock(path.join(base, 'models/DeletedProject.mjs'), () => ({
      DeletedProject: { exists: ctx.deletedExists },
    }))
    vi.doMock(path.join(base, 'models/User.mjs'), () => ({
      User: { findById: vi.fn(() => lean(ctx.user)) },
    }))
    ctx.deleteProject = vi.fn(async () => {})
    ctx.expireProjects = vi.fn(async () => {})
    vi.doMock(path.join(base, 'Features/Project/ProjectDeleter.mjs'), () => ({
      default: { promises: { deleteProject: ctx.deleteProject, expireDeletedProjectsAfterDuration: ctx.expireProjects } },
    }))
    ctx.deleteUser = vi.fn(async () => {})
    ctx.expireUsers = vi.fn(async () => {})
    vi.doMock(path.join(base, 'Features/User/UserDeleter.mjs'), () => ({
      default: { promises: { deleteUser: ctx.deleteUser, expireDeletedUsersAfterDuration: ctx.expireUsers } },
    }))
    ctx.Controller = (await import(controllerPath)).default
    ctx.lastActivity = (await import(controllerPath)).lastActivity
    ctx.Router = (await import(routerPath)).default
  })

  describe('requireToken', function () {
    it('refuses a request without or with a wrong token', function (ctx) {
      const mw = ctx.Controller.requireToken(TOKEN)
      for (const authorization of [undefined, 'Bearer wrong', `Basic ${TOKEN}`]) {
        const res = response()
        const next = vi.fn()
        mw({ headers: { authorization } }, res, next)
        expect(next).not.toHaveBeenCalled()
        expect(res.statusCode).toBe(401)
      }
    })

    it('lets the right token through', function (ctx) {
      const next = vi.fn()
      ctx.Controller.requireToken(TOKEN)({ headers: { authorization: `Bearer ${TOKEN}` } }, response(), next)
      expect(next).toHaveBeenCalled()
    })
  })

  describe('router', function () {
    it('adds no routes without a token of at least 32 characters', function (ctx) {
      for (const token of ['', 'short']) {
        ctx.settings.cleanupApi.token = token
        const r = { post: vi.fn() }
        ctx.Router.apply({ post: vi.fn() }, r)
        expect(r.post).not.toHaveBeenCalled()
      }
    })

    it('adds the three routes on the private API router', function (ctx) {
      const r = { post: vi.fn() }
      ctx.Router.apply({ post: vi.fn() }, r)
      expect(r.post.mock.calls.map(c => c[0])).toEqual([
        '/internal/cleanup/projects/:projectId/delete',
        '/internal/cleanup/users/:userId/delete',
        '/internal/cleanup/expire',
      ])
    })
  })

  it('lastActivity is the later of lastUpdated and lastOpened', function (ctx) {
    expect(ctx.lastActivity(ctx.project)).toBe(new Date('2026-09-01T10:00:00Z').getTime())
    expect(ctx.lastActivity({})).toBe(0)
  })

  describe('deleteProject', function () {
    it('soft-deletes an untouched project with reason inactivity', async function (ctx) {
      const res = response()
      await ctx.Controller.deleteProject({ params: { projectId }, body: { lastActivity: '2026-09-01T10:00:00.000Z' } }, res)
      expect(res.body).toEqual({ status: 'deleted' })
      expect(ctx.deleteProject).toHaveBeenCalledWith(expect.anything(), { deletedReason: 'inactivity' })
    })

    it('keeps a project somebody touched after the job looked', async function (ctx) {
      ctx.project.lastOpened = new Date('2026-12-04T10:00:00Z')
      const res = response()
      await ctx.Controller.deleteProject({ params: { projectId }, body: { lastActivity: '2026-09-01T10:00:00.000Z' } }, res)
      expect(res.statusCode).toBe(409)
      expect(res.body).toEqual({ status: 'active' })
      expect(ctx.deleteProject).not.toHaveBeenCalled()
    })

    it('needs lastActivity', async function (ctx) {
      const res = response()
      await ctx.Controller.deleteProject({ params: { projectId }, body: {} }, res)
      expect(res.statusCode).toBe(400)
      expect(ctx.deleteProject).not.toHaveBeenCalled()
    })

    it('answers not_found for a missing project or an invalid id', async function (ctx) {
      ctx.project = null
      for (const id of [projectId, 'nope']) {
        const res = response()
        await ctx.Controller.deleteProject({ params: { projectId: id }, body: { lastActivity: '2026-09-01T10:00:00Z' } }, res)
        expect(res.statusCode).toBe(404)
        expect(res.body).toEqual({ status: 'not_found' })
      }
      expect(ctx.deleteProject).not.toHaveBeenCalled()
    })

    it('answers 500 when Overleaf fails', async function (ctx) {
      ctx.deleteProject.mockRejectedValue(new Error('boom'))
      const res = response()
      await ctx.Controller.deleteProject({ params: { projectId }, body: { lastActivity: '2026-09-01T10:00:00Z' } }, res)
      expect(res.statusCode).toBe(500)
    })
  })

  describe('deleteUser', function () {
    it('passes an address for the audit log even without req.ip', async function (ctx) {
      await ctx.Controller.deleteUser({ params: { userId } }, response())
      expect(ctx.deleteUser.mock.calls[0][1].ipAddress).toBe('0.0.0.0')
    })

    it('deletes an account without projects, without mail', async function (ctx) {
      const res = response()
      await ctx.Controller.deleteUser({ params: { userId }, ip: '172.18.0.5' }, res)
      expect(res.body).toEqual({ status: 'deleted' })
      // UserDeleter refuses without an ipAddress for its audit log entry
      expect(ctx.deleteUser).toHaveBeenCalledWith(expect.anything(), { skipEmail: true, force: true, ipAddress: '172.18.0.5' })
      expect(ctx.deletedExists).toHaveBeenCalledWith({ 'deleterData.deletedProjectOwnerId': expect.anything(), project: { $type: 'object' } })
    })

    it('never deletes an admin', async function (ctx) {
      ctx.user.isAdmin = true
      const res = response()
      await ctx.Controller.deleteUser({ params: { userId } }, res)
      expect(res.statusCode).toBe(409)
      expect(res.body).toEqual({ status: 'admin' })
      expect(ctx.deleteUser).not.toHaveBeenCalled()
    })

    it('keeps an account that owns a project, or a deleted one not yet expired', async function (ctx) {
      for (const [project, deleted] of [[{ _id: 'p' }, null], [null, { _id: 'd' }]]) {
        ctx.ownsProject = project
        ctx.ownsDeleted = deleted
        const res = response()
        await ctx.Controller.deleteUser({ params: { userId } }, res)
        expect(res.statusCode).toBe(409)
        expect(res.body).toEqual({ status: 'owns_projects' })
      }
      expect(ctx.deleteUser).not.toHaveBeenCalled()
    })

    it('answers not_found for an unknown account', async function (ctx) {
      ctx.user = null
      const res = response()
      await ctx.Controller.deleteUser({ params: { userId } }, res)
      expect(res.statusCode).toBe(404)
    })
  })

  it('expire runs core expiry of deleted projects and users', async function (ctx) {
    const res = response()
    await ctx.Controller.expire({}, res)
    expect(res.body).toEqual({ status: 'done' })
    expect(ctx.expireProjects).toHaveBeenCalled()
    expect(ctx.expireUsers).toHaveBeenCalled()
  })
})
