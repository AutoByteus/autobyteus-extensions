// The Your VPN extension's server part (id `private-network-own-vpn`, contract version 2, `networkKind: "routed"`,
// autobyteus-736 C-2) against a stand-in for core's `ctx.hostNetwork`: the VPNs this computer is connected to, as core
// reads them. Every address here is made up.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { checkDescription } from '../scripts/lib/extension-package.mjs'

const WG = { interface: 'wg0', address: '10.77.0.2', range: '10.77.0.0/24', acceptedRanges: ['10.77.0.0/24'] }
const UTUN = { interface: 'utun4', address: '10.9.0.4', range: '10.9.0.0/24', acceptedRanges: ['10.9.0.0/24'] }
const NO_RANGE = { interface: 'utun7', address: '10.66.0.9', range: null, acceptedRanges: ['10.66.0.9/32'] }
const facts = ({ interface: name, address, range }) => ({ address, range, interface: name })

let root, n = 0, part, ctx, vpns, changes, logs
const load = async () => (await import(`${pathToFileURL(path.resolve('private-network-own-vpn/server/index.mjs')).href}?test=${++n}`)).default
const choice = async () => JSON.parse(await fs.readFile(path.join(ctx.dir, 'choice.json'), 'utf8'))

beforeEach(async () => {
  root ??= await fs.mkdtemp(path.join(os.tmpdir(), 'private-network-own-vpn-'))
  part = await load()
  vpns = []
  changes = 0
  logs = []
  ctx = {
    dir: path.join(root, `case-${n}`, 'data'),
    platform: 'darwin-arm64',
    log: (line) => logs.push(line),
    hostNetwork: { vpns: async () => vpns, changed: () => { changes += 1 } },
  }
  await part.install(ctx)
})
after(async () => { if (root) await fs.rm(root, { recursive: true, force: true }) })

test('the description: contract version 2, a routed private-network provider that needs the host network, on every node', async () => {
  const description = checkDescription(JSON.parse(await fs.readFile('private-network-own-vpn/extension.json', 'utf8')), 'own-vpn')
  assert.equal(description.contractVersion, 2)
  assert.equal(description.provides, 'private-network')
  assert.equal(description.networkKind, 'routed')
  assert.equal(description.needsHostNetwork, true)
  assert.equal(description.offeredOn, 'every-node')
  assert.equal(description.name, 'Your VPN')
  assert.equal(description.translations['zh-CN'].name, '你的 VPN')
  assert.deepEqual(description.platforms, ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'])
  // A routed kind needs contract version 2 and the private-network role.
  assert.throws(() => checkDescription({ ...description, contractVersion: 1 }, 'v1'), /networkKind, needsHostNetwork/)
  assert.throws(() => checkDescription({ ...description, provides: undefined }, 'no role'), /networkKind/)
  assert.throws(() => checkDescription({ ...description, networkKind: 'overlay' }, 'kind'), /networkKind/)
})

test('the package packs with the contract layout and downloads nothing', async () => {
  const { packExtension } = await import('../scripts/pack.mjs')
  const { readTarGz } = await import('../scripts/lib/tar-gz.mjs')
  const out = path.join(root, 'pack')
  const packed = await packExtension('private-network-own-vpn', { outDir: out })
  assert.deepEqual([...readTarGz(await fs.readFile(packed.file)).keys()].sort(), ['extension.json', 'server/index.mjs', 'ui/index.html'])
  const server = await fs.readFile('private-network-own-vpn/server/index.mjs', 'utf8')
  assert.ok(!/fetch\(|node:child_process|node:https?['"]|node:net['"]|node:os['"]/.test(server), 'no download, program or interface reading')
})

test('turned off: the card says so; on with no VPN: not ready, no VPN found', async () => {
  assert.deepEqual(await part.status(ctx), { ready: false, message: 'Your VPN is installed but turned off on this node.', needsSetup: true })
  await part.start(ctx)
  assert.deepEqual(await part.status(ctx), { ready: false, message: 'No VPN found on this computer. Connect your VPN app.', needsSetup: true })
  const status = await part.actions.status(ctx, { json: null, bytes: null })
  assert.deepEqual(status, {
    state: 'notJoined', message: 'No VPN found on this computer. Connect your VPN app.', machine: null, chosen: null, network: null,
    view: { state: 'noVpn' },
  })
})

test('one VPN is offered; Use stores it by its network, tells core, and the node uses it', async () => {
  await part.start(ctx)
  vpns = [WG]
  const offered = await part.actions.status(ctx)
  assert.equal(offered.state, 'notJoined')
  assert.equal(offered.message, 'Connected to a VPN at 10.77.0.2. Use it in Nodes → Private network.')
  assert.deepEqual(offered.view, { state: 'found', offers: [facts(WG)] })

  const used = await part.actions.useNetwork(ctx, { json: { address: '10.77.0.2' }, bytes: null })
  assert.equal(changes, 1, 'core re-reads admission at once')
  assert.deepEqual(await choice(), { range: '10.77.0.0/24', last: facts(WG) })
  assert.deepEqual(used, {
    state: 'joined', message: 'Using your VPN: 10.77.0.2 on 10.77.0.0/24.', machine: null,
    chosen: { range: '10.77.0.0/24' }, network: facts(WG),
    view: { state: 'using', vpn: facts(WG), alsoConnected: [] },
  })
  // Contract 6: set up once a VPN is chosen.
  assert.deepEqual(await part.status(ctx), { ready: true, message: 'Using your VPN: 10.77.0.2 on 10.77.0.0/24.', needsSetup: false })
})

test('a VPN that does not say its network is stored by its address', async () => {
  await part.start(ctx)
  vpns = [NO_RANGE]
  const used = await part.actions.useNetwork(ctx, { json: { address: '10.66.0.9' } })
  assert.deepEqual(await choice(), { address: '10.66.0.9', last: facts(NO_RANGE) })
  assert.equal(used.message, 'Using your VPN: 10.66.0.9.')
  assert.deepEqual(used.chosen, { address: '10.66.0.9' })
})

test('Use with an address that is not a connected VPN changes nothing', async () => {
  await part.start(ctx)
  vpns = [WG]
  await assert.rejects(part.actions.useNetwork(ctx, { json: { address: '192.168.1.20' } }), /Your VPN app is not connected on this computer\./)
  await assert.rejects(part.actions.useNetwork(ctx, { json: null }), /not connected/)
  await assert.rejects(fs.access(path.join(ctx.dir, 'choice.json')))
  assert.equal(changes, 0)
})

test('the VPN app disconnects: not ready, the last facts kept; it reconnects on another interface: in use again by itself', async () => {
  await part.start(ctx)
  vpns = [WG]
  await part.actions.useNetwork(ctx, { json: { address: WG.address } })
  vpns = []
  const off = await part.actions.status(ctx)
  assert.equal(off.state, 'unreachable')
  assert.equal(off.message, 'Your VPN app is not connected on this computer.')
  assert.deepEqual(off.chosen, { range: '10.77.0.0/24' }, 'the choice is kept')
  assert.equal(off.network, null)
  assert.deepEqual(off.view, { state: 'vpnOff', previous: '10.77.0.0/24', vpn: facts(WG) })

  // macOS numbers utun anew, and the address may differ: the same network is the same choice.
  const back = { ...WG, interface: 'utun6', address: '10.77.0.3' }
  vpns = [back]
  const again = await part.actions.status(ctx)
  assert.equal(again.state, 'joined')
  assert.deepEqual(again.network, facts(back))
  assert.deepEqual(await choice(), { range: '10.77.0.0/24', last: facts(back) }, 'the page shows the new facts')
})

test('status reads at the same time after the VPN came back on another interface all answer, and leave one choice file', async () => {
  await part.start(ctx)
  vpns = [WG]
  await part.actions.useNetwork(ctx, { json: { address: WG.address } })
  const back = { ...WG, interface: 'utun9' }
  vpns = [back]
  const answers = await Promise.all(Array.from({ length: 8 }, () => part.actions.status(ctx)))
  for (const answer of answers) assert.equal(answer.state, 'joined')
  assert.deepEqual(await choice(), { range: '10.77.0.0/24', last: facts(back) })
  assert.deepEqual((await fs.readdir(ctx.dir)).sort(), ['choice.json'], 'no temporary file is left')
})

test('a different VPN connected: offered, never used silently', async () => {
  await part.start(ctx)
  vpns = [WG]
  await part.actions.useNetwork(ctx, { json: { address: WG.address } })
  vpns = [UTUN]
  const changed = await part.actions.status(ctx)
  assert.equal(changed.state, 'notJoined')
  assert.equal(changed.network, null)
  assert.equal(changed.message,
    'The VPN this node used (10.77.0.0/24) is not connected. A different VPN is connected at 10.9.0.4: choose it in Nodes → Private network.')
  assert.deepEqual(changed.view, { state: 'changed', previous: '10.77.0.0/24', offers: [facts(UTUN)] })
  assert.deepEqual((await choice()).range, '10.77.0.0/24')
})

test('several VPNs: offered together; the one in use lists the others as also connected', async () => {
  await part.start(ctx)
  vpns = [WG, UTUN]
  assert.equal((await part.actions.status(ctx)).message, 'Connected to 2 VPNs. Choose one in Nodes → Private network.')
  const used = await part.actions.useNetwork(ctx, { json: { address: UTUN.address } })
  assert.deepEqual(used.view, { state: 'using', vpn: facts(UTUN), alsoConnected: [facts(WG)] })
})

test('Stop using forgets the choice and tells core; a choice file this part did not write counts as none', async () => {
  await part.start(ctx)
  vpns = [WG]
  await part.actions.useNetwork(ctx, { json: { address: WG.address } })
  const stopped = await part.actions.stopUsing(ctx)
  assert.equal(changes, 2)
  assert.equal(stopped.chosen, null)
  assert.equal(stopped.view.state, 'found')
  await assert.rejects(fs.access(path.join(ctx.dir, 'choice.json')))

  await fs.writeFile(path.join(ctx.dir, 'choice.json'), '{"range": 7}')
  assert.equal((await part.actions.status(ctx)).chosen, null)
  await fs.writeFile(path.join(ctx.dir, 'choice.json'), 'not json')
  assert.equal((await part.actions.status(ctx)).chosen, null)
})

test('an AutoByteus that gives no host network: the card asks for an update', async () => {
  await part.start(ctx)
  delete ctx.hostNetwork
  assert.deepEqual(await part.status(ctx), { ready: false, message: 'This AutoByteus does not give Your VPN this computer’s network. Update AutoByteus.', needsSetup: true })
  await assert.rejects(part.actions.status(ctx), /Update AutoByteus/)
})

// The page's own script, run with a minimal stand-in for the frame (a scripted bridge, a fake root element, timers the
// test drives).
test('the page: the facts in use, a VPN that connects while it is open, Stop using, and an extension turned off', async () => {
  const html = await fs.readFile(path.resolve('private-network-own-vpn/ui/index.html'), 'utf8')
  assert.ok(!/console\.(log|info|warn|error)/.test(html), 'the page logs nothing')
  const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'))
  const calls = []
  let open = 0
  const intervals = []
  const listeners = { window: [], document: [] }
  let turnedOff = false
  const stop = { listeners: [], addEventListener(type, fn) { if (type === 'click' && !this.listeners.includes(fn)) this.listeners.push(fn) } }
  const root = { innerHTML: '' }
  await part.start(ctx)
  vpns = []
  const parent = {
    postMessage(message) {
      if (!message.call) return
      calls.push(message.call)
      open += 1
      const answer = turnedOff
        ? Promise.reject(new Error('private-network-own-vpn is turned off on this node.'))
        : part.actions[message.call](ctx, { json: message.input, bytes: null })
      answer.then(
        (output) => listeners.window.forEach((fn) => fn({ source: parent, data: { id: message.id, ok: true, output } })),
        (error) => listeners.window.forEach((fn) => fn({ source: parent, data: { id: message.id, ok: false, error: error.message } })),
      ).finally(() => { open -= 1 })
    },
  }
  const document = {
    hidden: false,
    getElementById: (id) => (id === 'root' ? root : id === 'stop' && root.innerHTML.includes('id="stop"') ? stop : null),
    documentElement: { getBoundingClientRect: () => ({ height: 100 }), lang: 'en' },
    body: {},
    addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.document.push(fn) },
  }
  runInNewContext(script, {
    document, parent, queueMicrotask, Promise, Object, String, Math, Error, JSON, Array,
    addEventListener: (type, fn) => { if (type === 'message') listeners.window.push(fn) },
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} },
    NodeFilter: { SHOW_TEXT: 4 },
  })
  /** Until the page has the answer to every call it made. */
  const settle = async () => {
    const deadline = Date.now() + 5_000
    do {
      assert.ok(Date.now() < deadline, 'a call of the page was not answered')
      await new Promise((resolve) => setTimeout(resolve, 5))
    } while (open > 0)
  }
  const tick = async () => { for (const timer of intervals) timer.fn(); await settle() }
  await settle()
  assert.ok(root.innerHTML.includes('No VPN found on this computer.'))
  assert.deepEqual(intervals.map((t) => t.ms), [3000])

  vpns = [WG]
  await tick()
  assert.ok(root.innerHTML.includes('Connected to a VPN at 10.77.0.2.'), 'a VPN that connects while the page is open appears')
  assert.ok(root.innerHTML.includes('Not in use yet.'))

  await part.actions.useNetwork(ctx, { json: { address: WG.address } })
  vpns = [WG, UTUN]
  await tick()
  assert.ok(root.innerHTML.includes('This computer on your VPN') && root.innerHTML.includes('wg0'))
  assert.ok(root.innerHTML.includes('Nodes on 10.77.0.0/24 can reach this node.'))
  assert.ok(root.innerHTML.includes('Also connected: 10.9.0.4 (10.9.0.0/24).'))

  // Hidden: the interval asks nothing.
  document.hidden = true
  const asked = calls.length
  await tick()
  assert.equal(calls.length, asked, 'a hidden page asks nothing')
  document.hidden = false

  await stop.listeners[0]()
  await settle()
  assert.ok(calls.includes('stopUsing'))
  await assert.rejects(fs.access(path.join(ctx.dir, 'choice.json')))
  assert.ok(root.innerHTML.includes('Connected to 2 VPNs.'))

  turnedOff = true
  await tick()
  assert.ok(root.innerHTML.includes('Your VPN is installed but turned off on this node.'))
  assert.ok(!root.innerHTML.includes('class="error"'))
})
