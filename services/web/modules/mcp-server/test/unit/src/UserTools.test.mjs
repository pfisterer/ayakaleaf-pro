import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'
import mongodb from 'mongodb-legacy'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const { ObjectId } = mongodb

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/UserTools.mjs'
)
const controllerPath = path.join(
  import.meta.dirname,
  '../../../app/src/McpController.mjs'
)
const projectToolsPath = path.join(
  import.meta.dirname,
  '../../../app/src/McpTools.mjs'
)

const core = file => `../../../../../app/src/${file}`

// The core modules the tools import, as empty stubs: the tests set the
// functions they need
const STUBBED = [
  'Features/Chat/ChatApiHandler.mjs',
  'Features/Chat/ChatManager.mjs',
  'Features/Compile/ClsiManager.mjs',
  'Features/Compile/CompileManager.mjs',
  'Features/Docstore/DocstoreManager.mjs',
  'Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  'Features/Editor/EditorController.mjs',
  'Features/Editor/EditorRealTimeController.mjs',
  'Features/Helpers/AdminAuthorizationHelper.mjs',
  'Features/History/HistoryManager.mjs',
  'Features/History/RestoreManager.mjs',
  'Features/Project/ProjectAuditLogHandler.mjs',
  'Features/Project/ProjectEntityHandler.mjs',
  'Features/Project/ProjectLocator.mjs',
  'Features/User/UserGetter.mjs',
  'Features/User/UserInfoController.mjs',
  'Features/User/UserInfoManager.mjs',
  'infrastructure/JsonWebToken.mjs',
  'infrastructure/Modules.mjs',
  'infrastructure/mongodb.mjs',
]

describe('UserTools', function () {
  beforeEach(async function (ctx) {
    ctx.userId = new ObjectId().toString()
    ctx.projectId = new ObjectId().toString()
    ctx.stubs = {}
    for (const file of STUBBED) {
      ctx.stubs[file] = { promises: {} }
      vi.doMock(core(file), () => ({ default: ctx.stubs[file] }))
    }
    vi.doMock(core('Features/Errors/Errors.js'), () => ({
      default: { NotFoundError: class extends Error {} },
    }))

    vi.doMock('@overleaf/settings', () => ({
      default: {
        siteUrl: 'https://overleaf.test',
        apis: { project_history: { url: 'http://history' } },
        allowedImageNames: [],
        languages: [],
      },
    }))
    vi.doMock('@overleaf/fetch-utils', () => ({
      fetchJson: sinon.stub(),
      fetchNothing: sinon.stub(),
      RequestFailedError: class extends Error {},
    }))
    vi.doMock(core('infrastructure/Features.mjs'), () => ({
      default: { hasFeature: () => true },
    }))
    vi.doMock(core('infrastructure/RedisWrapper.mjs'), () => ({
      default: { client: () => ({ rpush: sinon.stub() }) },
    }))
    ctx.consume = sinon.stub().resolves()
    vi.doMock(core('infrastructure/RateLimiter.mjs'), () => ({
      RateLimiter: class {
        constructor(name) {
          this.name = name
        }

        consume(...args) {
          return ctx.consume(this.name, ...args)
        }
      },
    }))
    vi.doMock(
      '../../../../instance-features/app/src/UserFeatures.mjs',
      () => ({
        projectOwnerHasFeature: sinon.stub().resolves(true),
        isFeatureOn: () => true,
      })
    )

    ctx.AuthorizationManager = {
      promises: {
        canUserReadProject: sinon.stub().resolves(false),
        canUserWriteProjectContent: sinon.stub().resolves(false),
        canUserWriteProjectSettings: sinon.stub().resolves(false),
        isRestrictedUserForProject: sinon.stub().resolves(false),
      },
    }
    vi.doMock(core('Features/Authorization/AuthorizationManager.mjs'), () => ({
      default: ctx.AuthorizationManager,
    }))

    ctx.ProjectGetter = {
      promises: {
        findAllUsersProjects: sinon.stub(),
        getProject: sinon.stub().resolves({
          compiler: 'pdflatex',
          rootFolder: [],
        }),
      },
    }
    vi.doMock(core('Features/Project/ProjectGetter.mjs'), () => ({
      default: ctx.ProjectGetter,
    }))
    const has = (list, userId) => (list || []).some(id => id.equals(userId))
    vi.doMock(core('Features/Project/ProjectHelper.mjs'), () => ({
      default: {
        isArchived: (project, userId) => has(project.archived, userId),
        isTrashed: (project, userId) => has(project.trashed, userId),
      },
    }))
    ctx.stubs['Features/Project/ProjectEntityHandler.mjs'].getAllEntitiesFromProject =
      () => ({ docs: [], files: [] })

    ctx.UserTools = await import(modulePath)
    ctx.McpTools = await import(projectToolsPath)
    ctx.tools = ctx.UserTools.buildUserTools({ userId: ctx.userId, ip: '::1' })
  })

  describe('the tools', function () {
    it('are list_projects and the tools of the project server', function (ctx) {
      const projectTools = Object.keys(
        ctx.McpTools.buildTools({ userId: ctx.userId, projectId: ctx.projectId })
      )
      expect(projectTools.length).to.be.greaterThan(20)
      expect(Object.keys(ctx.tools).sort()).to.deep.equal(
        ['list_projects', ...projectTools].sort()
      )
    })

    it('take a required project_id on every project tool', function (ctx) {
      for (const [name, tool] of Object.entries(ctx.tools)) {
        if (name === 'list_projects') continue
        const { project_id: projectId } = tool.inputSchema
        expect(projectId, name).to.equal(ctx.UserTools.projectIdArg)
        expect(projectId.safeParse(undefined).success, name).to.equal(false)
      }
    })

    it('accept only ObjectIds as project_id', function (ctx) {
      const { projectIdArg } = ctx.UserTools
      expect(projectIdArg.safeParse(ctx.projectId).success).to.equal(true)
      expect(projectIdArg.safeParse('../other').success).to.equal(false)
    })

    it('keep the rest of the input schema of the project tool', function (ctx) {
      const original = ctx.McpTools.buildTools({
        userId: ctx.userId,
        projectId: ctx.projectId,
      }).write_file.inputSchema
      expect(Object.keys(ctx.tools.write_file.inputSchema)).to.deep.equal([
        'project_id',
        ...Object.keys(original),
      ])
    })
  })

  describe('list_projects', function () {
    beforeEach(function (ctx) {
      const userId = new ObjectId(ctx.userId)
      const project = (name, lastUpdated, extra = {}) => ({
        _id: new ObjectId(),
        name,
        lastUpdated: new Date(lastUpdated),
        ...extra,
      })
      ctx.projects = {
        owned: [
          project('Thesis', '2026-11-01'),
          project('Old paper', '2025-01-01', { archived: [userId] }),
          project('Draft', '2026-10-01', { trashed: [userId] }),
        ],
        readAndWrite: [project('Grant proposal', '2026-12-01')],
        review: [project('Review me', '2026-09-01')],
        readOnly: [project('Slides', '2026-08-01')],
        tokenReadAndWrite: [project('Shared by link', '2026-07-01')],
        tokenReadOnly: [project('Read by link', '2026-06-01')],
      }
      ctx.ProjectGetter.promises.findAllUsersProjects.resolves(ctx.projects)
    })

    const call = async (ctx, args = {}) =>
      JSON.parse(
        (await ctx.tools.list_projects.handler(args)).content[0].text
      )

    it('lists the projects of the user, newest first, without the archived and trashed ones', async function (ctx) {
      const { projects, truncated } = await call(ctx)
      expect(
        ctx.ProjectGetter.promises.findAllUsersProjects
      ).to.have.been.calledWith(ctx.userId)
      expect(truncated).to.equal(false)
      expect(projects.map(p => [p.name, p.accessLevel])).to.deep.equal([
        ['Grant proposal', 'readAndWrite'],
        ['Thesis', 'owner'],
        ['Review me', 'review'],
        ['Slides', 'readOnly'],
        ['Shared by link', 'readAndWrite'],
        ['Read by link', 'readOnly'],
      ])
      expect(projects[1]).to.deep.equal({
        id: ctx.projects.owned[0]._id.toString(),
        name: 'Thesis',
        accessLevel: 'owner',
        lastUpdated: '2026-11-01T00:00:00.000Z',
      })
    })

    it('lists the archived and trashed projects when asked', async function (ctx) {
      const { projects } = await call(ctx, { includeArchived: true })
      expect(projects).to.have.length(8)
      const byName = name => projects.find(p => p.name === name)
      expect(byName('Old paper')).to.include({ archived: true, trashed: false })
      expect(byName('Draft')).to.include({ archived: false, trashed: true })
      expect(byName('Thesis')).to.include({ archived: false, trashed: false })
    })

    it('filters by name, ignoring case', async function (ctx) {
      const { projects } = await call(ctx, { query: 'BY LINK' })
      expect(projects.map(p => p.name)).to.deep.equal([
        'Shared by link',
        'Read by link',
      ])
    })
  })

  describe('a project tool', function () {
    it('refuses a project the user cannot read, before the tool runs', async function (ctx) {
      await expect(
        ctx.tools.get_settings.handler({ project_id: ctx.projectId }, {})
      ).to.be.rejectedWith('You cannot open this project, or it does not exist')
      expect(
        ctx.AuthorizationManager.promises.canUserReadProject
      ).to.have.been.calledWith(ctx.userId, ctx.projectId)
      expect(ctx.ProjectGetter.promises.getProject).not.to.have.been.called
      expect(ctx.consume).not.to.have.been.called
    })

    it('runs on the project of project_id, with the rate limit of the project server', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      const result = await ctx.tools.get_settings.handler(
        { project_id: ctx.projectId },
        {}
      )
      expect(JSON.parse(result.content[0].text)).to.include({
        compiler: 'pdflatex',
      })
      expect(ctx.ProjectGetter.promises.getProject).to.have.been.calledWith(
        ctx.projectId
      )
      expect(ctx.consume).to.have.been.calledOnceWith(
        'mcp-get-settings',
        `${ctx.projectId}:${ctx.userId}`
      )
    })

    it('runs a tool without arguments of its own', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      const result = await ctx.tools.get_clone_info.handler(
        { project_id: ctx.projectId },
        {}
      )
      expect(result.content[0].text).to.include(
        `git clone https://overleaf.test/git/${ctx.projectId}`
      )
    })

    it('refuses to edit a project the user can only read', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      await expect(
        ctx.tools.write_file.handler(
          { project_id: ctx.projectId, path: 'main.tex', content: 'x' },
          {}
        )
      ).to.be.rejectedWith('You cannot edit this project')
      expect(
        ctx.AuthorizationManager.promises.canUserWriteProjectContent
      ).to.have.been.calledWith(ctx.userId, ctx.projectId)
    })

    it('refuses to change the settings of a project the user can only read', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      ctx.stubs['Features/Editor/EditorController.mjs'].promises.setCompiler =
        sinon.stub()
      await expect(
        ctx.tools.update_settings.handler(
          { project_id: ctx.projectId, compiler: 'xelatex' },
          {}
        )
      ).to.be.rejectedWith('You cannot change the settings of this project')
      expect(
        ctx.stubs['Features/Editor/EditorController.mjs'].promises.setCompiler
      ).not.to.have.been.called
    })

    it('edits a project the user can write', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      ctx.AuthorizationManager.promises.canUserWriteProjectSettings.resolves(true)
      const setCompiler = sinon.stub().resolves()
      ctx.stubs['Features/Editor/EditorController.mjs'].promises.setCompiler =
        setCompiler
      await ctx.tools.update_settings.handler(
        { project_id: ctx.projectId, compiler: 'xelatex' },
        {}
      )
      expect(setCompiler).to.have.been.calledWith(ctx.projectId, 'xelatex')
    })
  })

  describe('the MCP server at /mcp', function () {
    beforeEach(async function (ctx) {
      const { createUserServer } = await import(controllerPath)
      const server = createUserServer(ctx.userId, '::1')
      ctx.client = new Client({ name: 'test', version: '1.0.0' })
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await ctx.client.connect(clientTransport)
    })

    it('lists the project tools with a required project_id', async function (ctx) {
      const { tools } = await ctx.client.listTools()
      const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))
      expect(byName.list_projects.inputSchema.required ?? []).not.to.include(
        'project_id'
      )
      expect(byName.get_clone_info.inputSchema.required).to.deep.equal([
        'project_id',
      ])
      expect(byName.write_file.inputSchema.required).to.include.members([
        'project_id',
        'path',
        'content',
      ])
    })

    it('runs a tool without arguments of its own for the project', async function (ctx) {
      ctx.AuthorizationManager.promises.canUserReadProject.resolves(true)
      const result = await ctx.client.callTool({
        name: 'get_clone_info',
        arguments: { project_id: ctx.projectId },
      })
      expect(result.isError).not.to.equal(true)
      expect(result.content[0].text).to.include(`/git/${ctx.projectId}`)
    })

    it('refuses a call without project_id', async function (ctx) {
      const result = await ctx.client.callTool({
        name: 'get_clone_info',
        arguments: {},
      })
      expect(result.isError).to.equal(true)
      expect(
        ctx.AuthorizationManager.promises.canUserReadProject
      ).not.to.have.been.called
    })

    it('reports the refusal of a project the user cannot read', async function (ctx) {
      const result = await ctx.client.callTool({
        name: 'list_files',
        arguments: { project_id: ctx.projectId },
      })
      expect(result.isError).to.equal(true)
      expect(result.content[0].text).to.include('You cannot open this project')
    })
  })

  describe('the MCP server of a project', function () {
    it('keeps its tools without project_id', async function (ctx) {
      const { createServer } = await import(controllerPath)
      const server = createServer(ctx.userId, ctx.projectId, '::1')
      const client = new Client({ name: 'test', version: '1.0.0' })
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).not.to.include('list_projects')
      for (const tool of tools) {
        expect(tool.inputSchema.properties ?? {}, tool.name).not.to.have.property(
          'project_id'
        )
      }
      const result = await client.callTool({
        name: 'get_clone_info',
        arguments: {},
      })
      expect(result.content[0].text).to.include(`/git/${ctx.projectId}`)
    })
  })
})
