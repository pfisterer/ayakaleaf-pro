import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import { generateText } from 'ai'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/WorkbenchAiClient.mjs'
)

const user = { _id: '64b7f0c2a1b2c3d4e5f60718', email: 'ada@example.com' }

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
    ctx.load = () => import(modulePath)
  })

  afterEach(function () {
    vi.unstubAllGlobals()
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
})
