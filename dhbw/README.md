# DHBW build of Ayakaleaf Pro

This branch (`build/dhbw-6.3.4`) is `release-v6.3.4` of [ayaka-notes/ayakaleaf-pro](https://github.com/ayaka-notes/ayakaleaf-pro) plus changes that are proposed upstream, for the Overleaf pilot of DHBW Cloud. The source of the image is this public fork (AGPL-3.0).

| Tag | Changes |
| --- | --- |
| `6.3.4-dhbw.1` | MCP server per user at `/mcp` (`feature/mcp-user-endpoint`); `AI_SEND_USER` (`feature/ai-send-user`). Built with an earlier version of the overlay, without the frontend stage: these changes have no frontend code. |
| `6.3.4-dhbw.2` | dhbw.1 plus: `/oauth/token/info` accepts Git tokens only (`fix/oauth-token-type`); OAuth for MCP clients (`feature/mcp-oauth`). |
| `6.3.4-dhbw.3` | dhbw.2 plus `skip_consent` for trusted OAuth clients. Built by the workflow `Build DHBW Image`. |
| `6.3.4-dhbw.4` | dhbw.3 plus a key per user for the AI (`AI_USER_KEY_URL`, `AI_USER_KEY_TOKEN`, `AI_USER_KEY_HELP_URL`). Built locally and pushed, as the workflow cannot push to ghcr yet. |
| `6.3.4-dhbw.5` | dhbw.4 plus an access webhook (`ACCESS_HOOK_URL`, new module `access-hook`), asked at login and while a person is active. Built by the workflow `Build DHBW Image`. |

## How it is built

`dhbw/Dockerfile` overlays the official image `ghcr.io/ayaka-notes/overleaf-pro:6.3.4` (pinned by digest), which is built from the same commit as the base of this branch. It copies the changed modules, translations and `settings.defaults.js`, and rebuilds the frontend bundle in a native stage, because the bundle does not depend on the platform. Everything else (TeX Live, the services, the dependencies) is the official image.

```
docker buildx build --platform linux/amd64 -f dhbw/Dockerfile --build-arg VERSION=6.3.4-dhbw.2 -t ghcr.io/pfisterer/ayakaleaf-pro:6.3.4-dhbw.2 --load .
docker push ghcr.io/pfisterer/ayakaleaf-pro:6.3.4-dhbw.2
```

The workflow `.github/workflows/build_dhbw_image.yml` (`Build DHBW Image`, started by pushing a tag such as `6.3.4-dhbw.3` on this branch) does the same on GitHub and pushes to `ghcr.io/<owner>/ayakaleaf-pro`. When the overlay copies more modules, add them to the `COPY` lines of the Dockerfile.

## Configuration of the changes

- `AI_SEND_USER`: `true` (or `id`) sends the Overleaf user id, `email` the email, as the OpenAI `user` field to the AI gateway.
- `AI_USER_KEY_URL`, `AI_USER_KEY_TOKEN`: instead of the one `AI_API_KEY`, each user's own key for the AI gateway. Overleaf posts `{"user": email, "subject": OIDC id}` to the URL with the token as Bearer and gets `{"key"}`, or an empty key and a `reason` for a user without one, e.g. without LLM quota (for DHBW Cloud: `POST /v1/apps/overleaf/user-key` of llm-management-api). Such a user sees a notice in the AI panel instead of the chat, linking to `AI_USER_KEY_HELP_URL` when set, and no error assistant. Keys are kept in memory 15 minutes per user, "no key" 2 minutes; a 401 or 403 from the gateway fetches the key again and repeats the request once. `AI_SEND_USER` works as before.
- `OVERLEAF_MCP_OAUTH_CLIENTS`: the OAuth clients of the MCP server, a JSON array of `{"client_id", "name", "redirect_uris": [...], "client_secret_sha256" | "client_secret_file", "skip_consent": false}`. With `"skip_consent": true` a logged-in user gets the code right away, without the consent page; the audit log marks such connections with `consent: false`. Scope `mcp`, access tokens for 1 hour, refresh tokens for 30 days, rotated on every use. Users see and revoke the connections in their account settings.
- `ACCESS_HOOK_URL`, `ACCESS_HOOK_TOKEN` (module `access-hook`): a webhook that decides who may use the instance. Overleaf posts `{"email", "sub" (OIDC id), "user_id" (null before the account exists), "new_user", "admin", "event": "login" | "recheck"}` with the token as Bearer and expects `{"action": "allow"}`, `{"action": "deny", "message": {"de", "en"}, "link": {"url", "label": {"de", "en"}}}` or `{"action": "redirect", "url"}`. It is asked at every login (at the first OIDC login before the account is created: a deny creates no account and no session) and shows a deny on `/access-denied` in the language of the interface. While a person is active, their web requests, Git (git-bridge) and MCP token requests ask again once the last allow is older than `ACCESS_HOOK_RECHECK_SECONDS` (default 3600); a deny is kept `ACCESS_HOOK_DENY_SECONDS` (default 60). The decision is kept per user in Redis (`AccessHook:{<userId>}`), so all paths agree. A deny on recheck ends all web sessions of the person, disconnects their open editors (`userRemovedFromProject`, as the admin panel does when it disables an account), answers API calls with 401 and Git/MCP requests with 403 and the message. Admins (`isAdmin`) are never asked; Overleaf's own suspension still wins. When the webhook fails or does not answer within `ACCESS_HOOK_TIMEOUT_MS` (default 3000), a person keeps the last decision (another try after a minute), an account that has logged in before without a decision is let in, and a new person is refused with a "try again later" notice. Unset, nothing is checked. The editor's real-time connection itself does not ask: a person who only types sees the recheck with the next request to the web (compile, file tree, chat, …).
