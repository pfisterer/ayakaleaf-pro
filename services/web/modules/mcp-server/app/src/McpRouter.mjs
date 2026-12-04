import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { requireAccess, requireGitBridge, requireProjectAccess } from '../../../git-bridge/app/src/GitBridgeRouter.mjs'
import McpController from './McpController.mjs'
import McpOAuthController from './McpOAuthController.mjs'
import { rateLimiters } from './McpUtils.mjs'
import { requireUserFeature } from '../../../instance-features/app/src/UserFeatures.mjs'

export default {
  apply(webRouter, privateApiRouter, publicApiRouter) {
    logger.debug({}, 'Init MCP server router')

    // One MCP server per project, for the users who can read it, as with
    // git clone. MCP clients send a Bearer token: on the public API router,
    // outside the CSRF protection of the web router
    publicApiRouter.post(
      '/project/:project_id/mcp',
      McpOAuthController.requireMcpToken,
      requireGitBridge,
      requireAccess,
      requireProjectAccess(AuthorizationManager.promises.canUserReadProject),
      McpController.handleRequest
    )
    // Stateless server: no stream to open and no session to delete
    publicApiRouter.get('/project/:project_id/mcp', McpController.methodNotAllowed)
    publicApiRouter.delete('/project/:project_id/mcp', McpController.methodNotAllowed)

    // One MCP server per user, for all the projects the user can read: the
    // tools take a project_id and check it as the route above does
    publicApiRouter.post(
      '/mcp',
      McpOAuthController.requireMcpToken,
      requireGitBridge,
      requireAccess,
      McpController.handleUserRequest
    )
    publicApiRouter.get('/mcp', McpController.methodNotAllowed)
    publicApiRouter.delete('/mcp', McpController.methodNotAllowed)

    // OAuth for MCP clients that connect a user themselves (e.g. LibreChat):
    // Git tokens keep working, see McpOAuthController
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource/project/:project_id/mcp',
    ]) {
      publicApiRouter.get(path, McpOAuthController.protectedResourceMetadata)
    }
    publicApiRouter.get(
      '/.well-known/oauth-authorization-server',
      McpOAuthController.authorizationServerMetadata
    )
    publicApiRouter.post(
      '/oauth/token',
      RateLimiterMiddleware.rateLimit(rateLimiters.oauthToken, {
        ipOnly: true,
      }),
      McpOAuthController.token
    )
    // The consent page: the normal login first, SSO included
    webRouter.get(
      '/oauth/authorize',
      AuthenticationController.requireLogin(),
      requireUserFeature('gitBridge'),
      McpOAuthController.authorizePage
    )
    webRouter.post(
      '/oauth/authorize',
      AuthenticationController.requireLogin(),
      requireUserFeature('gitBridge'),
      McpOAuthController.authorizeDecision
    )
    // The connected applications, in the account settings
    webRouter.get(
      '/oauth/mcp/connections',
      AuthenticationController.requireLogin(),
      McpOAuthController.listConnections
    )
    webRouter.delete(
      '/oauth/mcp/connections/:client_id',
      AuthenticationController.requireLogin(),
      McpOAuthController.revokeConnection
    )

    // Links handed out by get_output_file_link, the token authorizes them
    publicApiRouter.get(
      '/project/:project_id/mcp/download/:token',
      RateLimiterMiddleware.rateLimit(rateLimiters.miscOutputDownload, {
        params: ['project_id'],
      }),
      McpController.downloadOutputFile
    )
  },
}
