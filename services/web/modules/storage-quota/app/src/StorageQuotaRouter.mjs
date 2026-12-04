import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import StorageQuotaController from './StorageQuotaController.mjs'

export default {
  apply(webRouter) {
    logger.debug({}, 'Init storage quota router')
    webRouter.get(
      '/user/storage-quota',
      AuthenticationController.requireLogin(),
      StorageQuotaController.getStatus
    )
  },
}
