import Path from 'node:path'
import { promisify } from 'node:util'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import AsyncFormHelper from '../../../../app/src/Features/Helpers/AsyncFormHelper.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserSessionsManager from '../../../../app/src/Features/User/UserSessionsManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import { acceptsJson } from '../../../../app/src/infrastructure/RequestContentTypeDetection.mjs'
import AccessHookClient, { localize } from './AccessHookClient.mjs'

const __dirname = Path.dirname(new URL(import.meta.url).pathname)
const VIEW = Path.resolve(__dirname, '../views/access-denied')

export const DENIED_PATH = '/access-denied'
// Requests a session may still make after a deny: the page and the logout
const SKIP_PATHS = new Set([DENIED_PATH, '/logout'])

/**
 * Ends every web session of the user and disconnects their open editors, as
 * the admin panel does when it disables an account.
 */
export async function kick(userId) {
  const id = userId.toString()
  try {
    await UserSessionsManager.promises.removeSessionsFromRedis({ _id: id })
  } catch (err) {
    logger.warn({ err, userId: id }, 'access hook: sessions not removed')
  }
  try {
    const projects = await ProjectGetter.promises.findAllUsersProjects(
      id,
      '_id'
    )
    for (const project of Object.values(projects).flat()) {
      EditorRealTimeController.emitToRoom(
        project._id,
        'userRemovedFromProject',
        id
      )
    }
  } catch (err) {
    logger.warn({ err, userId: id }, 'access hook: editors not disconnected')
  }
}

/** What the page and a JSON answer show of a deny: no reason, no internals. */
function _shown(decision) {
  const { message, link } = decision
  return { message, link }
}

/**
 * Sends the person where a deny or redirect leads: the redirect's URL, or
 * /access-denied with the message kept in the (logged-out) session.
 */
function _leave(req, res, decision) {
  if (decision.action === 'redirect') {
    return AsyncFormHelper.redirect(req, res, decision.url)
  }
  if (req.session) {
    req.session.accessDenied = _shown(decision)
  }
  return AsyncFormHelper.redirect(req, res, DENIED_PATH)
}

/**
 * preFinishLogin: after the account was found (and suspended checked), before
 * the session is logged in. A deny or redirect finishes the login here.
 */
async function preFinishLogin(req, res, user) {
  if (!AccessHookClient.isEnabled()) return
  // the OIDC login's ID token (OIDCAuthenticationController), for the person's AI key
  const decision = await AccessHookClient.checkLogin(user, {
    idToken: req.oidcIdToken,
  })
  if (decision.action === 'allow') {
    req.session.accessHookAllowedAt = Date.now()
    return
  }
  logger.info(
    { userId: user._id.toString(), action: decision.action },
    'access hook: login refused'
  )
  _leave(req, res, decision)
  return { doNotFinish: true }
}

/**
 * checkNewUserAccess: the first OIDC login asks before it creates the account,
 * with the IdP's email, sub and admin claim, and the ID token of the login.
 */
async function checkNewUserAccess(profile) {
  if (!AccessHookClient.isEnabled()) return
  return await AccessHookClient.checkNewUser(profile)
}

/** The page after a deny, in the language of the interface. */
async function accessDeniedPage(req, res) {
  if (SessionManager.isUserLoggedIn(req.session)) {
    return res.redirect('/project')
  }
  const shown = req.session?.accessDenied || {}
  const lng = res.locals.currentLngCode || 'en'
  res.status(403).render(VIEW, {
    title: lng === 'de' ? 'Kein Zugang' : 'No access',
    heading: lng === 'de' ? 'Kein Zugang' : 'No access',
    accessMessage:
      localize(shown.message, lng) ||
      (lng === 'de'
        ? 'Du hast keinen Zugang zu diesem Dienst.'
        : 'You have no access to this service.'),
    accessLink: shown.link?.url
      ? {
          url: shown.link.url,
          label: localize(shown.link.label, lng) || shown.link.url,
        }
      : null,
    loginLabel: lng === 'de' ? 'Erneut anmelden' : 'Log in again',
  })
}

// Logs this request's session out; passport hands it a new, empty session
async function _endSession(req) {
  if (typeof req.logout === 'function') {
    await promisify(req.logout.bind(req))()
  }
  if (SessionManager.isUserLoggedIn(req.session)) {
    await promisify(req.session.regenerate.bind(req.session))()
  }
}

/**
 * Web sessions: asks again when the last allow of this session is older than
 * ACCESS_HOOK_RECHECK_SECONDS. A deny ends all sessions of the person (this one
 * included), closes their editors and leads to /access-denied; API calls get a
 * 401 with the message.
 */
async function requireSessionAccess(req, res, next) {
  if (!AccessHookClient.isEnabled() || SKIP_PATHS.has(req.path)) return next()
  const user = SessionManager.getSessionUser(req.session)
  if (!user || user.isAdmin) return next()
  const allowedAt = req.session.accessHookAllowedAt
  const recheckMs = AccessHookClient.recheckMs()
  if (allowedAt && Date.now() - allowedAt < recheckMs) return next()
  const { decision, fresh } = await AccessHookClient.recheck(user._id)
  if (decision.action === 'allow') {
    req.session.accessHookAllowedAt = Date.now()
    return next()
  }
  logger.info(
    { userId: user._id.toString(), action: decision.action },
    'access hook: session ended'
  )
  if (fresh) await kick(user._id)
  await _endSession(req)
  if (acceptsJson(req) || req.method !== 'GET') {
    if (req.session) req.session.accessDenied = _shown(decision)
    return res.status(401).json({
      error: 'access_denied',
      message: decision.message,
      redir: decision.action === 'redirect' ? decision.url : DENIED_PATH,
    })
  }
  return _leave(req, res, decision)
}

/**
 * Git and MCP tokens (req.oauth_user): the same kept decision as the web
 * session. A deny refuses the request with 403 and the message.
 */
async function requireTokenAccess(req, res, next) {
  const userId = req.oauth_user?._id
  if (!AccessHookClient.isEnabled() || !userId) return next()
  const { decision, fresh } = await AccessHookClient.recheck(userId)
  if (decision.action === 'allow') return next()
  logger.info(
    { userId: userId.toString(), action: decision.action },
    'access hook: token request refused'
  )
  if (fresh) await kick(userId)
  return res.status(403).json({
    error: 'access_denied',
    error_description:
      localize(decision.message, 'en') || 'No access to this service',
    message: decision.message,
    link: decision.link,
    url: decision.url,
  })
}

export default {
  preFinishLogin,
  checkNewUserAccess,
  accessDeniedPage: expressify(accessDeniedPage),
  requireSessionAccess: expressify(requireSessionAccess),
  requireTokenAccess: expressify(requireTokenAccess),
  kick,
}
