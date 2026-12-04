import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'

/**
 * The person's key for the AI gateway, handed over by the access webhook with the allow of a login: {"action": "allow", "ai": {"apiKey": "..."}}, or {"ai": {"noQuota": true, "reason": "..."}} when the webhook knows the person has none (no LLM quota). The webhook gets it only at a login, against the person's fresh OIDC ID token, so a recheck carries none and the stored one stays.
 *
 * Kept in Redis per user for the lifetime of a session (Settings.cookieSessionLength, renewed when used), never in Mongo and never logged. The workbench (chat and error assistant) reads it from here; a key the gateway refuses (401/403) is dropped, and without a key the AI panel asks the person to log in again.
 */

let _rclient = null

function _redis() {
  if (!_rclient) {
    _rclient = RedisWrapper.client('accessHook')
  }
  return _rclient
}

export function aiKeyRedisKey(userId) {
  return `AccessHookAi:{${userId}}`
}

/** Whether the keys come from the access webhook: the webhook is configured. */
export function isEnabled() {
  return Boolean(Settings.accessHook?.url && Settings.accessHook?.token)
}

function _ttlSeconds() {
  const ms = Settings.cookieSessionLength || 5 * 24 * 60 * 60 * 1000
  return Math.max(60, Math.ceil(ms / 1000))
}

const MAX_KEY_LENGTH = 1024
const MAX_REASON_LENGTH = 500

/** The ai part of an allow: { apiKey } or { noQuota: true, reason }; undefined when it holds neither. */
export function sanitizeAi(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  if (
    typeof raw.apiKey === 'string' &&
    raw.apiKey.trim() &&
    raw.apiKey.length <= MAX_KEY_LENGTH &&
    !/\s/.test(raw.apiKey.trim())
  ) {
    return { apiKey: raw.apiKey.trim() }
  }
  if (raw.noQuota === true) {
    const reason =
      typeof raw.reason === 'string' && raw.reason
        ? raw.reason.slice(0, MAX_REASON_LENGTH)
        : null
    return { noQuota: true, reason }
  }
  return undefined
}

/** Keeps the ai part of a login's allow for the user. Never throws: a failure is logged (without the key), and the AI then asks the person to log in again. */
export async function storeAi(userId, ai) {
  const value = sanitizeAi(ai)
  if (!value || !userId) return
  try {
    await _redis().set(
      aiKeyRedisKey(userId.toString()),
      JSON.stringify(value),
      'EX',
      _ttlSeconds()
    )
  } catch (err) {
    logger.warn(
      { error: err.message, userId: userId.toString() },
      'access hook: AI key not kept'
    )
  }
}

/**
 * The user's key: { key } when there is one, { key: null, reason } when the webhook said the person has no LLM quota, { key: null, relogin: true } when there is none (never handed over, expired, or refused by the gateway): a new login fetches it. Throws when Redis cannot be read.
 */
export async function getAi(userId) {
  if (!userId) return { key: null, reason: null, relogin: true }
  const id = userId.toString()
  const raw = await _redis().get(aiKeyRedisKey(id))
  const value = raw ? sanitizeAi(JSON.parse(raw)) : undefined
  if (value?.apiKey) {
    // like a rolling session: kept while the person uses it
    _redis()
      .expire(aiKeyRedisKey(id), _ttlSeconds())
      .catch(() => {})
    return { key: value.apiKey, reason: null, relogin: false }
  }
  if (value?.noQuota) {
    return { key: null, reason: value.reason || 'no LLM quota', relogin: false }
  }
  return { key: null, reason: null, relogin: true }
}

/** Drops the user's key when it is still the one the gateway refused (another login may have stored a new one meanwhile). Never throws. */
export async function dropKey(userId, refusedKey) {
  if (!userId || !refusedKey) return
  const id = userId.toString()
  try {
    const raw = await _redis().get(aiKeyRedisKey(id))
    const value = raw ? sanitizeAi(JSON.parse(raw)) : undefined
    if (value?.apiKey === refusedKey) {
      await _redis().del(aiKeyRedisKey(id))
      logger.info({ userId: id }, 'access hook: AI key refused by the gateway, dropped')
    }
  } catch (err) {
    logger.warn({ error: err.message, userId: id }, 'access hook: AI key not dropped')
  }
}

/** Forgets the user's key, e.g. after a deny. Never throws. */
export async function forgetAi(userId) {
  if (!userId) return
  try {
    await _redis().del(aiKeyRedisKey(userId.toString()))
  } catch (err) {
    logger.warn(
      { error: err.message, userId: userId.toString() },
      'access hook: AI key not forgotten'
    )
  }
}

export default {
  isEnabled,
  sanitizeAi,
  storeAi,
  getAi,
  dropKey,
  forgetAi,
  aiKeyRedisKey,
}
