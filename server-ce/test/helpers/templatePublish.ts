import { postWithCsrf } from './request'

// The publish API of the template gallery (POST /api/templates/:name/versions), called the way the CI of a template repository calls it: a Bearer token, multipart/form-data, no session.

export type ZipEntry = { name: string; data?: string; mode?: number }

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// A zip with stored entries exactly as given, also names such as ../evil.tex that zip tools refuse to write. mode e.g. 0o120777 makes a symbolic link.
export function makeZip(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const { name, data = '', mode } of entries) {
    const nameBytes = encoder.encode(name)
    const body = encoder.encode(data)
    const crc = crc32(body)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, body.length, true)
    local.setUint32(22, body.length, true)
    local.setUint16(26, nameBytes.length, true)
    const header = new DataView(new ArrayBuffer(46))
    header.setUint32(0, 0x02014b50, true)
    header.setUint16(4, mode ? 0x0314 : 20, true)
    header.setUint16(6, 20, true)
    header.setUint16(8, 0x0800, true)
    header.setUint32(16, crc, true)
    header.setUint32(20, body.length, true)
    header.setUint32(24, body.length, true)
    header.setUint16(28, nameBytes.length, true)
    header.setUint32(38, mode ? (mode << 16) >>> 0 : 0, true)
    header.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), nameBytes, body)
    central.push(new Uint8Array(header.buffer), nameBytes)
    offset += 30 + nameBytes.length + body.length
  }
  const centralSize = central.reduce((size, part) => size + part.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const zip = new Uint8Array(all.reduce((size, part) => size + part.length, 0))
  let position = 0
  for (const part of all) {
    zip.set(part, position)
    position += part.length
  }
  return zip
}

export const MAIN_TEX = '\\documentclass{article}\n\\begin{document}\nPublished by CI.\n\\end{document}\n'

// A small one-page PDF, as CI would have compiled it
export const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 18 Tf 20 40 Td (Published by CI) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF
`

// Creates a token of scope templates for the logged in user, as POST /oauth/personal-access-tokens with {"scope":"templates"}. Yields the response.
export function requestTemplatesToken() {
  cy.visit('/user/settings')
  return postWithCsrf('/oauth/personal-access-tokens', { scope: 'templates' })
}

export function createTemplatesToken(): Cypress.Chainable<string> {
  return requestTemplatesToken().then(response => {
    expect(response.status, JSON.stringify(response.body)).to.equal(200)
    return response.body.accessToken as string
  })
}

export type PublishFiles = {
  zip?: Uint8Array | string
  pdf?: Uint8Array | string
  fields?: Record<string, string>
  authorization?: string
}

// Posts the files with the token from the page's own fetch, without cookies. Yields the status and the JSON answer (or text).
export function publishTemplateVersion(
  name: string,
  { zip, pdf, fields = {}, authorization }: PublishFiles
): Cypress.Chainable<{ status: number; body: any }> {
  return cy.window().then(win => {
    const form = new win.FormData()
    for (const [key, value] of Object.entries(fields)) form.append(key, value)
    if (zip !== undefined) form.append('zip', new win.Blob([zip]), 'template.zip')
    if (pdf !== undefined) form.append('pdf', new win.Blob([pdf]), 'template.pdf')
    const headers: Record<string, string> = {}
    if (authorization) headers.Authorization = authorization
    return cy.wrap(
      win
        .fetch(`/api/templates/${encodeURIComponent(name)}/versions`, {
          method: 'POST',
          body: form,
          headers,
          credentials: 'omit',
        })
        .then(async response => {
          const text = await response.text()
          let body: any = text
          try {
            body = JSON.parse(text)
          } catch {}
          return { status: response.status, body }
        }),
      { timeout: 60_000 }
    )
  })
}
