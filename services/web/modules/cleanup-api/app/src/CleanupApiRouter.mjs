import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import CleanupApiController from './CleanupApiController.mjs'

export default {
  apply(webRouter, privateApiRouter) {
    const token = Settings.cleanupApi?.token || ''
    if (token.length < 32) {
      if (token) logger.warn({}, 'CLEANUP_API_TOKEN is shorter than 32 characters: cleanup API off')
      return
    }
    logger.debug({}, 'Init cleanup API router')
    const r = privateApiRouter || webRouter
    const auth = CleanupApiController.requireToken(token)
    r.post('/internal/cleanup/projects/:projectId/delete', auth, CleanupApiController.deleteProject)
    r.post('/internal/cleanup/users/:userId/delete', auth, CleanupApiController.deleteUser)
    r.post('/internal/cleanup/expire', auth, CleanupApiController.expire)
  },
}
