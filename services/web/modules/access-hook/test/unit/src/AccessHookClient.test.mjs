import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/AccessHookClient.mjs'
)
const userGetterPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/Features/User/UserGetter.mjs'
)
const redisWrapperPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/infrastructure/RedisWrapper.mjs'
)

const userId = '64b7f0c2a1b2c3d4e5f60718'
const user = {
  _id: userId,
  email: 'ada@example.com',
  loginCount: 3,
  thirdPartyIdentifiers: [
    { providerId: 'other', externalUserId: 'not-this' },
    { providerId: 'oidc', externalUserId: 'sub-ada' },
  ],
}

const DENY = {
  action: 'deny',
  message: { de: 'Kein Zugang', en: 'No access' },
  link: { url: 'https://self-service.example', label: { de: 'Portal', en: 'Portal' } },
}

function fakeRedis() {
  const store = new Map()
  return {
    store,
    get: vi.fn(async key => store.get(key) ?? null),
    set: vi.fn(async (key, value) => {
      store.set(key, value)
      return 'OK'
    }),
    del: vi.fn(async key => store.delete(key)),
  }
}

function answer(body, status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }))
}

describe('AccessHookClient', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.Settings = {
      accessHook: {
        url: 'http://hook.test/v1/access',
        token: 'secret',
        recheckSeconds: 3600,
        denySeconds: 60,
        timeoutMs: 3000,
      },
      oidc: { providerId: 'oidc' },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    ctx.redis = fakeRedis()
    vi.doMock(redisWrapperPath, () => ({
      default: { client: () => ctx.redis },
    }))
    ctx.users = { [userId]: { ...user } }
    vi.doMock(userGetterPath, () => ({
      default: {
        promises: { getUser: vi.fn(async id => ctx.users[id.toString()] ?? null) },
      },
    }))
    ctx.load = () => import(modulePath)
    ctx.record = () => JSON.parse(ctx.redis.store.get(`AccessHook:{${userId}}`))
  })

  afterEach(function () {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe('isEnabled', function () {
    it('is off without a URL or a token', async function (ctx) {
      ctx.Settings.accessHook.token = undefined
      const client = await ctx.load()
      expect(client.isEnabled()).to.equal(false)
      expect(await client.checkLogin(user)).to.deep.equal({ action: 'allow' })
      expect((await client.recheck(userId)).decision.action).to.equal('allow')
      expect(ctx.redis.get).not.toHaveBeenCalled()
    })
  })

  describe('normalize', function () {
    it('keeps a deny with message and link', async function (ctx) {
      const { normalize } = await ctx.load()
      expect(normalize(DENY)).to.deep.equal({
        action: 'deny',
        message: DENY.message,
        link: { url: 'https://self-service.example/', label: DENY.link.label },
      })
    })

    it('drops a link that is not http(s)', async function (ctx) {
      const { normalize } = await ctx.load()
      expect(
        normalize({ action: 'deny', link: { url: 'javascript:alert(1)' } })
      ).to.deep.equal({ action: 'deny' })
    })

    it('refuses an unknown action and a redirect without a URL', async function (ctx) {
      const { normalize } = await ctx.load()
      expect(() => normalize({ action: 'maybe' })).to.throw(/unknown action/)
      expect(() => normalize({ action: 'redirect', url: 'ftp://x' })).to.throw(
        /redirect/
      )
    })
  })

  describe('localize', function () {
    it('picks the language, then English', async function (ctx) {
      const { localize } = await ctx.load()
      expect(localize({ de: 'Hallo', en: 'Hello' }, 'de')).to.equal('Hallo')
      expect(localize({ de: 'Hallo', en: 'Hello' }, 'fr')).to.equal('Hello')
      expect(localize({ de: 'Hallo' }, 'en')).to.equal('Hallo')
      expect(localize(undefined, 'en')).to.equal(undefined)
    })
  })

  describe('checkLogin', function () {
    it('posts the person with the token and keeps an allow', async function (ctx) {
      const fetch = answer({ action: 'allow' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      expect(await client.checkLogin(user)).to.deep.equal({ action: 'allow' })
      const [url, init] = fetch.mock.calls[0]
      expect(url).to.equal('http://hook.test/v1/access')
      expect(init.method).to.equal('POST')
      expect(init.headers.Authorization).to.equal('Bearer secret')
      expect(JSON.parse(init.body)).to.deep.equal({
        email: 'ada@example.com',
        sub: 'sub-ada',
        user_id: userId,
        new_user: false,
        admin: false,
        event: 'login',
      })
      expect(ctx.record().action).to.equal('allow')
    })

    it('does not ask for an admin', async function (ctx) {
      const fetch = answer({ action: 'deny' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      expect(await client.checkLogin({ ...user, isAdmin: true })).to.deep.equal(
        { action: 'allow' }
      )
      expect(fetch).not.toHaveBeenCalled()
    })

    it('marks an account that never logged in as new', async function (ctx) {
      const fetch = answer(DENY)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      const decision = await client.checkLogin({ ...user, loginCount: 0 })
      expect(decision.action).to.equal('deny')
      expect(decision.message).to.deep.equal(DENY.message)
      expect(JSON.parse(fetch.mock.calls[0][1].body).new_user).to.equal(true)
    })

    it('asks again at every login, even while an allow holds', async function (ctx) {
      const fetch = answer({ action: 'allow' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      await client.checkLogin(user)
      await client.checkLogin(user)
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('reuses the allow of checkNewUser for the account it created', async function (ctx) {
      const fetch = answer({ action: 'allow' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      await client.checkNewUser({ email: 'Ada@example.com', sub: 'sub-ada' })
      expect(await client.checkLogin({ ...user, loginCount: 0 })).to.deep.equal(
        { action: 'allow' }
      )
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(ctx.record().action).to.equal('allow')
    })

    describe('when the hook fails', function () {
      beforeEach(function () {
        vi.stubGlobal('fetch', answer({}, 502))
      })

      it('refuses a new account with a hint to try again', async function (ctx) {
        const client = await ctx.load()
        const decision = await client.checkLogin({ ...user, loginCount: 0 })
        expect(decision).to.equal(client.UNAVAILABLE)
        expect(decision.message.de).to.match(/noch einmal/)
        expect(ctx.redis.store.size).to.equal(0)
      })

      it('lets in an account that logged in before and has no decision yet', async function (ctx) {
        const client = await ctx.load()
        expect(await client.checkLogin(user)).to.deep.equal({ action: 'allow' })
        expect(ctx.record().retryAt).to.be.a('number')
      })

      it('keeps the last decision', async function (ctx) {
        ctx.redis.store.set(
          `AccessHook:{${userId}}`,
          JSON.stringify({ ...DENY, at: 1 })
        )
        const client = await ctx.load()
        const decision = await client.checkLogin(user)
        expect(decision.action).to.equal('deny')
        expect(decision.message).to.deep.equal(DENY.message)
      })

      it('treats an answer it does not understand as a failure', async function (ctx) {
        vi.stubGlobal('fetch', answer({ action: 'perhaps' }))
        const client = await ctx.load()
        expect(await client.checkLogin({ ...user, loginCount: 0 })).to.equal(
          client.UNAVAILABLE
        )
      })
    })
  })

  describe('checkNewUser', function () {
    it('asks without a user id, as a new user', async function (ctx) {
      const fetch = answer(DENY)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      const decision = await client.checkNewUser({
        email: 'new@example.com',
        sub: 'sub-new',
        admin: false,
      })
      expect(decision.action).to.equal('deny')
      expect(JSON.parse(fetch.mock.calls[0][1].body)).to.deep.equal({
        email: 'new@example.com',
        sub: 'sub-new',
        user_id: null,
        new_user: true,
        admin: false,
        event: 'login',
      })
    })

    it('lets an admin of the IdP through without asking', async function (ctx) {
      const fetch = answer(DENY)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      expect(
        await client.checkNewUser({ email: 'boss@example.com', admin: true })
      ).to.deep.equal({ action: 'allow' })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('refuses when the hook fails', async function (ctx) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('timeout')
        })
      )
      const client = await ctx.load()
      expect(await client.checkNewUser({ email: 'new@example.com' })).to.equal(
        client.UNAVAILABLE
      )
    })
  })

  describe('recheck', function () {
    it('answers from the kept allow while it holds', async function (ctx) {
      vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
      const fetch = answer({ action: 'allow' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      expect((await client.recheck(userId)).fresh).to.equal(true)
      vi.setSystemTime(1_000_000 + 3_599_000)
      const second = await client.recheck(userId)
      expect(second).to.include({ fresh: false })
      expect(second.decision).to.deep.equal({ action: 'allow' })
      expect(fetch).toHaveBeenCalledTimes(1)
      vi.setSystemTime(1_000_000 + 3_601_000)
      expect((await client.recheck(userId)).fresh).to.equal(true)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(JSON.parse(fetch.mock.calls[1][1].body).event).to.equal('recheck')
    })

    it('keeps a deny only briefly', async function (ctx) {
      vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
      const fetch = answer(DENY)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      await client.recheck(userId)
      vi.setSystemTime(1_000_000 + 59_000)
      await client.recheck(userId)
      expect(fetch).toHaveBeenCalledTimes(1)
      vi.setSystemTime(1_000_000 + 61_000)
      await client.recheck(userId)
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('shares one call between concurrent requests', async function (ctx) {
      const fetch = answer({ action: 'allow' })
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      await Promise.all([client.recheck(userId), client.recheck(userId)])
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('never asks for an admin', async function (ctx) {
      ctx.users[userId].isAdmin = true
      const fetch = answer(DENY)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      expect((await client.recheck(userId)).decision.action).to.equal('allow')
      expect(fetch).not.toHaveBeenCalled()
    })

    it('keeps the last allow when the hook fails, and waits before the next try', async function (ctx) {
      vi.useFakeTimers({ now: 10_000_000, toFake: ['Date'] })
      ctx.redis.store.set(
        `AccessHook:{${userId}}`,
        JSON.stringify({ action: 'allow', at: 1 })
      )
      const fetch = answer({}, 500)
      vi.stubGlobal('fetch', fetch)
      const client = await ctx.load()
      const result = await client.recheck(userId)
      expect(result.decision).to.deep.equal({ action: 'allow' })
      expect(result.fresh).to.equal(false)
      await client.recheck(userId)
      expect(fetch).toHaveBeenCalledTimes(1)
      vi.setSystemTime(10_000_000 + 61_000)
      await client.recheck(userId)
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('reports a deny the hook just gave as fresh, with the previous decision', async function (ctx) {
      ctx.redis.store.set(
        `AccessHook:{${userId}}`,
        JSON.stringify({ action: 'allow', at: 1 })
      )
      vi.stubGlobal('fetch', answer(DENY))
      const client = await ctx.load()
      const result = await client.recheck(userId)
      expect(result.fresh).to.equal(true)
      expect(result.decision.action).to.equal('deny')
      expect(result.previous.action).to.equal('allow')
    })
  })
})

describe('readSettings', function () {
  it('checks again after one hour by default, a deny after a minute, a call within 3 s', async function () {
    const { readSettings } = await import(
      path.join(import.meta.dirname, '../../../app/src/AccessHookSettings.mjs')
    )
    expect(readSettings({})).to.deep.equal({
      url: undefined,
      token: undefined,
      recheckSeconds: 3600,
      denySeconds: 60,
      timeoutMs: 3000,
    })
  })

  it('takes the values of the environment, and the defaults for nonsense', async function () {
    const { readSettings } = await import(
      path.join(import.meta.dirname, '../../../app/src/AccessHookSettings.mjs')
    )
    const s = readSettings({
      ACCESS_HOOK_URL: 'http://hook/v1/access',
      ACCESS_HOOK_TOKEN: 't',
      ACCESS_HOOK_RECHECK_SECONDS: '900',
      ACCESS_HOOK_DENY_SECONDS: '-5',
      ACCESS_HOOK_TIMEOUT_MS: 'abc',
    })
    expect(s).to.include({ recheckSeconds: 900, denySeconds: 60, timeoutMs: 3000 })
  })
})
