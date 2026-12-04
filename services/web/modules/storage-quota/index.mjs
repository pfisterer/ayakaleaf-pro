import StorageQuotaManager from './app/src/StorageQuotaManager.mjs'
import StorageQuotaRouter from './app/src/StorageQuotaRouter.mjs'

// A storage limit per person, for the projects they own: features.storageQuotaMB of the owner (MB; set e.g. by the access webhook of module access-hook), 0 or missing means no limit. Every binary file added to a project passes FileStoreHandler (uploads, zip and template imports, linked files, git-bridge pushes, GitHub/GitLab/Gitea sync, Dropbox, history restore), whose hook preUploadFile checks the owner's quota; duplicating a project copies its files without uploading them and is checked by preDuplicateProject. Editing text, compiling and deleting are never blocked. The account settings show "Storage: X of Y MB" (GET /user/storage-quota).
export default {
  router: StorageQuotaRouter,
  hooks: {
    promises: {
      preUploadFile: StorageQuotaManager.preUploadFile,
      postUploadFile: StorageQuotaManager.postUploadFile,
      preDuplicateProject: StorageQuotaManager.preDuplicateProject,
    },
  },
}
