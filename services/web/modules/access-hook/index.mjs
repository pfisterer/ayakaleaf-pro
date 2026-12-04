import Settings from '@overleaf/settings'
import AccessHookRouter from './app/src/AccessHookRouter.mjs'
import AccessHookController from './app/src/AccessHookController.mjs'
import { readSettings } from './app/src/AccessHookSettings.mjs'

// An access webhook that decides who may use this instance, asked at login and
// again while a person is active (web sessions, Git tokens, MCP/OAuth tokens):
//   ACCESS_HOOK_URL   — the webhook; unset (or without a token), there is no
//                       check and nothing changes. Overleaf posts
//                       {"email", "sub" (the OIDC id, when linked), "user_id"
//                       (null before the account exists), "new_user", "admin",
//                       "event": "login" | "recheck", "id_token" (the OIDC
//                       ID token of the login, only at an OIDC login)} and expects
//                       {"action": "allow"},
//                       {"action": "deny", "message": {"de", "en"},
//                        "link": {"url", "label": {"de", "en"}}} or
//                       {"action": "redirect", "url"}
//   ACCESS_HOOK_TOKEN — sent as Bearer
//   ACCESS_HOOK_RECHECK_SECONDS — how long an allow holds before the next
//                       request of the person asks again (default 3600, one hour)
//   ACCESS_HOOK_DENY_SECONDS — how long a deny holds (default 60), so that a
//                       person who just got access can come back soon
//   ACCESS_HOOK_TIMEOUT_MS — the time limit of one call (default 3000)
// Admins (isAdmin) are asked only at login and only for their AI key: a deny or a failure never refuses them, and nothing else of the answer is used. A deny at login creates no session (and, at
// the first OIDC login, no account) and shows /access-denied; a deny later ends
// all sessions of the person and closes their open editors. When the webhook
// fails, a person keeps the last decision, an account that has logged in before
// without one is let in, and a new person is refused for now. Overleaf's own
// suspension (suspended) is checked first and still wins.
// An allow at login may carry the person's key for the AI gateway, {"action": "allow", "ai": {"apiKey": "..."}} (or {"ai": {"noQuota": true, "reason": "..."}} for a person without LLM quota): kept in Redis per user for a session's lifetime (app/src/AccessHookAiKey.mjs), never in Mongo, never logged, and used by the workbench (chat, error assistant) when AI_API_KEY is not set. A recheck carries no key and the stored one stays; a key the gateway refuses is dropped, and the AI panel asks the person to log in again.
// An allow may carry per-person settings, {"action": "allow", "features": {"compileTimeout", "aiEnabled", "storageQuotaMB"}}: written to the account at login and at every recheck that asks the webhook, only the fields that differ, only the keys of the allowlist in app/src/AccessHookFeatures.mjs.
Settings.accessHook = readSettings(process.env)

export default {
  router: AccessHookRouter,
  hooks: {
    promises: {
      preFinishLogin: AccessHookController.preFinishLogin,
      checkNewUserAccess: AccessHookController.checkNewUserAccess,
    },
  },
}
