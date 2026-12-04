import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import AccessHookFeatures, { sanitizeFeatures } from './AccessHookFeatures.mjs'
import AccessHookAiKey, { sanitizeAi } from './AccessHookAiKey.mjs'

/**
 * Asks ACCESS_HOOK_URL whether a person may use this instance, and keeps the
 * answer per user in Redis, so that the web, Git and MCP paths of all web
 * processes agree: an allow for ACCESS_HOOK_RECHECK_SECONDS, a deny for
 * ACCESS_HOOK_DENY_SECONDS. The entry also remembers the last answer for
 * RECORD_TTL_SECONDS: when the webhook fails, a person keeps it.
 */

const RECORD_TTL_SECONDS = 90 * 24 * 60 * 60
// After a failed call, the next one waits this long (the last answer holds)
const RETRY_SECONDS = 60
// An allow before the account exists (first OIDC login) also holds for the
// login that follows it
const NEW_USER_ALLOW_MS = 60 * 1000
const MAX_CACHED = 1000

const USER_FIELDS = {
  email: 1,
  isAdmin: 1,
  thirdPartyIdentifiers: 1,
  loginCount: 1,
}

export const ALLOW = Object.freeze({ action: 'allow' })

// What a new person sees when the webhook cannot be asked
export const UNAVAILABLE = Object.freeze({
  action: 'deny',
  reason: 'unavailable',
  message: {
    de: 'Die Zugangsprüfung ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.',
    en: 'Access cannot be checked right now. Please try again in a few minutes.',
  },
})

let _rclient = null
const _pending = new Map()
const _newUserAllows = new Map()

function _redis() {
  if (!_rclient) {
    _rclient = RedisWrapper.client('accessHook')
  }
  return _rclient
}

export function recordKey(userId) {
  return `AccessHook:{${userId}}`
}

/** Whether the webhook is configured; without it nothing is checked. */
export function isEnabled() {
  return Boolean(Settings.accessHook?.url && Settings.accessHook?.token)
}

/** How long an allow holds, in milliseconds. */
export function recheckMs() {
  return Settings.accessHook.recheckSeconds * 1000
}

/** The OIDC id of the user (the Keycloak sub), when the account is linked. */
export function subjectOf(user) {
  const providerId = Settings.oidc?.providerId
  if (!providerId) return undefined
  return user?.thirdPartyIdentifiers?.find(i => i.providerId === providerId)
    ?.externalUserId
}

function _text(value) {
  if (typeof value === 'string' && value) return { en: value }
  if (!value || typeof value !== 'object') return undefined
  const out = {}
  for (const [lang, text] of Object.entries(value)) {
    if (typeof text === 'string' && text) out[lang] = text
  }
  return Object.keys(out).length ? out : undefined
}

function _httpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : undefined
  } catch {
    return undefined
  }
}

/**
 * The webhook's answer as a decision; anything it does not understand throws,
 * and counts as a failed call.
 */
export function normalize(body) {
  switch (body?.action) {
    case 'allow': {
      // per-person settings, only the keys of the allowlist (AccessHookFeatures)
      const features = sanitizeFeatures(body.features)
      const decision = features ? { action: 'allow', features } : { action: 'allow' }
      // the person's AI key (AccessHookAiKey): taken only from the answer to a login, kept in Redis apart from the decision, never in Mongo
      const ai = sanitizeAi(body.ai)
      if (ai) decision.ai = ai
      return decision
    }
    case 'deny': {
      const decision = { action: 'deny' }
      const message = _text(body.message)
      if (message) decision.message = message
      const url = _httpUrl(body.link?.url)
      if (url) decision.link = { url, label: _text(body.link.label) }
      return decision
    }
    case 'redirect': {
      const url = _httpUrl(body.url)
      if (!url) throw new Error('access hook: redirect without a valid url')
      return { action: 'redirect', url }
    }
    default:
      throw new Error(`access hook: unknown action ${body?.action}`)
  }
}

/** Picks the text of a {de, en} message in the language lng. */
export function localize(text, lng) {
  if (!text) return undefined
  return text[lng] || text.en || text.de || Object.values(text)[0]
}

/** POSTs the person to ACCESS_HOOK_URL and returns the decision. */
export async function callHook(payload) {
  const res = await fetch(Settings.accessHook.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Settings.accessHook.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Settings.accessHook.timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`access hook: HTTP ${res.status}`)
  }
  return normalize(await res.json())
}

// id_token: the person's OIDC ID token of this login, only at a login; the webhook hands it on to get the person's AI key. Never logged.
function _payload(user, event, idToken) {
  const payload = {
    email: user.email,
    sub: subjectOf(user) ?? user.sub ?? null,
    user_id: user._id ? user._id.toString() : null,
    new_user: !user._id || !user.loginCount,
    admin: Boolean(user.isAdmin),
    event,
  }
  if (event === 'login' && idToken) payload.id_token = idToken
  return payload
}

// The answer without its AI key, which is kept apart (AccessHookAiKey) and only from a login
function _split(answer) {
  const { ai, ...decision } = answer
  return { decision, ai }
}

async function _readRecord(userId) {
  try {
    const raw = await _redis().get(recordKey(userId))
    return raw ? JSON.parse(raw) : null
  } catch (err) {
    logger.warn({ err, userId }, 'access hook: cannot read the last decision')
    return null
  }
}

async function _writeRecord(userId, record) {
  try {
    await _redis().set(
      recordKey(userId),
      JSON.stringify(record),
      'EX',
      RECORD_TTL_SECONDS
    )
  } catch (err) {
    logger.warn({ err, userId }, 'access hook: cannot keep the decision')
  }
}

/** Forgets the decision of the user, so that the next request asks again. */
export async function forget(userId) {
  try {
    await _redis().del(recordKey(userId))
  } catch (err) {
    logger.warn({ err, userId }, 'access hook: cannot forget the decision')
  }
}

function _decisionOf(record) {
  const { at, retryAt, ...decision } = record
  return decision
}

/** Whether the record still holds without asking the webhook again. */
export function isFresh(record, now = Date.now()) {
  if (!record) return false
  if (record.retryAt && now < record.retryAt) return true
  const seconds =
    record.action === 'allow'
      ? Settings.accessHook.recheckSeconds
      : Settings.accessHook.denySeconds
  return now - (record.at || 0) < seconds * 1000
}

/**
 * Asks the webhook about an account and keeps the answer. When it fails, the
 * last answer holds (another try after RETRY_SECONDS); without one, an account
 * that has logged in before is let in and a new one is refused.
 * Returns { decision, fresh } — fresh is true when the webhook answered now.
 */
async function _ask(user, event, previous, idToken) {
  const userId = user._id.toString()
  const now = Date.now()
  try {
    const { decision, ai } = _split(
      await callHook(_payload(user, event, idToken))
    )
    await _writeRecord(userId, { ...decision, at: now })
    if (decision.action === 'allow') {
      if (decision.features) {
        await AccessHookFeatures.applyFeatures(userId, decision.features)
      }
      // a recheck carries no key; an allow without one keeps the stored key
      if (event === 'login' && ai) await AccessHookAiKey.storeAi(userId, ai)
    } else {
      await AccessHookAiKey.forgetAi(userId)
    }
    return { decision, fresh: true, previous }
  } catch (err) {
    let decision
    if (previous) {
      decision = _decisionOf(previous)
    } else if (user.loginCount > 0) {
      decision = ALLOW
    } else {
      decision = UNAVAILABLE
    }
    logger.warn(
      { error: err.message, userId, event, kept: decision.action },
      'access hook failed, the last decision holds'
    )
    if (decision !== UNAVAILABLE) {
      await _writeRecord(userId, {
        ...decision,
        at: previous?.at || 0,
        retryAt: now + RETRY_SECONDS * 1000,
      })
    }
    return { decision, fresh: false, previous }
  }
}

function _trim(cache) {
  for (const key of cache.keys()) {
    if (cache.size <= MAX_CACHED) break
    cache.delete(key)
  }
}

/**
 * Before an account is created (first OIDC login): asks with user_id null and
 * new_user true, and the ID token of the login for the AI key, which the login
 * that follows keeps. An admin (by the IdP's claim) is not asked here; checkLogin
 * asks for their key.
 */
export async function checkNewUser({ email, sub, admin, idToken }) {
  if (!isEnabled() || admin) return ALLOW
  let decision, ai
  try {
    const payload = {
      email,
      sub: sub ?? null,
      user_id: null,
      new_user: true,
      admin: false,
      event: 'login',
    }
    if (idToken) payload.id_token = idToken
    ;({ decision, ai } = _split(await callHook(payload)))
  } catch (err) {
    logger.warn(
      { error: err.message },
      'access hook failed for a new account, refused for now'
    )
    return UNAVAILABLE
  }
  if (decision.action === 'allow' && email) {
    _newUserAllows.set(email.toLowerCase(), {
      until: Date.now() + NEW_USER_ALLOW_MS,
      decision,
      ai,
    })
    _trim(_newUserAllows)
  }
  return decision
}

/**
 * An admin is asked only at login and only for their AI key (with the ID
 * token of the login): whatever the webhook answers or when it fails, the admin
 * is let in, no decision is kept and no features are written.
 */
async function _adminKey(user, idToken) {
  if (!idToken) return
  try {
    const { ai } = _split(await callHook(_payload(user, 'login', idToken)))
    if (ai) await AccessHookAiKey.storeAi(user._id.toString(), ai)
  } catch (err) {
    logger.warn(
      { error: err.message, userId: user._id.toString() },
      'access hook: no AI key for the admin'
    )
  }
}

/**
 * At login, with the account as OIDC or the password login found it: always
 * asks the webhook, and for an account created by this same login takes the
 * allow that came from checkNewUser. idToken, the OIDC ID token of this login,
 * goes with the request (id_token) for the person's AI key. An admin is asked
 * only for the key and never refused.
 */
export async function checkLogin(user, { idToken } = {}) {
  if (!isEnabled()) return ALLOW
  if (user.isAdmin) {
    await _adminKey(user, idToken)
    return ALLOW
  }
  const userId = user._id.toString()
  const email = user.email?.toLowerCase()
  const allowed = email && _newUserAllows.get(email)
  if (allowed) {
    _newUserAllows.delete(email)
    if (allowed.until > Date.now()) {
      await _writeRecord(userId, { ...allowed.decision, at: Date.now() })
      if (allowed.decision.features) {
        await AccessHookFeatures.applyFeatures(userId, allowed.decision.features)
      }
      if (allowed.ai) await AccessHookAiKey.storeAi(userId, allowed.ai)
      return allowed.decision
    }
  }
  const previous = await _readRecord(userId)
  const { decision } = await _ask(user, 'login', previous, idToken)
  return decision
}

/**
 * While the person is active: the kept answer while it holds, else the
 * webhook's. Takes the account (only its _id is read) or its id. Concurrent requests of a person
 * share one call. Returns { decision, fresh, previous }: fresh is true when the
 * webhook answered just now.
 */
export async function recheck(userOrId) {
  if (!isEnabled()) return { decision: ALLOW, fresh: false }
  const userId = (userOrId?._id ?? userOrId)?.toString()
  if (!userId) return { decision: ALLOW, fresh: false }
  const pending = _pending.get(userId)
  if (pending) return pending
  const promise = _recheck(userId).finally(() => {
    _pending.delete(userId)
  })
  _pending.set(userId, promise)
  return promise
}

async function _recheck(userId) {
  const previous = await _readRecord(userId)
  if (isFresh(previous)) {
    return { decision: _decisionOf(previous), fresh: false, previous }
  }
  // the session and the tokens carry only part of the account
  const user = await UserGetter.promises.getUser(userId, USER_FIELDS)
  if (!user || user.isAdmin) {
    // a deleted account has no session left to keep; an admin is never asked
    return { decision: ALLOW, fresh: false, previous }
  }
  return await _ask(user, 'recheck', previous)
}

export default {
  isEnabled,
  recheckMs,
  checkNewUser,
  checkLogin,
  recheck,
  forget,
  localize,
  normalize,
  isFresh,
  subjectOf,
  recordKey,
  callHook,
}
