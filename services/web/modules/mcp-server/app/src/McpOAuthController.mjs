import Path from 'node:path'
import { fileURLToPath } from 'node:url'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import {
  z,
  parseReq,
  getRawReqInput,
} from '../../../../app/src/infrastructure/Validation.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { OauthApplication } from '../../../../app/src/models/OauthApplication.mjs'
import { OauthAccessToken } from '../../../../app/src/models/OauthAccessToken.mjs'
import { OauthAuthorizationCode } from '../../../../app/src/models/OauthAuthorizationCode.mjs'
import Oauth2Server from '../../../oauth2-server/app/src/Oauth2Server.mjs'
import { OAUTH_TOKEN_TYPE } from '../../../oauth2-server/app/src/OAuth2Model.mjs'
import { MCP_GRANTS, MCP_SCOPE } from './McpOAuthClients.mjs'

// OAuth 2.1 for the MCP server, as the MCP authorization spec asks: MCP
// clients such as LibreChat connect a user with the authorization code flow
// and PKCE, instead of a Git token pasted into them. The tokens carry the
// scope mcp, act with the permissions of the user like a Git token, and are
// short-lived with rotating refresh tokens

const __dirname = Path.dirname(fileURLToPath(import.meta.url))

export const ACCESS_TOKEN_LIFETIME = 60 * 60
export const REFRESH_TOKEN_LIFETIME = 30 * 24 * 60 * 60
const AUTHORIZATION_CODE_LIFETIME = 60

// Git tokens keep working on the MCP endpoints
const ACCEPTED_SCOPES = ['git_bridge', MCP_SCOPE]

const WELL_KNOWN_RESOURCE = '/.well-known/oauth-protected-resource'

const siteUrl = () => Settings.siteUrl.replace(/\/+$/, '')

// The clients of OVERLEAF_MCP_OAUTH_CLIENTS that index.mjs registered
function configuredClient(clientId) {
  if (!Settings.mcpOAuth?.clientIds?.includes(clientId)) return null
  return Settings.mcpOAuth.clients.find(
    client => client.client_id === clientId
  )
}

// The MCP endpoint a request is for, as the resource of RFC 9728
function resourcePath(req) {
  // before validation, as the challenge of a refused request; only an
  // ObjectId is used
  const projectId = getRawReqInput(req).params?.project_id
  return projectId && /^[0-9a-f]{24}$/.test(projectId)
    ? `/project/${projectId}/mcp`
    : '/mcp'
}

export function resourceMetadataUrl(path) {
  return `${siteUrl()}${WELL_KNOWN_RESOURCE}${path}`
}

// RFC 9728: where MCP clients find the authorization server of an endpoint
function protectedResourceMetadata(req, res) {
  const path = resourcePath(req)
  res.json({
    resource: `${siteUrl()}${path}`,
    authorization_servers: [siteUrl()],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: `${Settings.appName || 'Overleaf'} MCP server`,
  })
}

// RFC 8414
function authorizationServerMetadata(req, res) {
  res.json({
    issuer: siteUrl(),
    authorization_endpoint: `${siteUrl()}/oauth/authorize`,
    token_endpoint: `${siteUrl()}/oauth/token`,
    response_types_supported: ['code'],
    grant_types_supported: MCP_GRANTS,
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [
      'client_secret_basic',
      'client_secret_post',
    ],
    scopes_supported: [MCP_SCOPE],
  })
}

// requireOauth('git_bridge') for the MCP endpoints: Git tokens or tokens with
// the scope mcp, and the WWW-Authenticate challenge MCP clients start OAuth
// from
async function requireMcpToken(req, res, next) {
  const request = new Oauth2Server.Request(req)
  const response = new Oauth2Server.Response(res)
  const metadata = resourceMetadataUrl(resourcePath(req))
  let token
  try {
    token = await Oauth2Server.server.authenticate(request, response)
  } catch (err) {
    if (!err.code || err.code >= 500) throw err
    // no token or a malformed header: a challenge without an error code
    const invalid = err.name === 'invalid_token'
    res.set(
      'WWW-Authenticate',
      `Bearer resource_metadata="${metadata}"` +
        (invalid ? ', error="invalid_token"' : '')
    )
    return res.status(401).json({
      error: err.name,
      error_description: err.message,
    })
  }
  const scopes = Array.isArray(token.scope) ? token.scope : []
  if (!scopes.some(scope => ACCEPTED_SCOPES.includes(scope))) {
    res.set(
      'WWW-Authenticate',
      `Bearer error="insufficient_scope", scope="${MCP_SCOPE}", resource_metadata="${metadata}"`
    )
    return res.status(403).json({ error: 'insufficient_scope' })
  }
  req.oauth = { access_token: token.accessToken }
  req.oauth_token = token
  req.oauth_user = token.user
  next()
}

const authorizeParams = z.object({
  response_type: z.string(),
  client_id: z.string(),
  redirect_uri: z.string(),
  state: z.string().optional(),
  scope: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  resource: z.string().optional(),
})

function redirectWithError(res, params, error, description) {
  const url = new URL(params.redirect_uri)
  url.searchParams.set('error', error)
  url.searchParams.set('error_description', description)
  if (params.state) url.searchParams.set('state', params.state)
  res.redirect(url.toString())
}

function renderError(res, status) {
  res.status(status).render(Path.resolve(__dirname, '../views/oauth-authorize'), {
    error: true,
  })
}

// The checks of an authorization request, for the consent page and its
// answer. Returns the client, or null after answering the request
function checkAuthorizeRequest(params, res) {
  const client = params && configuredClient(params.client_id)
  // never redirect to a URI that is not registered for the client
  if (!client || !client.redirect_uris.includes(params.redirect_uri)) {
    renderError(res, 400)
    return null
  }
  if (params.response_type !== 'code') {
    redirectWithError(
      res,
      params,
      'unsupported_response_type',
      'Only the authorization code flow is supported.'
    )
    return null
  }
  if (!params.code_challenge || params.code_challenge_method !== 'S256') {
    redirectWithError(
      res,
      params,
      'invalid_request',
      'PKCE with code_challenge_method S256 is required.'
    )
    return null
  }
  const scopes = (params.scope || MCP_SCOPE).split(/\s+/).filter(Boolean)
  if (scopes.some(scope => scope !== MCP_SCOPE)) {
    redirectWithError(res, params, 'invalid_scope', `Only the scope ${MCP_SCOPE} is supported.`)
    return null
  }
  // RFC 8707: an MCP endpoint of this Overleaf
  if (params.resource && !params.resource.startsWith(`${siteUrl()}/`)) {
    redirectWithError(res, params, 'invalid_target', 'The resource is not an MCP server of this Overleaf.')
    return null
  }
  return client
}

function parseAuthorizeRequest(req, where) {
  try {
    return parseReq(req, z.object({ [where]: authorizeParams }))[where]
  } catch (err) {
    return null
  }
}

// GET /oauth/authorize: the consent page, once the user is logged in, or the
// code right away for a client with skip_consent
async function authorizePage(req, res) {
  const params = parseAuthorizeRequest(req, 'query')
  const client = checkAuthorizeRequest(params, res)
  if (!client) return
  if (client.skip_consent) {
    return await issueCode(req, res, client, { consent: false })
  }
  const user = SessionManager.getSessionUser(req.session)
  res.render(Path.resolve(__dirname, '../views/oauth-authorize'), {
    error: false,
    clientName: client.name,
    email: user.email,
    params,
  })
}

// POST /oauth/authorize: the answer of the consent page, behind the CSRF
// check of the web router
async function authorizeDecision(req, res) {
  const params = parseAuthorizeRequest(req, 'body')
  const client = checkAuthorizeRequest(params, res)
  if (!client) return
  const { body } = parseReq(
    req,
    z.object({ body: z.object({ decision: z.enum(['allow', 'deny']) }) })
  )
  if (body.decision !== 'allow') {
    return redirectWithError(
      res,
      params,
      'access_denied',
      'The user denied the request.'
    )
  }

  await issueCode(req, res, client, { consent: true })
}

// The code for the logged-in user, sent to the redirect URI: after the consent
// page, or right away for a client with skip_consent. The library reads the
// parameters from the query or the body, as checkAuthorizeRequest did
async function issueCode(req, res, client, { consent }) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  const request = new Oauth2Server.Request(req)
  const response = new Oauth2Server.Response(res)
  try {
    await Oauth2Server.server.authorize(request, response, {
      authenticateHandler: { handle: () => ({ _id: userId }) },
      authorizationCodeLifetime: AUTHORIZATION_CODE_LIFETIME,
      allowEmptyState: true,
    })
  } catch (err) {
    logger.warn({ err, userId, clientId: client.client_id }, 'MCP OAuth authorization failed')
    if (response.headers.location) return res.redirect(response.headers.location)
    return renderError(res, 400)
  }
  UserAuditLogHandler.addEntryInBackground(
    userId,
    'connect-mcp-client',
    userId,
    req.ip,
    // consent: false when the client skips the consent page
    { clientId: client.client_id, consent }
  )
  res.redirect(response.headers.location)
}

// POST /oauth/token: codes and refresh tokens for access tokens, for the
// clients with their secret
async function token(req, res) {
  const request = new Oauth2Server.Request(req)
  const response = new Oauth2Server.Response(res)
  try {
    await Oauth2Server.server.token(request, response, {
      accessTokenLifetime: ACCESS_TOKEN_LIFETIME,
      refreshTokenLifetime: REFRESH_TOKEN_LIFETIME,
      // a refresh token works once: the old one is revoked
      alwaysIssueNewRefreshToken: true,
      requireClientAuthentication: {
        authorization_code: true,
        refresh_token: true,
      },
    })
  } catch (err) {
    if (!err.code || err.code >= 500) throw err
    res.set(response.headers)
    return res.status(err.code).json({
      error: err.name,
      error_description: err.message,
    })
  }
  res.set(response.headers).status(response.status).json(response.body)
}

// The applications the user connected, for the account settings
async function mcpApplications() {
  return await OauthApplication.find({ scopes: MCP_SCOPE }, { _id: 1, id: 1, name: 1 })
    .lean()
    .exec()
}

async function listConnections(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  const apps = await mcpApplications()
  const tokens = await OauthAccessToken.find(
    {
      user_id: userId,
      type: OAUTH_TOKEN_TYPE,
      oauthApplication_id: { $in: apps.map(app => app._id) },
      refreshTokenExpiresAt: { $gt: new Date() },
    },
    {
      oauthApplication_id: 1,
      createdAt: 1,
      lastUsedAt: 1,
      refreshTokenExpiresAt: 1,
    }
  )
    .lean()
    .exec()
  const connections = []
  for (const app of apps) {
    const appTokens = tokens.filter(token =>
      token.oauthApplication_id?.equals(app._id)
    )
    if (appTokens.length === 0) continue
    const latest = dates => new Date(Math.max(...dates.filter(Boolean).map(Number)))
    connections.push({
      clientId: app.id,
      name: app.name,
      lastUsedAt: latest(appTokens.flatMap(t => [t.lastUsedAt, t.createdAt])),
      expiresAt: latest(appTokens.map(t => t.refreshTokenExpiresAt)),
    })
  }
  res.json({
    enabled: (Settings.mcpOAuth?.clientIds?.length ?? 0) > 0,
    connections,
  })
}

// Disconnect an application: all its tokens and codes for the user
async function revokeConnection(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  const { params } = parseReq(
    req,
    z.object({ params: z.object({ client_id: z.string() }) })
  )
  const app = (await mcpApplications()).find(app => app.id === params.client_id)
  if (!app) return res.sendStatus(404)
  await OauthAccessToken.deleteMany({
    user_id: userId,
    type: OAUTH_TOKEN_TYPE,
    oauthApplication_id: app._id,
  }).exec()
  await OauthAuthorizationCode.deleteMany({
    user_id: userId,
    oauthApplication_id: app._id,
  }).exec()
  UserAuditLogHandler.addEntryInBackground(
    userId,
    'disconnect-mcp-client',
    userId,
    req.ip,
    { clientId: app.id }
  )
  res.sendStatus(204)
}

export default {
  protectedResourceMetadata,
  authorizationServerMetadata,
  requireMcpToken: expressify(requireMcpToken),
  authorizePage: expressify(authorizePage),
  authorizeDecision: expressify(authorizeDecision),
  token: expressify(token),
  listConnections: expressify(listConnections),
  revokeConnection: expressify(revokeConnection),
}
