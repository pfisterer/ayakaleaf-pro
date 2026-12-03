import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import McpRouter from './app/src/McpRouter.mjs'
import { parseClients, syncClients } from './app/src/McpOAuthClients.mjs'

// The MCP server complements git-bridge: files are cloned and pushed with git,
// and the same Personal Access Tokens authenticate both
let McpServerModule = {}

if (Settings.enableGitBridge) {
  // The OAuth clients of OVERLEAF_MCP_OAUTH_CLIENTS, see McpOAuthClients
  Settings.mcpOAuth = { clients: [], clientIds: [] }
  try {
    Settings.mcpOAuth.clients = parseClients(
      process.env.OVERLEAF_MCP_OAUTH_CLIENTS
    )
  } catch (err) {
    logger.error({ err }, 'OVERLEAF_MCP_OAUTH_CLIENTS is invalid, no MCP OAuth clients')
  }
  try {
    Settings.mcpOAuth.clientIds = await syncClients(Settings.mcpOAuth.clients)
  } catch (err) {
    logger.error({ err }, 'Could not register the MCP OAuth clients')
  }
  McpServerModule = { router: McpRouter }
}

export default McpServerModule
