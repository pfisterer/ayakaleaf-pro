import minimist from 'minimist'
import { fileURLToPath } from 'node:url'
import UserGetter from '../../../app/src/Features/User/UserGetter.mjs'
import OAuthPersonalAccessTokenManager, { TEMPLATES_SCOPE } from '../../oauth2-server/app/src/OAuthPersonalAccessTokenManager.mjs'

// Creates a personal access token of scope templates for the publish API of the template gallery (POST /api/templates/:name/versions), e.g. for the CI of a template repository. The user must be a site admin or the templates user (OVERLEAF_TEMPLATES_USER_ID). Prints the token as the last line of its output (it is shown nowhere else); it is valid for a year and listed (and deletable) with the user's Git authentication tokens.
//
//   cd /overleaf/services/web && node modules/template-gallery/scripts/create-template-token.mjs --email=templates@example.com

const filename = fileURLToPath(import.meta.url)

export default async function main(argv = process.argv.slice(2)) {
  const { email } = minimist(argv, { string: ['email'] })
  if (!email) {
    throw new Error(`Usage: node ${filename} --email=templates@example.com`)
  }
  const user = await UserGetter.promises.getUserByAnyEmail(email, { _id: 1, isAdmin: 1 })
  if (!user) {
    throw new Error(`No user with the email ${email}`)
  }
  const templatesUserId = process.env.OVERLEAF_TEMPLATES_USER_ID
  if (!user.isAdmin && String(user._id) !== templatesUserId) {
    throw new Error(`${email} is neither a site admin nor the templates user (OVERLEAF_TEMPLATES_USER_ID)`)
  }
  const token = await OAuthPersonalAccessTokenManager.createToken(user._id, TEMPLATES_SCOPE)
  if (!token) {
    throw new Error('Could not create the token: the Git Bridge OAuth application is missing')
  }
  return token
}

if (filename === process.argv[1]) {
  main()
    .then(token => {
      console.log(token)
      process.exit(0)
    })
    .catch(error => {
      console.error(error.message)
      process.exit(1)
    })
}
