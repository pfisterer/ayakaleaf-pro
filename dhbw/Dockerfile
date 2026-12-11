# syntax=docker/dockerfile:1
# Ayakaleaf Pro 6.3.4 with the DHBW changes of this branch, as an overlay over the official image.
# The official image ghcr.io/ayaka-notes/overleaf-pro:6.3.4 is built from release-v6.3.4 (71ca3ee885), the base of this branch. The changes here are server-side modules (new ones such as access-hook and storage-quota included), a few core files, translations, one config file and some frontend components, so the overlay copies those files and rebuilds only the frontend bundle; TeX Live, the services and the dependencies stay those of the official image.
# Build from the repository root: docker buildx build --platform linux/amd64 -f dhbw/Dockerfile -t ghcr.io/pfisterer/ayakaleaf-pro:6.3.4-dhbw.N .

ARG BASE_IMAGE=ghcr.io/ayaka-notes/overleaf-pro:6.3.4@sha256:83eb25c091b9ddd8f7a8bd8d60ee96163e294d9467626d1097ff7913637ea2a8

# The frontend bundle is the same on every platform: build it natively
FROM --platform=$BUILDPLATFORM node:24.18.1 AS frontend
WORKDIR /overleaf
COPY . .
ENV CYPRESS_INSTALL_BINARY=0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Plug'n'Play reads the packages from .yarn/cache at run time: keep it in the layer
RUN corepack enable && yarn workspaces focus @overleaf/web
# the locale patches, as .github/workflows/build_release_image.yml applies them
RUN node dhbw/merge-locales.mjs
RUN --mount=type=cache,target=/overleaf/services/web/.cache,id=dhbw-webpack-cache \
    cd services/web && yarn run extract-translations && yarn run webpack:production

FROM ${BASE_IMAGE}
# webpack writes hashed files and a new manifest; files of the official build stay, unused
COPY --from=frontend /overleaf/services/web/public/ /overleaf/services/web/public/
COPY --from=frontend /overleaf/services/web/locales/ /overleaf/services/web/locales/
COPY services/web/config/settings.defaults.js /overleaf/services/web/config/settings.defaults.js
COPY services/web/modules/mcp-server/ /overleaf/services/web/modules/mcp-server/
COPY services/web/modules/oauth2-server/ /overleaf/services/web/modules/oauth2-server/
COPY services/web/modules/workbench/ /overleaf/services/web/modules/workbench/
COPY services/web/modules/error-assistant/ /overleaf/services/web/modules/error-assistant/
COPY services/web/modules/access-hook/ /overleaf/services/web/modules/access-hook/
COPY services/web/modules/authentication/ /overleaf/services/web/modules/authentication/
COPY services/web/modules/git-bridge/ /overleaf/services/web/modules/git-bridge/
COPY services/web/modules/storage-quota/ /overleaf/services/web/modules/storage-quota/
COPY services/web/modules/cleanup-api/ /overleaf/services/web/modules/cleanup-api/
COPY services/web/modules/template-gallery/ /overleaf/services/web/modules/template-gallery/
# core files changed for the storage quota (errors and the controllers that report them)
COPY services/web/app/src/Features/Errors/Errors.js /overleaf/services/web/app/src/Features/Errors/Errors.js
COPY services/web/app/src/Features/Errors/ErrorController.mjs /overleaf/services/web/app/src/Features/Errors/ErrorController.mjs
COPY services/web/app/src/Features/Uploads/ProjectUploadController.mjs /overleaf/services/web/app/src/Features/Uploads/ProjectUploadController.mjs
COPY services/web/app/src/Features/LinkedFiles/LinkedFilesController.mjs /overleaf/services/web/app/src/Features/LinkedFiles/LinkedFilesController.mjs
# branding settings (OVERLEAF_EDITOR_LOGO_URL, OVERLEAF_FAVICON_URL, OVERLEAF_FAVICON_PNG_URL, OVERLEAF_APPLE_TOUCH_ICON_URL, OVERLEAF_CUSTOM_CSS_URL): the server-ce settings, the views that use them and the settings exposed to the frontend
COPY server-ce/config/settings.js /etc/overleaf/settings.js
COPY services/web/app/views/ /overleaf/services/web/app/views/
COPY services/web/modules/launchpad/app/views/ /overleaf/services/web/modules/launchpad/app/views/
COPY services/web/app/src/infrastructure/ExpressLocals.mjs /overleaf/services/web/app/src/infrastructure/ExpressLocals.mjs
ARG VERSION=6.3.4-dhbw
LABEL org.opencontainers.image.source="https://github.com/pfisterer/ayakaleaf-pro" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.base.name="ghcr.io/ayaka-notes/overleaf-pro:6.3.4"
