import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AccessHookController, { DENIED_PATH } from './AccessHookController.mjs'

export default {
  apply(webRouter) {
    logger.debug({}, 'Init access hook router')
    // Where a refused person lands, without a session
    webRouter.get(DENIED_PATH, AccessHookController.accessDeniedPage)
    AuthenticationController.addEndpointToLoginWhitelist(DENIED_PATH)
  },

  // Before the routes of the web router, after the session and passport: every
  // request of a logged-in person passes the recheck
  applyNonCsrfRouter(webRouter) {
    webRouter.use(AccessHookController.requireSessionAccess)
  },
}
