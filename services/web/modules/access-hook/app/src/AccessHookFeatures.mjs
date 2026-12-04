import logger from '@overleaf/logger'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'

/**
 * Per-person settings an allow of the access webhook may carry, as {"action": "allow", "features": {...}}. Only the keys of this allowlist are applied, each to one field of the user document; anything else in the answer is ignored, and a value of the wrong type or out of range drops that key.
 *
 * - compileTimeout: integer >= 1, seconds of one compile -> features.compileTimeout (Overleaf takes the time limit of a compile from the project owner's features)
 * - aiEnabled: boolean -> aiFeatures.enabled (the AI assistant; Overleaf treats a missing value as on)
 * - storageQuotaMB: integer >= 0, MB the projects a person owns may hold -> features.storageQuotaMB (module storage-quota; 0 or missing means no limit)
 *
 * To let the webhook set another per-person setting, add it here: the key in the answer, the field it is written to, and its check.
 */
export const FEATURES = Object.freeze({
  compileTimeout: {
    field: 'features.compileTimeout',
    valid: v => Number.isInteger(v) && v >= 1,
  },
  aiEnabled: {
    field: 'aiFeatures.enabled',
    valid: v => typeof v === 'boolean',
  },
  storageQuotaMB: {
    field: 'features.storageQuotaMB',
    valid: v => Number.isInteger(v) && v >= 0,
  },
})

/** The known, valid keys of the answer's features; undefined when none. */
export function sanitizeFeatures(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    const spec = Object.hasOwn(FEATURES, key) ? FEATURES[key] : undefined
    if (spec && spec.valid(value)) out[key] = value
  }
  return Object.keys(out).length ? out : undefined
}

function _get(doc, field) {
  return field.split('.').reduce((v, part) => v?.[part], doc)
}

/** The fields of the user document that differ from features, as a $set. */
export function changesFor(user, features) {
  const set = {}
  for (const [key, value] of Object.entries(features || {})) {
    const spec = FEATURES[key]
    if (spec && _get(user, spec.field) !== value) set[spec.field] = value
  }
  return set
}

/** Writes features to the user document, only the fields that differ. Never throws: a failure is logged, the last values stay until the next answer. Returns the fields written. */
export async function applyFeatures(userId, features) {
  if (!features || !userId) return {}
  try {
    const _id = new ObjectId(userId.toString())
    const projection = {}
    for (const key of Object.keys(features)) {
      projection[FEATURES[key].field] = 1
    }
    const user = await db.users.findOne({ _id }, { projection })
    if (!user) return {}
    const set = changesFor(user, features)
    if (Object.keys(set).length) {
      await db.users.updateOne({ _id }, { $set: set })
      logger.debug(
        { userId: userId.toString(), fields: Object.keys(set) },
        'access hook: features updated'
      )
    }
    return set
  } catch (err) {
    logger.warn(
      { err, userId: userId.toString() },
      'access hook: features not written'
    )
    return {}
  }
}

export default { FEATURES, sanitizeFeatures, changesFor, applyFeatures }
