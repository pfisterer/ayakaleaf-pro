import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import { generateText } from 'ai'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/WorkbenchAiClient.mjs'
)

const user = { _id: '64b7f0c2a1b2c3d4e5f60718', email: 'ada@example.com' }
const userGetterPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/Features/User/UserGetter.mjs'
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
    ctx.users = {
      [user._id]: {
        email: user.email,
        thirdPartyIdentifiers: [
          { providerId: 'other', externalUserId: 'not-this' },
          { providerId: 'oidc', externalUserId: 'sub-ada' },
        ],
      },
    }
    vi.doMock(userGetterPath, () => ({
      default: {
        promises: { getUser: async id => ctx.users[id.toString()] ?? null },
      },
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

  // A key per user from AI_USER_KEY_URL instead of the one AI_API_KEY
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

    beforeEach(function (ctx) {
      Object.assign(ctx.Settings.workbenchAi, {
        apiKey: undefined,
        userKeyUrl: 'https://keys.test/v1/apps/overleaf/user-key',
        userKeyToken: 'app-token',
      })
      ctx.Settings.oidc = { providerId: 'oidc' }
      // The key service answers with ctx.keyAnswers in turn (the last one
      // repeats); the gateway takes only the keys in ctx.validKeys
      ctx.keyAnswers = [{ status: 200, body: { key: 'sk-app-1' } }]
      ctx.validKeys = new Set(['sk-app-1', 'sk-app-2'])
      ctx.keyRequests = []
      ctx.gatewayRequests = []
      vi.stubGlobal('fetch', async (url, init) => {
        if (String(url) === ctx.Settings.workbenchAi.userKeyUrl) {
          ctx.keyRequests.push({
            auth: new Headers(init.headers).get('authorization'),
            body: JSON.parse(init.body),
          })
          const answer =
            ctx.keyAnswers[Math.min(ctx.keyRequests.length, ctx.keyAnswers.length) - 1]
          return json(answer.body ?? {}, answer.status)
        }
        const key = new Headers(init.headers)
          .get('authorization')
          ?.replace('Bearer ', '')
        ctx.gatewayRequests.push({ key, body: JSON.parse(init.body) })
        return ctx.validKeys.has(key)
          ? json(chatReply)
          : json({ error: { message: 'invalid key' } }, 401)
      })
    })

    it('counts as configured without AI_API_KEY', async function (ctx) {
      const { isConfigured, usesUserKeys } = await ctx.load()
      expect(usesUserKeys()).to.equal(true)
      expect(isConfigured()).to.equal(true)
    })

    it('is off with neither AI_API_KEY nor AI_USER_KEY_URL', async function (ctx) {
      ctx.Settings.workbenchAi.userKeyUrl = undefined
      const { isConfigured, usesUserKeys } = await ctx.load()
      expect(usesUserKeys()).to.equal(false)
      expect(isConfigured()).to.equal(false)
    })

    it('asks with the app token for the email and the OIDC id, and keeps the key', async function (ctx) {
      const { getUserKey } = await ctx.load()
      expect(await getUserKey(user._id)).to.deep.equal({ key: 'sk-app-1', reason: null })
      expect(await getUserKey(user._id)).to.deep.equal({ key: 'sk-app-1', reason: null })
      expect(ctx.keyRequests).to.deep.equal([
        {
          auth: 'Bearer app-token',
          body: { user: user.email, subject: 'sub-ada' },
        },
      ])
    })

    it('asks once for requests at the same time', async function (ctx) {
      const { getUserKey } = await ctx.load()
      const keys = await Promise.all([getUserKey(user._id), getUserKey(user._id)])
      expect(keys.map(k => k.key)).to.deep.equal(['sk-app-1', 'sk-app-1'])
      expect(ctx.keyRequests).to.have.length(1)
    })

    it('sends no subject without an OIDC login', async function (ctx) {
      ctx.users[user._id].thirdPartyIdentifiers = []
      const { getUserKey } = await ctx.load()
      await getUserKey(user._id)
      expect(ctx.keyRequests[0].body).to.deep.equal({ user: user.email })
    })

    it('keeps a key 15 minutes and no key 2 minutes', async function (ctx) {
      vi.useFakeTimers({ toFake: ['Date'] })
      ctx.keyAnswers = [
        { status: 200, body: { key: '', reason: 'Kein Projekt mit LLM-Tokens.' } },
        { status: 200, body: { key: 'sk-app-1' } },
      ]
      const { getUserKey } = await ctx.load()
      expect(await getUserKey(user._id)).to.deep.equal({
        key: null,
        reason: 'Kein Projekt mit LLM-Tokens.',
      })
      vi.advanceTimersByTime(60_000)
      expect((await getUserKey(user._id)).key).to.equal(null)
      expect(ctx.keyRequests).to.have.length(1)
      vi.advanceTimersByTime(61_000)
      expect((await getUserKey(user._id)).key).to.equal('sk-app-1')
      expect(ctx.keyRequests).to.have.length(2)
      vi.advanceTimersByTime(14 * 60_000)
      await getUserKey(user._id)
      expect(ctx.keyRequests).to.have.length(2)
      vi.advanceTimersByTime(61_000)
      await getUserKey(user._id)
      expect(ctx.keyRequests).to.have.length(3)
    })

    it('throws when the key service fails, and asks again next time', async function (ctx) {
      ctx.keyAnswers = [{ status: 502, body: { error: 'upstream' } }, { status: 200, body: { key: 'sk-app-1' } }]
      const { getUserKey, getProviderFor } = await ctx.load()
      await expect(getUserKey(user._id)).to.be.rejectedWith('HTTP 502')
      expect((await getProviderFor(user._id)).provider).to.be.a('function')
      expect(ctx.keyRequests).to.have.length(2)
    })

    it('gives no provider to a user without a key', async function (ctx) {
      ctx.keyAnswers = [{ status: 200, body: { key: '', reason: 'person unknown to the LLM service' } }]
      const { getProviderFor } = await ctx.load()
      expect(await getProviderFor(user._id)).to.deep.equal({
        provider: null,
        reason: 'person unknown to the LLM service',
      })
    })

    it("sends the user's key to the gateway, with AI_SEND_USER", async function (ctx) {
      ctx.Settings.workbenchAi.sendUser = 'email'
      const { getProviderFor, userProviderOptions } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      expect((await getProviderFor(user._id)).provider).to.equal(provider)
      await generateText({
        model: provider('test-model'),
        prompt: 'hi',
        providerOptions: userProviderOptions(user),
      })
      expect(ctx.gatewayRequests).to.have.length(1)
      expect(ctx.gatewayRequests[0].key).to.equal('sk-app-1')
      expect(ctx.gatewayRequests[0].body.user).to.equal(user.email)
    })

    it('fetches the key again after a 401 and repeats the request once', async function (ctx) {
      ctx.keyAnswers = [{ status: 200, body: { key: 'sk-app-old' } }, { status: 200, body: { key: 'sk-app-2' } }]
      const { getProviderFor, getUserKey } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      const { text } = await generateText({ model: provider('test-model'), prompt: 'hi' })
      expect(text).to.equal('ok')
      expect(ctx.gatewayRequests.map(r => r.key)).to.deep.equal(['sk-app-old', 'sk-app-2'])
      expect(ctx.keyRequests).to.have.length(2)
      expect((await getUserKey(user._id)).key).to.equal('sk-app-2')
    })

    it('gives up after one more try when the key stays refused', async function (ctx) {
      ctx.keyAnswers = [{ status: 200, body: { key: 'sk-app-old' } }]
      const { getProviderFor } = await ctx.load()
      const { provider } = await getProviderFor(user._id)
      await expect(
        generateText({ model: provider('test-model'), prompt: 'hi', maxRetries: 0 })
      ).to.be.rejectedWith('invalid key')
      // The same key again: no second request to the gateway
      expect(ctx.gatewayRequests).to.have.length(1)
      expect(ctx.keyRequests).to.have.length(2)
    })

    it('uses AI_API_KEY for everyone without AI_USER_KEY_URL', async function (ctx) {
      ctx.Settings.workbenchAi.userKeyUrl = undefined
      ctx.Settings.workbenchAi.apiKey = 'key'
      const { getProviderFor, getProvider, getUserKey } = await ctx.load()
      expect(await getUserKey(user._id)).to.deep.equal({ key: 'key', reason: null })
      expect((await getProviderFor(user._id)).provider).to.equal(getProvider())
      expect(ctx.keyRequests).to.have.length(0)
    })
  })
})
