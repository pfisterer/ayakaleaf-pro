import Settings from '@overleaf/settings'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { HttpsProxyAgent } from 'https-proxy-agent'
import nodeFetch from 'node-fetch'
import { Readable } from 'node:stream'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'

/**
 * Configures the AI SDK provider, optional HTTP proxy, and model selection
 * for the workbench gateway.
 */

let _provider = null
let _proxyFetch = null

// With AI_USER_KEY_URL: each user's key, by user id ({ key, reason, expires }
// or { pending } while it is fetched), and a provider per key
const KEY_TTL_MS = 15 * 60 * 1000
const NO_KEY_TTL_MS = 2 * 60 * 1000
const MAX_CACHED = 1000
const _userKeys = new Map()
const _userProviders = new Map()

/**
 * Whether each user's key comes from AI_USER_KEY_URL (with AI_USER_KEY_TOKEN)
 * instead of the one AI_API_KEY.
 */
export function usesUserKeys() {
  return Boolean(
    Settings.workbenchAi?.userKeyUrl && Settings.workbenchAi?.userKeyToken
  )
}

/**
 * Whether AI is enabled and its gateway, key (the one AI_API_KEY, or a key per
 * user from AI_USER_KEY_URL), and text model are configured. Per user, a key
 * may still be missing: see getUserKey.
 */
export function isConfigured() {
  return Boolean(
    Settings.workbenchAi?.enabled &&
      Settings.workbenchAi?.baseURL &&
      (Settings.workbenchAi?.apiKey || usesUserKeys()) &&
      Settings.workbenchAi?.model
  )
}

/**
 * When AI_PROXY_URL is set, route the gateway calls through an HTTP proxy.
 * Node's global fetch (undici) ignores http.Agent proxies, so we fetch through
 * node-fetch (which honours the proxy agent) and re-wrap its Node stream body
 * as a WHATWG Response, keeping the AI SDK's streaming (getReader/pipeThrough)
 * working. No proxy configured -> undefined -> the SDK uses global fetch.
 */
function _getProxyFetch() {
  const proxyUrl = Settings.workbenchAi?.proxyUrl
  if (!proxyUrl) {
    return undefined
  }
  if (!_proxyFetch) {
    const agent = new HttpsProxyAgent(proxyUrl)
    _proxyFetch = async (url, init = {}) => {
      const res = await nodeFetch(url, { ...init, agent })
      const body = res.body ? Readable.toWeb(res.body) : null
      return new Response(body, {
        status: res.status,
        statusText: res.statusText,
        headers: [...res.headers],
      })
    }
  }
  return _proxyFetch
}

/** The provider for the gateway's API with this key and fetch. */
function _buildProvider(apiKey, fetch) {
  const config = { baseURL: Settings.workbenchAi.baseURL, apiKey }
  if (fetch) {
    config.fetch = fetch
  }
  // Responses keep OpenAI's default store: true, so the later steps of a
  // tool call refer to the stored reasoning and call items (item_reference).
  // With store: false, @ai-sdk/openai sends the reasoning back encrypted only
  // for the models it knows (o-series, gpt-5), and the tool calls of newer
  // reasoning models such as gpt-6.x would lose their reasoning items
  return Settings.workbenchAi.apiMode === 'responses'
    ? createOpenAI(config).responses
    : createOpenAICompatible({
        ...config,
        name: 'workbench',
        includeUsage: true,
      })
}

/**
 * Lazily build (and cache) the provider for the gateway's API with the one
 * AI_API_KEY: Chat Completions, or the OpenAI Responses API with
 * AI_API_MODE=responses.
 */
export function getProvider() {
  if (!_provider) {
    _provider = _buildProvider(Settings.workbenchAi.apiKey, _getProxyFetch())
  }
  return _provider
}

/** Drops the oldest entries of a cache that grew too large. */
function _trim(cache) {
  for (const id of cache.keys()) {
    if (cache.size <= MAX_CACHED) break
    cache.delete(id)
  }
}

/**
 * Asks AI_USER_KEY_URL for the user's key: their email and, when they log in
 * with OIDC, their id there (the Keycloak sub). An answer without a key is
 * definite ({ key: null, reason }); anything else throws.
 */
async function _fetchUserKey(userId) {
  const user = await UserGetter.promises.getUser(userId, {
    email: 1,
    thirdPartyIdentifiers: 1,
  })
  if (!user?.email) {
    return { key: null, reason: 'unknown user' }
  }
  const providerId = Settings.oidc?.providerId
  const subject = providerId
    ? user.thirdPartyIdentifiers?.find(i => i.providerId === providerId)
        ?.externalUserId
    : undefined
  const res = await (_getProxyFetch() ?? fetch)(
    Settings.workbenchAi.userKeyUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${Settings.workbenchAi.userKeyToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ user: user.email, subject }),
      signal: AbortSignal.timeout(10_000),
    }
  )
  if (!res.ok) {
    throw new Error(`AI user key: HTTP ${res.status}`)
  }
  const body = await res.json()
  return body?.key
    ? { key: body.key, reason: null }
    : { key: null, reason: body?.reason || 'no key' }
}

/**
 * The user's key for the gateway: { key } or { key: null, reason } when they
 * have none (e.g. no LLM quota). With AI_USER_KEY_URL it is fetched per user
 * and kept 15 minutes (2 minutes when there is none); a failed fetch throws
 * and is not kept. Without, it is AI_API_KEY for everyone.
 */
export async function getUserKey(userId) {
  if (!usesUserKeys()) {
    return { key: Settings.workbenchAi?.apiKey || null, reason: null }
  }
  const id = userId?.toString()
  if (!id) {
    return { key: null, reason: 'no user' }
  }
  const cached = _userKeys.get(id)
  if (cached?.pending) {
    return cached.pending
  }
  if (cached && cached.expires > Date.now()) {
    return { key: cached.key, reason: cached.reason }
  }
  const pending = _fetchUserKey(id).then(
    result => {
      if (_userKeys.get(id)?.pending === pending) {
        const ttl = result.key ? KEY_TTL_MS : NO_KEY_TTL_MS
        _userKeys.set(id, { ...result, expires: Date.now() + ttl })
      }
      return result
    },
    err => {
      if (_userKeys.get(id)?.pending === pending) _userKeys.delete(id)
      throw err
    }
  )
  _userKeys.delete(id)
  _userKeys.set(id, { pending })
  _trim(_userKeys)
  return pending
}

/** Forgets the user's key, so the next request fetches it again. */
export function dropUserKey(userId) {
  _userKeys.delete(userId?.toString())
}

function _bearer(headers) {
  const value =
    headers instanceof Headers
      ? headers.get('authorization')
      : Object.entries(headers ?? {}).find(
          ([name]) => name.toLowerCase() === 'authorization'
        )?.[1]
  return value?.replace(/^Bearer /, '')
}

function _withBearer(headers, key) {
  const next = new Headers(headers)
  next.set('Authorization', `Bearer ${key}`)
  return next
}

/**
 * The fetch of a user's provider: a 401 or 403 from the gateway (the key was
 * deleted or replaced) drops the user's cached key and fetches it again, and
 * the request is sent once more when that gives another key.
 */
function _userFetch(userId) {
  const send = (url, init) => (_getProxyFetch() ?? fetch)(url, init)
  return async (url, init = {}) => {
    const res = await send(url, init)
    if (res.status !== 401 && res.status !== 403) {
      return res
    }
    const used = _bearer(init.headers)
    const cached = _userKeys.get(userId)
    if (cached && !cached.pending && cached.key === used) {
      dropUserKey(userId)
    }
    let fresh
    try {
      fresh = await getUserKey(userId)
    } catch {
      return res
    }
    if (!fresh.key || fresh.key === used) {
      return res
    }
    return send(url, { ...init, headers: _withBearer(init.headers, fresh.key) })
  }
}

/**
 * The provider for the user's requests: { provider } or, when the user has no
 * key, { provider: null, reason }. Throws when the key could not be fetched.
 * Without AI_USER_KEY_URL, the one provider of AI_API_KEY.
 */
export async function getProviderFor(userId) {
  if (!usesUserKeys()) {
    return { provider: getProvider(), reason: null }
  }
  const { key, reason } = await getUserKey(userId)
  if (!key) {
    return { provider: null, reason }
  }
  let provider = _userProviders.get(key)
  if (!provider) {
    provider = _buildProvider(key, _userFetch(userId.toString()))
    _userProviders.set(key, provider)
    _trim(_userProviders)
  }
  return { provider, reason: null }
}

/**
 * The providerOptions of a request for the user, as the session has them
 * ({ _id, email }): with AI_SEND_USER, the user id or email in the OpenAI
 * "user" field, for gateways that count usage per person. The Chat
 * Completions provider reads it under its name, the Responses one under
 * openai; both send it as user in the request body.
 */
export function userProviderOptions(user) {
  const sendUser = Settings.workbenchAi?.sendUser
  const id = sendUser === 'email' ? user?.email : user?._id?.toString()
  if (!sendUser || !id) return undefined
  const name = Settings.workbenchAi.apiMode === 'responses' ? 'openai' : 'workbench'
  return { [name]: { user: id } }
}

/** Whether a user attached a PDF anywhere in the conversation. */
export function hasPdf(messages = []) {
  return messages.some(message =>
    message.parts?.some(
      part => part.type === 'file' && part.mediaType === 'application/pdf'
    )
  )
}

/**
 * Selects the instance's configured text, image or PDF model for a request.
 */
export function resolveModel(messages = []) {
  // Follow-up requests retain earlier attachments, so route the entire conversation.
  // A PDF goes to the PDF model, or to the chat model without one, even with
  // images: the image model may not read PDF files
  if (hasPdf(messages)) {
    return Settings.workbenchAi?.pdfModel || Settings.workbenchAi?.model
  }
  if (
    Settings.workbenchAi?.imageModel &&
    messages.some(message =>
      message.parts?.some(
        part =>
          (part.type === 'file' && part.mediaType?.startsWith('image/')) ||
          (part.type === 'tool-render_pdf_page' && part.state === 'output-available')
      )
    )
  ) {
    return Settings.workbenchAi.imageModel
  }
  return Settings.workbenchAi?.model
}

/** Maximum tool calls per user message, including automatic continuations. */
export function getMaxSteps() {
  const limit = Settings.workbenchAi?.maxSteps
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 20
}

/**
 * The agent's instructions: look at the project through the tools, keep
 * edits small, answer in the user's language.
 */
export const SYSTEM_PROMPT = `You work inside a collaborative LaTeX editor as the writing and TeX assistant for the project the user has open. Help them write, fix, explain and restructure their document.

Ground every answer in the project, not in guesses:
- Look before you answer: get_file, get_lines and find_in_file show the source of a document by its path; list_project_files shows what exists; new_file adds a document.
- For build problems, call get_problems, or run_compile to get a fresh log; render_pdf_page and get_pdf_outline show the output; choose_compiler switches the engine.
- To change text, call propose_edit. Nothing changes until the user applies it, so pass the current text of the lines as oldText exactly as it is, touch only what the request needs, and say why in a short reason.
- Results of tools from earlier turns may be shortened or dropped; call the tool again when you need them in full or up to date.

The user's message can end with an <editor-context> block naming the open file and what is selected in it; it comes again when the user opens another file. Use it, but do not quote it back.

Answer in the language of the user's latest message, whatever language the document is in. Keep answers short and practical, in Markdown: LaTeX source in fenced code blocks, inline math in $...$ and displayed math in $$...$$, and a dollar sign that is not math as \\$. When a request is unclear, ask one short question first.`

export default {
  isConfigured,
  usesUserKeys,
  getUserKey,
  dropUserKey,
  getProvider,
  getProviderFor,
  userProviderOptions,
  resolveModel,
  getMaxSteps,
  SYSTEM_PROMPT,
}
