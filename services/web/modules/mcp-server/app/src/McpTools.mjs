import { buildChatTools } from './ChatTools.mjs'
import { buildCommentTools } from './CommentTools.mjs'
import { buildCompileTools } from './CompileTools.mjs'
import { buildFileTools } from './FileTools.mjs'
import { buildHistoryTools } from './HistoryTools.mjs'
import { buildProjectTools } from './ProjectTools.mjs'
import { buildTrackedChangeTools } from './TrackedChangeTools.mjs'

// The tools of the server of one project, for { userId, projectId, ip }
export function buildTools(context) {
  return {
    ...buildProjectTools(context),
    ...buildCompileTools(context),
    ...buildFileTools(context),
    ...buildCommentTools(context),
    ...buildTrackedChangeTools(context),
    ...buildHistoryTools(context),
    ...buildChatTools(context),
  }
}

// One limit per tool, project and user: both servers count together
export function rateLimitKey(userId, projectId) {
  return `${projectId}:${userId}`
}
