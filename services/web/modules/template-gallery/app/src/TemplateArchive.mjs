import fs from 'node:fs'
import Path from 'node:path'
import yauzl from 'yauzl'
import Settings from '@overleaf/settings'
import ArchiveManager from '../../../../app/src/Features/Uploads/ArchiveManager.mjs'
import ProjectRootDocManager from '../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import {
  EmptyZipFileError,
  InvalidZipFileError,
  ZipContentsTooLargeError,
} from '../../../../app/src/Features/Uploads/ArchiveErrors.mjs'
import { InvalidTemplateUploadError } from './TemplateErrors.mjs'

// Checks for the zip and PDF of a template that CI built itself (publish API). A project made from the template unzips the zip as an uploaded project does, so the same rules apply, and entries that the upload would skip silently are refused here.

const S_IFMT = 0o170000
const S_IFLNK = 0o120000

// The reason an entry name is refused, or null. Backslashes count as slashes, as in ArchiveManager.
export function unsafeEntryReason(fileName) {
  const name = fileName.replace(/\\/g, '/')
  if (name.includes('\0')) return 'contains a NUL byte'
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return 'is absolute'
  if (name.split('/').includes('..')) return 'leaves the folder'
  if (Path.posix.normalize(name) !== name) return 'is not normalized'
  return null
}

function _isSymlink(entry) {
  return ((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK
}

// Reads the central directory only: refuses an archive that is no zip, and entries that escape the folder or are symbolic links.
export function checkZipEntries(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        return reject(new InvalidTemplateUploadError('zip is not a valid zip archive'))
      }
      let settled = false
      const done = error => {
        if (settled) return
        settled = true
        zipfile.close()
        error ? reject(error) : resolve()
      }
      // yauzl itself refuses absolute and ../ names
      zipfile.on('error', error => {
        const unsafe = /absolute path|invalid relative path|invalid characters in fileName/.test(error.message)
        done(new InvalidTemplateUploadError(unsafe ? `zip has an unsafe entry (${error.message})` : 'zip is not a valid zip archive'))
      })
      zipfile.on('entry', entry => {
        const reason = unsafeEntryReason(entry.fileName)
        if (reason) {
          return done(new InvalidTemplateUploadError(`zip entry ${JSON.stringify(entry.fileName)} ${reason}`))
        }
        if (_isSymlink(entry)) {
          return done(new InvalidTemplateUploadError(`zip entry ${JSON.stringify(entry.fileName)} is a symbolic link`))
        }
        zipfile.readEntry()
      })
      zipfile.on('end', () => done())
      zipfile.readEntry()
    })
  })
}

// The main document of the zip as a path inside the project, found the way Overleaf finds it for an uploaded zip (a single top folder is the project, then the file with \documentclass nearest the top, main.tex first). The zip needs a .tex file at the top of the project. A requested main file must be a .tex file of the zip.
export async function findTemplateMainFile(zipPath, requestedMainFile) {
  await checkZipEntries(zipPath)
  const dir = await fs.promises.mkdtemp(Path.join(Settings.path.dumpFolder, 'template-publish-'))
  try {
    try {
      await ArchiveManager.promises.extractZipArchive(zipPath, dir)
    } catch (error) {
      if (error instanceof ZipContentsTooLargeError) {
        throw new InvalidTemplateUploadError('zip contents are too large or have too many files', 413)
      }
      if (error instanceof EmptyZipFileError) {
        throw new InvalidTemplateUploadError('zip contains no files')
      }
      if (error instanceof InvalidZipFileError) {
        throw new InvalidTemplateUploadError('zip is not a valid zip archive')
      }
      throw error
    }
    const root = await ArchiveManager.promises.findTopLevelDirectory(dir)
    const topLevel = await fs.promises.readdir(root, { withFileTypes: true })
    if (!topLevel.some(entry => entry.isFile() && /\.tex$/i.test(entry.name))) {
      throw new InvalidTemplateUploadError('zip has no .tex file at its top level')
    }

    if (requestedMainFile) {
      const mainFile = requestedMainFile.replace(/^\/+/, '')
      const stat = unsafeEntryReason(mainFile) || !/\.tex$/i.test(mainFile)
        ? null
        : await fs.promises.stat(Path.join(root, mainFile)).catch(() => null)
      if (!stat?.isFile()) {
        throw new InvalidTemplateUploadError(`mainFile ${JSON.stringify(requestedMainFile)} is not a .tex file of the zip`)
      }
      return mainFile
    }

    const { path } = await ProjectRootDocManager.promises.findRootDocFileFromDirectory(root)
    if (!path) {
      throw new InvalidTemplateUploadError('zip has no main document')
    }
    return path.split(Path.sep).join('/')
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

// A PDF starts with its header, %PDF-
export async function checkTemplatePdf(pdfPath) {
  const handle = await fs.promises.open(pdfPath, 'r')
  try {
    const buffer = Buffer.alloc(5)
    const { bytesRead } = await handle.read(buffer, 0, 5, 0)
    if (bytesRead < 5 || buffer.toString('latin1') !== '%PDF-') {
      throw new InvalidTemplateUploadError('pdf is not a PDF file')
    }
  } finally {
    await handle.close()
  }
}
