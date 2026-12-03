import { z, zz } from '../../../../app/src/infrastructure/Validation.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectHelper from '../../../../app/src/Features/Project/ProjectHelper.mjs'
import { checkAccess, rateLimit, rateLimiters, text } from './McpUtils.mjs'
import { buildTools, rateLimitKey } from './McpTools.mjs'

// The server of a user, at /mcp: list_projects, and the tools of the project
// server with a project_id, so that one MCP client entry reaches every
// project of the user

// The access levels of the project list, as its "access" column shows them,
// most first: findAllUsersProjects keeps a project in the first one it is in
const ACCESS_LEVELS = {
  owned: 'owner',
  readAndWrite: 'readAndWrite',
  review: 'review',
  readOnly: 'readOnly',
  tokenReadAndWrite: 'readAndWrite',
  tokenReadOnly: 'readOnly',
}

const MAX_PROJECTS = 200

export const projectIdArg = zz
  .objectId()
  .describe('The id of the project, from list_projects.')

export function buildUserTools({ userId, ip }) {
  const tools = {
    list_projects: {
      rateLimiter: rateLimiters.listProjects,
      description:
        'List the Overleaf projects the user can open, most recently ' +
        'updated first, with their id, name, access level and last update. ' +
        'Every other tool takes the id of one of them as project_id.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Only the projects whose name contains this text.'),
        includeArchived: z
          .boolean()
          .optional()
          .describe(
            'Also list the projects the user archived or moved to the trash.'
          ),
      },
      handler: async ({ query, includeArchived }) => {
        const projects = await listProjects(userId, { query, includeArchived })
        return text({
          projects: projects.slice(0, MAX_PROJECTS),
          truncated: projects.length > MAX_PROJECTS,
        })
      },
    },
  }

  // The tool configs do not depend on the project: build them once for
  // their names, descriptions and schemas
  for (const [name, config] of Object.entries(
    buildTools({ userId, projectId: null, ip })
  )) {
    tools[name] = withProjectId(name, config, { userId, ip })
  }
  return tools
}

export async function listProjects(userId, { query, includeArchived } = {}) {
  const all = await ProjectGetter.promises.findAllUsersProjects(
    userId,
    'name lastUpdated archived trashed'
  )
  const needle = query?.toLowerCase()
  const projects = []
  for (const [group, accessLevel] of Object.entries(ACCESS_LEVELS)) {
    for (const project of all[group] || []) {
      const archived = ProjectHelper.isArchived(project, userId)
      const trashed = ProjectHelper.isTrashed(project, userId) && !archived
      if (!includeArchived && (archived || trashed)) continue
      if (needle && !project.name?.toLowerCase().includes(needle)) continue
      projects.push({
        id: project._id.toString(),
        name: project.name,
        accessLevel,
        lastUpdated: project.lastUpdated,
        ...(includeArchived ? { archived, trashed } : {}),
      })
    }
  }
  return projects.sort(
    (a, b) => new Date(b.lastUpdated ?? 0) - new Date(a.lastUpdated ?? 0)
  )
}

// A tool of the project server for the user server: project_id first, the
// check of the project route (POST /project/:project_id/mcp), then the tool
// as the project server runs it, with its rate limit
function withProjectId(name, { rateLimiter, inputSchema, ...config }, { userId, ip }) {
  return {
    ...config,
    // rate limited per project below, as on the project server
    rateLimiter: null,
    inputSchema: { project_id: projectIdArg, ...inputSchema },
    handler: async ({ project_id: projectId, ...args }, extra) => {
      await checkAccess(
        AuthorizationManager.promises.canUserReadProject,
        userId,
        projectId,
        'You cannot open this project, or it does not exist'
      )
      const tool = buildTools({ userId, projectId, ip })[name]
      const handler = rateLimit(
        tool.rateLimiter,
        rateLimitKey(userId, projectId),
        tool.handler
      )
      // the MCP SDK passes the arguments only to tools with an input schema
      return inputSchema ? await handler(args, extra) : await handler(extra)
    },
  }
}
