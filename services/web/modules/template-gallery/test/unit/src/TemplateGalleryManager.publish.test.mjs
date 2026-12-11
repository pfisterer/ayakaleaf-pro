import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import * as path from 'node:path'
import mongodb from 'mongodb-legacy'

const { ObjectId } = mongodb

const src = path.join(import.meta.dirname, '../../../app/src')
const managerPath = path.join(src, 'TemplateGalleryManager.mjs')

// publishTemplateVersion of the publish API, with the files checks, the filestore and mongo replaced
describe('TemplateGalleryManager.publishTemplateVersion', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.userId = new ObjectId().toString()
    ctx.existing = null
    ctx.saved = []
    class FakeTemplate {
      constructor(doc) {
        Object.assign(this, { _id: new ObjectId(), version: 1 }, doc)
      }

      async save() {
        ctx.saved.push(this)
      }
    }
    FakeTemplate.findOne = vi.fn(() => ({ exec: async () => ctx.existing }))
    ctx.Template = FakeTemplate
    vi.doMock(path.join(src, 'models/Template.mjs'), () => ({ Template: FakeTemplate }))

    ctx.findTemplateMainFile = vi.fn(async () => 'main.tex')
    ctx.checkTemplatePdf = vi.fn(async () => {})
    vi.doMock(path.join(src, 'TemplateArchive.mjs'), () => ({
      findTemplateMainFile: ctx.findTemplateMainFile,
      checkTemplatePdf: ctx.checkTemplatePdf,
    }))

    // reads the files as the filestore upload would
    ctx.uploadTemplateFiles = vi.fn(async (template, ...streams) => {
      for (const stream of streams) {
        for await (const chunk of stream) chunk.toString()
      }
    })
    ctx.deleteTemplateAssets = vi.fn(async () => {})
    vi.doMock(path.join(src, 'TemplateGalleryHelper.mjs'), async () => ({
      ...(await vi.importActual(path.join(src, 'TemplateGalleryHelper.mjs'))),
      uploadTemplateFiles: ctx.uploadTemplateFiles,
      deleteTemplateAssets: ctx.deleteTemplateAssets,
    }))

    vi.doMock('@overleaf/settings', async () => {
      const real = (await vi.importActual('@overleaf/settings')).default
      return {
        default: {
          ...real,
          currentImageName: 'texlive/texlive:2025',
          allowedImageNames: [{ imageName: 'texlive/texlive:2025' }, { imageName: 'texlive/texlive:2024' }],
          templateLinks: [
            { name: 'Theses', url: '/templates/thesis' },
            { name: 'All templates', url: '/templates/all' },
          ],
        },
      }
    })

    // the uploaded files, read only by the filestore upload, which is replaced
    ctx.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-publish-test-'))
    ctx.zipPath = path.join(ctx.dir, 'zip')
    ctx.pdfPath = path.join(ctx.dir, 'pdf')
    fs.writeFileSync(ctx.zipPath, 'zip')
    fs.writeFileSync(ctx.pdfPath, '%PDF-1.5')

    ctx.Manager = (await import(managerPath)).default
    ctx.publish = (fields, name = 'DHBW Thesis') =>
      ctx.Manager.publishTemplateVersion({
        name,
        userId: ctx.userId,
        zipPath: ctx.zipPath,
        pdfPath: ctx.pdfPath,
        fields,
      })
  })

  afterEach(function (ctx) {
    fs.rmSync(ctx.dir, { recursive: true, force: true })
  })

  it('creates a template from the files, owned by the token user', async function (ctx) {
    const result = await ctx.publish({
      category: 'thesis',
      license: 'cc_by_4.0',
      descriptionMD: 'The **thesis** template',
      authorMD: 'DHBW',
      language: 'de',
    })
    expect(result).to.include({ created: true, name: 'DHBW Thesis', version: 1 })
    expect(ctx.saved).to.have.length(1)
    const template = ctx.saved[0]
    expect(template).to.include({
      name: 'DHBW Thesis',
      category: '/templates/thesis',
      license: 'cc_by_4.0',
      mainFile: 'main.tex',
      compiler: 'pdflatex',
      imageName: 'texlive/texlive:2025',
      language: 'de',
      owner: ctx.userId,
      version: 1,
    })
    expect(template.project_id).to.equal(undefined)
    expect(template.description).to.contain('<strong>thesis</strong>')
    expect(ctx.uploadTemplateFiles).toHaveBeenCalledOnce()
    expect(ctx.uploadTemplateFiles.mock.calls[0][0]).to.equal(template)
    expect(ctx.deleteTemplateAssets).not.toHaveBeenCalled()
  })

  it('replaces an existing template with the next version and removes the old files', async function (ctx) {
    const templateId = new ObjectId()
    const ownerId = new ObjectId()
    const projectId = new ObjectId()
    ctx.existing = new ctx.Template({
      _id: templateId,
      name: 'DHBW Thesis',
      version: 4,
      category: '/templates/thesis',
      license: 'lppl_1.3c',
      descriptionMD: 'old',
      description: '<p>old</p>',
      mainFile: 'old.tex',
      compiler: 'lualatex',
      owner: ownerId,
      project_id: projectId,
    })
    ctx.findTemplateMainFile.mockResolvedValue('thesis.tex')
    const result = await ctx.publish({ descriptionMD: 'new' })
    expect(result).to.include({ created: false, version: 5 })
    expect(String(result.templateId)).to.equal(String(templateId))
    const template = ctx.saved[0]
    expect(template).to.include({
      version: 5,
      mainFile: 'thesis.tex',
      license: 'lppl_1.3c',
      compiler: 'lualatex',
      category: '/templates/thesis',
      descriptionMD: 'new',
      owner: ownerId,
    })
    expect(template.description).to.contain('new')
    expect(template.project_id).to.equal(undefined)
    expect(ctx.deleteTemplateAssets).toHaveBeenCalledExactlyOnceWith(templateId, 4, false)
  })

  it('takes a requested main file, compiler and image', async function (ctx) {
    await ctx.publish({
      category: '/templates/all',
      license: 'cc_by_4.0',
      mainFile: 'src/thesis.tex',
      compiler: 'xelatex',
      imageName: 'texlive/texlive:2024',
    })
    expect(ctx.findTemplateMainFile).toHaveBeenCalledWith(ctx.zipPath, 'src/thesis.tex')
    expect(ctx.saved[0]).to.include({ compiler: 'xelatex', imageName: 'texlive/texlive:2024', category: '/templates/all' })
  })

  it('needs a category and a license for a new template', async function (ctx) {
    await expect(ctx.publish({ license: 'cc_by_4.0' })).to.be.rejectedWith('A new template needs a category.')
    await expect(ctx.publish({ category: 'thesis' })).to.be.rejectedWith('A new template needs a license.')
    expect(ctx.saved).to.have.length(0)
    expect(ctx.uploadTemplateFiles).not.toHaveBeenCalled()
  })

  it('refuses unknown categories, compilers and images, and bad names, before touching files or mongo', async function (ctx) {
    await expect(ctx.publish({ category: 'nope', license: 'x' })).to.be.rejectedWith(/Unknown category "nope", expected one of: thesis, all/)
    await expect(ctx.publish({ compiler: 'tex' })).to.be.rejectedWith(/Unknown compiler/)
    await expect(ctx.publish({ imageName: 'evil/image' })).to.be.rejectedWith(/Unknown imageName/)
    await expect(ctx.publish({}, '   ')).to.be.rejectedWith('Template name is missing.')
    await expect(ctx.publish({}, 'x'.repeat(151))).to.be.rejectedWith(/maximum length/)
    await expect(ctx.publish({ descriptionMD: 'x'.repeat(5000) })).to.be.rejectedWith(/description exceeds/)
    expect(ctx.findTemplateMainFile).not.toHaveBeenCalled()
    expect(ctx.Template.findOne).not.toHaveBeenCalled()
  })

  it('changes nothing when the files are refused', async function (ctx) {
    ctx.checkTemplatePdf.mockRejectedValue(new Error('pdf is not a PDF file'))
    await expect(ctx.publish({ category: 'thesis', license: 'x' })).to.be.rejectedWith('pdf is not a PDF file')
    expect(ctx.Template.findOne).not.toHaveBeenCalled()
    expect(ctx.uploadTemplateFiles).not.toHaveBeenCalled()
  })

  it('saves nothing when the filestore refuses the files', async function (ctx) {
    ctx.uploadTemplateFiles.mockImplementation(async (template, ...streams) => {
      for (const stream of streams) {
        for await (const chunk of stream) chunk.toString()
      }
      throw new Error('Template upload failed')
    })
    await expect(ctx.publish({ category: 'thesis', license: 'x' })).to.be.rejectedWith('Template upload failed')
    expect(ctx.saved).to.have.length(0)
  })
})
