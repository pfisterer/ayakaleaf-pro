import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

// The first OIDC login asks the access hook (checkNewUserAccess) before it creates the account
const web = path.join(import.meta.dirname, '../../../../..')
const managerPath = path.join(
  web,
  'modules/authentication/oidc/app/src/OIDCAuthenticationManager.mjs'
)

describe('OIDC login of a new person', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    vi.doMock('@overleaf/settings', () => ({
      default: {
        oidc: { attUserId: 'id', providerId: 'oidc', allowedOIDCEmailDomains: null },
      },
    }))
    ctx.fire = vi.fn(async () => [])
    vi.doMock(path.join(web, 'app/src/infrastructure/Modules.mjs'), () => ({
      default: { promises: { hooks: { fire: ctx.fire } } },
    }))
    ctx.created = { _id: 'u1', email: 'new@example.org', loginEpoch: 0 }
    ctx.createNewUser = vi.fn(async () => ctx.created)
    vi.doMock(path.join(web, 'app/src/Features/User/UserCreator.mjs'), () => ({
      default: { promises: { createNewUser: ctx.createNewUser } },
    }))
    vi.doMock(path.join(web, 'app/src/Features/User/UserGetter.mjs'), () => ({
      default: { promises: { ensureUniqueEmailAddress: vi.fn(async () => {}) } },
    }))
    vi.doMock(path.join(web, 'app/src/Features/User/ThirdPartyIdentityManager.mjs'), () => ({
      default: {
        promises: {
          login: vi.fn(async () => {
            throw new Error('not linked')
          }),
          link: vi.fn(async () => {}),
        },
      },
    }))
    vi.doMock(path.join(web, 'app/src/Features/Authentication/AuthenticationErrors.mjs'), () => ({
      ParallelLoginError: class extends Error {},
    }))
    const exec = value => ({ exec: async () => value })
    vi.doMock(path.join(web, 'app/src/models/User.mjs'), () => ({
      User: {
        findOne: vi.fn(() => exec(null)),
        updateOne: vi.fn(() => exec({ modifiedCount: 1 })),
      },
    }))
    vi.doMock(path.join(web, 'modules/authentication/auditLog.mjs'), () => ({
      accountBeforeLogin: () => ({}),
      logLoginChanges: async () => {},
      logLoginEntry: async () => {},
    }))
    ctx.load = () => import(managerPath)
    ctx.profile = {
      id: 'sub-new',
      emails: [{ value: 'New@example.org' }],
      name: { givenName: 'N', familyName: 'P' },
    }
  })

  it('asks with email, sub and admin claim, and creates the account on allow', async function (ctx) {
    ctx.fire.mockResolvedValue([{ action: 'allow' }])
    const { default: manager } = await ctx.load()
    const user = await manager.promises.findOrCreateUser(ctx.profile, {})
    expect(ctx.fire).toHaveBeenCalledWith('checkNewUserAccess', {
      email: 'new@example.org',
      sub: 'sub-new',
      admin: false,
    })
    expect(ctx.createNewUser).toHaveBeenCalled()
    expect(user).to.equal(ctx.created)
  })

  it('hands the ID token of the login to the hook', async function (ctx) {
    ctx.fire.mockResolvedValue([{ action: 'allow' }])
    const { default: manager } = await ctx.load()
    await manager.promises.findOrCreateUser(ctx.profile, {}, { idToken: 'id.token.sig' })
    expect(ctx.fire).toHaveBeenCalledWith('checkNewUserAccess', {
      email: 'new@example.org',
      sub: 'sub-new',
      admin: false,
      idToken: 'id.token.sig',
    })
  })

  it('creates the account when no module answers (hook off)', async function (ctx) {
    ctx.fire.mockResolvedValue([undefined])
    const { default: manager } = await ctx.load()
    await manager.promises.findOrCreateUser(ctx.profile, {})
    expect(ctx.createNewUser).toHaveBeenCalled()
  })

  it('creates no account on deny and hands the decision on', async function (ctx) {
    const deny = { action: 'deny', message: { en: 'No access' } }
    ctx.fire.mockResolvedValue([undefined, deny])
    const { default: manager, AccessRefusedError } = await ctx.load()
    const err = await manager.promises
      .findOrCreateUser(ctx.profile, {})
      .catch(e => e)
    expect(err).to.be.instanceOf(AccessRefusedError)
    expect(err.decision).to.equal(deny)
    expect(ctx.createNewUser).not.toHaveBeenCalled()
  })
})
