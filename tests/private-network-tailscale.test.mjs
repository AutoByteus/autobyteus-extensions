// The Tailscale extension's server part (id `private-network-tailscale`, contract §4, `provides: "private-network"`, autobyteus-661) against a scripted network
// program: a real archive and SHA256SUMS served over local HTTP (the developer override), whose binary is a small Node
// script speaking the program's protocol (JSON lines on stdin/stdout, a `ready` event first; README of
// AutoByteus/autobyteus-tailscale). Every sign-in link and auth key here is made up.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { packTarGz } from '../scripts/lib/tar-gz.mjs'

const LINK = 'https://login.tailscale.com/a/made-up-link'
const GOOD_KEY = 'tskey-auth-made-up-good'
const PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs'); const readline = require('node:readline');
const log = (line) => fs.appendFileSync(process.env.FAKE_PROGRAM_LOG, line + '\\n');
log('args ' + JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_PROGRAM_CRASH && !fs.existsSync(process.env.FAKE_PROGRAM_CRASH)) {
  fs.writeFileSync(process.env.FAKE_PROGRAM_CRASH, 'crashed');
  process.stderr.write('visit ${LINK} with ${GOOD_KEY}\\n'); process.exit(3);
}
const stateFile = process.env.FAKE_PROGRAM_STATE;
const read = () => { try { return fs.readFileSync(stateFile, 'utf8').trim() } catch { return 'notJoined' } };
const me = { name: 'home-mac', ip: '100.88.10.10', id: 'nMe', account: 'alex@example.com' };
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
setTimeout(() => send({ event: 'ready', result: { version: '0.2.0' } }), 30);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, action, input } = JSON.parse(line); log('action ' + action);
  const ok = (result) => send({ id, ok: true, result }); const no = (code, message) => send({ id, ok: false, error: { code, message } });
  if (action === 'status') { const state = read(); return ok(state === 'joined' ? { state, machine: me, message: 'joined' } : { state, message: 'program says ' + state }); }
  if (action === 'machines') return ok([{ name: 'studio', ip: '100.88.10.20', id: 'nStudio', account: 'alex@example.com', online: true }]);
  if (action === 'relay') return ok({ port: 41234, credential: 'made-up-relay-credential' });
  if (action === 'signIn') return ok({ loginUrl: '${LINK}' });
  if (action === 'useAuthKey') { if (input.key !== '${GOOD_KEY}') return no('AUTH_KEY_REFUSED', 'refused ' + input.key); fs.writeFileSync(stateFile, 'joined'); return ok({ state: 'joined', machine: me, message: 'joined' }); }
  if (action === 'leave') { fs.writeFileSync(stateFile, 'notJoined'); return ok({ state: 'notJoined', message: 'left' }); }
  no('UNKNOWN_ACTION', action);
});
`

const platform = `${process.platform}-${process.arch === 'x64' ? 'x64' : process.arch}`
const binary = process.platform === 'win32' ? 'autobyteus-tailscale.exe' : 'autobyteus-tailscale'
const archiveName = `autobyteus-tailscale-0.2.0-${platform}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`
const archive = packTarGz([{ name: binary, data: Buffer.from(PROGRAM), mode: 0o755 }, { name: 'README.md', data: Buffer.from('readme') }])
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
let server, base, root, programLog, part, n = 0, sums
const ctxOf = (logs = [], progress = [], privateNetwork = { callerSocketPath: '/tmp/made-up-caller.sock', nodePort: 29695 }) =>
  ({ dir: path.join(root, 'private-network-tailscale', 'data'), platform, log: (line) => logs.push(line), progress: (p) => progress.push(p), privateNetwork })
const load = async () => (await import(`${pathToFileURL(path.resolve('private-network-tailscale/server/index.mjs')).href}?test=${++n}`))
const programCalls = async () => (await fs.readFile(programLog, 'utf8').catch(() => '')).split('\n').filter(Boolean)
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 25)) } throw new Error('timed out') }

before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/SHA256SUMS') response.end(sums)
    else if (request.url === `/${archiveName}`) { response.setHeader('content-length', archive.length); response.end(archive) }
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'private-network-tailscale-test-'))
  programLog = path.join(root, 'program.log')
  process.env.FAKE_PROGRAM_LOG = programLog
  process.env.FAKE_PROGRAM_STATE = path.join(root, 'state.txt')
  delete process.env.FAKE_PROGRAM_CRASH
  sums = `${sha(archive)}  ${archiveName}\n`
  process.env.AUTOBYTEUS_TAILSCALE_PROGRAM_URL = base
  await fs.mkdir(ctxOf().dir, { recursive: true })
  part = (await load()).default
})
afterEach(async () => { await part.stop(ctxOf()); delete process.env.AUTOBYTEUS_TAILSCALE_PROGRAM_URL })

const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']
const RELEASE = 'https://github.com/AutoByteus/autobyteus-tailscale/releases/download/v0.2.0'
/** Records every fetch and answers 404, so nothing leaves this computer; returns the requested URLs and a restore. */
const recordFetch = () => {
  const original = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => { urls.push(String(url)); return new Response(null, { status: 404 }) }
  return { urls, restore: () => { globalThis.fetch = original } }
}

/**
 * The package's own source with every program pin set to `pin`: a made-up SHA-256 (so the release path, its URL and
 * same-version detection, is tested without the release's real archive) or the placeholder (so the refusal is tested
 * after the pins are filled: a placeholder still refuses install). It counts the five pins it set.
 */
const loadWithPins = async (pin) => {
  const source = await fs.readFile(path.resolve('private-network-tailscale/server/index.mjs'), 'utf8')
  let replaced = 0
  const fixtureSource = source.replace(/('(?:darwin-arm64|darwin-x64|linux-x64|linux-arm64|win32-x64)'): '[^']*'/g, (_, key) => { replaced += 1; return `${key}: '${pin}'` })
  assert.equal(replaced, PLATFORMS.length, 'the fixture sets every pin')
  const fixture = path.join(root, `pinned-${++n}`, 'index.mjs')
  await fs.mkdir(path.dirname(fixture), { recursive: true })
  await fs.writeFile(fixture, fixtureSource)
  return import(pathToFileURL(fixture).href)
}
const loadPinned = () => loadWithPins('0'.repeat(64))
const loadPlaceholders = () => loadWithPins('not-released-yet')

test('the release pin: all five platforms at v0.2.0 of AutoByteus/autobyteus-tailscale, each the SHA-256 of that release\'s archive', async () => {
  const module = await load()
  assert.equal(module.PROGRAM_VERSION, '0.2.0')
  assert.deepEqual(Object.keys(module.PROGRAM_SHA256).sort(), [...PLATFORMS].sort())
  for (const platformName of PLATFORMS) assert.match(module.PROGRAM_SHA256[platformName], /^[0-9a-f]{64}$/, platformName)
})

test('without an override, install downloads the pinned release\'s archive for its platform (the release URL and file name)', { skip: !PLATFORMS.includes(platform) }, async () => {
  delete process.env.AUTOBYTEUS_TAILSCALE_PROGRAM_URL
  const module = await loadPinned()
  const fetched = recordFetch()
  try {
    await assert.rejects(module.default.install(ctxOf()), /Could not download the network program: HTTP 404\./)
  } finally { fetched.restore() }
  assert.deepEqual(fetched.urls, [`${RELEASE}/${archiveName}`])
  await assert.rejects(fs.access(path.join(ctxOf().dir, 'installation.json')))
})

test('a placeholder pin (the package before the program release) refuses install clearly and downloads nothing', async () => {
  delete process.env.AUTOBYTEUS_TAILSCALE_PROGRAM_URL
  const module = await loadPlaceholders()
  assert.ok(Object.values(module.PROGRAM_SHA256).every((value) => !/^[0-9a-f]{64}$/.test(value)), 'no pin')
  const progress = []
  const fetched = recordFetch()
  try {
    await assert.rejects(module.default.install(ctxOf([], progress)), /The network program 0\.2\.0 is not released yet, so Tailscale cannot be installed\. Nothing was downloaded\./)
  } finally { fetched.restore() }
  assert.deepEqual(fetched.urls, [])
  assert.deepEqual(progress, [])
  await assert.rejects(fs.access(path.join(ctxOf().dir, 'program')))
})

test('install from a developer folder: SHA256SUMS, a download with its percent, the checksum, the binary only', async () => {
  const progress = []
  await part.install(ctxOf([], progress))
  assert.ok(progress.some((p) => /^Downloading the network program · \d+ of \d+ MB$/.test(p.message) && p.percent === 100), JSON.stringify(progress))
  assert.deepEqual(progress.at(-1), { message: 'Checking the network program', percent: null })
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(ctxOf().dir, 'installation.json'), 'utf8')), { programVersion: '0.2.0', binary })
  assert.deepEqual(await fs.readdir(path.join(ctxOf().dir, 'program')), [binary])
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(ctxOf().dir, 'program', binary))).mode & 0o111, 0o111)
})

test('a download that does not match its checksum installs nothing', async () => {
  sums = `${'0'.repeat(64)}  ${archiveName}\n`
  await assert.rejects(part.install(ctxOf()), /does not match its checksum .* Nothing was installed\./)
  await assert.rejects(fs.access(path.join(ctxOf().dir, 'installation.json')))
})

test('start runs the program with its state, the node\'s caller socket and port 8000; the card says the approved text for each state', async () => {
  await part.install(ctxOf())
  // CR-T5-005: installed and not started (Off): the app's approved wording, not "starting".
  assert.deepEqual(await part.status(ctxOf()), { ready: false, message: 'Tailscale is installed but turned off on this node.' })
  await part.start(ctxOf())
  const [args] = await programCalls()
  const parsed = JSON.parse(args.slice('args '.length))
  assert.deepEqual([parsed[0], parsed[1], parsed[4], parsed[5], parsed[6], parsed[7]],
    ['--state-dir', path.join(ctxOf().dir, 'state'), '--caller-socket', '/tmp/made-up-caller.sock', '--listen-port', '8000'])
  const card = async (state) => { await fs.writeFile(process.env.FAKE_PROGRAM_STATE, state); return part.status(ctxOf()) }
  assert.deepEqual(await card('notJoined'), { ready: false, message: 'Not on your Tailscale network yet. Sign in with Tailscale below.', needsSetup: true })
  assert.deepEqual(await card('waitingApproval'), { ready: false, message: 'Waiting for approval in your Tailscale admin console.', needsSetup: false })
  assert.deepEqual(await card('expired'), { ready: false, message: 'Your Tailscale sign-in expired. Sign in again.', needsSetup: false })
  assert.deepEqual(await card('signedOut'), { ready: false, message: 'Signed out of Tailscale. Sign in again.', needsSetup: false })
  assert.deepEqual(await card('unreachable'), { ready: false, message: 'Tailscale can’t be reached from this computer. Trying again by itself.', needsSetup: false })
  assert.deepEqual(await card('joined'), { ready: true, message: 'Connected to your Tailscale network as home-mac.', needsSetup: false })
  const status = await part.actions.status(ctxOf())
  assert.deepEqual(status, { state: 'joined', machine: { name: 'home-mac', ip: '100.88.10.10', id: 'nMe', account: 'alex@example.com' }, message: 'Connected to your Tailscale network as home-mac.' })
  assert.equal((await part.actions.machines(ctxOf()))[0].id, 'nStudio')
  assert.deepEqual(await part.actions.relay(ctxOf()), { port: 41234, credential: 'made-up-relay-credential' })
})

test('sign-in links and auth keys reach the page and the program, never the log', async () => {
  const logs = []
  await part.install(ctxOf(logs))
  await part.start(ctxOf(logs))
  assert.deepEqual(await part.actions.signIn(ctxOf(logs)), { loginUrl: LINK })
  await assert.rejects(part.actions.useAuthKey(ctxOf(logs), { json: { key: 'tskey-auth-made-up-wrong' } }),
    { message: 'Tailscale did not accept that auth key: it may be mistyped, used or expired. Make a new one in the admin console under Settings → Keys.' })
  await assert.rejects(part.actions.useAuthKey(ctxOf(logs), { json: { key: ' ' } }), /Paste an auth key first/)
  const joined = await part.actions.useAuthKey(ctxOf(logs), { json: { key: GOOD_KEY } })
  assert.equal(joined.state, 'joined')
  const left = await part.actions.leave(ctxOf(logs))
  assert.deepEqual(left, { state: 'notJoined', message: 'Not on your Tailscale network yet. Sign in with Tailscale below.',
    lastMachine: { name: 'home-mac', ip: '100.88.10.10', account: 'alex@example.com' } })
  const text = logs.join('\n')
  assert.ok(!text.includes('login.tailscale.com') && !text.includes('tskey-'), text)
  assert.ok(logs.includes('join: auth key used (the key itself is never logged)') && logs.includes('leave: this machine left the private network'))
})

test('a program that stops is started again with its state; what it printed is logged without links or keys', async () => {
  process.env.FAKE_PROGRAM_CRASH = path.join(root, 'crashed-once')
  const logs = []
  await part.install(ctxOf(logs))
  await assert.rejects(part.start(ctxOf(logs)))
  await waitFor(async () => (await programCalls()).filter((line) => line.startsWith('args ')).length === 2)
  await waitFor(async () => (await part.status(ctxOf())).message === 'Not on your Tailscale network yet. Sign in with Tailscale below.')
  const crash = logs.find((line) => line.startsWith('program stopped unexpectedly (exit 3)'))
  assert.ok(crash, logs.join('\n'))
  assert.equal(crash, 'program stopped unexpectedly (exit 3): visit <link> with <auth key>')
})

test('a stop during start leaves no program running; without the node\'s socket the start says so', async (t) => {
  await part.install(ctxOf())
  // The start is held at its state folder, before the program is launched.
  const { mkdir } = fs
  let holding = false, goOn
  const held = new Promise((resolve) => { goOn = resolve })
  const state = path.join(ctxOf().dir, 'state')
  t.mock.method(fs, 'mkdir', async (folder, options) => { if (folder === state) { holding = true; await held } return mkdir(folder, options) })
  const starting = part.start(ctxOf())
  await waitFor(() => holding)
  // While the start is in progress: starting.
  assert.deepEqual(await part.status(ctxOf()), { ready: false, message: 'Starting the network program…' })
  await part.stop(ctxOf())
  goOn()
  await starting.catch(() => undefined)
  // CR-T5-005: the stop won: off, not "starting" (the app's approved wording for an installed extension that is off).
  assert.deepEqual(await part.status(ctxOf()), { ready: false, message: 'Tailscale is installed but turned off on this node.' })
  await assert.rejects(part.start(ctxOf([], [], null)), /does not give Tailscale its connection socket\. Update AutoByteus\./)
})

test('the Windows archive: the binary is read from a .zip, stored or deflated', async () => {
  const { fileFromZip } = await load()
  const zip = (entries) => {
    const locals = []; const centrals = []; let offset = 0
    for (const { name, data, method } of entries) {
      const body = method === 8 ? deflateRawSync(data) : data
      const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26)
      const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42)
      locals.push(local, Buffer.from(name), body); centrals.push(central, Buffer.from(name)); offset += 30 + name.length + body.length
    }
    const directory = Buffer.concat(centrals)
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, directory, end])
  }
  const bytes = zip([{ name: 'README.md', data: Buffer.from('readme'), method: 0 }, { name: 'autobyteus-tailscale.exe', data: Buffer.from('MZ program bytes'.repeat(20)), method: 8 }])
  assert.equal(fileFromZip(bytes, 'autobyteus-tailscale.exe').toString(), 'MZ program bytes'.repeat(20))
  assert.equal(fileFromZip(bytes, 'README.md').toString(), 'readme')
  assert.equal(fileFromZip(bytes, 'missing'), null)
})

test('the package packs with the contract layout; it provides the private-network role on every node', async () => {
  const { packExtension } = await import('../scripts/pack.mjs')
  const { readTarGz } = await import('../scripts/lib/tar-gz.mjs')
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'private-network-tailscale-pack-'))
  const packed = await packExtension('private-network-tailscale', { outDir: out })
  const files = readTarGz(await fs.readFile(packed.file))
  assert.deepEqual([...files.keys()].sort(), ['extension.json', 'server/index.mjs', 'ui/index.html'])
  const description = JSON.parse(files.get('extension.json'))
  assert.equal(description.offeredOn, 'every-node')
  assert.equal(description.provides, 'private-network')
  assert.deepEqual(description.platforms, ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'])
})

test('the page sends the sign-in link only to AutoByteus as openUrl, and logs nothing', async () => {
  const page = await fs.readFile(path.resolve('private-network-tailscale/ui/index.html'), 'utf8')
  assert.ok(page.includes("parent.postMessage({ openUrl: loginUrl }, '*')"))
  assert.ok(!/console\.(log|info|warn|error)/.test(page), 'the page logs nothing')
  for (const call of ['status', 'machines', 'signIn', 'useAuthKey', 'leave']) assert.ok(page.includes(`call('${call}'`), call)
})

// CR-T5-006: the page's own script, run with a minimal stand-in for the frame (a scripted bridge, a fake root element,
// timers the test drives): a machine that joins while the page is open appears without reopening it.
test('the open page follows the network while joined: a machine that joins appears; a hidden page waits, then refreshes when shown', async () => {
  const { runInNewContext } = await import('node:vm')
  const html = await fs.readFile(path.resolve('private-network-tailscale/ui/index.html'), 'utf8')
  const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'))
  const machine = (name, ip, online = true) => ({ name, ip, id: `n-${name}`, account: 'alex@example.com', sharedBy: null, online })
  let machines = [machine('studio', '100.88.20.20')]
  const calls = []
  const intervals = []
  const listeners = { window: [], document: [] }
  const root = { innerHTML: '' }
  const parent = {
    postMessage(message) {
      if (!message.call) return
      calls.push(message.call)
      const output = message.call === 'status'
        ? { state: 'joined', machine: { name: 'home-mac', ip: '100.88.10.10', id: 'nMe', account: 'alex@example.com' }, message: 'Connected.' }
        : message.call === 'machines' ? machines : null
      queueMicrotask(() => listeners.window.forEach((fn) => fn({ source: parent, data: { id: message.id, ok: true, output } })))
    },
  }
  const document = {
    hidden: false,
    getElementById: (id) => (id === 'root' ? root : null),
    documentElement: { getBoundingClientRect: () => ({ height: 100 }), lang: 'en' },
    body: {},
    addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.document.push(fn) },
  }
  runInNewContext(script, {
    document, parent, queueMicrotask, Promise, Object, String, Math, Error, JSON, Array,
    addEventListener: (type, fn) => { if (type === 'message') listeners.window.push(fn) },
    setInterval: (fn, ms) => { intervals.push({ fn, ms, cleared: false }); return intervals.length },
    clearInterval: (handle) => { if (intervals[handle - 1]) intervals[handle - 1].cleared = true },
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} },
    NodeFilter: { SHOW_TEXT: 4 },
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
  const tick = async () => { for (const timer of intervals.filter((t) => !t.cleared)) timer.fn(); await settle() }
  await settle()
  assert.ok(root.innerHTML.includes('studio') && !root.innerHTML.includes('nas-box'), 'the first list')
  const live = intervals.filter((t) => !t.cleared)
  assert.deepEqual(live.map((t) => t.ms), [15000], 'while joined: one refresh every 15 s')

  machines = [machine('studio', '100.88.20.20', false), machine('nas-box', '100.88.30.30')]
  await tick()
  assert.ok(root.innerHTML.includes('nas-box'), 'a machine that joined while the page is open is listed')
  assert.ok(root.innerHTML.includes('100.88.30.30'))

  // Hidden: the interval asks nothing; shown again: the page refreshes at once.
  document.hidden = true
  machines = [...machines, machine('pi', '100.88.40.40')]
  const asked = calls.length
  await tick()
  assert.equal(calls.length, asked, 'a hidden page asks nothing')
  document.hidden = false
  listeners.document.forEach((fn) => fn())
  await settle()
  assert.ok(root.innerHTML.includes('pi'), 'shown again: refreshed at once')
  assert.ok(intervals.filter((t) => !t.cleared).length === 1, 'still one interval')
})


test('autobyteus-737: an update with the same program version keeps the program and the tailnet state, and downloads nothing', async () => {
  delete process.env.AUTOBYTEUS_TAILSCALE_PROGRAM_URL
  const module = await loadPinned()
  // The data folder an installed package left (ctx.dir survives an update): its program, the record of it, and state/.
  const dir = path.join(root, 'same-program-update', 'data')
  await fs.mkdir(path.join(dir, 'program'), { recursive: true })
  await fs.mkdir(path.join(dir, 'state'), { recursive: true })
  await fs.writeFile(path.join(dir, 'program', 'autobyteus-tailscale'), 'made-up program bytes')
  await fs.writeFile(path.join(dir, 'installation.json'), JSON.stringify({ programVersion: module.PROGRAM_VERSION, binary: 'autobyteus-tailscale' }))
  await fs.writeFile(path.join(dir, 'state', 'tailscaled.state'), 'made-up tailnet membership')
  const logs = []
  const fetched = recordFetch()
  try {
    await module.default.install({ ...ctxOf(logs), dir })
  } finally { fetched.restore() }
  assert.deepEqual(fetched.urls, [])
  assert.equal(await fs.readFile(path.join(dir, 'state', 'tailscaled.state'), 'utf8'), 'made-up tailnet membership')
  assert.equal(await fs.readFile(path.join(dir, 'program', 'autobyteus-tailscale'), 'utf8'), 'made-up program bytes')
  assert.ok(logs.includes(`install: network program ${module.PROGRAM_VERSION} already here; kept`))
})

test('autobyteus-737 AC-016: the update from 1.0.0 downloads the renamed program 0.2.0, replaces autobyteus-network and keeps state/', async () => {
  // The data folder 1.0.0 left: program 0.1.0 as autobyteus-network, its record, and the tailnet membership.
  const dir = path.join(root, 'update-from-1.0.0', 'data')
  await fs.mkdir(path.join(dir, 'program'), { recursive: true })
  await fs.mkdir(path.join(dir, 'state'), { recursive: true })
  await fs.writeFile(path.join(dir, 'program', 'autobyteus-network'), 'the 0.1.0 program')
  await fs.writeFile(path.join(dir, 'installation.json'), JSON.stringify({ programVersion: '0.1.0', binary: 'autobyteus-network' }))
  await fs.writeFile(path.join(dir, 'state', 'tailscaled.state'), 'made-up tailnet membership')
  // The renamed program 0.2.0 from the developer folder (this test's scripted program), as the release will serve it.
  await part.install({ ...ctxOf(), dir })
  assert.deepEqual(await fs.readdir(path.join(dir, 'program')), [binary])
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'installation.json'), 'utf8')), { programVersion: '0.2.0', binary })
  assert.equal(await fs.readFile(path.join(dir, 'state', 'tailscaled.state'), 'utf8'), 'made-up tailnet membership')
})

