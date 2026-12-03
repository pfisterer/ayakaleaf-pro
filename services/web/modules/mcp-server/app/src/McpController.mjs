import Path from 'path'
import { pipeline } from 'stream/promises'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import JsonWebToken from '../../../../app/src/infrastructure/JsonWebToken.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import ClsiManager from '../../../../app/src/Features/Compile/ClsiManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import { isFeatureOn } from '../../../instance-features/app/src/UserFeatures.mjs'
import { DOWNLOAD_AUDIENCE, compileUserId } from './CompileTools.mjs'
import { buildTools, rateLimitKey } from './McpTools.mjs'
import { buildUserTools } from './UserTools.mjs'
import { rateLimit } from './McpUtils.mjs'

// How to work with a project, for the instructions of both servers
const workflow = clone =>
  'Change it the way the user asks; otherwise prefer:\n' +
  '- edit_file and write_file for text edits, e.g. paragraphs, typos ' +
  'or answers to comments, and move_file for a file or folder, above ' +
  'all while collaborators are online: the changes show live and ' +
  'merge with theirs. Then git pull the clone once the series of ' +
  'edits is done.\n' +
  '- git in the clone to compile or run scripts locally, add figures ' +
  'or other binary files, change or move many files at once: commit ' +
  'the batch and push once.\n' +
  'Push before switching from git to edit_file, and pull before ' +
  'switching back. Compile on Overleaf, then download the PDF. Keep ' +
  `the working directory organized as:\n` +
  `./${clone}/  the git clone of the project, sources only\n` +
  './output.pdf  the downloaded PDF and other output files\n' +
  'Never download output files into the clone, and never commit them.'

function registerTools(server, tools, key) {
  for (const [name, { rateLimiter, handler, ...config }] of Object.entries(tools)) {
    server.registerTool(
      name,
      config,
      rateLimiter ? rateLimit(rateLimiter, key, handler) : handler
    )
  }
}

// The router checked that the user can read the project
export function createServer(userId, projectId, ip) {
  const server = new McpServer(
    { name: 'overleaf', version: '1.0.0' },
    {
      instructions:
        'This server works on one Overleaf project. ' + workflow(projectId),
    }
  )
  registerTools(
    server,
    buildTools({ userId, projectId, ip }),
    rateLimitKey(userId, projectId)
  )
  return server
}

// The server of the user: every project the user can read, by project_id
export function createUserServer(userId, ip) {
  const server = new McpServer(
    { name: 'overleaf', version: '1.0.0' },
    {
      instructions:
        'This server works on the Overleaf projects of the user. Find the ' +
        'project with list_projects and pass its id as project_id to the ' +
        'other tools; ask the user when the project is not clear. ' +
        workflow('<project_id>'),
    }
  )
  registerTools(server, buildUserTools({ userId, ip }), userId)
  return server
}

async function handleRequest(req, res) {
  await serve(
    createServer(req.oauth_user._id.toString(), req.params.project_id, req.ip),
    req,
    res
  )
}

async function handleUserRequest(req, res) {
  await serve(createUserServer(req.oauth_user._id.toString(), req.ip), req, res)
}

async function serve(server, req, res) {
  // Stateless: a new server and transport for every request
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.on('close', () => {
    transport.close()
    server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
}

function methodNotAllowed(req, res) {
  res.set('Allow', 'POST').status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed.' },
    id: null,
  })
}

async function downloadOutputFile(req, res) {
  let link
  try {
    link = JsonWebToken.getDecoded(req.params.token)
  } catch (err) {
    return res.sendStatus(404)
  }
  const { projectId, userId, buildId, clsiServerId, file } = link
  if (link.aud !== DOWNLOAD_AUDIENCE || projectId !== req.params.project_id) {
    return res.sendStatus(404)
  }
  // the user may have lost access since the link was made
  const user = await UserGetter.promises.getUser(userId, { suspended: 1, features: 1 })
  if (!user || user.suspended || !isFeatureOn(user, 'gitBridge') || !(await AuthorizationManager.promises.canUserReadProject(userId, projectId))) {
    return res.sendStatus(404)
  }

  let stream
  try {
    stream = await ClsiManager.promises.getOutputFileStream(
      projectId,
      compileUserId(userId),
      clsiServerId,
      buildId,
      file
    )
  } catch (err) {
    if (err instanceof Errors.OutputFileFetchFailedError) {
      logger.debug({ err, projectId, buildId, file }, 'MCP output file not found')
      return res.sendStatus(404)
    }
    throw err
  }
  res.attachment(Path.basename(file))
  await pipeline(stream, res)
}

export default {
  handleRequest: expressify(handleRequest),
  handleUserRequest: expressify(handleUserRequest),
  methodNotAllowed,
  downloadOutputFile: expressify(downloadOutputFile),
}
