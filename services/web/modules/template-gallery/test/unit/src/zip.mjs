import fs from 'node:fs'
import zlib from 'node:zlib'

// Writes a zip with stored (uncompressed) entries exactly as given, names such as ../x.tex or links included, which zip libraries would clean up. entries: [{ name, data = '', mode }], mode e.g. 0o120777 for a symbolic link.
export function writeZip(path, entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data = '', mode } of entries) {
    const nameBuffer = Buffer.from(name, 'utf8')
    const body = Buffer.from(data)
    const crc = zlib.crc32(body)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // names in UTF-8
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(body.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(mode ? 0x0314 : 20, 4) // made on Unix when a mode is given
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(body.length, 24)
    central.writeUInt16LE(nameBuffer.length, 28)
    central.writeUInt32LE(mode ? (mode << 16) >>> 0 : 0, 38)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuffer, body)
    centrals.push(central, nameBuffer)
    offset += local.length + nameBuffer.length + body.length
  }
  const centralSize = centrals.reduce((size, buffer) => size + buffer.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  fs.writeFileSync(path, Buffer.concat([...locals, ...centrals, end]))
}
