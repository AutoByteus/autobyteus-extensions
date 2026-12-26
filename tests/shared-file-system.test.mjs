// Shared File System's server part (id `shared-file-system`, contract version 5, `provides: "shared-file-system"`,
// autobyteus-834) with two computers joined in memory: each has its own folders, a scripted file server (a package
// served through the developer override), scripted system tools (mount, password window, sudo) and real local sockets.
// Nothing is mounted, no password is asked and nothing is downloaded.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import vm from 'node:vm'
import { checkDescription } from '../scripts/lib/extension-package.mjs'
import { packTarGz } from '../scripts/lib/tar-gz.mjs'
import realPart, {
  createSharedFileSystem, helperScript, setupScript, shownCommand, PROGRAM_SHA256, PROGRAM_URL_ENV, TEXT,
} from '../shared-file-system/server/index.mjs'

const PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const fake = path.join(process.env.HOME, 'fake')
const [command, ...args] = process.argv.slice(2)
const read = (name, otherwise) => { try { return JSON.parse(fs.readFileSync(path.join(fake, name), 'utf8')) } catch { return otherwise } }
const note = (file, line) => fs.appendFileSync(path.join(fake, file), line + '\\n')
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
note('calls.log', [command, ...args].join(' '))
if (command === 'check') {
  const folder = args[0].replace(/^~/, process.env.HOME)
  const refused = read('refusals.json', {})[folder]
  if (!path.isAbsolute(folder)) out({ refused: { code: 'notFull' } })
  else if (refused) out({ refused })
  else out({ exists: fs.existsSync(folder), disk: 'BigDisk', freeBytes: 1000, sizeBytes: 2000, volume: 'vol-1' })
} else if (command === 'disks') out(read('disks.json', []))
else if (command === 'look') setTimeout(() => out({ allowed: !fs.existsSync(path.join(fake, 'denied')) }), read('look-takes.json', 0))
else {
  const socket = args[1]
  let input = '', settings = null, last = ''
  const server = net.createServer((connection) => {
    connection.on('error', () => {})
    if (command === 'share') connection.once('data', (data) => note('openings.log', data.toString().split('\\n')[0]))
  })
  const status = () => {
    const state = read('state.json', 'ok')
    if (state === last) return
    last = state
    out({ state, disk: 'BigDisk', mount: '/Volumes/BigDisk', freeBytes: state === 'ok' ? 1000 : 0, sizeBytes: 2000, volume: 'vol-1' })
  }
  fs.rmSync(socket, { force: true })
  process.stdin.on('data', (data) => {
    input += data
    if (settings || !input.includes('\\n')) return
    settings = JSON.parse(input.split('\\n')[0])
    server.listen(socket, () => {
      if (command === 'door') return out({ port: 40000 + (process.pid % 20000) })
      if (args.includes('--make')) fs.mkdirSync(settings.folder, { recursive: true })
      status()
      setInterval(status, 10)
    })
  })
  process.stdin.on('end', () => { server.close(); process.exit(0) })
}
`

const script = (body) => `#!/bin/sh\n${body}\n`
const TOOLS = {
  // macOS: the system's mount list, mount_nfs, umount, the disk service and the password window.
  'mount-list': 'cat "$HOME/fake/mounts" 2>/dev/null; echo "/dev/disk3s1 on / (apfs, local)"',
  mount_nfs: `if [ -f "$HOME/fake/macos-refuses" ]; then
  echo refused >> "$HOME/fake/mounts-refused"; sleep 0.05
  echo "mount_nfs: can't mount $3 onto $4: Operation not permitted" >&2; exit 1
fi
if [ -f "$HOME/fake/mount-fails" ]; then echo "mount_nfs: can't mount $3" >&2; exit 1; fi
echo "$3 on $4 (nfs, nodev, nosuid)" >> "$HOME/fake/mounts"
echo "$2 $3 $4" >> "$HOME/fake/mount-calls"`,
  'umount-mac': `echo "$*" >> "$HOME/fake/umount-calls"
if [ -f "$HOME/fake/umount-blocked" ]; then echo "umount: unmount($2): Operation not permitted" >&2; exit 1; fi
grep -v " on $2 (" "$HOME/fake/mounts" > "$HOME/fake/mounts.new"; mv "$HOME/fake/mounts.new" "$HOME/fake/mounts"`,
  // When the disk service had to take a folder, macOS then refuses AutoByteus its removal and the next mount.
  diskutil: `echo "$*" >> "$HOME/fake/diskutil-calls"
if [ -f "$HOME/fake/diskutil-takes" ]; then sleep 0.3; fi
if [ -f "$HOME/fake/diskutil-fails-once" ]; then rm "$HOME/fake/diskutil-fails-once"; exit 1; fi
if [ -f "$HOME/fake/diskutil-blocked" ]; then echo "Unmount failed for $3" >&2; exit 1; fi
grep -v " on $3 (" "$HOME/fake/mounts" > "$HOME/fake/mounts.new"; mv "$HOME/fake/mounts.new" "$HOME/fake/mounts"
touch "$HOME/fake/macos-refuses"
if [ -f "$HOME/fake/diskutil-lingers" ]; then rm "$HOME/fake/diskutil-lingers"; sleep 1; fi`,
  osascript: `echo "$2" >> "$HOME/fake/osascript-calls"
if [ -f "$HOME/fake/close-password" ]; then rm "$HOME/fake/close-password"; echo "execution error: User canceled. (-128)" >&2; exit 1; fi
commands=$(printf '%s' "$2" | sed 's/^do shell script "//; s/" with prompt .*$//; s# && /usr/sbin/chown [^&]*##')
sh -c "$commands"`,
  // Linux: sudo runs the command as the test's own user; mount and umount keep a mountinfo file.
  sudo: 'if [ "$1" = -n ]; then shift; fi; exec "$@"',
  mount: 'for last; do :; done; eval "source=\\${$(($#-1))}"; echo "36 35 0:31 / $last rw - nfs $source rw" >> "$HOME/fake/mountinfo"; echo "$*" >> "$HOME/fake/mount-calls"',
  umount: 'for last; do :; done; grep -v " $last rw - nfs " "$HOME/fake/mountinfo" > "$HOME/fake/mountinfo.new"; mv "$HOME/fake/mountinfo.new" "$HOME/fake/mountinfo"',
  install: `args=""
while [ $# -gt 0 ]; do case "$1" in -o|-g) shift 2;; *) args="$args '$1'"; shift;; esac; done
eval "exec /usr/bin/install $args"`,
  visudo: 'exit 0',
  sha256sum: 'if [ -x /usr/bin/sha256sum ]; then exec /usr/bin/sha256sum "$@"; else exec /usr/bin/shasum -a 256 "$@"; fi',
}

const FAST = {
  askEveryMs: 40, listEveryMs: 40, disksEveryMs: 40, pageOpenMs: 400, firstReadMs: 2_000, tickMs: 10, reopenMs: 20,
  readyPollMs: 20, lookAgainMs: 30, programStopMs: 1_000, restartMs: 20, restartMaxMs: 40,
}

let base, tools, release, computers, serial = 0

/** `rmdir` is the part's own call, so what macOS does to it is stood in here. */
const { rmdir } = fs
const rmdirOnMacos = async (folder, ...rest) => {
  const refused = (computers ?? []).some((computer) => path.dirname(folder) === computer.host.root
    && fsSync.existsSync(path.join(computer.fake, 'macos-refuses')))
  if (refused) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM', syscall: 'rmdir' })
  return rmdir(folder, ...rest)
}

before(async () => {
  fs.rmdir = rmdirOnMacos
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfs-')))
  tools = path.join(base, 'tools')
  release = path.join(base, 'release')
  await fs.mkdir(tools)
  await fs.mkdir(release)
  for (const [name, body] of Object.entries(TOOLS)) await fs.writeFile(path.join(tools, name), script(body), { mode: 0o755 })
  const archive = packTarGz([{ name: 'autobyteus-file-server', data: Buffer.from(PROGRAM) }])
  const sum = createHash('sha256').update(archive).digest('hex')
  const platforms = ['darwin-arm64', 'linux-x64']
  for (const platform of platforms) await fs.writeFile(path.join(release, `autobyteus-file-server-9.9.9-${platform}.tar.gz`), archive)
  await fs.writeFile(path.join(release, 'SHA256SUMS'), platforms.map((platform) => `${sum}  autobyteus-file-server-9.9.9-${platform}.tar.gz`).join('\n') + '\n')
  process.env[PROGRAM_URL_ENV] = release
})
after(async () => {
  fs.rmdir = rmdir
  delete process.env[PROGRAM_URL_ENV]
  execFileSync('chmod', ['-R', 'u+w', base])
  await fs.rm(base, { recursive: true, force: true })
})
afterEach(async () => {
  for (const computer of computers ?? []) {
    // A test that failed may have left a folder nothing can take away: its stream would then keep the run alive.
    const blocking = ['umount-blocked', 'diskutil-blocked', 'diskutil-takes', 'diskutil-fails-once', 'macos-refuses']
    blocking.push('diskutil-lingers')
    for (const file of blocking) await fs.rm(path.join(computer.fake, file), { force: true })
    await computer.part.stop(computer.ctx)
    await fs.chmod(computer.host.root, 0o755).catch(() => {})
  }
  computers = []
})

/** The owner's computers, joined in memory: questions call the other part, streams join the two programs' sockets. */
function network() {
  const nodes = new Map()
  const streams = new Set()
  const cut = new Set()
  const reach = (from, to) => (cut.has(from) || cut.has(to) ? 'unreachable' : nodes.get(to).on ? null : 'off')
  const join = (from, to, local, far) => {
    const sockets = [net.createConnection(local.socketPath), net.createConnection(far.socketPath)]
    if (far.firstLine) sockets[1].write(`${far.firstLine}\n`)
    sockets[0].pipe(sockets[1])
    sockets[1].pipe(sockets[0])
    let done
    const ended = new Promise((resolve) => { done = resolve })
    const stream = {
      from, to,
      end(reason = 'ended') {
        if (!streams.delete(stream)) return
        for (const socket of sockets) socket.destroy()
        done(reason)
      },
    }
    for (const socket of sockets) socket.on('error', () => stream.end('failed')).on('close', () => stream.end('closed'))
    streams.add(stream)
    return { ended, end: () => stream.end() }
  }
  const drop = (nodeId) => { for (const stream of streams) if (stream.from === nodeId || stream.to === nodeId) stream.end() }
  return {
    nodes,
    streams,
    cut(nodeId) { cut.add(nodeId); drop(nodeId) },
    mend(nodeId) { cut.delete(nodeId) },
    drop,
    of: (nodeId) => ({
      list: async () => [...nodes.values()].filter((node) => node.nodeId !== nodeId).map(({ nodeId: id, name }) => ({ nodeId: id, name })),
      async ask(to, input) {
        const reason = reach(nodeId, to)
        if (reason) return { ok: false, reason }
        const node = nodes.get(to)
        return { ok: true, output: await node.part.fromOwnNode.ask(node.ctx, { nodeId, name: nodes.get(nodeId).name }, input) }
      },
      async open(to, input, local) {
        const reason = reach(nodeId, to)
        if (reason) return { ok: false, reason }
        const node = nodes.get(to)
        const answer = await node.part.fromOwnNode.open(node.ctx, { nodeId, name: nodes.get(nodeId).name }, input)
        if ('refused' in answer) return { ok: false, reason: 'refused', output: answer.refused }
        const connection = join(nodeId, to, local, answer.to)
        answer.joined?.(connection)
        return { ok: true, output: answer.output, connection }
      },
    }),
  }
}

/** One computer with the extension installed. `start()` turns it on. */
async function computer(world, name, { platform = 'darwin-arm64', installed = true } = {}) {
  const id = `c${++serial}`
  const at = path.join(base, id)
  const [data, home, short] = ['data', 'home', 's'].map((part) => path.join(at, part))
  const fake = path.join(home, 'fake')
  const linux = platform.startsWith('linux')
  await fs.mkdir(data, { recursive: true })
  await fs.mkdir(fake, { recursive: true })
  await fs.writeFile(path.join(fake, 'mountinfo'), '')
  const host = {
    root: path.join(at, 'Volumes', 'autobyteus-files'), home, uid: process.getuid(), gid: process.getgid(), user: os.userInfo().username,
    helperDir: path.join(at, 'lib'), sudoers: path.join(at, 'sudoers'), toolPath: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`,
    mountinfo: path.join(fake, 'mountinfo'), sudo: path.join(tools, 'sudo'), osascript: path.join(tools, 'osascript'),
    mount: path.join(tools, 'mount-list'), mountNfs: path.join(tools, 'mount_nfs'), umount: path.join(tools, 'umount-mac'),
    diskutil: path.join(tools, 'diskutil'),
  }
  const logs = []
  const told = []
  const node = { nodeId: id, name, on: false, host, logs, told, at, fake }
  node.part = createSharedFileSystem({ host, limits: FAST })
  node.ctx = {
    dir: data, shortDir: short, platform, log: (line) => logs.push(line), ownNodes: world.of(id),
    sharesChanged: async () => { told.push(await node.part.actions.shares(node.ctx)) },
  }
  if (installed) await node.part.install({ ...node.ctx, progress() {} })
  node.start = async () => {
    node.on = true
    await node.part.start(node.ctx)
  }
  /** Turn off: as the node does it, its streams end with it. */
  node.stop = async () => {
    node.on = false
    world.drop(id)
    await node.part.stop(node.ctx)
  }
  /** The node ends and starts again with the same data: a new part. */
  node.restart = async () => {
    await node.stop()
    node.part = createSharedFileSystem({ host, limits: FAST })
    await node.start()
  }
  node.act = (action, json = {}) => node.part.actions[action](node.ctx, { json })
  node.state = () => node.act('state')
  node.card = () => node.part.status(node.ctx)
  node.read = (file) => fs.readFile(path.join(fake, file), 'utf8').catch(() => '')
  node.json = async (file) => JSON.parse(await fs.readFile(path.join(data, file), 'utf8'))
  node.control = (file, value) => fs.writeFile(path.join(fake, file), JSON.stringify(value))
  node.row = async (of) => (await node.state()).others.find((row) => row.nodeId === of.nodeId)
  world.nodes.set(id, node)
  computers ??= []
  computers.push(node)
  return node
}

async function until(condition, what = 'it') {
  const end = Date.now() + 5_000
  for (;;) {
    const value = await condition()
    if (value) return value
    if (Date.now() > end) assert.fail(`${what} did not happen`)
    await delay(15)
  }
}
const rowState = (node, of, state) => until(async () => (await node.row(of))?.state === state, `${node.name} seeing ${of.name} as ${state}`)
const mounted = async (node, name) => (await node.read('mounts')).includes(` on ${path.join(node.host.root, name)} (`)

/** Two computers that are on, the first sharing `<home>/shared` as `projects`. */
async function sharing(options = {}) {
  const world = network()
  const office = await computer(world, 'Office Mac', options.office)
  const laptop = await computer(world, 'Laptop', options.laptop)
  await office.start()
  await laptop.start()
  const folder = path.join(office.host.home, 'shared')
  await office.act('share', { name: 'projects', folder })
  await until(async () => (await office.state()).share?.state === 'ok', 'sharing')
  return { world, office, laptop, folder }
}

async function connected(options) {
  const made = await sharing(options)
  await rowState(made.laptop, made.office, 'available')
  await made.laptop.act('connect', { nodeId: made.office.nodeId, name: 'projects' })
  await rowState(made.laptop, made.office, 'connected')
  await until(async () => (await made.laptop.json('connections.json').catch(() => [])).length === 1, 'the record')
  return made
}

test('the package is one AutoByteus 5 accepts, and no release is installed without its checksums', async () => {
  const description = JSON.parse(await fs.readFile(new URL('../shared-file-system/extension.json', import.meta.url), 'utf8'))
  assert.equal(checkDescription(description, 'extension.json').provides, 'shared-file-system')
  assert.throws(() => checkDescription({ ...description, contractVersion: 4 }, 'extension.json'), /provides/)
  assert.ok(realPart.fromOwnNode.ask && realPart.fromOwnNode.open)

  const world = network()
  const office = await computer(world, 'Office Mac', { installed: false })
  delete process.env[PROGRAM_URL_ENV]
  try {
    for (const [platform, pin] of Object.entries(PROGRAM_SHA256)) {
      if (!/^[0-9a-f]{64}$/.test(pin)) {
        await assert.rejects(office.part.install({ ...office.ctx, platform, progress() {} }), /is not released yet.*Nothing was downloaded/)
      }
    }
  } finally {
    process.env[PROGRAM_URL_ENV] = release
  }
  const altered = path.join(base, 'altered')
  await fs.cp(release, altered, { recursive: true })
  await fs.appendFile(path.join(altered, 'autobyteus-file-server-9.9.9-darwin-arm64.tar.gz'), 'x')
  process.env[PROGRAM_URL_ENV] = altered
  try {
    await assert.rejects(office.part.install({ ...office.ctx, progress() {} }), /does not match its checksum/)
  } finally {
    process.env[PROGRAM_URL_ENV] = release
  }
})

test('Share says every refusal at once, for the name and for the folder', async () => {
  const { office, laptop } = await sharing()
  await rowState(laptop, office, 'available')
  assert.deepEqual(await laptop.act('share', { name: '', folder: '' }), { refused: { name: { code: 'missing' }, folder: { code: 'missing' } } })
  assert.deepEqual(await laptop.act('share', { name: 'My Files', folder: 'shared' }),
    { refused: { name: { code: 'invalid' }, folder: { code: 'notFull' } } })
  await laptop.control('refusals.json', { [laptop.host.home]: { code: 'containsKeys', path: laptop.host.home, found: '.ssh' } })
  assert.deepEqual(await laptop.act('share', { name: 'projects', folder: '~' }), {
    refused: { name: { code: 'inUse', computer: 'Office Mac' }, folder: { code: 'containsKeys', path: laptop.host.home, found: '.ssh' } },
  })
  assert.deepEqual(await laptop.act('checkFolder', { folder: '~' }),
    { refused: { folder: { code: 'containsKeys', path: laptop.host.home, found: '.ssh' } } })
  assert.deepEqual(await laptop.act('checkFolder', { folder: path.join(laptop.host.home, 'new') }), { exists: false })
  assert.equal((await laptop.state()).share, null)
})

test('the first Share asks for the one step; a closed window changes nothing; Try again goes on to share', async () => {
  const world = network()
  const office = await computer(world, 'Office Mac')
  await office.start()
  await office.control('close-password', true)
  const folder = path.join(office.host.home, 'shared')

  assert.deepEqual(await office.act('share', { name: 'projects', folder: `${folder}/` }), {})
  await until(async () => (await office.state()).step?.state === 'closed', 'the closed window')
  assert.deepEqual((await office.state()).step, { for: 'share', state: 'closed', command: null })
  assert.equal((await office.state()).share, null)
  await assert.rejects(office.act('share', { name: 'other', folder }), /A folder is being shared/)

  await office.act('retryStep')
  await until(async () => (await office.state()).share?.state === 'ok', 'sharing')
  assert.equal((await office.state()).step, null)
  assert.equal((await office.read('osascript-calls')).trim().split('\n').length, 2)
  assert.match(await office.read('osascript-calls'), /with prompt "Shared File System wants to create .*autobyteus-files for your shared folders\." with administrator privileges/)

  const share = (await office.state()).share
  assert.deepEqual(share, {
    name: 'projects', folder, path: path.join(office.host.root, 'projects'), state: 'ok', disk: 'BigDisk',
    mount: '/Volumes/BigDisk', freeBytes: 1000, sizeBytes: 2000, computers: [],
  })
  assert.equal(await fs.readlink(share.path), folder)
  assert.equal((await fs.stat(office.host.root)).mode & 0o777, 0o555)
  assert.equal((await fs.stat(path.join(office.ctx.dir, 'share.json'))).mode & 0o777, 0o600)
  const record = await office.json('share.json')
  assert.deepEqual([record.name, record.folder, record.volume, record.secret.length], ['projects', folder, 'vol-1', 43])
  assert.match(await office.read('calls.log'), /share --socket .*s\.sock --make/)
  // AutoByteus was told before the share was open to others, with the folder and without the secret.
  const told = office.told.at(-1)
  assert.deepEqual(told.shares, [{ from: null, name: 'projects', path: share.path, folder, state: 'starting' }])
  assert.equal(told.skillLinksDir, path.join(office.host.root, '.skills'))
  assert.ok(!office.logs.join('\n').includes(record.secret) && !office.logs.join('\n').includes(folder))
})

test('Cancel at the one step brings the form back', async () => {
  const world = network()
  const office = await computer(world, 'Office Mac')
  await office.start()
  await office.control('close-password', true)
  await office.act('share', { name: 'projects', folder: path.join(office.host.home, 'shared') })
  await until(async () => (await office.state()).step?.state === 'closed', 'the closed window')
  await office.act('cancelStep')
  assert.equal((await office.state()).step, null)
  assert.equal((await office.state()).share, null)
  assert.equal((await office.state()).shareFailure, null)
})

test('a disk macOS refuses is said at the form, and nothing is kept', async () => {
  const world = network()
  const office = await computer(world, 'Office Mac')
  await office.start()
  await office.control('state.json', 'notAllowed')
  const folder = path.join(office.host.home, 'shared')
  assert.deepEqual(await office.act('share', { name: 'projects', folder }), {})
  const state = await until(async () => {
    const now = await office.state()
    return now.shareFailure && !now.busy && now
  }, 'the refusal')
  // With what was typed, so that a page opened again shows it.
  assert.deepEqual([state.share, state.shareFailure], [null, { code: 'notAllowed', disk: 'BigDisk', name: 'projects', folder }])
  await assert.rejects(fs.lstat(path.join(office.host.root, 'projects')), { code: 'ENOENT' })
  await assert.rejects(fs.stat(path.join(office.ctx.dir, 'share.json')), { code: 'ENOENT' })

  await office.control('state.json', 'ok')
  await office.act('share', { name: 'projects', folder })
  await until(async () => (await office.state()).share?.state === 'ok', 'sharing')
  assert.equal((await office.state()).shareFailure, null)
})

test('a folder chosen through a link is shared by its real folder, which AutoByteus is told', async () => {
  const world = network()
  const office = await computer(world, 'Office Mac')
  await office.start()
  const real = path.join(office.host.home, 'real')
  const chosen = path.join(office.host.home, 'chosen')
  await fs.mkdir(real)
  await fs.symlink(real, chosen)

  await office.act('share', { name: 'projects', folder: chosen })
  await until(async () => (await office.state()).share?.state === 'ok', 'sharing')
  assert.equal((await office.act('shares')).shares[0].folder, real)
  assert.equal((await office.json('share.json')).folder, real)
  assert.equal(await fs.readlink(path.join(office.host.root, 'projects')), real)
})

test('another computer lists the share, connects, and both cards say so', async () => {
  const { office, laptop } = await sharing()
  await rowState(laptop, office, 'available')
  assert.deepEqual(await laptop.row(office), {
    nodeId: office.nodeId, computer: 'Office Mac', name: 'projects', path: path.join(laptop.host.root, 'projects'),
    state: 'available', used: false, disk: 'BigDisk', freeBytes: 1000, sizeBytes: 2000, failure: null,
  })
  assert.equal(await mounted(laptop, 'projects'), false, 'nothing connects by itself the first time')

  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  await rowState(laptop, office, 'connected')
  assert.equal((await laptop.row(office)).used, true)
  assert.equal(await mounted(laptop, 'projects'), true)
  const mount = (await laptop.read('mount-calls')).trim().split(' ')
  assert.match(mount[0], /^vers=3,tcp,port=(\d+),mountport=\1,noresvport,locallocks,soft,intr,timeo=100,retrans=2,acregmin=0,acregmax=0,acdirmin=3,acdirmax=3,acrootdirmin=3,acrootdirmax=3,nonegnamecache,dumbtimer$/)
  assert.match(mount[1], /^127\.0\.0\.1:\/[A-Za-z0-9_-]{32}$/)
  assert.equal(mount[2], path.join(laptop.host.root, 'projects'))
  // The storage computer's program is told the account and the door's token before anything else.
  const opening = JSON.parse(await until(() => office.read('openings.log'), 'the opening line'))
  assert.deepEqual(opening, { uid: process.getuid(), gid: process.getgid(), token: mount[1].slice('127.0.0.1:/'.length), system: 'darwin' })
  // The row says "connected" a moment before the record is written and AutoByteus is told.
  await until(() => laptop.told.at(-1)?.shares.length, 'AutoByteus told of the connection')
  assert.deepEqual(await laptop.json('connections.json'), [{ nodeId: office.nodeId, nodeName: 'Office Mac', name: 'projects', ended: false }])
  assert.ok(!laptop.logs.join('\n').includes(opening.token))

  assert.deepEqual(laptop.told.at(-1).shares.map((s) => [s.from.name, s.name, s.path, s.folder]),
    [['Office Mac', 'projects', path.join(laptop.host.root, 'projects'), null]])
  assert.equal((await laptop.act('shares')).shares[0].state, 'connected')
  await until(async () => (await office.state()).share.computers.length === 1, 'the connected computer')
  assert.deepEqual((await office.state()).share.computers, ['Laptop'])

  assert.deepEqual(await office.card(), {
    ready: true, message: 'Sharing projects with your other computers.',
    messageTranslations: { 'zh-CN': '正在与你的其他电脑共享 projects。' },
    turnOffWarning: {
      text: '{node} stops sharing projects. Agents working in that folder get errors until you turn it on again. The files stay where they are.',
      translations: { 'zh-CN': '{node} 会停止共享 projects。在你重新打开之前，在其中工作的智能体会收到错误。文件保持原样。' },
    },
  })
  const card = await laptop.card()
  assert.deepEqual([card.ready, card.message, card.messageTranslations['zh-CN']],
    [true, 'Connected to projects on Office Mac.', '已连接 Office Mac 上的 projects。'])
  assert.equal(card.turnOffWarning.text, '{node} disconnects from projects. Agents working in that folder get errors until you turn it on again. The files stay where they are.')
  assert.equal(card.turnOffWarning.translations['zh-CN'], '{node} 会断开 projects。在你重新打开之前，在其中工作的智能体会收到错误。文件保持原样。')
})

test('the card counts and lists what stops, in both languages', () => {
  assert.equal(TEXT.en.turnOff({ shared: 'projects', connected: ['photos', 'work'] }),
    '{node} stops sharing projects and disconnects from photos and work. Agents working in those folders get errors until you turn it on again. The files stay where they are.')
  assert.equal(TEXT.en.turnOff({ shared: null, connected: ['a', 'b', 'c'] }).split('.')[0], '{node} disconnects from a, b and c')
  assert.equal(TEXT['zh-CN'].turnOff({ shared: 'projects', connected: ['photos'] }),
    '{node} 会停止共享 projects并断开 photos。在你重新打开之前，在其中工作的智能体会收到错误。文件保持原样。')
})

test('a name has one folder here: another computer’s, or the own share’s, is refused until it is free', async () => {
  const { world, office, laptop } = await connected()
  // A computer that has asked nobody yet cannot know that the name is taken; one that has, refuses it.
  const mini = await computer(world, 'Mini')
  await mini.start()
  await mini.act('share', { name: 'projects', folder: path.join(mini.host.home, 'mine') })
  await rowState(laptop, mini, 'available')
  const studio = await computer(world, 'Studio')
  await studio.start()
  await rowState(studio, office, 'available')
  assert.deepEqual((await studio.act('share', { name: 'projects', folder: path.join(studio.host.home, 'x') })).refused.name,
    { code: 'inUse', computer: 'Office Mac' })

  await laptop.act('connect', { nodeId: mini.nodeId, name: 'projects' })
  assert.deepEqual((await laptop.row(mini)).failure, { code: 'nameUsedByOther', computer: 'Office Mac' })
  await laptop.act('disconnect', { nodeId: office.nodeId, name: 'projects' })
  assert.equal((await laptop.row(mini)).failure, null, 'the name is free')
  await laptop.act('connect', { nodeId: mini.nodeId, name: 'projects' })
  await rowState(laptop, mini, 'connected')

  // The own share holds its name too.
  await laptop.act('share', { name: 'own', folder: path.join(laptop.host.home, 'own') })
  await until(async () => (await laptop.state()).share?.state === 'ok', 'sharing')
  const other = await computer(world, 'Other')
  await other.start()
  await other.act('share', { name: 'own', folder: path.join(other.host.home, 'own') })
  await rowState(laptop, other, 'available')
  await laptop.act('connect', { nodeId: other.nodeId, name: 'own' })
  assert.deepEqual((await laptop.row(other)).failure, { code: 'nameUsedByOwnShare' })
  await laptop.act('stopSharing')
  assert.equal((await laptop.row(other)).failure, null)
})

test('a storage computer that cannot be reached: said, and it comes back by itself on the same mount', async () => {
  const { world, office, laptop } = await connected()
  world.cut(office.nodeId)
  await rowState(laptop, office, 'unreachable')
  const card = await laptop.card()
  assert.deepEqual([card.ready, card.message], [false, 'projects on Office Mac can’t be reached.'])
  assert.equal((await laptop.act('shares')).shares[0].state, 'unreachable')
  assert.equal(await mounted(laptop, 'projects'), true, 'the mount stays; its door gives the errors')

  world.mend(office.nodeId)
  await rowState(laptop, office, 'connected')
  assert.equal((await laptop.read('mount-calls')).trim().split('\n').length, 1)
  assert.equal((await laptop.card()).ready, true)

  await office.stop()
  await rowState(laptop, office, 'off')
  assert.equal((await laptop.card()).message, 'projects on Office Mac can’t be used: Shared File System is off there.')
  await office.start()
  await rowState(laptop, office, 'connected')
})

test('a disk that is away or refused there, and a permission refused here, are said and clear by themselves', async () => {
  const { office, laptop } = await connected()
  for (const [state, shown, line] of [
    ['diskAway', 'diskAway', 'projects on Office Mac can’t be used: its disk isn’t connected.'],
    ['notAllowed', 'notAllowedThere', 'projects on Office Mac can’t be used: macOS there doesn’t let AutoByteus use its disk.'],
  ]) {
    await office.control('state.json', state)
    await rowState(laptop, office, shown)
    assert.deepEqual([(await laptop.card()).ready, (await laptop.card()).message], [false, line])
    await office.control('state.json', 'ok')
    await rowState(laptop, office, 'connected')
  }
  await office.control('state.json', 'diskAway')
  await until(async () => (await office.state()).share.state === 'diskAway', 'the disk being away')
  assert.equal((await office.card()).message, 'projects can’t be used: BigDisk isn’t connected.')
  await office.control('state.json', 'ok')

  await laptop.control('denied', true)
  await laptop.restart()
  await rowState(laptop, office, 'notAllowedHere')
  assert.equal((await laptop.card()).message, 'projects on Office Mac can’t be used: macOS doesn’t let AutoByteus use it.')
  await fs.rm(path.join(laptop.fake, 'denied'))
  await rowState(laptop, office, 'connected')
})

test('a folder that is gone there is unmounted and said, and is mounted again when it is back', async () => {
  const { office, laptop } = await connected()
  await office.control('state.json', 'folderGone')
  await rowState(laptop, office, 'ended')
  await until(async () => !(await mounted(laptop, 'projects')), 'the unmount')
  assert.deepEqual(await laptop.json('connections.json'), [{ nodeId: office.nodeId, nodeName: 'Office Mac', name: 'projects', ended: false }])
  assert.equal((await office.card()).message, 'projects can’t be used: its folder is gone.')
  assert.equal((await laptop.card()).message, 'Office Mac stopped sharing projects.')
  await office.control('state.json', 'ok')
  await rowState(laptop, office, 'connected')
  assert.equal(await mounted(laptop, 'projects'), true)
})

test('Stop sharing ends it on the others, and a new share of the name is offered again', async () => {
  const { office, laptop, folder } = await connected()
  await office.act('stopSharing')
  assert.equal((await office.state()).share, null)
  await assert.rejects(fs.lstat(path.join(office.host.root, 'projects')), { code: 'ENOENT' })
  await assert.rejects(fs.stat(path.join(office.ctx.dir, 'share.json')), { code: 'ENOENT' })
  assert.deepEqual(office.told.at(-1).shares, [])
  assert.ok((await fs.stat(folder)).isDirectory(), 'the folder and its files stay')

  await rowState(laptop, office, 'ended')
  await until(async () => !(await mounted(laptop, 'projects')), 'the unmount')
  // The row says it a moment before the file does.
  await until(async () => (await laptop.json('connections.json'))[0].ended, 'the record')
  assert.deepEqual(await laptop.json('connections.json'), [{ nodeId: office.nodeId, nodeName: 'Office Mac', name: 'projects', ended: true }])
  assert.equal((await laptop.card()).message, 'Office Mac stopped sharing projects.')
  assert.equal((await laptop.card()).ready, true)
  assert.equal((await laptop.card()).turnOffWarning, undefined)
  // Nothing can be written where the share was.
  assert.equal((await fs.stat(path.join(laptop.host.root, 'projects'))).mode & 0o777, 0o555)

  await office.act('share', { name: 'projects', folder })
  await rowState(laptop, office, 'available')
  assert.equal((await laptop.card()).message, 'Not sharing or connected yet.')
  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  await rowState(laptop, office, 'connected')

  await office.act('stopSharing')
  await rowState(laptop, office, 'ended')
  await laptop.act('dismiss', { nodeId: office.nodeId, name: 'projects' })
  assert.equal(await laptop.row(office), undefined)
  await assert.rejects(fs.lstat(path.join(laptop.host.root, 'projects')), { code: 'ENOENT' })
  assert.deepEqual(await laptop.json('connections.json'), [])
})

test('another share under the same name, shared while this computer was away, is mounted anew', async () => {
  const { world, office, laptop } = await connected()
  world.cut(laptop.nodeId)
  await office.act('stopSharing')
  await office.act('share', { name: 'projects', folder: path.join(office.host.home, 'second') })
  world.mend(laptop.nodeId)
  await until(async () => (await laptop.read('mount-calls')).trim().split('\n').length === 2, 'the second mount')
  await rowState(laptop, office, 'connected')
  assert.equal(await mounted(laptop, 'projects'), true)
})

test('Disconnect removes the mount and the empty folder; the files stay there', async () => {
  const { office, laptop, folder } = await connected()
  await laptop.act('disconnect', { nodeId: office.nodeId, name: 'projects' })
  assert.equal(await mounted(laptop, 'projects'), false)
  await assert.rejects(fs.lstat(path.join(laptop.host.root, 'projects')), { code: 'ENOENT' })
  assert.deepEqual(await laptop.json('connections.json'), [])
  assert.deepEqual(laptop.told.at(-1).shares, [])
  await rowState(laptop, office, 'available')
  await until(async () => (await office.state()).share.computers.length === 0, 'the computer leaving')
  assert.ok((await fs.stat(folder)).isDirectory())
})

/** A connection this computer's macOS refuses: "Don't Allow". `ends` says, for each stream it then ends, whether the
 *  folder was still mounted at that moment. */
async function refusedByMacos() {
  const made = await connected()
  const { laptop, office } = made
  const ends = []
  const nodes = laptop.ctx.ownNodes
  const mounts = () => fsSync.readFileSync(path.join(laptop.fake, 'mounts'), 'utf8')
  laptop.ctx.ownNodes = { ...nodes, async open(...args) {
    const answer = await nodes.open(...args)
    if (!answer.ok) return answer
    const { end } = answer.connection
    answer.connection.end = () => {
      ends.push(mounts().includes(` on ${path.join(laptop.host.root, 'projects')} (`))
      end()
    }
    return answer
  } }
  await laptop.control('denied', true)
  await laptop.restart()
  await rowState(laptop, office, 'notAllowedHere')
  return { ...made, ends }
}
const disconnect = (laptop, office) => laptop.act('disconnect', { nodeId: office.nodeId, name: 'projects' })
const theFolder = (node) => path.join(node.host.root, 'projects')
/** Nothing of the connection is left but, where macOS keeps it, the folder. */
async function assertForgotten(laptop) {
  assert.equal(await mounted(laptop, 'projects'), false)
  assert.deepEqual(await laptop.json('connections.json'), [])
}
async function assertGone(laptop) {
  await assertForgotten(laptop)
  await assert.rejects(fs.lstat(theFolder(laptop)), { code: 'ENOENT' })
}
async function assertLeftLocked(laptop) {
  assert.equal((await fs.stat(theFolder(laptop))).mode & 0o777, 0o555)
  assert.deepEqual(await fs.readdir(theFolder(laptop)), [])
}
/** macOS lets AutoByteus remove and mount again, as it does after some minutes, or at once after "allow". */
const letThrough = (laptop) => fs.rm(path.join(laptop.fake, 'macos-refuses'), { force: true })
const connectAgain = (laptop, office) => laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })

test('a folder macOS keeps umount from is taken away by the disk service, before the stream ends', async () => {
  const { office, laptop, ends } = await refusedByMacos()
  await laptop.control('umount-blocked', true)
  await disconnect(laptop, office)
  await assertForgotten(laptop)
  assert.match(await laptop.read('diskutil-calls'), /^unmount force .*projects\n$/)
  assert.deepEqual(ends, [false])
})

test('a refused folder is unmounted before its stream ends; an allowed one after', async () => {
  const { office, laptop, ends } = await refusedByMacos()
  await disconnect(laptop, office)
  await assertGone(laptop)
  assert.deepEqual(ends, [false])
  assert.equal(await laptop.read('diskutil-calls'), '', 'umount was enough')

  await fs.rm(path.join(laptop.fake, 'denied'))
  await rowState(laptop, office, 'available')
  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  await rowState(laptop, office, 'connected')
  await disconnect(laptop, office)
  await assertGone(laptop)
  assert.deepEqual(ends, [false, true])
})

test('a folder neither way takes away is said, and Disconnect stays there to press again', async () => {
  const { world, office, laptop, ends } = await refusedByMacos()
  await laptop.control('umount-blocked', true)
  await laptop.control('diskutil-blocked', true)
  // While macOS refuses, the folder is looked at every few seconds. Disconnect is pressed during such a look, which is
  // cut off: that is no answer, and the folder stays a refused one for the next press.
  const looks = async () => (await laptop.read('calls.log')).split('\n').filter((line) => line.startsWith('look ')).length
  await laptop.control('look-takes.json', 300)
  const before = await looks()
  await until(async () => await looks() > before, 'a look')
  await assert.rejects(disconnect(laptop, office), /unmounting failed/)
  assert.equal(await mounted(laptop, 'projects'), true)
  assert.equal((await laptop.json('connections.json')).length, 1)
  // The connection is taken up again: the stream that was there is given up and another is opened.
  await rowState(laptop, office, 'notAllowedHere')
  await until(() => world.streams.size === 1, 'one stream')
  assert.deepEqual(ends, [true])

  await delay(4 * FAST.lookAgainMs)
  await fs.rm(path.join(laptop.fake, 'diskutil-blocked'))
  await disconnect(laptop, office)
  await assertForgotten(laptop)
  assert.deepEqual(ends, [true, false])
  await until(() => world.streams.size === 0, 'no stream left')
})

// ---------------------------------------------------------------------- macOS after "Don't Allow": the folder stays

test('after "Don’t Allow", Disconnect ends the connection; Connect again says why it waits and goes on by itself', async () => {
  const { office, laptop } = await refusedByMacos()
  await laptop.control('umount-blocked', true)
  await disconnect(laptop, office)
  await assertForgotten(laptop)
  await assertLeftLocked(laptop)
  assert.match(laptop.logs.join('\n'), /^The empty folder stays: rmdir EPERM$/m)
  const left = await laptop.row(office)
  assert.deepEqual([left.state, left.used], ['available', false])

  await connectAgain(laptop, office)
  const waiting = await laptop.row(office)
  assert.deepEqual([waiting.state, waiting.used, waiting.failure], ['notAllowedHere', true, null])
  assert.equal((await laptop.json('connections.json')).length, 1)
  // Tried again and again: the row says the same all the time, and the log says it once.
  const tries = async () => (await laptop.read('mounts-refused')).split('\n').length - 1
  while (await tries() < 4) {
    assert.equal((await laptop.row(office)).state, 'notAllowedHere')
    await delay(5)
  }
  assert.equal(laptop.logs.filter((line) => line.includes('mounting failed')).length, 1)
  await disconnect(laptop, office)
  await assertForgotten(laptop)

  await connectAgain(laptop, office)
  await fs.rm(path.join(laptop.fake, 'denied'))
  await letThrough(laptop)
  await rowState(laptop, office, 'connected')
  // With `umount` let through again, nothing is left.
  await fs.rm(path.join(laptop.fake, 'umount-blocked'))
  await disconnect(laptop, office)
  await assertGone(laptop)
})

test('after "Don’t Allow", Turn off and on keep the connection; a later start removes a folder that was left', async () => {
  const { office, laptop } = await refusedByMacos()
  await laptop.control('umount-blocked', true)
  await laptop.stop()
  assert.equal(await mounted(laptop, 'projects'), false)
  await laptop.start()
  await rowState(laptop, office, 'notAllowedHere')
  await fs.rm(path.join(laptop.fake, 'denied'))
  await letThrough(laptop)
  await rowState(laptop, office, 'connected')

  await disconnect(laptop, office)
  await assertForgotten(laptop)
  await assertLeftLocked(laptop)
  await letThrough(laptop)
  await laptop.restart()
  await assertGone(laptop)
})

test('after "Don’t Allow", Dismiss removes the row and the record of a share that ended', async () => {
  const { office, laptop } = await refusedByMacos()
  await laptop.control('umount-blocked', true)
  await office.act('stopSharing')
  await rowState(laptop, office, 'ended')
  await laptop.act('dismiss', { nodeId: office.nodeId, name: 'projects' })
  await assertForgotten(laptop)
  await assertLeftLocked(laptop)
  assert.equal(await laptop.row(office), undefined)
})

test('a disk service still at work when stop() returned does not take a newer mount for the folder it took', async () => {
  const { office, laptop } = await connected()
  await laptop.stop()
  laptop.part = createSharedFileSystem({ host: laptop.host, limits: { ...FAST, stopMs: 200 } })
  await laptop.start()
  await rowState(laptop, office, 'connected')
  const doors = () => spawnSync('pgrep', ['-f', `door --socket ${path.join(laptop.ctx.shortDir, 'd')}`], { encoding: 'utf8' })
    .stdout.split('\n').filter(Boolean).length
  assert.equal(doors(), 1)
  await laptop.control('umount-blocked', true)
  await laptop.control('diskutil-lingers', true) // the folder is gone, but the command returns a second later
  await laptop.stop()
  await until(() => !fsSync.existsSync(path.join(laptop.fake, 'diskutil-lingers')), 'the disk service taking the folder')
  await letThrough(laptop)
  await fs.rm(path.join(laptop.fake, 'umount-blocked'))
  await laptop.start()
  await rowState(laptop, office, 'connected')
  await until(() => doors() === 1, 'the old door stopped')
  assert.equal(await mounted(laptop, 'projects'), true)
  assert.doesNotMatch(laptop.logs.join('\n'), /unmounting failed/)
  await laptop.stop()
  await until(() => doors() === 0, 'the last door stopped')
})

test('turned off while an unmount that fails is still going on, a connection is not taken up again', async () => {
  const { world, office, laptop } = await refusedByMacos()
  for (const file of ['umount-blocked', 'diskutil-fails-once', 'diskutil-takes']) await laptop.control(file, true)
  const pressed = assert.rejects(disconnect(laptop, office), /unmounting failed/)
  await until(() => laptop.read('diskutil-calls'), 'the disk service')
  // Turning off asks for the folder again, and the disk service takes it then.
  await laptop.stop()
  await pressed
  const doors = async () => (await laptop.read('calls.log')).split('\n').filter((line) => line.startsWith('door ')).length
  const before = await doors()
  await delay(10 * FAST.lookAgainMs)
  assert.equal(await doors(), before, 'nothing was started again')
  assert.equal(world.streams.size, 0)
  assert.equal(await mounted(laptop, 'projects'), false)
})

for (const late of ['answers', 'fails']) {
  test(`an opening that ${late} late, after a Disconnect failed, does not undo what was taken up again`, async () => {
    const { world, office, laptop } = await connected()
    const nodes = laptop.ctx.ownNodes
    const givenUp = []
    let held, letGo, waited = false
    laptop.ctx.ownNodes = { ...nodes, async open(...args) {
      if (held) {
        const wait = held
        held = null
        await wait
        waited = true
        if (late === 'fails') throw new Error('the opening failed')
      }
      const answer = await nodes.open(...args)
      if (!answer.ok) return answer
      const { end } = answer.connection
      answer.connection.end = () => {
        givenUp.push(answer.connection)
        end()
      }
      return answer
    } }
    held = new Promise((resolve) => { letGo = resolve })
    world.drop(laptop.nodeId)
    await until(() => held === null, 'the opening that waits')
    for (const file of ['umount-blocked', 'diskutil-blocked']) await laptop.control(file, true)
    await assert.rejects(disconnect(laptop, office), /unmounting failed/)
    await until(() => world.streams.size === 1, 'the new stream')
    await rowState(laptop, office, 'connected')

    letGo()
    await until(() => waited, 'the late opening')
    await delay(10 * FAST.reopenMs)
    assert.equal(givenUp.length, late === 'answers' ? 1 : 0, 'no more than the late one')
    assert.equal(world.streams.size, 1)
    assert.equal((await laptop.row(office)).state, 'connected')
  })
}

test('a refused mount that cannot be recorded still answers the Connect', { timeout: 20_000 }, async () => {
  const { office, laptop } = await sharing()
  await rowState(laptop, office, 'available')
  await fs.mkdir(path.join(laptop.ctx.dir, 'connections.json'))
  await laptop.control('macos-refuses', true)
  await connectAgain(laptop, office)
  await until(async () => (await laptop.row(office))?.failure, 'the failure')
  assert.deepEqual((await laptop.row(office)).failure, { code: 'failed' })
})

/** The page's own scripts over a bare document: what it shows of others' shares for one answer of `state`. */
async function othersShown(rows, busy = null) {
  const elements = new Map()
  const element = () => ({
    innerHTML: '', hidden: false, value: '', dataset: {}, classList: { toggle() {} }, setAttribute() {},
    addEventListener() {}, contains: () => false, querySelectorAll: () => [],
  })
  const $ = (id) => elements.get(id) ?? elements.set(id, element()).get(id)
  const view = { platform: 'darwin-arm64', step: null, busy, disks: [], share: null, shareFailure: null, others: rows }
  let receive
  const parent = { postMessage(message) {
    if (message.call === 'state') queueMicrotask(() => receive({ source: parent, data: { id: message.id, ok: true, output: view } }))
  } }
  const page = vm.createContext({
    document: {
      getElementById: $, documentElement: { getBoundingClientRect: () => ({ height: 0 }) }, activeElement: null,
      querySelectorAll: () => [], addEventListener() {},
    },
    parent, addEventListener: (type, listener) => { receive = listener }, ResizeObserver: class { observe() {} },
    setTimeout: () => 0,
  })
  for (const file of ['words.js', 'page.js']) {
    vm.runInContext(await fs.readFile(new URL(`../shared-file-system/ui/${file}`, import.meta.url), 'utf8'), page, { filename: file })
  }
  receive({ source: parent, data: { locale: 'en', ownComputer: true, nodeName: 'Laptop' } })
  return until(() => $('others').innerHTML, 'the page')
}

test('the page has Disconnect beside “Connecting…” for a connection, not during the user’s own first Connect', async () => {
  const row = {
    nodeId: 'c1', computer: 'Office Mac', name: 'projects', path: '/Volumes/autobyteus-files/projects', state: 'connecting',
    used: true, disk: null, freeBytes: null, sizeBytes: null, failure: null,
  }
  const offered = async (changes, busy) => {
    const html = await othersShown([{ ...row, ...changes }], busy)
    return [html.includes('Connecting'), html.includes('data-act="askDisconnect"')]
  }
  assert.deepEqual(await offered({}), [true, true])
  assert.deepEqual(await offered({ used: false }), [true, false])
  assert.deepEqual(await offered({}, { doing: 'connect', nodeId: 'c1', name: 'projects' }), [true, false])
})

test('Turn off unmounts and unlinks and keeps the records; Turn on brings both back without a password', async () => {
  const { office, laptop } = await connected()
  await laptop.stop()
  assert.equal(await mounted(laptop, 'projects'), false)
  assert.ok((await fs.stat(path.join(laptop.host.root, 'projects'))).isDirectory(), 'the folder stays, locked and empty')
  assert.deepEqual([(await laptop.card()).ready, (await laptop.card()).message], [false, 'While it is off, nothing is shared or connected.'])
  assert.equal((await laptop.card()).turnOffWarning, undefined)
  await office.stop()
  await assert.rejects(fs.lstat(path.join(office.host.root, 'projects')), { code: 'ENOENT' })
  assert.ok(await office.json('share.json'))

  await office.start()
  await laptop.start()
  await rowState(laptop, office, 'connected')
  assert.equal((await fs.readlink(path.join(office.host.root, 'projects'))).endsWith('shared'), true)
  assert.equal((await office.read('osascript-calls')).trim().split('\n').length, 1)
  assert.equal((await laptop.read('osascript-calls')).trim().split('\n').length, 1)
})

test('what a killed node left mounted is unmounted before anything is connected again', async () => {
  const { office, laptop } = await connected()
  await laptop.stop()
  await fs.writeFile(path.join(laptop.fake, 'mounts'), `127.0.0.1:/dead on ${path.join(laptop.host.root, 'projects')} (nfs)\n`)
  await laptop.start()
  await rowState(laptop, office, 'connected')
  assert.match(await laptop.read('umount-calls'), /-f .*projects\n.*/s)
  assert.equal((await laptop.read('mounts')).includes('/dead'), false)

  // macOS may keep umount from what a killed node left, too.
  await laptop.stop()
  await fs.writeFile(path.join(laptop.fake, 'mounts'), `127.0.0.1:/dead on ${path.join(laptop.host.root, 'projects')} (nfs)\n`)
  await laptop.control('umount-blocked', true)
  await laptop.start()
  await rowState(laptop, office, 'notAllowedHere')
  assert.equal((await laptop.read('mounts')).includes('/dead'), false)
  assert.match(await laptop.read('diskutil-calls'), /^unmount force .*projects\n/)
  await letThrough(laptop)
  await rowState(laptop, office, 'connected')
})

test('asked before it has started, a computer answers from its record, never "no share"', async () => {
  const { world, office, laptop } = await sharing()
  await office.stop()
  const fresh = createSharedFileSystem({ host: office.host, limits: FAST })
  const from = { nodeId: laptop.nodeId, name: 'Laptop' }
  assert.deepEqual(await fresh.fromOwnNode.ask(office.ctx, from, { kind: 'share' }),
    { share: { name: 'projects', state: 'starting', disk: null, freeBytes: null, sizeBytes: null } })
  assert.deepEqual(await fresh.fromOwnNode.open(office.ctx, from, { kind: 'files', name: 'projects', uid: 501, gid: 20, token: 'x'.repeat(32), system: 'darwin' }),
    { refused: { code: 'starting' } })
  assert.deepEqual(await fresh.fromOwnNode.open(office.ctx, from, { kind: 'files', name: 'other' }), { refused: { code: 'noShare' } })
  assert.equal((await fresh.actions.shares(office.ctx)).shares[0].name, 'projects')
  world.nodes.clear()
})

test('a stream is joined to the program only when its opening names the connected computer’s system', async () => {
  const { office, laptop } = await sharing()
  const open = async (system) => office.part.fromOwnNode.open(office.ctx, { nodeId: laptop.nodeId, name: 'Laptop' },
    { kind: 'files', name: 'projects', uid: 501, gid: 20, token: 'x'.repeat(32), system })
  for (const system of [undefined, '', 'win32', 'linux-x64']) await assert.rejects(open(system), /Not an opening/)
  assert.equal(JSON.parse((await open('linux')).to.firstLine).system, 'linux')
})

test('a Connect that does not work is said in the row and leaves nothing behind', async () => {
  const { office, laptop } = await sharing()
  await rowState(laptop, office, 'available')
  await laptop.control('mount-fails', true)
  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  await until(async () => (await laptop.row(office))?.failure, 'the failure')
  assert.deepEqual((await laptop.row(office)).failure, { code: 'failed' })
  assert.equal((await laptop.row(office)).state, 'available')
  await assert.rejects(fs.lstat(path.join(laptop.host.root, 'projects')), { code: 'ENOENT' })
  await assert.rejects(fs.stat(path.join(laptop.ctx.dir, 'connections.json')), { code: 'ENOENT' })
  await fs.rm(path.join(laptop.fake, 'mount-fails'))
  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  await rowState(laptop, office, 'connected')
  assert.equal((await laptop.row(office)).failure, null)
})

test('the file server that ends by itself is started again', async () => {
  const { office, laptop } = await connected()
  const before = (await office.read('calls.log')).split('\n').filter((line) => line.startsWith('share ')).length
  execFileSync('pkill', ['-f', `share --socket ${path.join(office.ctx.shortDir, 's.sock')}`])
  await until(async () => (await office.read('calls.log')).split('\n').filter((line) => line.startsWith('share ')).length === before + 1,
    'the second start')
  await until(async () => (await office.state()).share.state === 'ok', 'sharing again')
  await rowState(laptop, office, 'connected')
  assert.match(office.logs.join('\n'), /The file server ended: starting it again\./)
})

// ---------------------------------------------------------------------------------------------- Linux

/** Runs the command the page shows, as the user would in a terminal; sudo, install and visudo are stand-ins. */
const runShown = (node, command) => spawnSync('sh', ['-c', command], {
  env: { PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: node.host.home }, encoding: 'utf8',
})

test('Linux: the shown command sets up once, the page goes on by itself, and the helper mounts and links', async () => {
  const world = network()
  const office = await computer(world, 'linux-box', { platform: 'linux-x64' })
  const laptop = await computer(world, 'linux-laptop', { platform: 'linux-x64' })
  await office.start()
  await laptop.start()
  const folder = path.join(office.host.home, 'shared')

  await office.act('share', { name: 'projects', folder })
  const step = (await office.state()).step
  const file = path.join(office.ctx.dir, 'setup.sh')
  const sum = createHash('sha256').update(await fs.readFile(file)).digest('hex')
  assert.deepEqual(step, { for: 'share', state: 'waiting', command: shownCommand(office.host, file, sum) })
  assert.match(step.command, /^sudo sh -c 'd=.*; install -d -m 755 \$d && install -m 600 "\$1" \$d\/setup && echo "\$2 {2}\$d\/setup" \| sha256sum -c --quiet - && sh \$d\/setup "\$3"' _ /)
  const ran = runShown(office, step.command)
  assert.equal(ran.status, 0, ran.stderr)
  await until(async () => (await office.state()).share?.state === 'ok', 'sharing')
  assert.equal(await fs.readlink(path.join(office.host.root, 'projects')), folder)
  assert.match(await fs.readFile(office.host.sudoers, 'utf8'), new RegExp(`^#${process.getuid()} ALL=\\(root\\) NOPASSWD: ${office.host.helperDir}/helper\\n$`))
  assert.equal(await fs.readFile(path.join(office.host.helperDir, 'helper'), 'utf8'), helperScript(office.host))

  await rowState(laptop, office, 'available')
  await laptop.act('connect', { nodeId: office.nodeId, name: 'projects' })
  assert.equal(runShown(laptop, (await laptop.state()).step.command).status, 0)
  await rowState(laptop, office, 'connected')
  // The program answers some calls by the system whose file client asks: the connected computer's.
  assert.equal(JSON.parse((await until(() => office.read('openings.log'), 'the opening line')).split('\n')[0]).system, 'linux')
  const mount = await laptop.read('mount-calls')
  assert.match(mount, /^-i -t nfs -o vers=3,proto=tcp,mountproto=tcp,addr=127\.0\.0\.1,mountaddr=127\.0\.0\.1,port=(\d+),mountport=\1,nolock,soft,timeo=600,retrans=0,actimeo=3,lookupcache=positive,noresvport,nosuid,nodev 127\.0\.0\.1:\/[A-Za-z0-9_-]{32} /)
  assert.ok(mount.trim().endsWith(path.join(laptop.host.root, 'projects')))
  await laptop.act('disconnect', { nodeId: office.nodeId, name: 'projects' })
  assert.equal((await laptop.read('mountinfo')).trim(), '')
  await assert.rejects(fs.lstat(path.join(laptop.host.root, 'projects')), { code: 'ENOENT' })
  await office.act('stopSharing')
  await assert.rejects(fs.lstat(path.join(office.host.root, 'projects')), { code: 'ENOENT' })
})

test('Linux: a changed setup file is refused, and the helper does nothing but its four jobs on entries of its folder', async () => {
  const world = network()
  const box = await computer(world, 'linux-box', { platform: 'linux-x64' })
  const file = path.join(box.ctx.dir, 'setup.sh')
  await fs.writeFile(file, setupScript(box.host))
  const command = shownCommand(box.host, file, createHash('sha256').update(setupScript(box.host)).digest('hex'))
  await fs.appendFile(file, 'touch "$HOME/fake/taken"\n')
  const refused = runShown(box, command)
  assert.notEqual(refused.status, 0)
  assert.equal(fsSync.existsSync(path.join(box.fake, 'taken')), false)
  assert.equal(fsSync.existsSync(path.join(box.host.helperDir, 'helper')), false)

  await fs.writeFile(file, setupScript(box.host))
  assert.equal(runShown(box, command).status, 0)
  const helper = path.join(box.host.helperDir, 'helper')
  const help = (args, input = '') => spawnSync('sh', [helper, ...args], { input, env: { HOME: box.host.home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  const token = 't'.repeat(32)
  const outside = path.join(box.at, 'outside')
  await fs.mkdir(outside)
  for (const [args, input] of [
    [['mount'], token], [['mount', '../x', '2049'], token], [['mount', '.skills', '2049'], token], [['mount', 'a/b', '2049'], token],
    [['mount', 'Projects', '2049'], token], [['mount', '-rf', '2049'], token], [['mount', 'a\nb', '2049'], token],
    [['mount', 'a'.repeat(41), '2049'], token], [['mount', 'projects', '80'], token], [['mount', 'projects', '70000'], token],
    [['mount', 'projects', '2049,exec'], token], [['mount', 'projects', '2049', '-o', 'suid'], token],
    [['mount', 'projects', '2049'], 'x,suid'], [['mount', 'projects', '2049'], 'x y'], [['mount', 'projects', '2049'], 't'.repeat(65)],
    [['link', 'projects', 'relative'], ''], [['link', '..', '/etc'], ''], [['link', 'projects'], ''], [['unlink', '.skills'], ''],
    [['unmount', '/'], ''], [['shell', 'projects'], ''], [[], ''],
  ]) {
    const result = help(args, input)
    assert.equal(result.status, 64, `${JSON.stringify(args)} ${input.slice(0, 8)}: ${result.stderr}`)
  }
  assert.deepEqual(await fs.readdir(box.host.root), ['.skills'])
  assert.equal((await box.read('mount-calls')), '')

  // An entry that is a link is not followed, and a folder with files is not removed.
  assert.equal(help(['link', 'projects', outside]).status, 0)
  assert.equal(help(['mount', 'projects', '2049'], `${token}\n`).status, 0)
  assert.equal(fsSync.lstatSync(path.join(box.host.root, 'projects')).isSymbolicLink(), false)
  assert.ok((await box.read('mount-calls')).trim().endsWith(path.join(box.host.root, 'projects')))
  assert.equal(help(['mount', 'projects', '2049'], `${token}\n`).status, 64, 'mounted already')
  assert.equal(help(['link', 'projects', outside]).status, 64)
  assert.equal(help(['unlink', 'projects']).status, 64)
  assert.equal(help(['unmount', 'projects']).status, 0)
  assert.equal(help(['unlink', 'projects']).status, 0)
  await fs.mkdir(path.join(box.host.root, 'kept'))
  await fs.writeFile(path.join(box.host.root, 'kept', 'file'), 'x')
  assert.notEqual(help(['unlink', 'kept']).status, 0)
  assert.equal(await fs.readFile(path.join(box.host.root, 'kept', 'file'), 'utf8'), 'x')
})
