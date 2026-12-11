import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import * as path from 'node:path'
import { writeZip } from './zip.mjs'

const modulePath = path.join(import.meta.dirname, '../../../app/src/TemplateArchive.mjs')

const DOC = '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n'

// The real zip handling of Overleaf (ArchiveManager, ProjectRootDocManager), only the folders are temporary
describe('TemplateArchive', function () {
  beforeEach(async function (ctx) {
    vi.resetModules()
    ctx.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-archive-test-'))
    const dumpFolder = path.join(ctx.dir, 'dump')
    fs.mkdirSync(dumpFolder)
    ctx.dumpFolder = dumpFolder
    vi.doMock('@overleaf/settings', async () => {
      const real = (await vi.importActual('@overleaf/settings')).default
      return {
        default: { ...real, path: { ...real.path, dumpFolder }, maxUploadSize: 1024 * 1024 },
      }
    })
    ctx.Archive = await import(modulePath)
    ctx.zip = (entries, name = 'upload.zip') => {
      const file = path.join(ctx.dir, name)
      writeZip(file, entries)
      return file
    }
    ctx.mainFile = (entries, requested) => ctx.Archive.findTemplateMainFile(ctx.zip(entries), requested)
  })

  afterEach(function (ctx) {
    vi.doUnmock('@overleaf/settings')
    fs.rmSync(ctx.dir, { recursive: true, force: true })
  })

  describe('unsafeEntryReason', function () {
    it('accepts plain relative names and folders', function (ctx) {
      for (const name of ['main.tex', 'figures/a.png', 'figures/', 'a b/c.tex']) {
        expect(ctx.Archive.unsafeEntryReason(name), name).to.equal(null)
      }
    })

    it('refuses names that leave the folder or are absolute', function (ctx) {
      for (const name of ['../main.tex', 'a/../../b.tex', 'a\\..\\..\\b.tex', '/etc/passwd', 'C:/x.tex', 'a/./b.tex', 'a//b.tex', 'a\0b']) {
        expect(ctx.Archive.unsafeEntryReason(name), name).to.be.a('string')
      }
    })
  })

  describe('findTemplateMainFile', function () {
    it('finds the document with \\documentclass, main.tex first', async function (ctx) {
      expect(await ctx.mainFile([
        { name: 'a.tex', data: DOC },
        { name: 'main.tex', data: DOC },
        { name: 'chapter.tex', data: 'text' },
      ])).to.equal('main.tex')
    })

    it('prefers a file with \\documentclass to one without', async function (ctx) {
      expect(await ctx.mainFile([
        { name: 'chapter.tex', data: 'x' },
        { name: 'thesis.tex', data: DOC + '% longer' },
      ])).to.equal('thesis.tex')
    })

    it('takes a single top folder as the project, as an uploaded zip', async function (ctx) {
      expect(await ctx.mainFile([
        { name: 'template/' },
        { name: 'template/report.tex', data: DOC },
        { name: 'template/img/logo.png', data: 'png' },
      ])).to.equal('report.tex')
    })

    it('takes a requested main file of the zip', async function (ctx) {
      expect(await ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: 'sub/other.tex', data: DOC },
      ], 'sub/other.tex')).to.equal('sub/other.tex')
    })

    it('refuses a requested main file that is not a .tex file of the zip', async function (ctx) {
      for (const requested of ['missing.tex', 'logo.png', '../main.tex']) {
        await expect(ctx.mainFile([
          { name: 'main.tex', data: DOC },
          { name: 'logo.png', data: 'png' },
        ], requested), requested).to.be.rejectedWith(/is not a .tex file of the zip/)
      }
    })

    it('needs a .tex file at the top', async function (ctx) {
      await expect(ctx.mainFile([
        { name: 'README.md', data: 'x' },
        { name: 'src/main.tex', data: DOC },
      ])).to.be.rejectedWith('zip has no .tex file at its top level')
    })

    it('refuses entries that leave the folder, before unzipping', async function (ctx) {
      await expect(ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: '../evil.tex', data: 'x' },
      ])).to.be.rejectedWith(/zip has an unsafe entry \(invalid relative path: \.\.\/evil\.tex\)/)
      expect(fs.existsSync(path.join(ctx.dir, 'evil.tex'))).to.equal(false)
    })

    it('refuses absolute entries and symbolic links', async function (ctx) {
      await expect(ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: '/tmp/evil.tex', data: 'x' },
      ])).to.be.rejectedWith(/zip has an unsafe entry \(absolute path: \/tmp\/evil\.tex\)/)
      await expect(ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: 'a/./b.tex', data: 'x' },
      ])).to.be.rejectedWith('zip entry "a/./b.tex" is not normalized')
      await expect(ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: 'link.tex', data: '/etc/passwd', mode: 0o120777 },
      ])).to.be.rejectedWith(/is a symbolic link/)
    })

    it('refuses what is no zip', async function (ctx) {
      const file = path.join(ctx.dir, 'no.zip')
      fs.writeFileSync(file, '%PDF-1.5 not a zip')
      await expect(ctx.Archive.findTemplateMainFile(file)).to.be.rejectedWith('zip is not a valid zip archive')
    })

    it('refuses contents above the upload limit with 413', async function (ctx) {
      const error = await ctx.mainFile([
        { name: 'main.tex', data: DOC },
        { name: 'big.bin', data: Buffer.alloc(7 * 1024 * 1024) },
      ]).catch(error => error)
      expect(error.message).to.equal('zip contents are too large or have too many files')
      expect(error.info.status).to.equal(413)
    })

    it('leaves no unzipped files behind', async function (ctx) {
      await ctx.mainFile([{ name: 'main.tex', data: DOC }])
      await ctx.mainFile([{ name: 'x.md', data: DOC }]).catch(() => {})
      expect(fs.readdirSync(ctx.dumpFolder)).to.deep.equal([])
    })
  })

  describe('checkTemplatePdf', function () {
    it('accepts a file that starts with %PDF-', async function (ctx) {
      const file = path.join(ctx.dir, 'a.pdf')
      fs.writeFileSync(file, '%PDF-1.7\n...')
      await ctx.Archive.checkTemplatePdf(file)
    })

    it('refuses other files', async function (ctx) {
      for (const content of ['', '%PD', 'PK\u0003\u0004', ' %PDF-1.7']) {
        const file = path.join(ctx.dir, 'b.pdf')
        fs.writeFileSync(file, content)
        await expect(ctx.Archive.checkTemplatePdf(file), JSON.stringify(content)).to.be.rejectedWith('pdf is not a PDF file')
      }
    })
  })
})
