import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import crypto from 'node:crypto'
import sinon from 'sinon'
import mongodb from 'mongodb-legacy'

const { ObjectId } = mongodb

const srcPath = file => path.join(import.meta.dirname, '../../../app/src', file)
const core = file => `../../../../../app/src/${file}`

const SITE = 'https://overleaf.test'
const REDIRECT_URI = 'https://chat.test/api/mcp/overleaf/oauth/callback'
const SECRET = 'librechat-secret'
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

// A small in-memory stand-in for the Mongoose models of the OAuth server
function matches(doc, query) {
  return Object.entries(query).every(([key, condition]) => {
    const value = doc[key]
    const same = (a, b) => String(a) === String(b)
    if (condition && typeof condition === 'object' && !(condition instanceof ObjectId)) {
      if ('$in' in condition) return condition.$in.some(c => same(value, c))
      if ('$nin' in condition) return !condition.$nin.some(c => same(value, c))
      if ('$gt' in condition) return value > condition.$gt
    }
    if (Array.isArray(value)) return value.some(v => same(v, condition))
    return same(value, condition)
  })
}

function chain(result, populate) {
  const q = {
    populate(field) {
      populate.push(field)
      return q
    },
    lean: () => q,
    sort: () => q,
    exec: async () => result(),
  }
  return q
}

function model(stores) {
  const docs = []
  const resolve = (doc, fields) => {
    if (!doc) return null
    const copy = { ...doc }
    for (const field of fields) {
      const store = field === 'user_id' ? stores.users : stores.apps
      copy[field] = store.docs.find(d => String(d._id) === String(doc[field])) || null
    }
    return copy
  }
  return {
    docs,
    findOne(query) {
      const fields = []
      return chain(() => resolve(docs.find(d => matches(d, query)), fields), fields)
    },
    find(query) {
      const fields = []
      return chain(() => docs.filter(d => matches(d, query)).map(d => resolve(d, fields)), fields)
    },
    async create(doc) {
      const saved = { _id: new ObjectId(), ...doc }
      docs.push(saved)
      return saved
    },
    updateOne(query, update, options = {}) {
      return chain(() => {
        let doc = docs.find(d => matches(d, query))
        if (!doc && options.upsert) {
          doc = { _id: new ObjectId(), ...query }
          docs.push(doc)
        }
        if (doc) Object.assign(doc, update.$set)
        return { matchedCount: doc ? 1 : 0 }
      }, [])
    },
    deleteOne(query) {
      return chain(() => {
        const i = docs.findIndex(d => matches(d, query))
        if (i !== -1) docs.splice(i, 1)
        return { deletedCount: i === -1 ? 0 : 1 }
      }, [])
    },
    deleteMany(query) {
      return chain(() => {
        const before = docs.length
        for (let i = docs.length - 1; i >= 0; i--) {
          if (matches(docs[i], query)) docs.splice(i, 1)
        }
        return { deletedCount: before - docs.length }
      }, [])
    },
  }
}

function mockRes() {
  const res = {
    statusCode: 200,
    headersSent: {},
    status(code) {
      res.statusCode = code
      return res
    },
    set(name, value) {
      if (typeof name === 'object') Object.assign(res.headersSent, name)
      else res.headersSent[name] = value
      return res
    },
    json: sinon.spy(body => {
      res.body = body
      return res
    }),
    redirect: sinon.spy(url => {
      res.location = url
    }),
    render: sinon.spy((view, locals) => {
      res.view = view
      res.locals = locals
    }),
    sendStatus: sinon.spy(code => {
      res.statusCode = code
    }),
  }
  return res
}

const formRequest = (body, headers = {}) => ({
  method: 'POST',
  headers: {
    'content-type': 'application/x-www-form-urlencoded',
    'content-length': '1',
    ...headers,
  },
  query: {},
  body,
  params: {},
  ip: '127.0.0.1',
})

describe('MCP OAuth', function () {
  beforeEach(async function (ctx) {
    ctx.stores = {}
    ctx.stores.users = model(ctx.stores)
    ctx.stores.apps = model(ctx.stores)
    ctx.stores.tokens = model(ctx.stores)
    ctx.stores.codes = model(ctx.stores)
    ctx.user = await ctx.stores.users.create({ email: 'ada@example.com' })
    ctx.userId = ctx.user._id.toString()

    vi.doMock(core('models/OauthApplication.mjs'), () => ({
      OauthApplication: ctx.stores.apps,
    }))
    vi.doMock(core('models/OauthAccessToken.mjs'), () => ({
      OauthAccessToken: ctx.stores.tokens,
    }))
    vi.doMock(core('models/OauthAuthorizationCode.mjs'), () => ({
      OauthAuthorizationCode: ctx.stores.codes,
    }))
    ctx.Settings = {
      siteUrl: `${SITE}/`,
      appName: 'Overleaf',
      mcpOAuth: { clients: [], clientIds: [] },
    }
    vi.doMock('@overleaf/settings', () => ({ default: ctx.Settings }))
    vi.doMock(core('Features/Authentication/SessionManager.mjs'), () => ({
      default: {
        getSessionUser: session => session?.user,
        getLoggedInUserId: session => session?.user?._id,
      },
    }))
    ctx.audit = sinon.stub()
    vi.doMock(core('Features/User/UserAuditLogHandler.mjs'), () => ({
      default: { addEntryInBackground: ctx.audit },
    }))

    ctx.Clients = await import(srcPath('McpOAuthClients.mjs'))
    ctx.Controller = (await import(srcPath('McpOAuthController.mjs'))).default

    ctx.client = {
      client_id: 'librechat',
      name: 'LibreChat',
      redirect_uris: [REDIRECT_URI],
      client_secret_sha256: sha256(SECRET),
    }
    ctx.Settings.mcpOAuth.clients = [ctx.client]
    ctx.Settings.mcpOAuth.clientIds = await ctx.Clients.syncClients([ctx.client])

    ctx.verifier = crypto.randomBytes(32).toString('base64url')
    ctx.params = {
      response_type: 'code',
      client_id: 'librechat',
      redirect_uri: REDIRECT_URI,
      state: 'xyz',
      scope: 'mcp',
      code_challenge: crypto
        .createHash('sha256')
        .update(ctx.verifier)
        .digest('base64url'),
      code_challenge_method: 'S256',
      resource: `${SITE}/mcp`,
    }
    ctx.session = { user: { _id: ctx.userId, email: 'ada@example.com' } }

    ctx.authorize = async (params = ctx.params, decision = 'allow') => {
      const res = mockRes()
      const next = sinon.spy()
      await ctx.Controller.authorizeDecision(
        { ...formRequest({ ...params, decision }), session: ctx.session },
        res,
        next
      )
      expect(next).not.to.have.been.calledWith(sinon.match.instanceOf(Error))
      return res
    }
    ctx.token = async (body, headers) => {
      const res = mockRes()
      const next = sinon.spy()
      await ctx.Controller.token(formRequest(body, headers), res, next)
      expect(next).not.to.have.been.called
      return res
    }
    ctx.codeFrom = res => new URL(res.location).searchParams.get('code')
    ctx.exchange = async code =>
      await ctx.token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: ctx.verifier,
        client_id: 'librechat',
        client_secret: SECRET,
      })
    ctx.callMcp = async (accessToken, params = {}) => {
      const res = mockRes()
      const next = sinon.spy()
      const req = {
        method: 'POST',
        headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
        query: {},
        body: {},
        params,
      }
      await ctx.Controller.requireMcpToken(req, res, next)
      return { req, res, next }
    }
  })

  describe('the clients of OVERLEAF_MCP_OAUTH_CLIENTS', function () {
    it('parses a client with the hash or a file of its secret', function (ctx) {
      const clients = ctx.Clients.parseClients(
        JSON.stringify([
          ctx.client,
          { ...ctx.client, client_id: 'other', client_secret_sha256: undefined, client_secret_file: '/run/secrets/x' },
        ])
      )
      expect(clients.map(c => c.client_id)).to.deep.equal(['librechat', 'other'])
      expect(
        ctx.Clients.clientSecretHash(clients[1], () => `${SECRET}\n`)
      ).to.equal(sha256(SECRET))
      expect(ctx.Clients.parseClients('')).to.deep.equal([])
    })

    it('refuses clients without exactly one secret, with duplicate ids or bad redirect URIs', function (ctx) {
      const parse = clients => () =>
        ctx.Clients.parseClients(JSON.stringify(clients))
      const { client_secret_sha256: _, ...noSecret } = ctx.client
      expect(parse([noSecret])).to.throw()
      expect(parse([{ ...ctx.client, client_secret_file: '/x' }])).to.throw()
      expect(parse([ctx.client, ctx.client])).to.throw()
      expect(parse([{ ...ctx.client, redirect_uris: ['javascript:alert(1)'] }])).to.throw()
      expect(parse([{ ...ctx.client, redirect_uris: [] }])).to.throw()
    })

    it('registers them idempotently, with the secret hashed and the scope mcp', async function (ctx) {
      await ctx.Clients.syncClients([ctx.client])
      expect(ctx.stores.apps.docs).to.have.length(1)
      expect(ctx.stores.apps.docs[0]).to.include({
        id: 'librechat',
        name: 'LibreChat',
        clientSecret: sha256(SECRET),
      })
      expect(ctx.stores.apps.docs[0].scopes).to.deep.equal(['mcp'])
      expect(ctx.stores.apps.docs[0].grants).to.deep.equal([
        'authorization_code',
        'refresh_token',
      ])
    })

    it('removes the MCP clients no longer configured, with their tokens, and leaves other applications', async function (ctx) {
      const gitBridge = await ctx.stores.apps.create({
        id: 'git-bridge-app',
        scopes: ['git_bridge'],
        grants: ['password'],
      })
      const app = ctx.stores.apps.docs.find(a => a.id === 'librechat')
      await ctx.stores.tokens.create({ oauthApplication_id: app._id })
      await ctx.stores.tokens.create({ oauthApplication_id: gitBridge._id })
      expect(await ctx.Clients.syncClients([])).to.deep.equal([])
      expect(ctx.stores.apps.docs.map(a => a.id)).to.deep.equal(['git-bridge-app'])
      expect(ctx.stores.tokens.docs).to.have.length(1)
    })

    it('never takes over another application with the same id', async function (ctx) {
      await ctx.stores.apps.create({ id: 'taken', scopes: ['git_bridge'], clientSecret: 'x' })
      const ids = await ctx.Clients.syncClients([{ ...ctx.client, client_id: 'taken' }])
      expect(ids).to.deep.equal([])
      expect(ctx.stores.apps.docs.find(a => a.id === 'taken').clientSecret).to.equal('x')
    })
  })

  describe('the metadata', function () {
    it('names the authorization server for /mcp and for a project (RFC 9728)', function (ctx) {
      const res = mockRes()
      ctx.Controller.protectedResourceMetadata({ params: {} }, res)
      expect(res.body).to.include({ resource: `${SITE}/mcp` })
      expect(res.body.authorization_servers).to.deep.equal([SITE])
      expect(res.body.scopes_supported).to.deep.equal(['mcp'])
      const projectId = new ObjectId().toString()
      ctx.Controller.protectedResourceMetadata({ params: { project_id: projectId } }, res)
      expect(res.body.resource).to.equal(`${SITE}/project/${projectId}/mcp`)
    })

    it('describes the authorization server (RFC 8414)', function (ctx) {
      const res = mockRes()
      ctx.Controller.authorizationServerMetadata({}, res)
      expect(res.body).to.deep.include({
        issuer: SITE,
        authorization_endpoint: `${SITE}/oauth/authorize`,
        token_endpoint: `${SITE}/oauth/token`,
        code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
      })
    })
  })

  describe('the consent page', function () {
    it('shows the client and the user, by default', async function (ctx) {
      const res = mockRes()
      await ctx.Controller.authorizePage(
        { method: 'GET', headers: {}, query: ctx.params, body: {}, session: ctx.session },
        res,
        sinon.spy()
      )
      expect(res.view).to.match(/oauth-authorize$/)
      expect(res.locals).to.include({ error: false, clientName: 'LibreChat', email: 'ada@example.com' })
      expect(res.locals.params).to.include({ client_id: 'librechat', state: 'xyz' })
    })

    it('does not redirect to a URI the client did not register', async function (ctx) {
      const res = await ctx.authorize({ ...ctx.params, redirect_uri: 'https://evil.test/cb' })
      expect(res.redirect).not.to.have.been.called
      expect(res.statusCode).to.equal(400)
      expect(res.locals.error).to.equal(true)
    })

    it('does not know unregistered clients', async function (ctx) {
      const res = await ctx.authorize({ ...ctx.params, client_id: 'unknown' })
      expect(res.redirect).not.to.have.been.called
      expect(res.statusCode).to.equal(400)
    })

    it('requires PKCE with S256', async function (ctx) {
      const { code_challenge: _, ...withoutPkce } = ctx.params
      for (const params of [withoutPkce, { ...ctx.params, code_challenge_method: 'plain' }]) {
        const res = await ctx.authorize(params)
        const url = new URL(res.location)
        expect(url.searchParams.get('error')).to.equal('invalid_request')
        expect(url.searchParams.get('state')).to.equal('xyz')
      }
      expect(ctx.stores.codes.docs).to.have.length(0)
    })

    it('grants the scope mcp only', async function (ctx) {
      const res = await ctx.authorize({ ...ctx.params, scope: 'mcp git_bridge' })
      expect(new URL(res.location).searchParams.get('error')).to.equal('invalid_scope')
    })

    it('answers access_denied when the user cancels', async function (ctx) {
      const res = await ctx.authorize(ctx.params, 'deny')
      expect(new URL(res.location).searchParams.get('error')).to.equal('access_denied')
      expect(ctx.stores.codes.docs).to.have.length(0)
    })
  })

  describe('a client with skip_consent', function () {
    beforeEach(async function (ctx) {
      ctx.client.skip_consent = true
      ctx.authorizeGet = async (params = ctx.params) => {
        const res = mockRes()
        const next = sinon.spy()
        await ctx.Controller.authorizePage(
          { method: 'GET', headers: {}, query: params, body: {}, session: ctx.session, ip: '127.0.0.1' },
          res,
          next
        )
        expect(next).not.to.have.been.calledWith(sinon.match.instanceOf(Error))
        return res
      }
    })

    it('is off unless set, and only takes a boolean', function (ctx) {
      const parse = client => ctx.Clients.parseClients(JSON.stringify([client]))
      const { skip_consent: _, ...plain } = ctx.client
      expect(parse(plain)[0].skip_consent).to.equal(false)
      expect(parse(ctx.client)[0].skip_consent).to.equal(true)
      expect(() => parse({ ...ctx.client, skip_consent: 'yes' })).to.throw()
    })

    it('gets the code right after the login, without the consent page', async function (ctx) {
      const res = await ctx.authorizeGet()
      expect(res.render).not.to.have.been.called
      const url = new URL(res.location)
      expect(`${url.origin}${url.pathname}`).to.equal(REDIRECT_URI)
      expect(url.searchParams.get('state')).to.equal('xyz')
      expect(ctx.audit).to.have.been.calledWith(
        ctx.userId,
        'connect-mcp-client',
        ctx.userId,
        '127.0.0.1',
        { clientId: 'librechat', consent: false }
      )
      const token = await ctx.exchange(ctx.codeFrom(res))
      expect(token.statusCode).to.equal(200)
      const list = mockRes()
      await ctx.Controller.listConnections({ session: ctx.session }, list, sinon.spy())
      expect(list.body.connections.map(c => c.clientId)).to.deep.equal(['librechat'])
    })

    it('keeps the checks of the client, the redirect URI, PKCE and the scope', async function (ctx) {
      let res = await ctx.authorizeGet({ ...ctx.params, redirect_uri: 'https://evil.test/cb' })
      expect(res.redirect).not.to.have.been.called
      expect(res.statusCode).to.equal(400)
      const { code_challenge: _, ...withoutPkce } = ctx.params
      res = await ctx.authorizeGet(withoutPkce)
      expect(new URL(res.location).searchParams.get('error')).to.equal('invalid_request')
      res = await ctx.authorizeGet({ ...ctx.params, scope: 'git_bridge' })
      expect(new URL(res.location).searchParams.get('error')).to.equal('invalid_scope')
      expect(ctx.stores.codes.docs).to.have.length(0)
    })

    it('still needs the verifier and the secret for the code', async function (ctx) {
      const code = ctx.codeFrom(await ctx.authorizeGet())
      const res = await ctx.token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: crypto.randomBytes(32).toString('base64url'),
        client_id: 'librechat',
        client_secret: SECRET,
      })
      expect(res.body.error).to.equal('invalid_grant')
    })
  })

  describe('the flow', function () {
    it('gives a code for the user, stored hashed, and logs the connection', async function (ctx) {
      const res = await ctx.authorize()
      const url = new URL(res.location)
      expect(`${url.origin}${url.pathname}`).to.equal(REDIRECT_URI)
      expect(url.searchParams.get('state')).to.equal('xyz')
      const code = ctx.codeFrom(res)
      expect(code).to.be.a('string')
      expect(ctx.stores.codes.docs).to.have.length(1)
      expect(ctx.stores.codes.docs[0].authorizationCode).to.equal(sha256(code))
      expect(String(ctx.stores.codes.docs[0].user_id)).to.equal(ctx.userId)
      expect(ctx.audit).to.have.been.calledWith(
        ctx.userId,
        'connect-mcp-client',
        ctx.userId,
        '127.0.0.1',
        { clientId: 'librechat', consent: true }
      )
    })

    it('exchanges the code for a token of one hour and a refresh token, once', async function (ctx) {
      const code = ctx.codeFrom(await ctx.authorize())
      const res = await ctx.exchange(code)
      expect(res.statusCode).to.equal(200)
      expect(res.body).to.include({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' })
      expect(res.body.access_token).to.be.a('string')
      expect(res.body.refresh_token).to.be.a('string')
      const stored = ctx.stores.tokens.docs[0]
      expect(stored).to.include({ type: 'oauth_access_token', scope: 'mcp' })
      expect(stored.accessToken).to.equal(sha256(res.body.access_token))
      expect(stored.refreshTokenExpiresAt - Date.now()).to.be.closeTo(30 * 24 * 3600 * 1000, 60_000)
      const again = await ctx.exchange(code)
      expect(again.statusCode).to.equal(400)
      expect(again.body.error).to.equal('invalid_grant')
    })

    it('refuses the code without the PKCE verifier or the client secret', async function (ctx) {
      let code = ctx.codeFrom(await ctx.authorize())
      let res = await ctx.token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: crypto.randomBytes(32).toString('base64url'),
        client_id: 'librechat',
        client_secret: SECRET,
      })
      expect(res.body.error).to.equal('invalid_grant')
      code = ctx.codeFrom(await ctx.authorize())
      res = await ctx.token({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: ctx.verifier,
        client_id: 'librechat',
        client_secret: 'wrong',
      })
      expect(res.body.error).to.equal('invalid_client')
      expect(ctx.stores.tokens.docs).to.have.length(0)
    })

    it('accepts the client secret as HTTP Basic authentication', async function (ctx) {
      const code = ctx.codeFrom(await ctx.authorize())
      const res = await ctx.token(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: ctx.verifier,
        },
        { authorization: `Basic ${Buffer.from(`librechat:${SECRET}`).toString('base64')}` }
      )
      expect(res.statusCode).to.equal(200)
    })

    it('rotates the refresh token: the old one stops working', async function (ctx) {
      const first = (await ctx.exchange(ctx.codeFrom(await ctx.authorize()))).body
      const refresh = refreshToken =>
        ctx.token({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: 'librechat',
          client_secret: SECRET,
        })
      const second = await refresh(first.refresh_token)
      expect(second.statusCode).to.equal(200)
      expect(second.body.refresh_token).not.to.equal(first.refresh_token)
      expect(ctx.stores.tokens.docs).to.have.length(1)
      const reused = await refresh(first.refresh_token)
      expect(reused.body.error).to.equal('invalid_grant')
      expect((await ctx.callMcp(first.access_token)).res.statusCode).to.equal(401)
      expect((await ctx.callMcp(second.body.access_token)).next).to.have.been.calledOnce
    })

    it('refuses to refresh for a suspended user', async function (ctx) {
      const first = (await ctx.exchange(ctx.codeFrom(await ctx.authorize()))).body
      ctx.user.suspended = true
      const res = await ctx.token({
        grant_type: 'refresh_token',
        refresh_token: first.refresh_token,
        client_id: 'librechat',
        client_secret: SECRET,
      })
      expect(res.body.error).to.equal('invalid_grant')
    })
  })

  describe('the MCP endpoints', function () {
    it('take the access token, as the user', async function (ctx) {
      const { access_token: accessToken } = (
        await ctx.exchange(ctx.codeFrom(await ctx.authorize()))
      ).body
      const { req, next } = await ctx.callMcp(accessToken)
      expect(next).to.have.been.calledOnceWithExactly()
      expect(String(req.oauth_user._id)).to.equal(ctx.userId)
      expect(ctx.stores.tokens.docs[0].lastUsedAt).to.be.an.instanceOf(Date)
    })

    it('still take Git tokens', async function (ctx) {
      await ctx.stores.tokens.create({
        accessToken: sha256('olp_git'),
        type: 'personal_access_token',
        scope: 'git_bridge',
        user_id: ctx.user._id,
        accessTokenExpiresAt: new Date(Date.now() + 60_000),
      })
      expect((await ctx.callMcp('olp_git')).next).to.have.been.calledOnce
    })

    it('ask for OAuth with the resource metadata, without a token', async function (ctx) {
      const projectId = new ObjectId().toString()
      for (const [params, resource] of [
        [{}, '/mcp'],
        [{ project_id: projectId }, `/project/${projectId}/mcp`],
      ]) {
        const { res, next } = await ctx.callMcp(null, params)
        expect(next).not.to.have.been.called
        expect(res.statusCode).to.equal(401)
        expect(res.headersSent['WWW-Authenticate']).to.equal(
          `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource${resource}"`
        )
      }
    })

    it('refuse an unknown or expired token as invalid_token', async function (ctx) {
      const { res } = await ctx.callMcp('nope')
      expect(res.statusCode).to.equal(401)
      expect(res.headersSent['WWW-Authenticate']).to.include('error="invalid_token"')
    })

    it('refuse tokens of other scopes', async function (ctx) {
      await ctx.stores.tokens.create({
        accessToken: sha256('other'),
        scope: 'something_else',
        user_id: ctx.user._id,
        accessTokenExpiresAt: new Date(Date.now() + 60_000),
      })
      const { res, next } = await ctx.callMcp('other')
      expect(next).not.to.have.been.called
      expect(res.statusCode).to.equal(403)
      expect(res.headersSent['WWW-Authenticate']).to.include('insufficient_scope')
    })
  })

  describe('the account settings', function () {
    it('list the connected application and disconnect it', async function (ctx) {
      const { access_token: accessToken } = (
        await ctx.exchange(ctx.codeFrom(await ctx.authorize()))
      ).body
      let res = mockRes()
      await ctx.Controller.listConnections({ session: ctx.session }, res, sinon.spy())
      expect(res.body.enabled).to.equal(true)
      expect(res.body.connections).to.have.length(1)
      expect(res.body.connections[0]).to.include({ clientId: 'librechat', name: 'LibreChat' })

      res = mockRes()
      await ctx.Controller.revokeConnection(
        { session: ctx.session, params: { client_id: 'librechat' }, ip: '127.0.0.1' },
        res,
        sinon.spy()
      )
      expect(res.statusCode).to.equal(204)
      expect(ctx.stores.tokens.docs).to.have.length(0)
      expect(ctx.audit).to.have.been.calledWith(ctx.userId, 'disconnect-mcp-client')
      expect((await ctx.callMcp(accessToken)).res.statusCode).to.equal(401)

      res = mockRes()
      await ctx.Controller.listConnections({ session: ctx.session }, res, sinon.spy())
      expect(res.body.connections).to.deep.equal([])
    })

    it('do not list or revoke the tokens of other users', async function (ctx) {
      await ctx.exchange(ctx.codeFrom(await ctx.authorize()))
      const other = { user: { _id: new ObjectId().toString() } }
      let res = mockRes()
      await ctx.Controller.listConnections({ session: other }, res, sinon.spy())
      expect(res.body.connections).to.deep.equal([])
      res = mockRes()
      await ctx.Controller.revokeConnection(
        { session: other, params: { client_id: 'librechat' }, ip: '127.0.0.1' },
        res,
        sinon.spy()
      )
      expect(ctx.stores.tokens.docs).to.have.length(1)
    })
  })
})
