# DHBW build of Ayakaleaf Pro

This branch (`build/dhbw-6.3.4`) is `release-v6.3.4` of [ayaka-notes/ayakaleaf-pro](https://github.com/ayaka-notes/ayakaleaf-pro) plus changes that are proposed upstream, for the Overleaf pilot of DHBW Cloud. The source of the image is this public fork (AGPL-3.0).

| Tag | Changes |
| --- | --- |
| `6.3.4-dhbw.1` | MCP server per user at `/mcp` (`feature/mcp-user-endpoint`); `AI_SEND_USER` (`feature/ai-send-user`). Built with an earlier version of the overlay, without the frontend stage: these changes have no frontend code. |
| `6.3.4-dhbw.2` | dhbw.1 plus: `/oauth/token/info` accepts Git tokens only (`fix/oauth-token-type`); OAuth for MCP clients (`feature/mcp-oauth`). |
| `6.3.4-dhbw.3` | dhbw.2 plus `skip_consent` for trusted OAuth clients. Built by the workflow `Build DHBW Image`. |
| `6.3.4-dhbw.4` | dhbw.3 plus a key per user for the AI (`AI_USER_KEY_URL`, `AI_USER_KEY_TOKEN`, `AI_USER_KEY_HELP_URL`). Built locally and pushed, as the workflow cannot push to ghcr yet. |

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
