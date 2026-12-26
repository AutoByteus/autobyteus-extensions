// The package and catalog release steps: a package holds the contract's layout, the catalog check refuses a package
// that differs from its entry, and the catalog signature verifies with the public key (contract §2, §3).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkCatalog } from '../scripts/check-catalog.mjs'
import { packExtension } from '../scripts/pack.mjs'
import { readTarGz } from '../scripts/lib/tar-gz.mjs'
import { checkDescription, packageFiles } from '../scripts/lib/extension-package.mjs'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'extensions-release-'))

test('packs voice-input with the contract layout, the same bytes each time', async () => {
  const out = await tmp()
  const first = await packExtension('voice-input', { outDir: out })
  const second = await packExtension('voice-input', { outDir: out })
  assert.equal(first.sha256, second.sha256)
  const files = readTarGz(await fs.readFile(first.file))
  assert.deepEqual([...files.keys()].sort(), ['extension.json', 'server/index.mjs', 'ui/index.html', 'ui/settings.js'])
  assert.equal(JSON.parse(files.get('extension.json')).offeredOn, 'every-node')
  await assert.rejects(packExtension('voice-input', { outDir: out, expectVersion: '9.9.9' }), {
    message: `voice-input/extension.json is version ${first.description.version}, not 9.9.9`,
  })
})

test('checks catalog entries against their packages', async () => {
  const out = await tmp()
  const { file, sha256, description } = await packExtension('voice-input', { outDir: out })
  const bytes = await fs.readFile(file)
  const fetchUrl = async () => new Response(bytes)
  const catalogFile = path.join(out, 'catalog.json')
  const { version } = description
  const packageUrl = `https://github.com/AutoByteus/autobyteus-extensions/releases/download/voice-input-v${version}/voice-input-${version}.tar.gz`
  const entry = { ...description, packageUrl, sha256 }
  await fs.writeFile(catalogFile, JSON.stringify({ extensions: [entry] }))
  assert.deepEqual(await checkCatalog(catalogFile, fetchUrl), [`voice-input ${version}`])
  await fs.writeFile(catalogFile, JSON.stringify({ extensions: [{ ...entry, description: 'changed' }] }))
  await assert.rejects(checkCatalog(catalogFile, fetchUrl), /differs from its catalog entry/)
  await fs.writeFile(catalogFile, JSON.stringify({ extensions: [{ ...entry, sha256: '0'.repeat(64) }] }))
  await assert.rejects(checkCatalog(catalogFile, fetchUrl), /does not match its sha256/)
})

test('a catalog entry that says something else than its package about what the computer must have is refused', async () => {
  const out = await tmp()
  const { file, sha256, description } = await packExtension('desktop-control', { outDir: out })
  const bytes = await fs.readFile(file)
  const fetchUrl = async () => new Response(bytes)
  const catalogFile = path.join(out, 'catalog.json')
  const { version, requires, ...without } = description
  const packageUrl = `https://github.com/AutoByteus/autobyteus-extensions/releases/download/desktop-control-v${version}/desktop-control-${version}.tar.gz`
  const listing = async (entry) => {
    await fs.writeFile(catalogFile, JSON.stringify({ extensions: [{ ...entry, packageUrl, sha256 }] }))
    return checkCatalog(catalogFile, fetchUrl)
  }
  assert.deepEqual(await listing(description), [`desktop-control ${version}`])
  await assert.rejects(listing({ ...without, version }), /differs from its catalog entry/)
  const newer = { desktop: [{ ...requires.desktop[0], minVersion: '49' }] }
  await assert.rejects(listing({ ...description, requires: newer }), /differs from its catalog entry/)
})

test('signs the exact catalog bytes with the key from the environment, checked against the public key', async () => {
  const out = await tmp()
  const keys = generateKeyPairSync('ed25519')
  const publicKey = path.join(out, 'public.pem')
  await fs.writeFile(publicKey, keys.publicKey.export({ type: 'spki', format: 'pem' }))
  const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  execFileSync(process.execPath, ['scripts/sign-catalog.mjs', '--catalog', 'catalog.json', '--public-key', publicKey, '--out', out], {
    env: { ...process.env, EXTENSIONS_CATALOG_SIGNING_KEY: privatePem },
  })
  const bytes = await fs.readFile(path.join(out, 'extensions-catalog.json'))
  assert.deepEqual(bytes, await fs.readFile('catalog.json'))
  const signature = Buffer.from(await fs.readFile(path.join(out, 'extensions-catalog.json.sig'), 'utf8'), 'base64')
  assert.equal(verify(null, bytes, createPublicKey(await fs.readFile(publicKey)), signature), true)

  const other = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  assert.throws(() => execFileSync(process.execPath, ['scripts/sign-catalog.mjs', '--catalog', 'catalog.json', '--public-key', publicKey, '--out', out], {
    env: { ...process.env, EXTENSIONS_CATALOG_SIGNING_KEY: other }, stdio: 'pipe',
  }), /does not match the public key/)
})

test('the package holds server/index.mjs alone before contract version 7, and all of server/ from it', async () => {
  const folder = await tmp()
  const write = async (name, text) => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await fs.writeFile(path.join(folder, name), text)
  }
  for (const name of ['server/index.mjs', 'server/program.py', 'server/__pycache__/program.pyc', 'ui/index.html']) await write(name, 'x')
  const names = async (contractVersion) => {
    await write('extension.json', JSON.stringify({ contractVersion }))
    return (await packageFiles(folder)).map((file) => file.name).sort()
  }
  // 5 (the Shared File System) and 6 (AutoByteus VPN) are released: their packages hold what they held.
  for (const before of [4, 5, 6]) assert.deepEqual(await names(before), ['extension.json', 'server/index.mjs', 'ui/index.html'])
  assert.deepEqual(await names(7), ['extension.json', 'server/index.mjs', 'server/program.py', 'ui/index.html'])
  await fs.rm(path.join(folder, 'server', 'index.mjs'))
  await assert.rejects(names(7), /server\/index\.mjs is missing/)
})

// The same values AutoByteus refuses (its tests/fixtures/extensions/contract-8/refused-descriptions.json).
const REFUSED_TOOLS = [
  ['agentTools is not a list', { name: 'a' }],
  ['a tool without a description', [{ name: 'a', inputSchema: { type: 'object' } }]],
  ['a tool without inputSchema', [{ name: 'a', description: 'd' }]],
  ['a name with a space', [{ name: 'a b', description: 'd', inputSchema: { type: 'object' } }]],
  ['two tools of one name', [
    { name: 'a', description: 'd', inputSchema: { type: 'object' } },
    { name: 'a', description: 'd', inputSchema: { type: 'object' } },
  ]],
  ['a description on the outermost inputSchema', [{ name: 'a', description: 'd', inputSchema: { type: 'object', description: 'The arguments.' } }]],
  ['an outermost inputSchema that is no object', [{ name: 'a', description: 'd', inputSchema: { type: 'string' } }]],
  ['a type outside the list', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'null' } } } }]],
  ['a keyword outside the list', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'string', default: 'y' } } } }]],
  ['additionalProperties', [{ name: 'a', description: 'd', inputSchema: { type: 'object', additionalProperties: false } }]],
  ["a limit on a text's length", [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'string', maxLength: 5 } } } }]],
  ['enum and pattern together', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'string', enum: ['y'], pattern: 'y' } } } }]],
  ['an enum of numbers', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'integer', enum: [1, 2] } } } }]],
  ['an array without items', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'array' } } } }]],
  ['required naming no property', [{ name: 'a', description: 'd', inputSchema: { type: 'object', required: ['x'] } }]],
]

const eight = (over = {}) => ({
  id: 'kit', name: 'Kit', description: '', version: '1.0.0', contractVersion: 8, offeredOn: 'every-node', platforms: ['linux-x64'], ...over,
})

test('contract version 8: agent tools of every type are accepted, and the refused forms are not packed or listed', () => {
  const every = { type: 'object', required: ['word'], properties: {
    word: { type: 'string', enum: ['left', 'right'], description: 'One of two words.' },
    code: { type: 'string', pattern: '^[0-9]{3}$' },
    count: { type: 'integer', minimum: 1, maximum: 3 },
    ratio: { type: 'number', minimum: 0, maximum: 1 },
    flag: { type: 'boolean' },
    list: { type: 'array', items: { type: 'string' } },
    group: { type: 'object', required: ['inner'], properties: { inner: { type: 'integer' } } },
  } }
  checkDescription(eight({ needsThisComputer: true, agentTools: [
    { name: 'use_every_type', description: 'd', aLaterOptionalField: true, inputSchema: every },
    { name: 'take_nothing', description: 'd', inputSchema: { type: 'object' } },
  ] }), 'kit')
  for (const [why, agentTools] of REFUSED_TOOLS) {
    assert.throws(() => checkDescription(eight({ agentTools }), 'kit'), /kit: invalid agentTools \(/, why)
  }
  assert.throws(() => checkDescription(eight({ needsThisComputer: 'yes' }), 'kit'), /needsThisComputer/)
  for (const field of [{ agentTools: [] }, { needsThisComputer: true }]) {
    assert.throws(() => checkDescription(eight({ contractVersion: 7, ...field }), 'kit'), new RegExp(Object.keys(field)[0]))
  }
})

const REFUSED_REQUIRES = [
  ['requires is not an object', 'GNOME'],
  ['requires is null', null],
  ['requires is a list', [{ name: 'GNOME' }]],
  ['requires names nothing', {}],
  ['another key than desktop', { desktop: [{ name: 'GNOME' }], memoryGb: 8 }],
  ['desktop is not a list', { desktop: { name: 'GNOME' } }],
  ['no desktop', { desktop: [] }],
  ['a desktop that is not an object', { desktop: ['GNOME'] }],
  ['a desktop without a name', { desktop: [{ session: 'wayland' }] }],
  ['an empty name', { desktop: [{ name: '' }] }],
  ['another key in a desktop', { desktop: [{ name: 'KDE', plasma: 6 }] }],
  ['another session type', { desktop: [{ name: 'GNOME', session: 'mir' }] }],
  ['a version as a number', { desktop: [{ name: 'GNOME', minVersion: 48 }] }],
  ['a version that is not numbers with dots', { desktop: [{ name: 'GNOME', minVersion: '48+' }] }],
]

test('requires: the desktops an extension works on, at every contract version; a wrong form is not packed or listed', () => {
  checkDescription(eight({ requires: { desktop: [{ name: 'GNOME', session: 'wayland', minVersion: '48' }, { name: 'KDE' }] } }), 'kit')
  checkDescription(eight({ contractVersion: 1, requires: { desktop: [{ name: 'GNOME', minVersion: '48.1' }] } }), 'kit')
  for (const [why, requires] of REFUSED_REQUIRES) {
    assert.throws(() => checkDescription(eight({ requires }), 'kit'), /kit: invalid requires/, why)
  }
})

test('from contract version 8 the package holds skills/**, one skill in each folder, named as its folder', async () => {
  const folder = await tmp()
  const write = async (name, text) => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await fs.writeFile(path.join(folder, name), text)
  }
  for (const name of ['server/index.mjs', 'ui/index.html']) await write(name, 'x')
  const skill = (name, description = 'Does it.') => `---\nname: ${name}\ndescription: ${description}\n---\n\nHow.\n`
  const names = async (contractVersion) => {
    await write('extension.json', JSON.stringify({ contractVersion }))
    return (await packageFiles(folder)).map((file) => file.name).sort()
  }
  const without = ['extension.json', 'server/index.mjs', 'ui/index.html']
  assert.deepEqual(await names(8), without) // skills/ is optional
  await write('skills/operate/SKILL.md', skill('operate'))
  await write('skills/operate/reference/keys.md', 'x')
  assert.deepEqual(await names(7), without)
  assert.deepEqual(await names(8), ['extension.json', 'server/index.mjs', 'skills/operate/SKILL.md', 'skills/operate/reference/keys.md',
    'ui/index.html'])
  for (const [text, problem] of [
    [skill('other'), /names the skill operate/],
    [skill('operate', ''), /needs a description/],
    ['No frontmatter.\n', /names the skill operate/],
  ]) {
    await write('skills/operate/SKILL.md', text)
    await assert.rejects(names(8), problem)
  }
  await write('skills/operate/SKILL.md', skill('operate'))
  await fs.mkdir(path.join(folder, 'skills', 'empty'))
  await assert.rejects(names(8), /skills\/empty needs a SKILL\.md/)
  await fs.rm(path.join(folder, 'skills', 'empty'), { recursive: true })
  await write('skills/notes.md', 'x')
  await assert.rejects(names(8), /skills\/notes\.md is not a skill's folder/)
})

test('the listed catalog entries are valid descriptions', async () => {
  for (const entry of JSON.parse(await fs.readFile('catalog.json', 'utf8')).extensions) checkDescription(entry, entry.id)
})
