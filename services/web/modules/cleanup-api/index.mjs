import Settings from '@overleaf/settings'
import CleanupApiRouter from './app/src/CleanupApiRouter.mjs'

// An internal API for an external cleanup job (overleaf-sync of DHBW Cloud) that removes long inactive projects and accounts the way Overleaf itself does, with all side effects (document updater, docstore, history, files, tags, collaborations):
//   CLEANUP_API_TOKEN — Bearer token of the job (at least 32 characters); unset, the routes do not exist.
// Routes (private API router, JSON):
//   POST /internal/cleanup/projects/:projectId/delete {"lastActivity": RFC 3339}
//        soft delete (ProjectDeleter.deleteProject, reason "inactivity"): the project moves to deletedProjects, restorable by an admin until expired. Refused with 409 {"status": "active"} when the project was updated or opened after lastActivity, so a person who just came back keeps it. 404 {"status": "not_found"} when it is gone.
//   POST /internal/cleanup/users/:userId/delete
//        UserDeleter.deleteUser without mail. Refused with 409 {"status": "admin"} for admins and {"status": "owns_projects"} while the person owns a project, a trashed one or a deleted one not yet expired.
//   POST /internal/cleanup/expire
//        what core's cron does with ENABLE_CRON_RESOURCE_DELETION: expires deleted projects older than OVERLEAF_PROJECT_HARD_DELETION_DELAY and deleted users older than OVERLEAF_USER_HARD_DELETION_DELAY.
Settings.cleanupApi = {
  token: process.env.CLEANUP_API_TOKEN || '',
}

export default {
  router: CleanupApiRouter,
}
