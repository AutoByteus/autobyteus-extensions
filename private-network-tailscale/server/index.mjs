// The Tailscale extension's server part (id `private-network-tailscale`; AutoByteus extension contract, version 1, §4;
// `provides: "private-network"`, autobyteus-661, named Tailscale by autobyteus-737).
//
// It installs the AutoByteus Tailscale program (`AutoByteus/autobyteus-tailscale`, formerly `autobyteus-network`; Tailscale's tsnet: this node joins the
// owner's tailnet as a machine of its own, in userspace, nothing else on the computer changes) into ctx.dir, runs it
// while the extension is on, and answers the private-network role for the node and its own page. One self-contained
// module: Node built-ins only.
//
// ctx.dir holds:
//   program/          the program binary (`autobyteus-tailscale`, `.exe` on Windows; 1.0.0 installed `autobyteus-network`)
//   state/            the program's membership (Tailscale's state and membership.json): kept across updates
//   installation.json { programVersion, binary }
//   last-machine.json the machine this node last joined as { name, ip, account }
//
// Sign-in links and auth keys travel only between the page and the program: they are never logged.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync, inflateRawSync } from 'node:zlib'

/**
 * The pinned program release: each platform's archive SHA-256, copied from the v0.2.0 release's SHA256SUMS (README,
 * Releasing). A pin that is not a SHA-256 (a placeholder) makes every install from the release refuse (never unchecked);
 * a package is never released with one.
 */
export const PROGRAM_VERSION = '0.2.0'
const RELEASE_URL = `https://github.com/AutoByteus/autobyteus-tailscale/releases/download/v${PROGRAM_VERSION}`
export const PROGRAM_SHA256 = Object.freeze({
  'darwin-arm64': '6fd1fd21766e4b04c0a47ce57dcb373c4d0b473427677a6ba1079348491fa2f4',
  'darwin-x64': 'c486f9bf54bbc3f9626539e47d15f73a8cee46a43d76cda05d9687483113495d',
  'linux-x64': 'e8f3c3e4010f8223e5705717f5eafd5c31ff28399ad466e06357bfaafc6d6d66',
  'linux-arm64': '38728b4fb0a718a108557dc0648195b931962f657debe55ff4687aaeab97359a',
  'win32-x64': 'e791ab48ea4948a93d176e5aba94acef52745212ae550d9f65f8422f54113d62',
})
/** An extension developer's own program build: a folder (http(s) URL or local path) with the archives and SHA256SUMS. */
const PROGRAM_URL_ENV = 'AUTOBYTEUS_TAILSCALE_PROGRAM_URL'
/** The node's private address is http://<private ip>:8000 (the program's listen port). */
const LISTEN_PORT = 8000
const READY_TIMEOUT_MS = 20_000
const RESTART_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000]

const TEXT = Object.freeze({
  starting: 'Starting the network program…',
  // The app's approved wording for an installed extension that is off (Manage Nodes' card, `nodes.privateNetwork.setup.off`).
  off: 'Tailscale is installed but turned off on this node.',
  missing: 'The network program is missing. Remove Tailscale and install it again.',
  notJoined: 'Not on your Tailscale network yet. Sign in with Tailscale below.',
  waitingApproval: 'Waiting for approval in your Tailscale admin console.',
  expired: 'Your Tailscale sign-in expired. Sign in again.',
  signedOut: 'Signed out of Tailscale. Sign in again.',
  unreachable: 'Tailscale can’t be reached from this computer. Trying again by itself.',
  joined: (name) => `Connected to your Tailscale network as ${name}.`,
  authKeyRefused: 'Tailscale did not accept that auth key: it may be mistyped, used or expired. Make a new one in the admin console under Settings → Keys.',
  noSocket: 'This AutoByteus does not give Tailscale its connection socket. Update AutoByteus.',
})

const paths = (ctx) => ({
  program: path.join(ctx.dir, 'program'),
  state: path.join(ctx.dir, 'state'),
  installation: path.join(ctx.dir, 'installation.json'),
})
const binaryName = (platform) => (platform.startsWith('win32') ? 'autobyteus-tailscale.exe' : 'autobyteus-tailscale')
const archiveName = (version, platform) => `autobyteus-tailscale-${version}-${platform}.${platform.startsWith('win32') ? 'zip' : 'tar.gz'}`
const exists = (file) => fs.access(file).then(() => true, () => false)
/** Removes anything that could be a sign-in link or an auth key from a line the program wrote. */
export const redact = (line) => String(line).replace(/https?:\/\/\S+/g, '<link>').replace(/tskey-[A-Za-z0-9_-]+/g, '<auth key>')

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

async function readInstallation(ctx) {
  const installation = await readJson(paths(ctx).installation)
  if (!installation || typeof installation.binary !== 'string') return null
  const binary = path.join(paths(ctx).program, installation.binary)
  return (await exists(binary)) ? { ...installation, binaryPath: binary } : null
}

// ---------------------------------------------------------------------------------------------- download and unpack

const isRemote = (location) => /^https?:\/\//i.test(location)
const joinLocation = (base, name) => (isRemote(base) ? `${base.replace(/\/+$/, '')}/${name}` : path.join(base, name))

async function fetchBytes(location, onProgress) {
  if (!isRemote(location)) return fs.readFile(location)
  const response = await fetch(location, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Could not download the network program: HTTP ${response.status}.`)
  const total = Number(response.headers.get('content-length')) || 0
  const chunks = []
  let received = 0
  for await (const chunk of response.body) {
    chunks.push(chunk)
    received += chunk.length
    onProgress?.(received, total)
  }
  return Buffer.concat(chunks)
}

/** Where the archive for `platform` comes from and the SHA-256 it must have; refuses a release that is not pinned yet. */
async function programSource(platform) {
  const override = process.env[PROGRAM_URL_ENV]?.trim()
  if (override) {
    const sums = (await fetchBytes(joinLocation(override, 'SHA256SUMS'))).toString('utf8')
    const pattern = new RegExp(`^([0-9a-f]{64})\\s+\\*?(autobyteus-tailscale-([^\\s]+)-${platform.replace('-', '\\-')}\\.(?:tar\\.gz|zip))$`)
    for (const line of sums.split('\n')) {
      const match = pattern.exec(line.trim())
      if (match) return { location: joinLocation(override, match[2]), sha256: match[1], version: match[3], fileName: match[2] }
    }
    throw new Error(`The network program folder has no build for ${platform}.`)
  }
  const sha256 = PROGRAM_SHA256[platform]
  if (!sha256) throw new Error(`The network program has no build for ${platform}.`)
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`The network program ${PROGRAM_VERSION} is not released yet, so Tailscale cannot be installed. Nothing was downloaded.`)
  }
  const fileName = archiveName(PROGRAM_VERSION, platform)
  return { location: `${RELEASE_URL}/${fileName}`, sha256, version: PROGRAM_VERSION, fileName }
}

/** The one file named `name` from a .tar.gz archive. */
export function fileFromTarGz(bytes, name) {
  const tar = gunzipSync(bytes)
  const field = (header, start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '')
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const size = parseInt(field(header, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const entry = field(header, 0, 100).replace(/^\.\//, '')
    if ((type === '0' || type === '7') && entry === name) return Buffer.from(tar.subarray(offset + 512, offset + 512 + size))
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return null
}

/** The one file named `name` from a .zip archive (stored or deflated). */
export function fileFromZip(bytes, name) {
  let end = bytes.length - 22
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1
  if (end < 0) return null
  const count = bytes.readUInt16LE(end + 10)
  let offset = bytes.readUInt32LE(end + 16)
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) return null
    const method = bytes.readUInt16LE(offset + 10)
    const compressed = bytes.readUInt32LE(offset + 20)
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    const local = bytes.readUInt32LE(offset + 42)
    const entry = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    if (entry === name) {
      const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
      const data = bytes.subarray(dataStart, dataStart + compressed)
      if (method === 0) return Buffer.from(data)
      if (method === 8) return inflateRawSync(data)
      throw new Error(`The network program archive uses an unknown compression (${method}).`)
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return null
}

// ---------------------------------------------------------------------------------------------- the running program

let program = null // { child, pending: Map, next, ready: Promise, version, closed }
let stopping = false
/** On: `start` was asked for and no `stop` since (a start in progress, a running program, or a restart after a crash). */
let wanted = false
let startFailure = null
let restartTimer = null
let restarts = 0
let startToken = 0

const hostnameOf = () => (os.hostname().toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'autobyteus-node')

function launch(ctx, installation) {
  const network = ctx.privateNetwork
  if (!network?.callerSocketPath) throw new Error(TEXT.noSocket)
  const child = spawn(installation.binaryPath, ['--state-dir', paths(ctx).state, '--hostname', hostnameOf(),
    '--caller-socket', network.callerSocketPath, '--listen-port', String(LISTEN_PORT)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const state = { child, pending: new Map(), next: 0, version: null, closed: false }
  let resolveReady
  let rejectReady
  state.ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  state.ready.catch(() => undefined)
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.event === 'ready') { state.version = message.result?.version ?? null; resolveReady(); continue }
      if (message.event) continue
      const waiting = state.pending.get(message.id)
      if (!waiting) continue
      state.pending.delete(message.id)
      if (message.ok) waiting.resolve(message.result)
      else waiting.reject(Object.assign(new Error(message.error?.message || 'The network program refused the request.'), { code: message.error?.code }))
    }
  })
  let stderrTail = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderrTail = `${stderrTail}${chunk}`.slice(-4000) })
  child.on('error', (error) => rejectReady(error))
  child.on('close', (code) => {
    state.closed = true
    rejectReady(new Error(`The network program stopped (exit ${code}).`))
    for (const waiting of state.pending.values()) waiting.reject(new Error('The network program stopped.'))
    state.pending.clear()
    if (program !== state) return
    program = null
    if (stopping) return
    const last = redact(stderrTail.trim().split('\n').filter(Boolean).at(-1) ?? '')
    ctx.log(`program stopped unexpectedly (exit ${code})${last ? `: ${last}` : ''}`)
    const delay = RESTART_DELAYS_MS[Math.min(restarts, RESTART_DELAYS_MS.length - 1)]
    restarts += 1
    restartTimer = setTimeout(() => { restartTimer = null; void ensureProgram(ctx).catch((error) => { startFailure = error.message }) }, delay)
  })
  return state
}

async function ensureProgram(ctx) {
  if (program && !program.closed) { await program.ready; return program }
  const installation = await readInstallation(ctx)
  if (!installation) throw new Error(TEXT.missing)
  await fs.mkdir(paths(ctx).state, { recursive: true })
  const state = launch(ctx, installation)
  program = state
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('The network program did not start within 20 seconds.')), READY_TIMEOUT_MS).unref())
  await Promise.race([state.ready, timeout])
  restarts = 0
  startFailure = null
  ctx.log(`program ${state.version ?? PROGRAM_VERSION} started`)
  return state
}

async function request(ctx, action, input) {
  const state = await ensureProgram(ctx)
  const id = String(++state.next)
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject })
    state.child.stdin.write(`${JSON.stringify(input === undefined ? { id, action } : { id, action, input })}\n`)
  })
}

async function stopProgram() {
  clearTimeout(restartTimer)
  restartTimer = null
  const state = program
  program = null
  if (!state || state.closed) return
  const closed = new Promise((resolve) => state.child.once('close', resolve))
  state.child.stdin.end()
  const kill = setTimeout(() => state.child.kill(), 5_000)
  await closed
  clearTimeout(kill)
}

/**
 * The program's status with the approved text for its state (the card, This node and the page say the same). Out of the
 * network (expired, signed out, …) the program names no machine; `lastMachine` is the one this node last joined as, kept
 * in ctx.dir, so the page can name it ("{machine} can't reach your other machines…"). The node's role reads only
 * `state`, `machine` and `message`.
 */
async function statusOf(ctx) {
  const status = await request(ctx, 'status')
  const message = status.state === 'joined' && status.machine ? TEXT.joined(status.machine.name)
    : typeof TEXT[status.state] === 'string' ? TEXT[status.state] : status.message
  const file = path.join(ctx.dir, 'last-machine.json')
  if (status.state === 'joined' && status.machine) {
    await fs.writeFile(file, `${JSON.stringify({ name: status.machine.name, ip: status.machine.ip, account: status.machine.account ?? null })}\n`).catch(() => undefined)
    return { ...status, message }
  }
  const lastMachine = await readJson(file)
  return lastMachine ? { ...status, message, lastMachine } : { ...status, message }
}

// ------------------------------------------------------------------------------------------------- the contract

export default {
  async install(ctx) {
    const p = paths(ctx)
    const source = await programSource(ctx.platform)
    const installed = await readInstallation(ctx)
    if (installed?.programVersion === source.version && !process.env[PROGRAM_URL_ENV]?.trim()) {
      ctx.log(`install: network program ${source.version} already here; kept`)
      return
    }
    ctx.log(`install: network program ${source.version} for ${ctx.platform} (${source.fileName})`)
    const archive = await fetchBytes(source.location, (received, total) => {
      if (!total) return
      const mb = (bytes) => Math.round(bytes / 1_048_576)
      ctx.progress({ message: `Downloading the network program · ${mb(received)} of ${mb(total)} MB`, percent: Math.round((received / total) * 100) })
    })
    ctx.progress({ message: 'Checking the network program', percent: null })
    if (createHash('sha256').update(archive).digest('hex') !== source.sha256) {
      throw new Error(`The network program download does not match its checksum (${source.fileName}). Nothing was installed.`)
    }
    const binary = binaryName(ctx.platform)
    const content = source.fileName.endsWith('.zip') ? fileFromZip(archive, binary) : fileFromTarGz(archive, binary)
    if (!content) throw new Error(`The network program archive has no ${binary}.`)
    await stopProgram()
    await fs.rm(p.program, { recursive: true, force: true })
    await fs.mkdir(p.program, { recursive: true })
    await fs.writeFile(path.join(p.program, binary), content, { mode: 0o755 })
    await fs.writeFile(p.installation, `${JSON.stringify({ programVersion: source.version, binary }, null, 2)}\n`)
    ctx.log(`install: network program ${source.version} ready`)
  },

  /** Run at node start and when turned on: the program rejoins with its saved state (DS-9). */
  async start(ctx) {
    stopping = false
    wanted = true
    const token = ++startToken
    try {
      await ensureProgram(ctx)
    } catch (error) {
      startFailure = error.message
      throw error
    }
    // A stop during this start wins: the program started for it is ended (FU-661-05).
    if (token !== startToken || stopping) await stopProgram()
  },

  async status(ctx) {
    if (!(await readInstallation(ctx))) return { ready: false, message: TEXT.missing }
    // CR-T5-005: "starting" only while a start is wanted; after stop (also a stop that won during start), off.
    if (!wanted) return { ready: false, message: TEXT.off }
    if (startFailure) return { ready: false, message: startFailure }
    if (!program || program.closed) return { ready: false, message: TEXT.starting }
    try {
      const status = await statusOf(ctx)
      // Contract 6: never signed in (or left) is "Not set up" on the card; an ended sign-in is not.
      return { ready: status.state === 'joined', message: status.message, needsSetup: status.state === 'notJoined' }
    } catch (error) {
      return { ready: false, message: error.message }
    }
  },

  async stop(ctx) {
    stopping = true
    wanted = false
    startToken += 1
    if (program) ctx.log('program stopped')
    await stopProgram()
  },

  actions: {
    /** The role (node) and the page: `{state, machine?, message}` with the approved text for the state. */
    async status(ctx) { return statusOf(ctx) },
    /** The role and the page: every other machine of the network. */
    async machines(ctx) { return request(ctx, 'machines') },
    /** The role (Electron's proxy): the relay's port and its per-start credential. */
    async relay(ctx) { return request(ctx, 'relay') },
    /** The page: Tailscale's sign-in link, opened by the page in the owner's browser (contract §5 openUrl). Never logged. */
    async signIn(ctx) {
      const result = await request(ctx, 'signIn')
      ctx.log('join: sign-in link made for the owner (the link itself is never logged)')
      return { loginUrl: result.loginUrl }
    },
    /** The page: join with an auth key. The key is never logged. */
    async useAuthKey(ctx, input) {
      const key = typeof input?.json?.key === 'string' ? input.json.key.trim() : ''
      if (!key) throw new Error('Paste an auth key first.')
      try {
        await request(ctx, 'useAuthKey', { key })
      } catch (error) {
        if (error.code === 'AUTH_KEY_INVALID' || error.code === 'AUTH_KEY_REFUSED') throw new Error(TEXT.authKeyRefused)
        throw error
      }
      ctx.log('join: auth key used (the key itself is never logged)')
      return statusOf(ctx)
    },
    /** The page: sign this machine out of the network and forget it was joined. */
    async leave(ctx) {
      await request(ctx, 'leave')
      ctx.log('leave: this machine left the private network')
      return statusOf(ctx)
    },
  },
}
