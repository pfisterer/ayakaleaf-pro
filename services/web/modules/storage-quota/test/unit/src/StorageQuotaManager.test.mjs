import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const web = path.join(import.meta.dirname, '../../../../..')
const modulePath = path.join(import.meta.dirname, '../../../app/src/StorageQuotaManager.mjs')
const mongodbPath = path.join(web, 'app/src/infrastructure/mongodb.mjs')
const mongoosePath = path.join(web, 'app/src/infrastructure/Mongoose.mjs')
const redisPath = path.join(web, 'app/src/infrastructure/RedisWrapper.mjs')

const MB = 1024 * 1024
const OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const ADMIN = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const PROJECT = 'cccccccccccccccccccccccc'
const HISTORY = 'dddddddddddddddddddddddd'
const HASH_A = 'abc' + '1'.repeat(37)
const HASH_B = 'abc' + '2'.repeat(37)
const HASH_C = 'f00' + '3'.repeat(37)
const HASH_G = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'

class FakeObjectId {
  constructor(id) {
    this.id = String(id)
  }

  toString() {
    return this.id
  }
}

const binary = hex => ({ buffer: Buffer.from(hex, 'hex') })
const key = v => (v && typeof v === 'object' && 'id' in v ? v.id : v?.buffer ? Buffer.from(v.buffer).toString('hex') : String(v))

function cursor(rows) {
  return { toArray: async () => rows }
}

function fakeRedis() {
  const store = new Map()
  return {
    store,
    get: vi.fn(async k => store.get(k) ?? null),
    set: vi.fn(async (k, v) => store.set(k, v)),
    eval: vi.fn(async (_script, _n, k, by) => {
      if (!store.has(k)) return null
      const v = Number(store.get(k)) + Number(by)
      store.set(k, String(v))
      return v
    }),
  }
}

describe('StorageQuotaManager', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.users = {
      [OWNER]: { _id: OWNER, features: { storageQuotaMB: 1 } },
      [ADMIN]: { _id: ADMIN, isAdmin: true, features: {} },
    }
    ctx.projects = [
      {
        _id: new FakeObjectId(PROJECT),
        owner_ref: new FakeObjectId(OWNER),
        overleaf: { history: { id: HISTORY } },
        rootFolder: [
          {
            fileRefs: [{ hash: HASH_A }],
            folders: [{ fileRefs: [{ hash: HASH_B }, { hash: HASH_C }, { hash: HASH_G }], folders: [] }],
          },
        ],
      },
    ]
    ctx.blobs = {
      [HISTORY]: { blobs: { abc: [{ h: binary(HASH_A), b: 300_000 }, { h: binary(HASH_B), b: 200_000 }] } },
    }
    ctx.sharded = {
      [`${HISTORY}0f`]: { _id: binary(`${HISTORY}0f`), blobs: { '003': [{ h: binary(HASH_C), b: 100_000 }] } },
    }
    ctx.docBytes = 1000
    ctx.db = {
      users: { findOne: vi.fn(async ({ _id }) => ctx.users[key(_id)] ?? null) },
      projects: {
        findOne: vi.fn(async ({ _id }) => ctx.projects.find(p => key(p._id) === key(_id)) ?? null),
        find: vi.fn(({ owner_ref: owner }) => cursor(ctx.projects.filter(p => key(p.owner_ref) === key(owner)))),
      },
      docs: { aggregate: vi.fn(() => cursor([{ _id: null, n: ctx.docBytes }])) },
      projectHistoryGlobalBlobs: {
        find: vi.fn(({ _id: { $in: ids } }) => cursor(ids.filter(id => id === HASH_G).map(id => ({ _id: id, byteLength: 0 })))),
      },
    }
    vi.doMock(mongodbPath, () => ({ db: ctx.db, ObjectId: FakeObjectId }))
    const collections = {
      projectHistoryBlobs: { findOne: vi.fn(async ({ _id }) => ctx.blobs[key(_id)] ?? null) },
      projectHistoryShardedBlobs: {
        find: vi.fn(({ _id: { $in: ids } }) => cursor(ids.map(id => ctx.sharded[key(id)]).filter(Boolean))),
      },
    }
    ctx.collections = collections
    vi.doMock(mongoosePath, () => ({
      default: {
        connection: { db: { collection: name => collections[name] } },
        mongo: { Binary: class { constructor(buf) { this.buffer = buf } } },
      },
    }))
    ctx.redis = fakeRedis()
    vi.doMock(redisPath, () => ({ default: { client: () => ctx.redis } }))
    vi.doMock('@overleaf/logger', () => ({ default: { warn: vi.fn(), debug: vi.fn() } }))
    ctx.Errors = (await import(path.join(web, 'app/src/Features/Errors/Errors.js'))).default
    ctx.manager = await import(modulePath)
  })

  describe('usage', function () {
    it('sums the current files (main and sharded blob buckets, global blobs) and the docs of the projects the person owns', async function (ctx) {
      expect(await ctx.manager.computeUsage(OWNER)).to.equal(300_000 + 200_000 + 100_000 + 0 + 1000)
      const projection = ctx.collections.projectHistoryBlobs.findOne.mock.calls[0][1].projection
      expect(projection).to.deep.equal({ _id: 0, 'blobs.abc': 1, 'blobs.f00': 1, 'blobs.e69': 1 })
    })

    it('counts a file as often as it appears, and an unknown blob as 0', async function (ctx) {
      ctx.projects[0].rootFolder[0].fileRefs.push({ hash: HASH_A }, { hash: '9'.repeat(40) })
      ctx.docBytes = 0
      expect(await ctx.manager.computeUsage(OWNER)).to.equal(900_000)
    })

    it('counts no files of a project whose history is not in Mongo', async function (ctx) {
      ctx.projects[0].overleaf.history.id = 42
      ctx.docBytes = 7
      expect(await ctx.manager.computeUsage(OWNER)).to.equal(7)
      expect(ctx.collections.projectHistoryBlobs.findOne).not.toHaveBeenCalled()
    })

    it('keeps the usage in Redis and adds uploads to it', async function (ctx) {
      expect(await ctx.manager.usageOf(OWNER)).to.equal(601_000)
      expect(await ctx.manager.usageOf(OWNER)).to.equal(601_000)
      expect(ctx.db.projects.find).toHaveBeenCalledTimes(1)
      await ctx.manager.postUploadFile({ projectId: PROJECT, size: 5000 })
      expect(await ctx.manager.usageOf(OWNER)).to.equal(606_000)
      expect(ctx.db.projects.find).toHaveBeenCalledTimes(1)
    })

    it('adds nothing when no usage is kept', async function (ctx) {
      await ctx.manager.postUploadFile({ projectId: PROJECT, size: 5000 })
      expect(ctx.redis.store.size).to.equal(0)
    })
  })

  describe('the choke point preUploadFile', function () {
    it('lets an upload in while the owner stays within the quota', async function (ctx) {
      await ctx.manager.preUploadFile({ projectId: PROJECT, size: MB - 601_000 })
    })

    it('refuses an upload that would take the owner over the quota', async function (ctx) {
      const err = await ctx.manager.preUploadFile({ projectId: PROJECT, size: MB }).catch(e => e)
      expect(err).to.be.instanceOf(ctx.Errors.StorageQuotaExceededError)
      expect(ctx.Errors.findStorageQuotaError(err)).to.equal(err)
      expect(ctx.Errors.storageQuotaFigures(err)).to.deep.equal({ used: '0.6', quota: '1' })
    })

    it('finds the quota error behind a wrapping error', async function (ctx) {
      const err = await ctx.manager.preUploadFile({ projectId: PROJECT, size: MB }).catch(e => e)
      const wrapper = new Error('upload failed')
      wrapper.cause = err
      expect(ctx.Errors.findStorageQuotaError(wrapper)).to.equal(err)
      expect(ctx.Errors.findStorageQuotaError(new Error('other'))).to.equal(undefined)
    })

    it('does not count anything for an owner without a quota (0 or missing, e.g. admins)', async function (ctx) {
      ctx.projects[0].owner_ref = new FakeObjectId(ADMIN)
      await ctx.manager.preUploadFile({ projectId: PROJECT, size: 10_000 * MB })
      ctx.users[ADMIN].features.storageQuotaMB = 0
      await ctx.manager.preUploadFile({ projectId: PROJECT, size: 10_000 * MB })
      expect(ctx.db.projects.find).not.toHaveBeenCalled()
    })

    it('checks the owner, not the person uploading', async function (ctx) {
      ctx.users[OWNER].features.storageQuotaMB = 0
      await ctx.manager.preUploadFile({ projectId: PROJECT, size: 10_000 * MB })
    })
  })

  describe('preDuplicateProject', function () {
    it('refuses a copy that would take the new owner over the quota', async function (ctx) {
      ctx.docBytes = 300_000
      const err = await ctx.manager
        .preDuplicateProject({ owner: { _id: new FakeObjectId(OWNER) }, originalProject: ctx.projects[0] })
        .catch(e => e)
      expect(err).to.be.instanceOf(ctx.Errors.StorageQuotaExceededError)
    })

    it('lets a copy in that fits, and counts it', async function (ctx) {
      ctx.users[OWNER].features.storageQuotaMB = 2
      await ctx.manager.usageOf(OWNER)
      await ctx.manager.preDuplicateProject({ owner: { _id: new FakeObjectId(OWNER) }, originalProject: ctx.projects[0] })
      expect(await ctx.manager.usageOf(OWNER)).to.equal(2 * 601_000)
    })

    it('copies freely without a quota', async function (ctx) {
      await ctx.manager.preDuplicateProject({ owner: { _id: new FakeObjectId(ADMIN) }, originalProject: ctx.projects[0] })
      expect(ctx.collections.projectHistoryBlobs.findOne).not.toHaveBeenCalled()
    })
  })

  describe('statusOf', function () {
    it('reports usage and quota in bytes', async function (ctx) {
      expect(await ctx.manager.statusOf(OWNER)).to.deep.equal({ usedBytes: 601_000, quotaBytes: MB })
    })
  })
})
