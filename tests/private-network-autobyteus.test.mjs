// The AutoByteus VPN extension's server part (id `private-network-autobyteus`, contract 9 §4, `provides:
// "private-network"`, `ownerRun`, autobyteus-945, 951) and its page. The part against a scripted program: a real archive and SHA256SUMS served from
// local files and HTTP (the developer override), whose binary is a small Node script speaking the program's protocol
// (JSON lines on stdin/stdout, a `ready` event first; README of AutoByteus/autobyteus-tailscale). Every name, address,
// code and key here is made up.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { packTarGz } from '../scripts/lib/tar-gz.mjs'
import { checkDescription } from '../scripts/lib/extension-package.mjs'

const CODE = 'abvpn_MADEUPJOINCODE234567'
/** Shaped like a WireGuard key, plainly not one. */
const KEY = `${'A'.repeat(43)}=`
/** Stands for the drawing of a phone's code, which no log may hold. */
const DRAWING = 'MADEUPDRAWNROWS'
const PASSWORD = 'made-up-password'
const PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs'); const readline = require('node:readline');
const log = (line) => fs.appendFileSync(process.env.FAKE_PROGRAM_LOG, line + '\\n');
log('args ' + JSON.stringify(process.argv.slice(2)));
process.on('exit', () => log('exit'));
if (process.env.FAKE_PROGRAM_CANNOT_START) process.exit(3);
if (process.env.FAKE_PROGRAM_CRASH && !fs.existsSync(process.env.FAKE_PROGRAM_CRASH)) {
  fs.writeFileSync(process.env.FAKE_PROGRAM_CRASH, 'crashed');
  process.stderr.write('could not use ${CODE} with ${KEY}\\n'); process.exit(3);
}
const stateFile = process.env.FAKE_PROGRAM_STATE;
const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return { page: { state: 'new' }, status: { state: 'notJoined' } } } };
const write = (state) => fs.writeFileSync(stateFile, JSON.stringify(state));
const role = (status) => ({ message: '', machine: null, range: '10.94.0.0/24', problem: null, ...status });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
setTimeout(() => send({ event: 'ready', result: { version: '0.2.0' } }), 30);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, action, input } = JSON.parse(line); log('action ' + action + ' ' + JSON.stringify(input ?? null));
  const ok = (result) => send({ id, ok: true, result });
  const becomes = (state) => { write(state); ok(state.page); send({ event: 'changed' }) };
  if (action === 'localHost') return ok({});
  if (action === 'page') return ok(read().page);
  if (action === 'status') return ok(role(read().status));
  if (action === 'machines') return ok([{ name: 'Laptop', ip: '10.94.0.2', id: 'dev_1', account: null, sharedBy: null, online: true }]);
  if (action === 'relay') return ok({ port: 41234, credential: 'made-up-relay-credential' });
  if (action === 'start') return becomes({ page: { state: 'server', problem: null, devices: [] }, status: { state: 'joined', server: { name: 'Home Mac', here: true, port: 51820 } } });
  if (action === 'join') return input.code === '${CODE}'
    ? becomes({ page: { state: 'member', server: 'Home Mac', answers: true }, status: { state: 'joined', server: { name: 'Home Mac', here: false, port: 51820 } } })
    : ok({ refused: 'CODE_WRONG' });
  if (action === 'leave') return becomes({ page: { state: 'new' }, status: { state: 'notJoined' } });
  if (action === 'addComputer') return ok({ id: 'c_1', code: '${CODE}', expiresAt: '2026-01-01T00:30:00Z' });
  if (action === 'makeFile') return ok({ fileName: 'tablet.conf', content: 'PrivateKey = ${KEY}' });
  if (action === 'addPhone') return input.device === 'dev_gone' ? ok({ refused: 'NO_DEVICE' })
    : ok({ device: 'dev_2', expiresAt: '2026-01-01T00:30:00Z', qr: ['${DRAWING}'] });
  if (action === 'phones') return ok([{ device: 'dev_2', name: 'Pixel', state: 'connected' }]);
  if (action === 'namePhone') return ok({});
  if (action === 'remove') return input.device === 'dev_2' ? ok(read().page) : ok({ refused: 'NO_DEVICE' });
  if (action === 'setAddress' || action === 'retry') return ok(read().page);
  send({ id, ok: false, error: { code: 'FAILED', message: 'That did not work.' } });
});
`

const platform = `${process.platform}-${process.arch === 'x64' ? 'x64' : process.arch}`
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']
const binary = process.platform === 'win32' ? 'autobyteus-vpn.exe' : 'autobyteus-vpn'
const archiveName = `autobyteus-vpn-0.2.0-${platform}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`
const archive = packTarGz([{ name: binary, data: Buffer.from(PROGRAM), mode: 0o755 }, { name: 'README.md', data: Buffer.from('readme') }])
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const HOST = { name: 'Home Mac', runsInContainer: false, inWindowsApp: false, localNetwork: { id: 'gw_made_up', address: '192.168.1.20' } }
/** The real timer, so that a test can wait while the part's own timers are mocked. */
const realTimeout = setTimeout
/**
 * Download first, then fake the timers. Node's HTTP client clears its idle timer with the global clearTimeout, so a
 * download while setTimeout is faked leaves a real timer behind that can later fire on a collected connection and fail
 * the whole file after its tests ("Cannot destructure property 'socket' of 'parser.deref(...)'"). Node 22.24 shows it
 * and 22.23 does not, so every version refuses it here.
 */
const realFetch = globalThis.fetch
const fetchWithRealTimers = (...args) => {
  assert.ok(setTimeout === realTimeout, 'a download while setTimeout is faked: install first, then t.mock.timers.enable')
  return realFetch(...args)
}

let server, base, root, programLog, part, n = 0, sums
let logs, removed, added, connected, host
const ctxOf = (progress = []) => ({
  dir: path.join(root, 'data'), platform, log: (line) => logs.push(line), progress: (p) => progress.push(p),
  privateNetwork: {
    callerSocketPath: '/tmp/made-up-caller.sock', nodePort: 29695,
    host: () => host(), deviceRemoved: async (device) => { removed.push(device) },
    phoneAdded: async (device) => { added.push(device) }, connectedPhones: async () => connected,
  },
})
const load = async () => (await import(`${pathToFileURL(path.resolve('private-network-autobyteus/server/index.mjs')).href}?test=${++n}`))
const calls = async () => (await fs.readFile(programLog, 'utf8').catch(() => '')).split('\n').filter(Boolean)
const actions = async () => (await calls()).filter((line) => line.startsWith('action ')).map((line) => line.slice('action '.length))
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => realTimeout(r, 20)) } throw new Error('timed out') }
const lastKnown = async () => JSON.parse(await fs.readFile(path.join(ctxOf().dir, 'last-known.json'), 'utf8').catch(() => 'null'))
const programIs = (page, status) => fs.writeFile(process.env.FAKE_PROGRAM_STATE, JSON.stringify({ page, status }))
const serverStatus = (extra = {}) => ({ state: 'joined', server: { name: 'Home Mac', here: true, port: 51820, ...extra } })
const card = async () => {
  const answer = await part.status(ctxOf())
  return { ready: answer.ready, message: answer.message, zh: answer.messageTranslations?.['zh-CN'] ?? null, needsSetup: answer.needsSetup }
}
const installAndStart = async () => { await part.install(ctxOf()); await part.start(ctxOf()) }

before(async () => {
  globalThis.fetch = fetchWithRealTimers
  server = http.createServer((request, response) => {
    if (request.url === '/SHA256SUMS') response.end(sums)
    else if (request.url === `/${archiveName}`) { response.setHeader('content-length', archive.length); response.end(archive) }
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { globalThis.fetch = realFetch; server.close() })
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'private-network-autobyteus-test-'))
  programLog = path.join(root, 'program.log')
  process.env.FAKE_PROGRAM_LOG = programLog
  process.env.FAKE_PROGRAM_STATE = path.join(root, 'state.json')
  delete process.env.FAKE_PROGRAM_CRASH
  delete process.env.FAKE_PROGRAM_CANNOT_START
  sums = `${sha(archive)}  ${archiveName}\n`
  process.env.AUTOBYTEUS_VPN_PROGRAM_URL = base
  logs = []
  removed = []
  added = []
  connected = []
  host = async () => HOST
  await fs.mkdir(ctxOf().dir, { recursive: true })
  part = (await load()).default
})
afterEach(async () => { await part.stop(ctxOf()); delete process.env.AUTOBYTEUS_VPN_PROGRAM_URL })

const RELEASE = 'https://github.com/AutoByteus/autobyteus-tailscale/releases/download/vpn-v0.2.0'
/** Records every fetch and answers 404, so nothing leaves this computer. */
const recordFetch = () => {
  const original = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => { urls.push(String(url)); return new Response(null, { status: 404 }) }
  return { urls, restore: () => { globalThis.fetch = original } }
}
/** The package's own source with every program pin set to `pin`; it counts the five pins it set. */
const loadWithPins = async (pin) => {
  const source = await fs.readFile(path.resolve('private-network-autobyteus/server/index.mjs'), 'utf8')
  let replaced = 0
  const fixtureSource = source.replace(/('(?:darwin-arm64|darwin-x64|linux-x64|linux-arm64|win32-x64)'): '[^']*'/g, (_, key) => { replaced += 1; return `${key}: '${pin}'` })
  assert.equal(replaced, PLATFORMS.length, 'the fixture sets every pin')
  const fixture = path.join(root, `pinned-${++n}`, 'index.mjs')
  await fs.mkdir(path.dirname(fixture), { recursive: true })
  await fs.writeFile(fixture, fixtureSource)
  return import(pathToFileURL(fixture).href)
}

test('the description: ownerRun needs contract 6 and the private-network role', async () => {
  const description = JSON.parse(await fs.readFile(path.resolve('private-network-autobyteus/extension.json'), 'utf8'))
  assert.deepEqual(checkDescription(description, 'here'), description)
  assert.equal(description.ownerRun, true)
  assert.throws(() => checkDescription({ ...description, contractVersion: 5 }, 'here'), /ownerRun/)
  assert.throws(() => checkDescription({ ...description, provides: 'computer-engine' }, 'here'), /ownerRun/)
  assert.throws(() => checkDescription({ ...description, ownerRun: 'yes' }, 'here'), /ownerRun/)
})

// An AutoByteus takes a package only of a contract version it lists. Releases through 1.5.21-beta.13 list 1 to 8 and
// have no `ctx.privateNetwork.phoneAdded`, so there this package has to read "Needs a newer AutoByteus".
test('an AutoByteus that reads contract versions up to 8 does not take this package: it declares 9', async () => {
  const { contractVersion } = JSON.parse(await fs.readFile(path.resolve('private-network-autobyteus/extension.json'), 'utf8'))
  assert.equal(contractVersion, 9)
  assert.equal([1, 2, 3, 4, 5, 6, 7, 8].includes(contractVersion), false)
})

test('a placeholder pin (the package before the program release) refuses install clearly and downloads nothing', async () => {
  delete process.env.AUTOBYTEUS_VPN_PROGRAM_URL
  const module = await loadWithPins('not-released-yet')
  const progress = []
  const fetched = recordFetch()
  try {
    await assert.rejects(module.default.install(ctxOf(progress)), /The network program 0\.2\.0 is not released yet, so AutoByteus VPN cannot be installed\. Nothing was downloaded\./)
  } finally { fetched.restore() }
  assert.deepEqual(fetched.urls, [])
  assert.deepEqual(progress, [])
  await assert.rejects(fs.access(path.join(ctxOf().dir, 'program')))
})

test('the release pin: all five platforms at v0.2.0 of the VPN program, each the SHA-256 of that release\'s archive', async () => {
  const module = await load()
  assert.equal(module.PROGRAM_VERSION, '0.2.0')
  assert.deepEqual(Object.keys(module.PROGRAM_SHA256).sort(), [...PLATFORMS].sort())
  for (const platformName of PLATFORMS) assert.match(module.PROGRAM_SHA256[platformName], /^[0-9a-f]{64}$/, platformName)
})

test('without an override, install downloads the pinned release\'s archive for its platform', { skip: !PLATFORMS.includes(platform) }, async () => {
  delete process.env.AUTOBYTEUS_VPN_PROGRAM_URL
  const module = await loadWithPins('0'.repeat(64))
  const fetched = recordFetch()
  try {
    await assert.rejects(module.default.install(ctxOf()), /Could not download the network program: HTTP 404\./)
  } finally { fetched.restore() }
  assert.deepEqual(fetched.urls, [`${RELEASE}/${archiveName}`])
})

test('install from a developer folder: the checksum, the binary only, its percent', async () => {
  const progress = []
  await part.install(ctxOf(progress))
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

test('start runs the program with its state folder and the caller socket, and tells it about this computer', async () => {
  await installAndStart()
  const [args] = await calls()
  assert.deepEqual(JSON.parse(args.slice('args '.length)), ['--state-dir', path.join(ctxOf().dir, 'state'), '--caller-socket', '/tmp/made-up-caller.sock'])
  await waitFor(async () => (await actions()).includes(`localHost ${JSON.stringify(HOST)}`))
  assert.ok(logs.includes('program 0.2.0 started'), logs.join('\n'))
})

test('the card says one line for each condition, in both languages, with ready and needsSetup', async () => {
  await installAndStart()
  assert.deepEqual(await card(), { ready: false, message: '', zh: null, needsSetup: true })
  const server = async (problem, status = serverStatus()) => { await programIs({ state: 'server', problem, devices: [] }, status); return card() }
  assert.deepEqual(await server(null), { ready: true, message: 'The VPN runs on this computer.', zh: 'VPN 正在这台电脑上运行。', needsSetup: false })
  assert.deepEqual(await server('domainRefused'), { ready: true, message: 'The VPN runs on this computer.', zh: 'VPN 正在这台电脑上运行。', needsSetup: false })
  assert.deepEqual(await server('domainUnreachable'), { ready: true, message: 'The VPN runs on this computer.', zh: 'VPN 正在这台电脑上运行。', needsSetup: false })
  assert.deepEqual(await server('portInUse'), { ready: false, message: 'The VPN is not running.', zh: 'VPN 未运行。', needsSetup: false })
  assert.deepEqual(await server('noAddress'), { ready: false, message: 'The VPN needs this computer’s internet address.', zh: 'VPN 需要这台电脑的公网地址。', needsSetup: false })
  assert.deepEqual(await server('anotherNetwork'), { ready: false, message: 'Devices can’t reach this computer.', zh: '设备无法连接到这台电脑。', needsSetup: false })
  assert.deepEqual(await server('addressChanged'), { ready: false, message: 'Devices can’t find this computer.', zh: '设备找不到这台电脑。', needsSetup: false })
  const member = async (answers) => {
    await programIs({ state: 'member', server: 'Cloud server', answers }, { state: answers ? 'joined' : 'unreachable', server: { name: 'Cloud server', here: false, port: 51820 } })
    return card()
  }
  assert.deepEqual(await member(true), { ready: true, message: 'On the VPN of Cloud server.', zh: '已加入 Cloud server 的 VPN。', needsSetup: false })
  assert.deepEqual(await member(false), { ready: false, message: 'Cloud server does not answer.', zh: 'Cloud server 没有响应。', needsSetup: false })
  await programIs({ state: 'starting' }, { state: 'unreachable' })
  assert.deepEqual(await card(), { ready: false, message: 'Starting…', zh: '正在启动…', needsSetup: false })
})

test('the role: the program\'s status with the card\'s line, and its other answers unchanged', async () => {
  await installAndStart()
  await programIs({ state: 'server', problem: 'noAddress', devices: [] }, serverStatus({ devices: ['Laptop'] }))
  assert.deepEqual(await part.actions.status(ctxOf()), { state: 'joined', message: 'The VPN needs this computer’s internet address.', machine: null,
    range: '10.94.0.0/24', problem: null, server: { name: 'Home Mac', here: true, port: 51820, devices: ['Laptop'] } })
  assert.equal((await part.actions.machines(ctxOf()))[0].id, 'dev_1')
  assert.deepEqual(await part.actions.relay(ctxOf()), { port: 41234, credential: 'made-up-relay-credential' })
  assert.deepEqual(await part.actions.phones(ctxOf()), [{ device: 'dev_2', name: 'Pixel', state: 'connected' }])
  assert.deepEqual(await part.actions.namePhone(ctxOf(), { json: { device: 'dev_2', name: 'Pixel 9' } }), {})
  const asked = await actions()
  assert.ok(asked.includes('namePhone {"device":"dev_2","name":"Pixel 9"}'), asked.join('\n'))
})

test('a phone\'s code from the page: the node is told before the page has it, and nothing of the answer is logged', async () => {
  await installAndStart()
  assert.deepEqual(await part.actions.addPhone(ctxOf(), { json: { extra: 'ignored' } }), { device: 'dev_2', expiresAt: '2026-01-01T00:30:00Z', qr: [DRAWING] })
  assert.deepEqual(added, ['dev_2'])
  await part.actions.addPhone(ctxOf(), { json: { device: 'dev_2' } })
  assert.deepEqual(added, ['dev_2', 'dev_2'])
  assert.deepEqual(await part.actions.addPhone(ctxOf(), { json: { device: 'dev_gone' } }), { refused: 'NO_DEVICE' })
  assert.equal(added.length, 2, 'a refusal is no code')
  const asked = await actions()
  assert.ok(asked.includes('addPhone {}') && asked.includes('addPhone {"device":"dev_2"}'), asked.join('\n'))
  const text = logs.join('\n')
  for (const part of [DRAWING, 'dev_2', '2026-01-01T00:30:00Z']) assert.ok(!text.includes(part), `${part} logged:\n${text}`)
  assert.ok(logs.includes('addPhone: done') && logs.includes('addPhone: refused (NO_DEVICE)'), text)

  const untellable = { ...ctxOf(), privateNetwork: { ...ctxOf().privateNetwork, phoneAdded: async () => { throw new Error('the node is starting') } } }
  await assert.rejects(part.actions.addPhone(untellable, { json: {} }), /the node is starting/)
})

test('the page\'s answer: on a server, this computer\'s name and whether AutoByteus on each phone is connected', async () => {
  await installAndStart()
  const devices = [{ id: 'dev_1', kind: 'computer', name: 'Laptop', state: 'connected' }, { id: 'dev_2', kind: 'phone', name: 'Pixel', state: 'connected' },
    { id: 'dev_3', kind: 'phone', name: 'Galaxy', state: 'away' }]
  await programIs({ state: 'server', problem: null, devices }, serverStatus())
  connected = ['dev_2']
  assert.deepEqual(await part.actions.page(ctxOf()), { state: 'server', problem: null, node: 'Home Mac',
    devices: [devices[0], { ...devices[1], paired: true }, { ...devices[2], paired: false }] })
  await programIs({ state: 'member', server: 'Cloud server', answers: true }, { state: 'joined' })
  assert.deepEqual(await part.actions.page(ctxOf()), { state: 'member', server: 'Cloud server', answers: true })
})

test('turning off and removing name what they end, also while off; a computer with no connected device asks nothing', async () => {
  await installAndStart()
  await programIs({ state: 'server', problem: null, devices: [] }, serverStatus())
  let answer = await part.status(ctxOf())
  assert.equal(answer.turnOffWarning, undefined)
  assert.equal(answer.removeWarning, undefined)
  await programIs({ state: 'server', problem: null, devices: [] }, serverStatus({ devices: ['Laptop', 'Pixel 9', 'Office PC'] }))
  answer = await part.status(ctxOf())
  assert.deepEqual(answer.turnOffWarning, { text: 'The VPN ends for every device: Laptop, Pixel 9 and Office PC. When you turn it on again, no device needs a new code.',
    translations: { 'zh-CN': '所有设备的 VPN 都会断开：Laptop、Pixel 9、Office PC。重新打开后，设备无需新的加入码。' } })
  assert.equal(answer.removeWarning.text, 'The VPN ends for every device: Laptop, Pixel 9 and Office PC. To use it again, you add each one again.')
  await part.stop(ctxOf())
  const off = await part.status(ctxOf())
  assert.equal(off.message, 'Off: the VPN is stopped.')
  assert.equal(off.messageTranslations['zh-CN'], '已关闭：VPN 已停止。')
  assert.equal(off.needsSetup, false)
  assert.equal(off.removeWarning.translations['zh-CN'], '所有设备的 VPN 都会结束：Laptop、Pixel 9、Office PC。以后再使用时，需要重新添加每台设备。')
})

test('a joined computer: Remove says it leaves; off, the card says only Off; leaving forgets it', async () => {
  await installAndStart()
  assert.deepEqual(await part.actions.join(ctxOf(), { json: { code: CODE } }), { state: 'member', server: 'Home Mac', answers: true })
  await waitFor(async () => (await lastKnown())?.role === 'member')
  const answer = await part.status(ctxOf())
  assert.equal(answer.removeWarning.text, 'This computer leaves the VPN of Home Mac. To come back, it needs a new code.')
  assert.equal(answer.turnOffWarning, undefined)
  await part.stop(ctxOf())
  assert.equal((await part.status(ctxOf())).message, 'Off.')
  await part.start(ctxOf())
  await part.actions.leave(ctxOf())
  await waitFor(async () => (await lastKnown()) === null)
  await part.stop(ctxOf())
  assert.deepEqual(await card(), { ready: false, message: 'Off.', zh: '已关闭。', needsSetup: true })
})

test('the page\'s actions: only their own fields reach the program; refusals are answers; nothing secret is logged', async () => {
  await installAndStart()
  assert.deepEqual(await part.actions.join(ctxOf(), { json: { code: 'abvpn_WRONG', extra: 'ignored' } }), { refused: 'CODE_WRONG' })
  await part.actions.start(ctxOf(), { json: { port: 51821, address: 'vpn.example.com' } })
  assert.equal((await part.actions.addComputer(ctxOf(), { json: {} })).code, CODE)
  assert.equal((await part.actions.makeFile(ctxOf(), { json: { name: 'Tablet' } })).fileName, 'tablet.conf')
  const domainUpdate = { provider: 'strato', user: 'alex', password: PASSWORD }
  await part.actions.setAddress(ctxOf(), { json: { address: 'vpn.example.com', port: 51820, domainUpdate } })
  await part.actions.retry(ctxOf())
  const asked = await actions()
  for (const line of ['join {"code":"abvpn_WRONG"}', 'start {"port":51821,"address":"vpn.example.com"}', 'addComputer {}', 'makeFile {"name":"Tablet"}',
    `setAddress {"address":"vpn.example.com","port":51820,"domainUpdate":${JSON.stringify(domainUpdate)}}`, 'retry null']) {
    assert.ok(asked.includes(line), `${line}\n${asked.join('\n')}`)
  }
  // start and setAddress tell the program about the computer first.
  for (const action of ['start ', 'setAddress ']) {
    const at = asked.findIndex((line) => line.startsWith(action))
    assert.ok(asked.slice(0, at).some((line) => line.startsWith('localHost ')), asked.join('\n'))
  }
  const text = logs.join('\n')
  for (const secret of [CODE, 'abvpn_WRONG', PASSWORD, KEY, 'vpn.example.com']) assert.ok(!text.includes(secret), `${secret} logged:\n${text}`)
  assert.ok(logs.includes('join: refused (CODE_WRONG)') && logs.includes('setAddress: done'), text)
})

test('removing a device ends the access its phone got over the VPN, before it leaves the VPN', async () => {
  await installAndStart()
  await part.actions.remove(ctxOf(), { json: { device: 'dev_2' } })
  assert.deepEqual(removed, ['dev_2'])
  assert.ok((await actions()).includes('remove {"device":"dev_2"}'))
})

test('the node is asked again soon while it cannot say yet, then every minute', async (t) => {
  await part.install(ctxOf())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let asked = 0
  host = async () => { asked += 1; if (asked === 1) throw new Error('the node is starting'); return HOST }
  await part.start(ctxOf())
  await waitFor(() => asked === 1)
  t.mock.timers.tick(2_000)
  await waitFor(async () => asked === 2 && (await actions()).filter((line) => line.startsWith('localHost ')).length === 1)
  await new Promise((r) => realTimeout(r, 100))
  t.mock.timers.tick(59_999)
  assert.equal(asked, 2)
  t.mock.timers.tick(1)
  await waitFor(() => asked === 3)
  t.mock.timers.reset()
})

test('a program that stops by itself is started again; what it wrote is logged without codes or keys', async () => {
  process.env.FAKE_PROGRAM_CRASH = path.join(root, 'crashed')
  await part.install(ctxOf())
  await assert.rejects(part.start(ctxOf()), /The network program stopped \(exit 3\)\./)
  await waitFor(async () => (await calls()).filter((line) => line.startsWith('args ')).length === 2)
  await waitFor(async () => (await part.status(ctxOf())).needsSetup === true && (await part.status(ctxOf())).message === '')
  const text = logs.join('\n')
  assert.ok(text.includes('could not use <code> with <key>'), text)
  assert.ok(!text.includes(CODE) && !text.includes(KEY), text)
})

test('a program that cannot start: the card says why, not "Not set up", and however often it is asked one retry waits', async (t) => {
  process.env.FAKE_PROGRAM_CANNOT_START = '1'
  await part.install(ctxOf())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await assert.rejects(part.start(ctxOf()), /The network program stopped \(exit 3\)\./)
  const answer = await part.status(ctxOf())
  assert.deepEqual([answer.ready, answer.message, answer.needsSetup ?? false], [false, 'The network program stopped (exit 3).', false])
  // The page and the node ask while it cannot start: each question tries it once.
  for (let i = 0; i < 3; i += 1) await assert.rejects(part.actions.page(ctxOf()), /exit 3/)
  const launches = async () => (await calls()).filter((line) => line.startsWith('args ')).length
  assert.equal(await launches(), 4)
  // Four launches failed; only the last one's retry (15 s) waits. The 1 s, 2 s and 5 s ones before it are gone.
  t.mock.timers.tick(14_999)
  await new Promise((r) => realTimeout(r, 500))
  assert.equal(await launches(), 4)
  t.mock.timers.tick(1)
  await waitFor(async () => (await launches()) === 5)
  t.mock.timers.reset()
})

test('stop ends the program; a stop during a start wins and no action starts it again', async () => {
  await part.install(ctxOf())
  const starting = part.start(ctxOf())
  await part.stop(ctxOf())
  await starting
  await assert.rejects(part.actions.page(ctxOf()), /AutoByteus VPN is turned off on this node\./)
  assert.equal((await part.status(ctxOf())).message, 'Off.')
  await part.start(ctxOf())
  await part.stop(ctxOf())
  await waitFor(async () => (await calls()).filter((line) => line === 'exit').length === (await calls()).filter((line) => line.startsWith('args ')).length)
})

test('without the program the card says it is missing', async () => {
  const answer = await part.status(ctxOf())
  assert.equal(answer.message, 'The network program is missing. Remove AutoByteus VPN and install it again.')
  assert.equal(answer.ready, false)
})

// The page's own scripts, run with a minimal stand-in for the frame: scripted actions and a fake root.
const openPage = async (page, locale = 'en', { actions = {}, open, fields = {} } = {}) => {
  const scripts = await Promise.all(['texts.js', 'phone.js', 'page.js'].map((name) => fs.readFile(path.resolve('private-network-autobyteus/ui', name), 'utf8')))
  const listeners = []
  const on = { click: [], keydown: [] }
  const posted = []
  const calls = []
  const answers = { page: () => page(), ...actions }
  /** What the page sends comes from its own realm: kept as plain values of this one. */
  const plain = (value) => JSON.parse(JSON.stringify(value))
  const root = { innerHTML: '', querySelectorAll: () => [], contains: () => false, addEventListener: (type, fn) => on[type]?.push(fn) }
  const parent = {
    postMessage(message) {
      if (!message.call) { if (!message.resize) posted.push(plain(message)); return }
      if (message.call !== 'page') calls.push(plain([message.call, message.input]))
      queueMicrotask(async () => {
        const output = await answers[message.call](message.input)
        const data = output instanceof Error ? { id: message.id, ok: false, error: output.message } : { id: message.id, ok: true, output }
        listeners.forEach((fn) => fn({ source: parent, data }))
      })
    },
  }
  const documentElement = { getBoundingClientRect: () => ({ height: 100 }), lang: 'en' }
  runInNewContext(scripts.join('\n'), {
    parent, queueMicrotask, Intl,
    document: { getElementById: (id) => (id === 'root' ? root : fields[id] ?? null), documentElement, activeElement: null },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn) },
    setInterval: () => 0, setTimeout: () => 0, ResizeObserver: class { observe() {} },
  })
  const settle = () => new Promise((resolve) => realTimeout(resolve, 20))
  const say = async (data) => { listeners.forEach((fn) => fn({ source: parent, data })); await settle() }
  await say({ locale, ...(open ? { open } : {}) })
  return {
    html: () => root.innerHTML,
    text: () => root.innerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '),
    posted,
    calls,
    /** The page asks again, as it does every 2 seconds. */
    again: () => say({ locale }),
    press: async (id, dataset = {}) => {
      on.click.forEach((fn) => fn({ target: { matches: () => false, closest: () => ({ id, dataset }) } }))
      await settle()
    },
    escape: async () => {
      on.keydown.forEach((fn) => fn({ key: 'Escape', target: { id: '' } }))
      await settle()
    },
  }
}
const serverPage = (extra) => ({ state: 'server', address: '203.0.113.7', addressKind: 'ip', port: 51820, domainUpdate: null,
  localAddress: '192.168.1.20', placement: 'home', onMac: false, portProven: false, problem: null, devices: [], lastCode: null, ...extra })
/** The "Change the port" link among the port's instructions, as the page offers it now. */
const portButton = (page) => /class="link inline" id="(\w+)"/.exec(page.html())?.[1]

test('on a Mac the port note says what macOS may ask, and the help says where to allow it', async () => {
  const note = {
    en: ['The first device that connects shows that it works. This Mac may then ask whether “autobyteus-vpn” may accept incoming connections. Click Allow.',
      'On this Mac, look in System Settings → Network → Firewall → Options: “autobyteus-vpn” must be allowed.', 'Check that the rule says UDP, not TCP.'],
    'zh-CN': ['第一台设备连接成功，就说明端口已开放。这台 Mac 届时可能会询问是否允许“autobyteus-vpn”接受传入网络连接。请点按“允许”。',
      '在这台 Mac 上，查看“系统设置 → 网络 → 防火墙 → 选项”：必须允许“autobyteus-vpn”。', '请检查规则中是 UDP，而不是 TCP。'],
  }
  for (const [locale, [sentences, help, first]] of Object.entries(note)) {
    const mac = await openPage(() => serverPage({ onMac: true }), locale)
    assert.ok(mac.text().includes(sentences), mac.text())
    assert.ok(!mac.text().includes(help), 'the help is closed at first')
    await mac.press('help')
    const open = mac.text()
    assert.ok(open.includes(help) && open.indexOf(help) < open.indexOf(first), 'the Mac’s line stands first')
  }

  const elsewhere = await openPage(() => serverPage())
  await elsewhere.press('help')
  assert.ok(elsewhere.text().includes('The first device that connects shows that it works.'))
  assert.ok(!elsewhere.text().includes('autobyteus-vpn'), elsewhere.text())

  // Once a device has connected from outside, the note is gone, on a Mac too.
  const proven = await openPage(() => serverPage({ onMac: true, portProven: true }))
  assert.ok(!proven.text().includes('autobyteus-vpn'), proven.text())
})

// ------------------------------------------------------------------------------------- a phone on the page (UIS-001, 002)

const LATER = '2999-01-01T00:00:00Z'
const madeCode = (device, extra = {}) => ({ device, expiresAt: LATER, qr: ['101', '010', '111'], ...extra })
/** As the program lists a phone: one that connected once has been seen. */
const phoneRow = (state, paired = false, extra = {}) => ({ id: 'dev_p', kind: 'phone', name: 'Phone', state, paired,
  lastSeenAt: state === 'new' ? null : '2026-01-01T00:00:00Z', ...extra })

test('Add a phone: one code with its app, the page notices the phone by itself and leads on', async () => {
  let devices = []
  const page = await openPage(() => serverPage({ devices, node: 'Home Mac' }), 'en', { actions: { addPhone: () => { devices = [phoneRow('new')]; return madeCode('dev_p') } } })
  assert.ok(page.text().includes('Open UDP port 51820'), 'the port note, before a phone is added')
  await page.press('addPhone')
  assert.deepEqual(page.calls, [['addPhone', null]])
  const shown = page.text()
  for (const words of ['Step 1 of 2', 'Put the phone on your VPN', 'Scan with WireGuard', 'Install the free WireGuard app on the phone.',
    'In it, tap + and scan this code. Any name will do.', 'Turn on its switch. Another VPN on the phone turns off.', 'Waiting for the phone…',
    'UDP port 51820 may still be closed: no device has come in from outside yet.', 'The phone doesn’t connect?']) assert.ok(shown.includes(words), `${words}\n${shown}`)
  // The rows of the code are one drawing with 4 modules of white around it, and a text stands for it.
  assert.ok(page.html().includes('viewBox="-4 -4 11 11"') && page.html().includes('aria-label="QR code for the WireGuard app"'), page.html())
  assert.ok(page.html().includes('d="M0 0h1v1h-1zM2 0h1v1h-1zM1 1h1v1h-1zM0 2h3v1h-3z"'), page.html())
  // The phone that has not connected is no device yet, and the panel stands where the two buttons were.
  assert.ok(shown.includes('No devices yet.') === false && !shown.includes('Add a computer') && !shown.includes('Not connected yet'), shown)
  assert.ok(!shown.includes('Open UDP port 51820'), 'the panel says it: once on the page')

  devices = [phoneRow('connected')]
  await page.again()
  assert.ok(page.text().includes('✓ The phone is on your VPN.'), page.text())
  await page.press('phoneNext')
  assert.deepEqual(page.posted.filter((message) => message.openPage), [{ openPage: 'phoneSetup' }])
  devices = [phoneRow('away')]
  await page.again()
  assert.ok(page.text().includes('The phone left your VPN. Turn on its switch in WireGuard.'), page.text())
  devices = [phoneRow('connected', true, { name: 'Pixel 9' })]
  await page.again()
  assert.ok(page.text().includes('✓ Pixel 9 is connected to Home Mac.') && page.text().includes('Add another phone'), page.text())
  devices = [phoneRow('away', true, { name: 'Pixel 9' })]
  await page.again()
  assert.ok(page.text().includes('✓ Pixel 9 is connected to Home Mac.'), 'a panel that said Connected stays so')
  await page.press('closePhone')
  assert.ok(!page.text().includes('is connected to') && page.text().includes('Add a computer'), page.text())
})

test('a phone\'s code that ran out, or could not be made', async () => {
  let devices = []
  let answer = () => { devices = [phoneRow('new')]; return madeCode('dev_p', { expiresAt: '2026-01-01T00:00:00Z' }) }
  const page = await openPage(() => serverPage({ devices }), 'en', { actions: { addPhone: () => answer() } })
  await page.press('addPhone')
  assert.ok(page.text().includes('The code expired.') && page.text().includes('New code'), page.text())
  answer = () => new Error('the node is starting')
  await page.press('newPhoneCode')
  assert.ok(page.text().includes('That did not work. Try again.') && !page.text().includes('the node is starting'), page.text())
  answer = () => { devices = [phoneRow('new')]; return madeCode('dev_p') }
  await page.press('newPhoneCode')
  assert.ok(page.text().includes('Waiting for the phone…'), page.text())
  // Gone from the list, as the program drops a code that ran out.
  devices = []
  await page.again()
  assert.ok(page.text().includes('The code expired.'), page.text())
  await page.escape()
  assert.ok(!page.text().includes('The code expired.'), page.text())
})

test('a phone\'s New code opens in its row; an answer asked before it says nothing about it', async () => {
  let devices = [phoneRow('old', true, { name: 'Pixel 9' })]
  const page = await openPage(() => serverPage({ devices, node: 'Home Mac', portProven: true }), 'en', { actions: { addPhone: () => madeCode('dev_p') } })
  await page.press('renew-dev_p', { renew: 'dev_p' })
  assert.deepEqual(page.calls, [['addPhone', { device: 'dev_p' }]])
  const shown = page.text()
  for (const words of ['New code for Pixel 9', 'In WireGuard on Pixel 9, delete the old entry.', 'Tap + and scan this code. Any name will do.', 'Turn on its switch.']) {
    assert.ok(shown.includes(words), `${words}\n${shown}`)
  }
  assert.ok(!shown.includes('Step 1 of 2') && !shown.includes('may still be closed') && !shown.includes('Add a phone'), shown)
  await page.press('trouble')
  assert.ok(page.text().includes('Check that UDP port 51820 is still open.') && !page.text().includes('Check that the rule says UDP'), page.text())
  devices = [phoneRow('connected', true, { name: 'Pixel 9' })]
  await page.again()
  assert.ok(page.text().includes('✓ Pixel 9 is back on your VPN.'), page.text())
})

test('a phone whose AutoByteus is not connected: its row leads to Phone Setup, and a new code ends on the next step', async () => {
  let devices = [phoneRow('connected')]
  const page = await openPage(() => serverPage({ devices }), 'en', { actions: { addPhone: () => madeCode('dev_p') } })
  await page.press('connect-dev_p', { connect: 'dev_p' })
  assert.deepEqual(page.posted.filter((message) => message.openPage), [{ openPage: 'phoneSetup' }])
  devices = [phoneRow('old')]
  await page.again()
  await page.press('renew-dev_p', { renew: 'dev_p' })
  devices = [phoneRow('connected')]
  await page.again()
  assert.ok(page.text().includes('✓ The phone is on your VPN.') && page.text().includes('Next: connect AutoByteus'), page.text())
  // Removed while its new code stands in its row: there is no row for it any more, so the panel goes and the page's
  // two buttons are back.
  devices = []
  await page.again()
  assert.ok(!page.text().includes('The phone is on your VPN.') && !page.text().includes('The code expired.'), page.text())
  assert.ok(page.text().includes('Add a computer') && page.text().includes('Add a phone'), page.text())
})

test('what Phone Setup asks for opens once, only where the page\'s own button would', async () => {
  const opened = async (extra, open) => {
    const page = await openPage(() => serverPage(extra), 'en', { open, actions: { addPhone: () => madeCode('dev_p') } })
    await page.again()
    return page.calls
  }
  const add = { panel: 'addPhone' }
  assert.deepEqual(await opened({}, add), [['addPhone', null]])
  assert.deepEqual(await opened({ problem: 'addressChanged' }, add), [['addPhone', null]])
  for (const problem of ['portInUse', 'anotherNetwork', 'noAddress']) assert.deepEqual(await opened({ problem }, add), [], problem)
  assert.deepEqual(await opened({ state: 'member', answers: true }, add), [])
  const renew = { panel: 'newCode', device: 'dev_p' }
  assert.deepEqual(await opened({ devices: [phoneRow('old', true)] }, renew), [['addPhone', { device: 'dev_p' }]])
  assert.deepEqual(await opened({ devices: [phoneRow('connected', true)] }, renew), [], 'it scanned one meanwhile')
  assert.deepEqual(await opened({ devices: [] }, renew), [], 'the phone is gone')
})

test('changing the port in a phone\'s panel makes its code anew, and Escape there closes only the port form', async () => {
  let port = 51820
  let devices = []
  const page = await openPage(() => serverPage({ devices, port }), 'en', {
    fields: { port: { value: '51900', focus() {}, select() {} } },
    actions: {
      addPhone: () => { devices = [phoneRow('new')]; return madeCode('dev_p') },
      setAddress: (input) => { port = input.port; return serverPage({ devices, port }) },
    },
  })
  await page.press('addPhone')
  await page.press('portHow')
  assert.ok(page.text().includes('At home: in your router, forward it to this computer, 192.168.1.20.'), page.text())
  await page.press(portButton(page))
  assert.ok(page.text().includes('UDP port') && page.html().includes('id="cancelPort"'), page.text())
  await page.escape()
  assert.ok(!page.html().includes('id="cancelPort"') && page.text().includes('Waiting for the phone…'), page.text())
  await page.press(portButton(page))
  await page.press('savePort')
  assert.deepEqual(page.calls.map(([name]) => name), ['addPhone', 'setAddress', 'addPhone'])
  assert.equal(page.calls[1][1].port, 51900)
  assert.ok(page.text().includes('UDP port 51900 may still be closed') && page.html().includes('id="portHow" aria-expanded="true"'), page.text())
})

/** A phone's panel with "How to open it" open, on a page whose problem and port can change under it. */
const panelWithPortHelp = async (before, { setAddress } = {}) => {
  const now = { problem: before, port: 51820, devices: [] }
  const page = await openPage(() => serverPage(now), 'en', {
    fields: { port: { value: '51900', focus() {}, select() {} } },
    actions: {
      addPhone: () => { now.devices = [phoneRow('new')]; return madeCode('dev_p') },
      setAddress: setAddress ?? ((input) => { Object.assign(now, { port: input.port, problem: now.problem === 'portInUse' ? null : now.problem }); return serverPage(now) }),
    },
  })
  await page.press('addPhone')
  await page.press('portHow')
  return { page, now }
}
/** The form opened in the phone's panel: its own Cancel, and the code still there. */
const formInPanel = (page) => page.html().includes('id="savePort"') && page.html().includes('id="cancelPort"') && page.html().includes('<figure class="qr">')

test('Change the port in a phone\'s panel while the page reports a problem: the form opens there, and saving makes the new code', async () => {
  for (const problem of ['addressChanged', 'domainUnreachable']) {
    const { page } = await panelWithPortHelp(problem)
    await page.press(portButton(page))
    assert.ok(formInPanel(page), `${problem}\n${page.text()}`)
    await page.press('savePort')
    assert.deepEqual(page.calls.map(([name]) => name), ['addPhone', 'setAddress', 'addPhone'], problem)
    assert.ok(page.text().includes('UDP port 51900 may still be closed') && page.html().includes('<figure class="qr">'), `${problem}\n${page.text()}`)
  }

  // While the domain provider refuses the password the program takes no change: the form says so, and the code stays.
  const refused = await panelWithPortHelp('domainRefused', { setAddress: () => ({ refused: 'DOMAIN_REFUSED' }) })
  await refused.page.press(portButton(refused.page))
  assert.ok(formInPanel(refused.page), refused.page.text())
  await refused.page.press('savePort')
  assert.deepEqual(refused.page.calls.map(([name]) => name), ['addPhone', 'setAddress'])
  assert.ok(formInPanel(refused.page) && refused.page.text().includes('The domain provider did not accept the user name or password.'), refused.page.text())
})

test('a problem that comes up while a phone\'s panel is open: a port in use is changed there, on another network it is not offered', async () => {
  const inUse = await panelWithPortHelp(null)
  inUse.now.problem = 'portInUse'
  await inUse.page.again()
  await inUse.page.press(portButton(inUse.page))
  assert.ok(formInPanel(inUse.page), inUse.page.text())
  await inUse.page.press('savePort')
  assert.deepEqual(inUse.page.calls.map(([name]) => name), ['addPhone', 'setAddress', 'addPhone'])
  assert.ok(inUse.page.html().includes('<figure class="qr">'), inUse.page.text())

  // The box's own button is as before: its form opens in the box, in place of the phone's panel.
  inUse.now.problem = 'portInUse'
  await inUse.page.again()
  await inUse.page.press('changePort')
  assert.ok(inUse.page.html().includes('id="savePort"') && inUse.page.html().includes('id="closePanel"') && !inUse.page.html().includes('<figure class="qr">'), inUse.page.text())

  // What is saved on another network would become the computer's home, and no phone is added from there.
  const away = await panelWithPortHelp(null)
  away.now.problem = 'anotherNetwork'
  await away.page.again()
  assert.equal(portButton(away.page), undefined, away.page.text())
  assert.ok(!away.page.text().includes('Change the port') && away.page.html().includes('<figure class="qr">'), away.page.text())
})

test('on a Mac the phone\'s panel says what macOS may ask, and the panel is Chinese in Chinese', async () => {
  let devices = []
  const page = await openPage(() => serverPage({ onMac: true, devices }), 'zh-CN', { actions: { addPhone: () => { devices = [phoneRow('new')]; return madeCode('dev_p') } } })
  await page.press('addPhone')
  await page.press('portHow')
  for (const words of ['第 1 步，共 2 步', '让手机加入你的 VPN', '用 WireGuard 扫描', 'UDP 端口 51820 可能仍未开放', '这台 Mac 届时可能会询问']) {
    assert.ok(page.text().includes(words), `${words}\n${page.text()}`)
  }
})
