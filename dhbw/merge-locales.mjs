// The locale patches of the release build (.github/workflows/build_release_image.yml): the newest locales_patches/v*/ over the base locales, then locales_patches/added/ merged over them
import fs from 'node:fs'
import path from 'node:path'

const locales = 'services/web/locales'
const patches = path.join(locales, 'locales_patches')
const version = name => name.slice(1).split('.').map(Number)
const newer = (a, b) => {
  const [x, y] = [version(a), version(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  }
  return 0
}
const patchDir = fs.readdirSync(patches).filter(name => /^v\d/.test(name)).sort(newer).at(-1)
if (patchDir) {
  for (const file of fs.readdirSync(path.join(patches, patchDir)).filter(f => f.endsWith('.json'))) {
    fs.copyFileSync(path.join(patches, patchDir, file), path.join(locales, file))
  }
  console.log(`Applied locale patch ${patchDir}`)
}
const deepMerge = (a, b) => {
  const out = { ...a }
  for (const [key, value] of Object.entries(b)) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && a[key] && typeof a[key] === 'object' ? deepMerge(a[key], value) : value
  }
  return out
}
for (const file of fs.readdirSync(path.join(patches, 'added')).filter(f => f.endsWith('.json') && f !== 'added-translations.json')) {
  const target = path.join(locales, file)
  const merged = deepMerge(JSON.parse(fs.readFileSync(target, 'utf8')), JSON.parse(fs.readFileSync(path.join(patches, 'added', file), 'utf8')))
  // as jq writes it
  fs.writeFileSync(target, JSON.stringify(merged, null, 2) + '\n')
}
console.log('Merged the added translations')
