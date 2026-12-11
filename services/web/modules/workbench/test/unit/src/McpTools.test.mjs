import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import http from 'node:http'
import { convertToModelMessages, generateText, stepCountIs } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

const modulePath = path.join(import.meta.dirname, '../../../app/src/McpTools.mjs')

const TOOLS = [
  {
    name: 'search_literature',
    title: 'Search literature',
    description: 'Search scholarly literature.',
    inputSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'bibtex_for_doi',
    annotations: { title: 'BibTeX for DOI' },
    description: 'A BibTeX entry for a DOI.',
    inputSchema: { type: 'object', properties: { doi: { type: 'string' } } },
  },
  { name: 'broken', description: 'No input schema.' },
]

/**
 * A fake MCP server (Streamable HTTP). ctx.mode changes how it answers: sse for an event stream, session for a server with sessions, slow, huge, down (500 for everything).
 */
function startServer(ctx) {
  ctx.requests = []
  ctx.mode = new Set()
  ctx.sessions = new Set()
  ctx.sessionCount = 0
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      const message = JSON.parse(body)
      ctx.requests.push({ headers: req.headers, message })
      if (ctx.mode.has('down')) {
        res.writeHead(500).end()
        return
      }
      if (req.headers.authorization !== 'Bearer secret') {
        res.writeHead(401).end()
        return
      }
      if (ctx.mode.has('session') && message.method !== 'initialize' && !ctx.sessions.has(req.headers['mcp-session-id'])) {
        res.writeHead(404).end()
        return
      }
      if (message.id === undefined) {
        res.writeHead(202).end()
        return
      }
      const headers = {}
      let result
      if (message.method === 'initialize') {
        result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'Use search_literature first.' }
        if (ctx.mode.has('session')) {
          const id = `s${++ctx.sessionCount}`
          ctx.sessions.add(id)
          headers['Mcp-Session-Id'] = id
        }
      } else if (message.method === 'tools/list') {
        result = { tools: TOOLS }
      } else if (message.method === 'tools/call') {
        const { name, arguments: args } = message.params
        if (ctx.mode.has('slow')) return // never answers
        if (name === 'bibtex_for_doi' && args.doi === 'bad') {
          result = { content: [{ type: 'text', text: 'not a DOI' }], isError: true }
        } else if (ctx.mode.has('huge')) {
          result = { content: [{ type: 'text', text: 'x'.repeat(3 * 1024 * 1024) }] }
        } else {
          result = { content: [{ type: 'text', text: `${name}: ${JSON.stringify(args)}` }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }
        }
      }
      const answer = JSON.stringify({ jsonrpc: '2.0', id: message.id, result })
      if (ctx.mode.has('sse')) {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' })
        res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\nevent: message\ndata: ${answer}\n\n`)
      } else {
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
        res.end(answer)
      }
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      ctx.server = server
      ctx.url = `http://127.0.0.1:${server.address().port}/mcp`
      resolve()
    })
  })
}

describe('McpTools', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    await startServer(ctx)
    ctx.Settings = {
      workbenchMcp: {
        servers: [{ name: 'literature', url: ctx.url, token: 'secret', timeoutMs: 30_000, maxResultChars: 20_000 }],
      },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    ctx.log = { warn: vi.fn(), err: vi.fn(), info: vi.fn(), debug: vi.fn() }
    vi.doMock('@overleaf/logger', () => ({ default: ctx.log }))
    ctx.load = () => import(modulePath)
  })

  afterEach(async function (ctx) {
    vi.useRealTimers()
    ctx.server.closeAllConnections()
    await new Promise(resolve => ctx.server.close(resolve))
  })

  describe('parseMcpServers', function () {
    it('returns no servers when unset or empty', async function (ctx) {
      const { parseMcpServers } = await ctx.load()
      expect(parseMcpServers(undefined)).to.deep.equal([])
      expect(parseMcpServers('  ')).to.deep.equal([])
    })

    it('reads the token from the named environment variable and sets defaults', async function (ctx) {
      const { parseMcpServers } = await ctx.load()
      const servers = parseMcpServers(
        JSON.stringify([{ name: 'literature', url: 'https://mcp.example.org/mcp', tokenEnv: 'LIT_TOKEN', tools: ['search_literature'] }]),
        { LIT_TOKEN: 'from-env' }
      )
      expect(servers).to.deep.equal([
        { name: 'literature', url: 'https://mcp.example.org/mcp', token: 'from-env', tools: ['search_literature'], instructions: undefined, timeoutMs: 30_000, maxResultChars: 20_000 },
      ])
    })

    it('leaves out invalid entries and keeps the valid ones', async function (ctx) {
      const { parseMcpServers } = await ctx.load()
      const servers = parseMcpServers(
        JSON.stringify([
          { name: 'ok', url: 'http://mcp.internal/mcp', timeoutMs: 999_999 },
          { name: 'bad name', url: 'https://x.org' },
          { name: 'ftp', url: 'ftp://x.org' },
          { name: 'ok', url: 'https://x.org' },
          { name: 'tools', url: 'https://x.org', tools: 'all' },
          'nonsense',
        ]),
        {}
      )
      expect(servers.map(server => server.name)).to.deep.equal(['ok'])
      expect(servers[0].timeoutMs).to.equal(120_000)
    })

    it('does not log the value of invalid JSON, which may hold a token', async function (ctx) {
      const { parseMcpServers } = await ctx.load()
      expect(parseMcpServers('[{"token": "secret"')).to.deep.equal([])
      expect(JSON.stringify(ctx.log.err.mock.calls.at(-1))).not.to.include('secret')
    })
  })

  describe('getMcpTools', function () {
    it('returns nothing without servers', async function (ctx) {
      ctx.Settings.workbenchMcp.servers = []
      const { getMcpTools, isMcpConfigured } = await ctx.load()
      expect(isMcpConfigured()).to.equal(false)
      expect(await getMcpTools()).to.deep.equal({ tools: {}, system: '' })
    })

    it('lists the tools with the server name as prefix and their titles', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools, system } = await getMcpTools()
      expect(Object.keys(tools)).to.deep.equal(['literature_search_literature', 'literature_bibtex_for_doi'])
      expect(tools.literature_search_literature.title).to.equal('Search literature')
      expect(tools.literature_bibtex_for_doi.title).to.equal('BibTeX for DOI')
      expect(tools.literature_search_literature.type).to.equal('dynamic')
      expect(tools.literature_search_literature.inputSchema.jsonSchema).not.to.have.property('$schema')
      expect(system).to.include('literature_search_literature, literature_bibtex_for_doi come from the service literature')
      expect(system).to.include('Use search_literature first.')
      expect(system).to.include('instead of answering from memory')
      // initialize, notifications/initialized, tools/list, all with the operator's token only
      expect(ctx.requests.map(r => r.message.method)).to.deep.equal(['initialize', 'notifications/initialized', 'tools/list'])
      for (const { headers } of ctx.requests) {
        expect(headers.authorization).to.equal('Bearer secret')
        expect(headers).not.to.have.property('cookie')
      }
    })

    it('keeps the list and asks the server again only after it expires', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      await getMcpTools()
      await getMcpTools()
      expect(ctx.requests.filter(r => r.message.method === 'tools/list')).to.have.length(1)
    })

    it('applies the allowlist, the configured instructions and leaves out reserved names', async function (ctx) {
      Object.assign(ctx.Settings.workbenchMcp.servers[0], { tools: ['search_literature', 'bibtex_for_doi'], instructions: 'Our own words.' })
      const { getMcpTools } = await ctx.load()
      const { tools, system } = await getMcpTools(['literature_bibtex_for_doi'])
      expect(Object.keys(tools)).to.deep.equal(['literature_search_literature'])
      expect(system).to.include('Our own words.')
      expect(system).not.to.include('Use search_literature first.')
    })

    it('calls a tool with the model arguments and returns its text', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      const output = await tools.literature_search_literature.execute({ query: 'attention' }, { toolCallId: 'c1', messages: [] })
      expect(output).to.equal('search_literature: {"query":"attention"}\n\n[image content left out]')
      const call = ctx.requests.at(-1).message
      expect(call.method).to.equal('tools/call')
      expect(call.params).to.deep.equal({ name: 'search_literature', arguments: { query: 'attention' } })
      expect(tools.literature_search_literature.toModelOutput({ output })).to.deep.equal({ type: 'text', value: output })
    })

    it('reads answers sent as an event stream', async function (ctx) {
      ctx.mode.add('sse')
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      expect(Object.keys(tools)).to.have.length(2)
      const output = await tools.literature_bibtex_for_doi.execute({ doi: '10.1/x' }, { toolCallId: 'c1', messages: [] })
      expect(output).to.include('bibtex_for_doi')
    })

    it('sends the session id and starts a new session when it expired', async function (ctx) {
      ctx.mode.add('session')
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      expect(ctx.requests.at(-1).headers['mcp-session-id']).to.equal('s1')
      ctx.sessions.clear()
      const output = await tools.literature_search_literature.execute({ query: 'q' }, { toolCallId: 'c1', messages: [] })
      expect(output).to.include('search_literature')
      expect(ctx.requests.at(-1).headers['mcp-session-id']).to.equal('s2')
    })

    it('turns a tool error into a failed call', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      await expect(tools.literature_bibtex_for_doi.execute({ doi: 'bad' }, { toolCallId: 'c1', messages: [] })).to.be.rejectedWith('literature_bibtex_for_doi failed: not a DOI')
    })

    it('gives up on a call after the timeout', async function (ctx) {
      ctx.Settings.workbenchMcp.servers[0].timeoutMs = 200
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      ctx.mode.add('slow')
      await expect(tools.literature_search_literature.execute({ query: 'q' }, { toolCallId: 'c1', messages: [] })).to.be.rejectedWith('the server did not answer in time')
    })

    it('refuses answers that are too large', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      ctx.mode.add('huge')
      await expect(tools.literature_search_literature.execute({ query: 'q' }, { toolCallId: 'c1', messages: [] })).to.be.rejectedWith('the answer is too large')
    })

    it('clips a result to maxResultChars', async function (ctx) {
      ctx.Settings.workbenchMcp.servers[0].maxResultChars = 10
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      const output = await tools.literature_search_literature.execute({ query: 'attention' }, { toolCallId: 'c1', messages: [] })
      expect(output).to.match(/^search_lit\n\[clipped \d+ characters\]$/)
    })

    it('leaves out a server that fails, without throwing, and tries again later', async function (ctx) {
      ctx.mode.add('down')
      vi.useFakeTimers({ toFake: ['Date'] })
      const { getMcpTools } = await ctx.load()
      expect(await getMcpTools()).to.deep.equal({ tools: {}, system: '' })
      expect(ctx.log.warn).toHaveBeenCalled()
      ctx.mode.delete('down')
      // within the failure TTL the server is not asked again
      expect(Object.keys((await getMcpTools()).tools)).to.have.length(0)
      vi.setSystemTime(Date.now() + 61_000)
      expect(Object.keys((await getMcpTools()).tools)).to.have.length(2)
    })

    it('keeps the tools listed before when listing fails later', async function (ctx) {
      vi.useFakeTimers({ toFake: ['Date'] })
      const { getMcpTools } = await ctx.load()
      await getMcpTools()
      ctx.mode.add('down')
      vi.setSystemTime(Date.now() + 6 * 60_000)
      expect(Object.keys((await getMcpTools()).tools)).to.have.length(2)
    })

    it('runs as a server tool in the AI SDK, with its title in the call and the result for the model', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }
      const replies = [
        { content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'literature_search_literature', input: '{"query":"attention"}' }], finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] },
        { content: [{ type: 'text', text: 'Found it.' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] },
      ]
      const prompts = []
      const model = new MockLanguageModelV3({
        doGenerate: async ({ prompt }) => {
          prompts.push(prompt)
          return replies.shift()
        },
      })
      const result = await generateText({ model, tools, prompt: 'Find attention papers', stopWhen: stepCountIs(3) })
      expect(result.text).to.equal('Found it.')
      const [call] = result.steps[0].toolCalls
      expect(call).to.include({ toolName: 'literature_search_literature', dynamic: true, title: 'Search literature' })
      const toolMessage = prompts[1].find(message => message.role === 'tool')
      expect(toolMessage.content[0].output).to.deep.equal({ type: 'text', value: 'search_literature: {"query":"attention"}\n\n[image content left out]' })
    })

    it('converts a call of an earlier request back for the model, also when the server is gone', async function (ctx) {
      const { getMcpTools } = await ctx.load()
      const { tools } = await getMcpTools()
      const messages = [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Find' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'literature_search_literature', toolCallId: 'c1', state: 'output-available', title: 'Search literature', input: { query: 'q' }, output: 'the works' }] },
      ]
      for (const set of [tools, {}]) {
        const converted = await convertToModelMessages(messages, { tools: set })
        const result = converted.find(message => message.role === 'tool').content[0]
        expect(result.output).to.deep.equal({ type: 'text', value: 'the works' })
      }
    })

    it('treats a server with a wrong token as failed', async function (ctx) {
      ctx.Settings.workbenchMcp.servers[0].token = 'wrong'
      const { getMcpTools } = await ctx.load()
      expect((await getMcpTools()).tools).to.deep.equal({})
    })
  })
})
