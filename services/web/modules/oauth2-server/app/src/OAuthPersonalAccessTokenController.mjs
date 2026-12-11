import OAuthPersonalAccessTokenManager, { GIT_BRIDGE_SCOPE, TEMPLATES_SCOPE } from './OAuthPersonalAccessTokenManager.mjs'
import Settings from '@overleaf/settings'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'

const MAX_PAT_COUNT = 10

// Tokens of scope templates are for the template gallery's publish API: only while the gallery is on (it sets Settings.templates), and only for the users who manage templates, site admins and the templates user
export async function canCreateTemplatesToken(userId) {
    if (!Settings.templates) return false
    return (
        Settings.templates.user_id === String(userId) ||
        (await AuthorizationManager.promises.isUserSiteAdmin(userId))
    )
}

const PersonalAccessTokenController = {
    // Retrieve user's personal access tokens
    // GET: /oauth/personal-access-tokens
    async getUserPersonalAccessTokens(req, res, next){
        const user = SessionManager.getSessionUser(req.session)
        if (!user) {
            return res.status(401).json({ message: 'Unauthorized' })
        }

        const userId = user._id
        let personalAccessTokens = await OAuthPersonalAccessTokenManager.listTokens(
            userId
        )
        return res.json(personalAccessTokens)
    },

    // Create a new personal access token
    // POST: /oauth/personal-access-tokens, optionally {"scope":"templates"}
    // {"accessToken":"olp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
    async createPersonalAccessToken(req, res, next){
        const user = SessionManager.getSessionUser(req.session)
        if (!user) {
            return res.status(401).json({ message: 'Unauthorized' })
        }

        const scope = req.body?.scope ?? GIT_BRIDGE_SCOPE
        if (scope !== GIT_BRIDGE_SCOPE && scope !== TEMPLATES_SCOPE) {
            return res.status(400).json({ message: 'Unknown token scope' })
        }
        if (scope === TEMPLATES_SCOPE && !(await canCreateTemplatesToken(user._id))) {
            return res.status(403).json({ message: 'Only site admins and the templates user can create template tokens' })
        }

        // Check if user has reached max PAT count
        const num = await OAuthPersonalAccessTokenManager.getUserTokenNums(user._id)
        if (num >= MAX_PAT_COUNT) {
            return res.status(400).json({ message: 'Personal access token count limit reached' })
        }

        const userId = user._id
        let accessToken = await OAuthPersonalAccessTokenManager.createToken(userId, scope)
        
        if (!accessToken) {
            return res.status(500).json({ message: 'Failed to create personal access token' })
        }
        
        // in the background: the secret is only ever shown in this answer
        UserAuditLogHandler.addEntryInBackground(userId, 'create-git-token', userId, req.ip, scope === GIT_BRIDGE_SCOPE ? {} : { scope })

        return res.json({
            accessToken: accessToken
        })
    },

    // deletePersonalAccessToken
    // Delete a personal access token
    // DELETE: /oauth/personal-access-tokens/{token_id}
    async deletePersonalAccessToken(req, res, next){
        const user = SessionManager.getSessionUser(req.session)
        if (!user) {
            return res.status(401).json({ message: 'Unauthorized' })
        }

        const tokenId = req.params.token_id
        if (!tokenId) {
            return res.status(400).json({ message: 'Token id is required' })
        }

        const result = await OAuthPersonalAccessTokenManager.removeToken(tokenId, user._id)
        if (!result || result.deletedCount !== 1) {
            return res.status(404).json({ message: 'Token not found' })
        }

        await UserAuditLogHandler.promises.addEntry(
            user._id,
            'delete-git-token',
            user._id,
            req.ip,
            { tokenId }
        )

        return res.json({ 
            message: 'Token deleted',
        })
    },

    // Verify a personal access token
    // Check if the token is valid
    // 
    async checkPersonalAccessToken(req, res, next) {
        // Parse bearer token from req
        let token = req.headers['authorization'];
        if (!token) {
            return res.status(401).json({
                error: 'Unauthorized',
                error_description: 'Unauthorized request: no authentication given'
            })
        }

        // Get token information
        if (token.startsWith('Bearer ')) {
            token = token.slice(7);
        } else {
            return res.status(401).json({
                error: 'Unauthorized',
                error_description: 'Unauthorized request: no legal authentication given'
            })
        }

        let tokenInstance = await OAuthPersonalAccessTokenManager.verifyToken(token)

        if (!tokenInstance) {
            logger.debug({}, 'Personal access token is invalid for NULL')
            return res.status(401).json({
                error: 'Unauthorized',
                error_description: 'Unauthorized request: invalid token'
            })
        }

        // Return token info
        logger.debug({ tokenId: tokenInstance._id }, 'Personal access token valid')

        return res.json({
            accessToken: tokenInstance.accessToken,
            accessTokenExpiresAt: tokenInstance.accessTokenExpiresAt,
            scope: tokenInstance.scope
        })
    },


}

export default {
    getUserPersonalAccessTokens: expressify(PersonalAccessTokenController.getUserPersonalAccessTokens),
    createPersonalAccessToken: expressify(PersonalAccessTokenController.createPersonalAccessToken),
    deletePersonalAccessToken: expressify(PersonalAccessTokenController.deletePersonalAccessToken),
    checkPersonalAccessToken: expressify(PersonalAccessTokenController.checkPersonalAccessToken),
}