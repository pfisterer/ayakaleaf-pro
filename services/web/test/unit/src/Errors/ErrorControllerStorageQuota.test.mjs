import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const base = path.join(import.meta.dirname, '../../../../app/src')

describe('ErrorController storage quota', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    vi.doMock(path.join(base, 'Features/SamlLog/SamlLogHandler.mjs'), () => ({ default: { promises: { log: vi.fn() } } }))
    vi.doMock(path.join(base, 'Features/Authentication/SessionManager.mjs'), () => ({ default: { getSessionUser: () => null } }))
    ctx.Errors = (await import(path.join(base, 'Features/Errors/Errors.js'))).default
    ctx.ErrorController = (await import(path.join(base, 'Features/Errors/ErrorController.mjs'))).default
    ctx.error = new ctx.Errors.StorageQuotaExceededError('storage quota exceeded', { usedBytes: 1023.6 * 1024 * 1024, quotaBytes: 1024 * 1024 * 1024, addBytes: 5 })
    ctx.req = {
      i18n: { translate: vi.fn((key, vars) => `${key}:${vars.used}/${vars.quota}`) },
      logger: { addFields: vi.fn(), setLevel: vi.fn() },
      accepts: () => 'json',
    }
    ctx.res = { headersSent: false, status: vi.fn(() => ctx.res), json: vi.fn(() => ctx.res) }
  })

  it('answers with the message in the language of the user and the figures in MB', function (ctx) {
    expect(ctx.Errors.storageQuotaBody(ctx.req, ctx.error)).to.deep.equal({
      success: false,
      error: 'storage_quota_exceeded:1024/1024',
      message: { key: 'storage_quota_exceeded', text: 'storage_quota_exceeded:1024/1024', info: { used: '1024', quota: '1024' } },
    })
  })

  it('turns a wrapped quota error of an API call into a 422', function (ctx) {
    const wrapper = new ctx.Errors.OError('copy failed').withCause(ctx.error)
    ctx.ErrorController.handleApiError(wrapper, ctx.req, ctx.res, vi.fn())
    expect(ctx.res.status).toHaveBeenCalledWith(422)
    expect(ctx.res.json.mock.calls[0][0].message.key).to.equal('storage_quota_exceeded')
  })

  it('turns a quota error of a web request into a 422 with JSON', async function (ctx) {
    await new Promise(resolve => {
      ctx.res.json = vi.fn(() => resolve())
      ctx.ErrorController.handleError(ctx.error, ctx.req, ctx.res, resolve)
    })
    expect(ctx.res.status).toHaveBeenCalledWith(422)
    expect(ctx.res.json.mock.calls[0][0].error).to.equal('storage_quota_exceeded:1024/1024')
  })
})
