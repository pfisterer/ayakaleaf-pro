import Settings from '@overleaf/settings'
import WorkbenchRouter from './app/src/WorkbenchRouter.mjs'
import { parseMcpServers } from './app/src/McpTools.mjs'

// Configures the shared AI gateway, token quota, and search providers
// from environment variables:
//   AI_ENABLED   — set to 'true' to enable chat and error suggestions;
//                  disabled by default
//   AI_BASE_URL  — e.g. https://api.openai.com/v1 or https://ai-api.example.com/api/v1
//   AI_API_KEY   — key for that gateway, the same for every user. Unset,
//                  with the access webhook (module access-hook) each user has
//                  their own key, which the webhook hands over with the allow
//                  of their login ({"ai": {"apiKey"}}, kept in Redis for a
//                  session's lifetime). A user the webhook said has no LLM
//                  quota ({"ai": {"noQuota": true}}) sees a notice in the AI
//                  panel instead of the chat; a user without a key (none at
//                  their login, or refused by the gateway with 401/403, which
//                  drops it) sees one asking them to log in again
//   AI_USER_KEY_HELP_URL — optional; the page the no-quota notice links to,
//                  where a user without a key can get LLM quota
//   AI_MODEL     — default model for chat and error suggestions
//   AI_IMAGE_MODEL — optional; model on the same gateway for chats with images
//   AI_PDF_MODEL — optional; model on the same gateway for chats with PDF
//                  files (and any images in them); unset, they go to AI_MODEL
//   AI_MAX_STEPS — optional; tool calls per user message, across requests (default 20)
//   AI_PROXY_URL — optional; route gateway calls through an HTTP proxy
//                  (like the GITHUB_/PAPERS_ proxy env vars)
//   AI_API_MODE  — 'chat' (default; Chat Completions, /chat/completions) or
//                  'responses' (the OpenAI Responses API, /responses), for
//                  models that take tools only there
//   AI_SEND_USER — optional; 'true' (or 'id') sends the Overleaf user id, and
//                  'email' the user's email, as the OpenAI "user" field of
//                  every request, so gateways such as LiteLLM count usage per
//                  person. Unset: no user is sent
//   AI_TOKEN_QUOTA — optional; per-user tokens per period for chat and error fixes
//                  (prompt+completion, all agent steps). Counted in Redis.
//                  Unset/0 = unlimited.
//   AI_TOKEN_QUOTA_PERIOD — 'month' (default; resets on the 1st, UTC) or
//                  'week' (resets Monday 00:00 UTC)
Settings.workbenchAi = {
  enabled: process.env.AI_ENABLED === 'true',
  baseURL: process.env.AI_BASE_URL,
  apiKey: process.env.AI_API_KEY,
  userKeyHelpUrl: process.env.AI_USER_KEY_HELP_URL,
  model: process.env.AI_MODEL,
  imageModel: process.env.AI_IMAGE_MODEL,
  pdfModel: process.env.AI_PDF_MODEL,
  maxSteps: parseInt(process.env.AI_MAX_STEPS || '', 10) || 20,
  proxyUrl: process.env.AI_PROXY_URL,
  apiMode: process.env.AI_API_MODE === 'responses' ? 'responses' : 'chat',
  sendUser:
    { true: 'id', id: 'id', email: 'email' }[process.env.AI_SEND_USER] ?? null,
  tokenQuota: parseInt(process.env.AI_TOKEN_QUOTA || '', 10) || 0,
  tokenQuotaPeriod:
    process.env.AI_TOKEN_QUOTA_PERIOD === 'week' ? 'week' : 'month',
}

// Web search backend for the chat's "Web" tool. Default provider is Tavily
// (search API built for LLMs); the endpoint is overridable so a self-hosted,
// Tavily-compatible backend (e.g. tavily-open / SearXNG gateway) can be used.
//   WEB_SEARCH_PROVIDER   — 'tavily' (default)
//   TAVILY_API_KEY        — Tavily key (or WEB_SEARCH_API_KEY)
//   WEB_SEARCH_URL        — override the search endpoint
//   WEB_SEARCH_MAX_RESULTS— results per query (default 5)
//   WEB_SEARCH_DEPTH      — 'basic' (default) | 'advanced'
Settings.workbenchWebSearch = {
  provider: process.env.WEB_SEARCH_PROVIDER || 'tavily',
  apiKey: process.env.TAVILY_API_KEY || process.env.WEB_SEARCH_API_KEY,
  url: process.env.WEB_SEARCH_URL,
  maxResults: parseInt(process.env.WEB_SEARCH_MAX_RESULTS || '', 10) || 5,
  searchDepth: process.env.WEB_SEARCH_DEPTH || 'basic',
}

// Documentation search through a GitBook MCP endpoint.
// Set DOCS_MCP_URL to an empty string to disable it.
Settings.workbenchDocsSearch = {
  mcpUrl:
    process.env.DOCS_MCP_URL ?? 'https://docs.overleaf.com/~gitbook/mcp',
}

// Remote MCP servers whose tools the chat may call (Streamable HTTP), e.g. a literature search. Unset, the chat has no such tools.
//   AI_MCP_SERVERS — JSON array of servers:
//     name           — letter first, then letters, digits and hyphens (at most 24); the tools are called <name>_<tool> (required)
//     url            — the server's MCP endpoint (required)
//     tokenEnv       — name of an environment variable holding a bearer token for the server (or token, the token itself)
//     tools          — optional allowlist of the server's tool names
//     instructions   — optional text for the system prompt; unset, the server's own instructions from initialize are used
//     timeoutMs      — per tool call (default 30000, at most 120000)
//     maxResultChars — of a tool result the model gets (default 20000)
//   e.g. [{"name":"literature","url":"https://mcp.example.org/mcp","tokenEnv":"LITERATURE_MCP_TOKEN"}]
Settings.workbenchMcp = {
  servers: parseMcpServers(process.env.AI_MCP_SERVERS),
}

export default {
  router: WorkbenchRouter,
}
