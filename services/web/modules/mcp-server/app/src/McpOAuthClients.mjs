import fs from 'node:fs'
import logger from '@overleaf/logger'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { OauthApplication } from '../../../../app/src/models/OauthApplication.mjs'
import { OauthAccessToken } from '../../../../app/src/models/OauthAccessToken.mjs'
import { OauthAuthorizationCode } from '../../../../app/src/models/OauthAuthorizationCode.mjs'
import SecretsHelper from '../../../oauth2-server/app/src/SecretsHelper.mjs'

// The OAuth clients of the MCP server, e.g. LibreChat: registered by the
// operator in OVERLEAF_MCP_OAUTH_CLIENTS, a JSON array of
//   { "client_id": "librechat", "name": "LibreChat",
//     "redirect_uris": ["https://chat.example.com/api/mcp/overleaf/oauth/callback"],
//     "client_secret_sha256": "<sha256 hex of the secret>" }
// or "client_secret_file": "/run/secrets/librechat" in place of the hash, and
// optionally "skip_consent": true to issue codes without the consent page.
// They are written to the oauthApplications collection on start, and the
// MCP clients no longer listed are removed with their tokens

export const MCP_SCOPE = 'mcp'
export const MCP_GRANTS = ['authorization_code', 'refresh_token']

const clientSchema = z
  .object({
    client_id: z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/),
    name: z.string().min(1).max(100),
    redirect_uris: z
      .array(z.url({ protocol: /^https?$/ }))
      .min(1),
    client_secret_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    client_secret_file: z.string().min(1).optional(),
    // a client the operator trusts, e.g. the chat of the same institution:
    // no consent page, the code is issued right after the login
    skip_consent: z.boolean().optional().default(false),
  })
  .refine(
    client =>
      Boolean(client.client_secret_sha256) !==
      Boolean(client.client_secret_file),
    { message: 'set one of client_secret_sha256 and client_secret_file' }
  )

const clientsSchema = z.array(clientSchema).refine(
  clients =>
    new Set(clients.map(client => client.client_id)).size === clients.length,
  { message: 'client_id must be unique' }
)

export function parseClients(json) {
  if (!json?.trim()) return []
  return clientsSchema.parse(JSON.parse(json))
}

// The hash of the secret, as SecretsHelper.verifySecret checks it
export function clientSecretHash(client, readFile = fs.readFileSync) {
  if (client.client_secret_sha256) return client.client_secret_sha256
  const secret = readFile(client.client_secret_file, 'utf8').trim()
  return SecretsHelper.hashSecret(secret)
}

// Idempotent: run on every start
export async function syncClients(clients, readFile = fs.readFileSync) {
  const ids = []
  for (const client of clients) {
    const existing = await OauthApplication.findOne({ id: client.client_id })
      .lean()
      .exec()
    // never take over another application, e.g. the one of git-bridge
    if (existing && !existing.scopes?.includes(MCP_SCOPE)) {
      logger.error(
        { clientId: client.client_id },
        'MCP OAuth client_id belongs to another OAuth application, skipped'
      )
      continue
    }
    await OauthApplication.updateOne(
      { id: client.client_id },
      {
        $set: {
          id: client.client_id,
          name: client.name,
          clientSecret: clientSecretHash(client, readFile),
          redirectUris: client.redirect_uris,
          grants: MCP_GRANTS,
          scopes: [MCP_SCOPE],
          pkceEnabled: true,
        },
      },
      { upsert: true }
    ).exec()
    ids.push(client.client_id)
  }

  const removed = await OauthApplication.find(
    { scopes: MCP_SCOPE, id: { $nin: ids } },
    { _id: 1, id: 1 }
  )
    .lean()
    .exec()
  if (removed.length > 0) {
    const appIds = removed.map(app => app._id)
    await OauthAccessToken.deleteMany({
      oauthApplication_id: { $in: appIds },
    }).exec()
    await OauthAuthorizationCode.deleteMany({
      oauthApplication_id: { $in: appIds },
    }).exec()
    await OauthApplication.deleteMany({ _id: { $in: appIds } }).exec()
    logger.info(
      { clientIds: removed.map(app => app.id) },
      'Removed MCP OAuth clients no longer configured, with their tokens'
    )
  }
  return ids
}
