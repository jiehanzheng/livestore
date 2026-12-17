import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const hash = data => createHash('sha256').update(data).digest('hex')
const names = ['adapter-node', 'adapter-expo', 'adapter-web', 'common', 'common-cf',
  'framework-toolkit', 'livestore', 'react', 'sqlite-wasm', 'utils', 'wa-sqlite', 'webmesh']

function pack(shortName) {
  const name = '@livestore/' + shortName
  const workspace = ['adapter-node', 'adapter-expo'].includes(shortName) ? 'platform' : 'assembly'
  const dir = fs.realpathSync(workspace + '/packages/' + name)
  const manifest = JSON.parse(fs.readFileSync(dir + '/package.json', 'utf8'))
  assert.equal(manifest.name, name)
  assert.equal(manifest.packageManager, undefined)
  for (const hook of ['prepack', 'prepare', 'postpack', 'prepublishOnly']) {
    assert.equal(manifest.scripts?.[hook], undefined)
  }
  // Compiler caches contain machine-local resolution paths.
  fs.rmSync(dir + '/dist/.tsbuildinfo', { force: true })
  const result = execFileSync(process.env.PNPM_PLATFORM,
    ['--dir', dir, 'pack', '--dry-run', '--json', '--ignore-workspace'], { encoding: 'utf8' })
  const paths = JSON.parse(result).files.map(file => file.path).sort()
  assert(paths.includes('package.json') && new Set(paths).size === paths.length)
  const files = paths.map(relative => {
    assert(!relative.split('/').some(part => ['', '.', '..', 'node_modules'].includes(part)))
    assert(!relative.includes('\\') && !relative.endsWith('.tsbuildinfo'))
    const source = dir + '/' + relative
    assert.equal(fs.realpathSync(source), source)
    const stat = fs.statSync(source)
    assert(stat.isFile())
    const mode = stat.mode & 0o777
    const bytes = fs.readFileSync(source)
    const target = 'payload/packages/' + name + '/' + relative
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, bytes, { flag: 'wx' })
    fs.chmodSync(target, mode)
    return { path: relative, mode, bytes: bytes.length, sha256: hash(bytes) }
  })
  return { name, sha256: hash(JSON.stringify(files)), files }
}

assert(!fs.existsSync('stable-sdk'), 'Refusing to replace an existing export')
fs.mkdirSync('payload')
const packages = names.map(pack)
const directoryIdentity = hash(JSON.stringify(packages.map(({ name, sha256 }) => ({ name, sha256 }))))
const sourceSeal = hash(JSON.stringify([directoryIdentity, fs.readFileSync('source.sha256', 'utf8').trim()]))
const files = packages.reduce((sum, pkg) => sum + pkg.files.length, 0)
const inventory = { contract: 'livestore-qualified-package-payload-v1', sourceSeal, files, directoryIdentity, packages }
fs.writeFileSync('payload/candidate-artifact-inventory.json', JSON.stringify(inventory, null, 2) + '\n')
fs.renameSync('payload', 'stable-sdk')
console.log({ sourceSeal, files, directoryIdentity })
