import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const base = path.join(import.meta.dirname, '../../../../../app/src')
const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/AccessHookController.mjs'
)
const clientPath = path.join(
  import.meta.dirname,
  '../../../app/src/AccessHookClient.mjs'
)

const userId = '64b7f0c2a1b2c3d4e5f60718'
const DENY = {
  action: 'deny',
  message: { de: 'Kein Zugang', en: 'No access' },
  link: { url: 'https://self-service.example/', label: { de: 'Portal', en: 'Portal' } },
}

function request({ user, allowedAt, json = false, method = 'GET', path = '/project' } = {}) {
  const session = {}
  if (user) session.user = user
  if (allowedAt) session.accessHookAllowedAt = allowedAt
  const req = {
    method,
    path,
    session,
    accepts: () => (json ? 'json' : 'html'),
    logout: vi.fn(cb => {
      // passport 0.6 hands the request a new, empty session
      req.session = {}
      cb()
    }),
  }
  return req
}

function response() {
  const res = {
    locals: {},
    statusCode: 200,
    status: vi.fn(code => {
      res.statusCode = code
      return res
    }),
    json: vi.fn(() => res),
    redirect: vi.fn(() => res),
    render: vi.fn(() => res),
  }
  return res
}

describe('AccessHookController', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.client = {
      isEnabled: vi.fn(() => true),
      recheckMs: vi.fn(() => 3_600_000),
      checkLogin: vi.fn(async () => ({ action: 'allow' })),
      checkNewUser: vi.fn(async () => ({ action: 'allow' })),
      recheck: vi.fn(async () => ({ decision: { action: 'allow' }, fresh: true })),
    }
    const localize = (text, lng) => text && (text[lng] || text.en || text.de)
    vi.doMock(clientPath, () => ({ default: ctx.client, localize }))
    vi.doMock('@overleaf/settings', () => ({ default: {} }))
    ctx.removeSessionsFromRedis = vi.fn(async () => 2)
    vi.doMock(path.join(base, 'Features/User/UserSessionsManager.mjs'), () => ({
      default: { promises: { removeSessionsFromRedis: ctx.removeSessionsFromRedis } },
    }))
    ctx.findAllUsersProjects = vi.fn(async () => ({
      owned: [{ _id: 'p1' }],
      readAndWrite: [{ _id: 'p2' }],
    }))
    vi.doMock(path.join(base, 'Features/Project/ProjectGetter.mjs'), () => ({
      default: { promises: { findAllUsersProjects: ctx.findAllUsersProjects } },
    }))
    ctx.emitToRoom = vi.fn()
    vi.doMock(path.join(base, 'Features/Editor/EditorRealTimeController.mjs'), () => ({
      default: { emitToRoom: ctx.emitToRoom },
    }))
    ctx.load = async () => (await import(modulePath)).default
    ctx.next = vi.fn()
  })

  describe('preFinishLogin', function () {
    it("hands the OIDC login's ID token to the client, for the AI key", async function (ctx) {
      const controller = await ctx.load()
      const req = request()
      req.oidcIdToken = 'id.token.sig'
      await controller.preFinishLogin(req, response(), { _id: userId })
      expect(ctx.client.checkLogin).toHaveBeenCalledWith({ _id: userId }, { idToken: 'id.token.sig' })
    })

    it('lets the login finish on allow and remembers the time', async function (ctx) {
      const controller = await ctx.load()
      const req = request()
      const res = response()
      const result = await controller.preFinishLogin(req, res, { _id: userId })
      expect(result).to.equal(undefined)
      expect(req.session.accessHookAllowedAt).to.be.a('number')
      expect(res.redirect).not.toHaveBeenCalled()
    })

    it('stops the login on deny and leads to the hint page', async function (ctx) {
      ctx.client.checkLogin.mockResolvedValue({ ...DENY, reason: 'internal' })
      const controller = await ctx.load()
      const req = request()
      const res = response()
      const result = await controller.preFinishLogin(req, res, { _id: userId })
      expect(result).to.deep.equal({ doNotFinish: true })
      expect(req.session.accessDenied).to.deep.equal({
        message: DENY.message,
        link: DENY.link,
      })
      expect(res.redirect).toHaveBeenCalledWith('/access-denied')
    })

    it('follows a redirect, as JSON for the login form', async function (ctx) {
      ctx.client.checkLogin.mockResolvedValue({
        action: 'redirect',
        url: 'https://elsewhere.example/',
      })
      const controller = await ctx.load()
      const res = response()
      await controller.preFinishLogin(request({ json: true }), res, { _id: userId })
      expect(res.json).toHaveBeenCalledWith({ redir: 'https://elsewhere.example/' })
    })

    it('does nothing when the hook is off', async function (ctx) {
      ctx.client.isEnabled.mockReturnValue(false)
      const controller = await ctx.load()
      expect(await controller.preFinishLogin(request(), response(), { _id: userId })).to.equal(undefined)
      expect(ctx.client.checkLogin).not.toHaveBeenCalled()
    })
  })

  describe('requireSessionAccess', function () {
    it('passes a request without a logged-in user', async function (ctx) {
      const controller = await ctx.load()
      await controller.requireSessionAccess(request(), response(), ctx.next)
      expect(ctx.next).toHaveBeenCalledWith()
      expect(ctx.client.recheck).not.toHaveBeenCalled()
    })

    it('passes an admin without asking', async function (ctx) {
      const controller = await ctx.load()
      await controller.requireSessionAccess(
        request({ user: { _id: userId, isAdmin: true } }),
        response(),
        ctx.next
      )
      expect(ctx.next).toHaveBeenCalledWith()
      expect(ctx.client.recheck).not.toHaveBeenCalled()
    })

    it('does not ask while the last allow of the session holds', async function (ctx) {
      const controller = await ctx.load()
      await controller.requireSessionAccess(
        request({ user: { _id: userId }, allowedAt: Date.now() - 60_000 }),
        response(),
        ctx.next
      )
      expect(ctx.next).toHaveBeenCalledWith()
      expect(ctx.client.recheck).not.toHaveBeenCalled()
    })

    it('asks again after the recheck time and renews the session', async function (ctx) {
      const controller = await ctx.load()
      const req = request({ user: { _id: userId }, allowedAt: Date.now() - 3_601_000 })
      await controller.requireSessionAccess(req, response(), ctx.next)
      expect(ctx.client.recheck).toHaveBeenCalledWith(userId)
      expect(ctx.next).toHaveBeenCalledWith()
      expect(Date.now() - req.session.accessHookAllowedAt).to.be.below(1000)
    })

    it('on a new deny ends every session, closes the editors and shows the hint page', async function (ctx) {
      ctx.client.recheck.mockResolvedValue({ decision: DENY, fresh: true })
      const controller = await ctx.load()
      const req = request({ user: { _id: userId } })
      const res = response()
      await controller.requireSessionAccess(req, res, ctx.next)
      expect(ctx.next).not.toHaveBeenCalled()
      expect(ctx.removeSessionsFromRedis).toHaveBeenCalledWith({ _id: userId })
      expect(ctx.emitToRoom).toHaveBeenCalledWith('p1', 'userRemovedFromProject', userId)
      expect(ctx.emitToRoom).toHaveBeenCalledWith('p2', 'userRemovedFromProject', userId)
      expect(req.logout).toHaveBeenCalled()
      expect(req.session.user).to.equal(undefined)
      expect(req.session.accessDenied.message).to.deep.equal(DENY.message)
      expect(res.redirect).toHaveBeenCalledWith('/access-denied')
    })

    it('answers an API call with 401 and the message', async function (ctx) {
      ctx.client.recheck.mockResolvedValue({ decision: DENY, fresh: false })
      const controller = await ctx.load()
      const res = response()
      await controller.requireSessionAccess(
        request({ user: { _id: userId }, json: true, method: 'POST' }),
        res,
        ctx.next
      )
      expect(res.status).toHaveBeenCalledWith(401)
      expect(res.json.mock.calls[0][0]).to.deep.include({
        error: 'access_denied',
        message: DENY.message,
        redir: '/access-denied',
      })
      // a kept deny was already acted on
      expect(ctx.removeSessionsFromRedis).not.toHaveBeenCalled()
    })

    it('leaves the hint page and the logout alone', async function (ctx) {
      const controller = await ctx.load()
      await controller.requireSessionAccess(
        request({ user: { _id: userId }, path: '/access-denied' }),
        response(),
        ctx.next
      )
      expect(ctx.client.recheck).not.toHaveBeenCalled()
    })
  })

  describe('requireTokenAccess', function () {
    it('passes an allowed token user', async function (ctx) {
      const controller = await ctx.load()
      await controller.requireTokenAccess(
        { oauth_user: { _id: userId } },
        response(),
        ctx.next
      )
      expect(ctx.next).toHaveBeenCalledWith()
    })

    it('refuses a denied token user with 403 and closes their sessions', async function (ctx) {
      ctx.client.recheck.mockResolvedValue({ decision: DENY, fresh: true })
      const controller = await ctx.load()
      const res = response()
      await controller.requireTokenAccess({ oauth_user: { _id: userId } }, res, ctx.next)
      expect(ctx.next).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json.mock.calls[0][0]).to.deep.include({
        error: 'access_denied',
        error_description: 'No access',
      })
      expect(ctx.removeSessionsFromRedis).toHaveBeenCalled()
    })
  })

  describe('accessDeniedPage', function () {
    it('renders the message and link in the language of the interface', async function (ctx) {
      const controller = await ctx.load()
      const req = request()
      req.session.accessDenied = { message: DENY.message, link: DENY.link }
      const res = response()
      res.locals.currentLngCode = 'de'
      await controller.accessDeniedPage(req, res, ctx.next)
      expect(res.status).toHaveBeenCalledWith(403)
      const [, locals] = res.render.mock.calls[0]
      expect(locals.accessMessage).to.equal('Kein Zugang')
      expect(locals.accessLink).to.deep.equal({ url: DENY.link.url, label: 'Portal' })
    })

    it('sends a logged-in user to the project list', async function (ctx) {
      const controller = await ctx.load()
      const res = response()
      await controller.accessDeniedPage(request({ user: { _id: userId } }), res, ctx.next)
      expect(res.redirect).toHaveBeenCalledWith('/project')
    })
  })
})
