import { expressify } from '@overleaf/promise-utils'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import StorageQuotaManager from './StorageQuotaManager.mjs'

const MB = 1024 * 1024

/** GET /user/storage-quota: what the projects of the logged-in user hold and may hold, in MB (quotaMB 0 = no limit). */
async function getStatus(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  const { usedBytes, quotaBytes } = await StorageQuotaManager.statusOf(userId)
  res.json({
    usedMB: Math.round((usedBytes / MB) * 10) / 10,
    quotaMB: Math.round(quotaBytes / MB),
  })
}

export default { getStatus: expressify(getStatus) }
