import Settings from '@overleaf/settings'
import { expressify } from '@overleaf/promise-utils'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import HttpErrorHandler from '../../../../app/src/Features/Errors/HttpErrorHandler.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs' 

// Site admins and the templates user (OVERLEAF_TEMPLATES_USER_ID) manage templates, nobody else
async function canUserManageTemplates(userId) {
  return (
    (await AuthorizationManager.promises.isUserSiteAdmin(userId)) ||
    Settings.templates?.user_id === userId
  )
}

// Middleware to ensure the user can manage templates
async function ensureUserCanManageTemplates(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (await canUserManageTemplates(userId)) {
    return next()
  }

  HttpErrorHandler.forbidden(req, res)
}

// The same for the user of a token (publish API), after requireOauth: the public API router answers in JSON
async function ensureTokenUserCanManageTemplates(req, res, next) {
  const userId = req.oauth_user?._id?.toString()
  if (userId && (await canUserManageTemplates(userId))) {
    return next()
  }
  res.status(403).json({ message: 'Only site admins and the templates user can publish templates.' })
}

export default {
  canUserManageTemplates,
  ensureUserCanManageTemplates: expressify(ensureUserCanManageTemplates),
  ensureTokenUserCanManageTemplates: expressify(ensureTokenUserCanManageTemplates),
}