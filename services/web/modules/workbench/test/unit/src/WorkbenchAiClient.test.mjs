import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import { generateText } from 'ai'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/WorkbenchAiClient.mjs'
)

const user = { _id: '64b7f0c2a1b2c3d4e5f60718', email: 'ada@example.com' }
const redisWrapperPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/infrastructure/RedisWrapper.mjs'
)

describe('WorkbenchAiClient', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.Settings = {
      workbenchAi: {
        enabled: true,
        baseURL: 'https://gateway.test/v1',
        apiKey: 'key',
        model: 'test-model',
        apiMode: 'chat',
        sendUser: null,
      },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    // the per-user keys of the access webhook (AccessHookAiKey) live in Redis
    ctx.store = new Map()
    ctx.redis = {
      get: vi.fn(async key => ctx.store.get(key) ?? null),
      set: vi.fn(async (key, value) => {
        ctx.store.set(key, value)
        return 'OK'
      }),
      del: vi.fn(async key => ctx.store.delete(key)),
      expire: vi.fn(async () => 1),
    }
    vi.doMock(redisWrapperPath, () => ({
      default: { client: () => ctx.redis },
    }))
    ctx.load = () => import(modulePath)
  })

  afterEach(function () {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe('userProviderOptions', function () {
    it('sends no user by default', async function (ctx) {
      const { userProviderOptions } = await ctx.load()
      expect(userProviderOptions(user)).to.equal(undefined)
    })

    it('sends the user id under the provider name for Chat Completions', async function (ctx) {
      ctx.Settings.workbenchAi.sendUser = 'id'
      const { userProviderOptions } = await ctx.load()
      expect(userProviderOptions(user)).to.deep.equal({
        workbench: { user: user._id },
      })
    })

    it('sends the email under openai for the Responses API', async function (ctx) {
      ctx.Settings.workbenchAi.sendUser = 'email'
      ctx.Settings.workbenchAi.apiMode = 'responses'
      const { userProviderOptions } = await ctx.load()
      expect(userProviderOptions(user)).to.deep.equal({
        openai: { user: user.email },
      })
    })

    it('sends nothing without a user', async function (ctx) {
      ctx.Settings.workbenchAi.sendUser = 'id'
      const { userProviderOptions } = await ctx.load()
      expect(userProviderOptions(undefined)).to.equal(undefined)
    })
  })

  // The request the AI SDK providers send to the gateway
  describe('the gateway request', function () {
    const reply = {
      chat: {
        id: 'c',
        object: 'chat.completion',
        created: 0,
        model: 'test-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
      responses: {
        id: 'resp_1',
        object: 'response',
        created_at: 0,
        model: 'test-model',
        status: 'completed',
        output: [
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'ok', annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    }

    for (const apiMode of ['chat', 'responses']) {
      it(`has the user field with AI_API_MODE=${apiMode}`, async function (ctx) {
        ctx.Settings.workbenchAi.sendUser = 'id'
        ctx.Settings.workbenchAi.apiMode = apiMode
        const requests = []
        vi.stubGlobal('fetch', async (url, init) => {
          requests.push({ url: String(url), body: JSON.parse(init.body) })
          return new Response(JSON.stringify(reply[apiMode]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        })
        const { getProvider, userProviderOptions } = await ctx.load()
        await generateText({
          model: getProvider()('test-model'),
          prompt: 'hi',
          providerOptions: userProviderOptions(user),
        })
        expect(requests).to.have.length(1)
        expect(requests[0].url).to.equal(
          apiMode === 'responses'
            ? 'https://gateway.test/v1/responses'
            : 'https://gateway.test/v1/chat/completions'
        )
        expect(requests[0].body.user).to.equal(user._id)
      })
    }
  })

  // A key per user, handed over by the access webhook at login and kept in
  // Redis (access-hook, AccessHookAiKey), instead of the one AI_API_KEY
  describe('keys per user', function () {
    const chatReply = {
      id: 'c',
      object: 'chat.completion',
      created: 0,
      model: 'test-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'ok' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    const redisKey = `AccessHookAi:{${user._id}}`

    beforeEach(function (ctx) {
      ctx.Settings.workbenchAi.apiKey = undefined
      ctx.Settings.accessHook = { url: 'http://hook.test/v1/access', token: 'secret' }
      ctx.Settings.cookieSessionLength = 5 * 24 * 60 * 60 * 1000
      ctx.stored = value => ctx.store.set(redisKey, JSON.stringify(value))
      // The gateway takes only the keys in ctx.validKeys
      ctx.validKeys = new Set(['sk-app-1'])
      ctx.requests = []
      vi.stubGlobal('fetch', async (url, init) => {
        const key = new Headers(init.headers)
          .get('authorization')
          ?.replace('Bearer ', '')
        ctx.requests.push({ url: String(url), key, body: JSON.parse(init.body) })
        return ctx.validKeys.has(key)
          ? json(chatReply)
          : json({ error: { message: 'invalid key' } }, 401)
      })
    })

    it('counts as configured without AI_API_KEY when the access webhook is set', async function (ctx) {
      const { isConfigured, usesUserKeys } = await ctx.load()
      expect(usesUserKeys()).to.equal(true)
      expect(isConfigured()).to.equal(true)
    })

    it('is off with neither AI_API_KEY nor the access webhook', async function (ctx) {
      ctx.Settings.accessHook = { url: undefined, token: undefined }
      const { isConfigured, usesUserKeys } = await ctx.load()
      expect(usesUserKeys()).to.equal(false)
      expect(isConfigured()).to.equal(false)
    })

    it('takes the key the webhook handed over, and asks nobody for it', async function (ctx) {
      ctx.stored({ apiKey: 'sk-app-1' })
      const { getUserKey } = await ctx.load()
      expect(await getUserKey(user._id)).to.deep.equal({ key: 'sk-app-1', reason: null, relogin: false })
      expect(ctx.requests).to.have.length(0)
    })

    it('asks to log in again without a key', async function (ctx) {
      const { getProviderFor, getUserKey } = await ctx.load()
      expect(await getUserKey(user._id)).to.deep.equal({ key: null, reason: null, relogin: true })
      expect(await getProviderFor(user._id)).to.deep.equal({ provider: null, reason: null, relogin: true })
    })

    it('gives no provider to a user without LLM quota, with the reason', async function (ctx) {
      ctx.stored({ noQuota: true, reason: 'no project with LLM tokens' })
      const { getProviderFor } = await ctx.load()
      expect(await getProviderFor(user._id)).to.deep.equal({
        provider: null,
        reason: 'no project with LLM tokens',
        relogin: false,
      })
    })

    it('throws when the key cannot be read', async function (ctx) {
      ctx.redis.get = vi.fn(async () => {
        throw new Error('redis down')
      })
      const { getProviderFor } = await ctx.load()
      await expect(getProviderFor(user._id)).to.be.rejectedWith('redis down')
    })

    it("sends the user's key to the gateway, with AI_SEND_USER", async function (ctx) {
      ctx.stored({ apiKey: 'sk-app-1' })
      ctx.Settings.workbenchAi.sendUser = 'email'
      const { getProviderFor, userProviderOptions } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      expect((await getProviderFor(user._id)).provider).to.equal(provider)
      await generateText({
        model: provider('test-model'),
        prompt: 'hi',
        providerOptions: userProviderOptions(user),
      })
      expect(ctx.requests).to.have.length(1)
      expect(ctx.requests[0].key).to.equal('sk-app-1')
      expect(ctx.requests[0].body.user).to.equal(user.email)
    })

    it('drops a key the gateway refuses, so the panel asks to log in again', async function (ctx) {
      ctx.stored({ apiKey: 'sk-app-old' })
      const { getProviderFor, getUserKey } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      await expect(
        generateText({ model: provider('test-model'), prompt: 'hi', maxRetries: 0 })
      ).to.be.rejectedWith('invalid key')
      expect(ctx.requests).to.have.length(1)
      expect(ctx.store.has(redisKey)).to.equal(false)
      expect((await getUserKey(user._id)).relogin).to.equal(true)
    })

    it('keeps a newer key when an old one is refused', async function (ctx) {
      ctx.stored({ apiKey: 'sk-app-old' })
      const { getProviderFor, getUserKey } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      // a new login stored another key meanwhile
      ctx.stored({ apiKey: 'sk-app-1' })
      await expect(
        generateText({ model: provider('test-model'), prompt: 'hi', maxRetries: 0 })
      ).to.be.rejectedWith('invalid key')
      expect((await getUserKey(user._id)).key).to.equal('sk-app-1')
    })

    it('uses AI_API_KEY for everyone when it is set, also with the webhook', async function (ctx) {
      ctx.Settings.workbenchAi.apiKey = 'key'
      ctx.stored({ apiKey: 'sk-app-1' })
      const { getProviderFor, getProvider, getUserKey, usesUserKeys } = await ctx.load()
      expect(usesUserKeys()).to.equal(false)
      expect(await getUserKey(user._id)).to.deep.equal({ key: 'key', reason: null, relogin: false })
      expect((await getProviderFor(user._id)).provider).to.equal(getProvider())
      expect(ctx.redis.get).not.toHaveBeenCalled()
    })
  })
})
