// The AutoByteus VPN extension's server part (id `private-network-autobyteus`; AutoByteus extension contract,
// version 9, §4; `provides: "private-network"`, `ownerRun`).
//
// It installs the AutoByteus VPN program (`autobyteus-vpn`, released by `AutoByteus/autobyteus-tailscale` as
// `vpn-v<version>`: WireGuard in userspace, so nothing else on the computer changes and no administrator password is
// needed) into ctx.dir, runs it while the extension is on, tells it what the node knows about this computer, and
// answers the private-network role for the node and the actions of its own page. One self-contained module: Node
// built-ins only.
//
// ctx.dir holds:
//   program/          the program binary (`autobyteus-vpn`, `.exe` on Windows)
//   state/            the program's own state (its keys, codes and devices): kept across updates, read only by it
//   installation.json { programVersion, binary }
//   last-known.json   { role, serverName, devices }: what the card and the dialogs say while the program does not run
//
// Join codes, WireGuard files, phone codes and the domain password travel only between the program and whoever asked:
// they are never stored or logged here. A phone's code is the program's drawing: its key is in no text here.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync, inflateRawSync } from 'node:zlib'

/**
 * The pinned program release: each platform's archive SHA-256, copied from that release's SHA256SUMS (README,
 * Releasing). A pin that is not a SHA-256 (a placeholder) makes every install from the release refuse (never
 * unchecked); a package is never released with one.
 */
export const PROGRAM_VERSION = '0.2.0'
const RELEASE_URL = `https://github.com/AutoByteus/autobyteus-tailscale/releases/download/vpn-v${PROGRAM_VERSION}`
export const PROGRAM_SHA256 = Object.freeze({
  'darwin-arm64': '3aeb2fe75e00a2d952b24c18cf9f3b7e5d712a28a19db860f778bece10c04568',
  'darwin-x64': '8f9030e557b8a1760e83b81e2812802cd0724ef75a98380b7a59aef657562785',
  'linux-x64': '3ebbe35512802f8f6f3161e7d212bb76a7f6016249db3d4d0713a1e848ec3542',
  'linux-arm64': 'f7d8556b44613d35cd16f47b61167400e4e44b46b57a1a9a3fc75936f0a3659f',
  'win32-x64': 'd1fecdaee404770c07d998afae373fcbc46f13d60bc7311673b464e9e7e41084',
})
/** An extension developer's own program build: a folder (http(s) URL or local path) with the archives and SHA256SUMS. */
const PROGRAM_URL_ENV = 'AUTOBYTEUS_VPN_PROGRAM_URL'
const READY_TIMEOUT_MS = 20_000
const RESTART_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000]
/** The program is told what the node knows about the computer this often, whether anything changed or not. */
const REPORT_MS = 60_000
/** Sooner again while the node cannot say yet (it is still starting). */
const REPORT_RETRY_MS = 2_000

// ------------------------------------------------------------------------------- the card's and the dialogs' words

const both = (en, zh) => Object.freeze({ en, zh })
const TEXT = Object.freeze({
  starting: both('Starting…', '正在启动…'),
  running: both('The VPN runs on this computer.', 'VPN 正在这台电脑上运行。'),
  portInUse: both('The VPN is not running.', 'VPN 未运行。'),
  noAddress: both('The VPN needs this computer’s internet address.', 'VPN 需要这台电脑的公网地址。'),
  addressChanged: both('Devices can’t find this computer.', '设备找不到这台电脑。'),
  anotherNetwork: both('Devices can’t reach this computer.', '设备无法连接到这台电脑。'),
  off: both('Off.', '已关闭。'),
  offServer: both('Off: the VPN is stopped.', '已关闭：VPN 已停止。'),
  onVpnOf: (server) => both(`On the VPN of ${server}.`, `已加入 ${server} 的 VPN。`),
  silent: (server) => both(`${server} does not answer.`, `${server} 没有响应。`),
  missing: both('The network program is missing. Remove AutoByteus VPN and install it again.', '网络程序缺失。请移除 AutoByteus VPN 后重新安装。'),
  noSocket: 'This AutoByteus does not give AutoByteus VPN its connection socket. Update AutoByteus.',
  turnedOff: 'AutoByteus VPN is turned off on this node.',
})

const listed = (names) => ({
  en: names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`,
  zh: names.join('、'),
})
const warning = (en, zh) => Object.freeze({ text: en, translations: Object.freeze({ 'zh-CN': zh }) })

/** What turning it off and removing it would end, from the last known role; nothing to say without a device. */
function warningsOf(known) {
  if (known?.role === 'member') {
    return {
      removeWarning: warning(`This computer leaves the VPN of ${known.serverName}. To come back, it needs a new code.`,
        `这台电脑将离开 ${known.serverName} 的 VPN。要重新加入，需要新的加入码。`),
    }
  }
  if (known?.role !== 'server' || !known.devices.length) return {}
  const names = listed(known.devices)
  return {
    turnOffWarning: warning(`The VPN ends for every device: ${names.en}. When you turn it on again, no device needs a new code.`,
      `所有设备的 VPN 都会断开：${names.zh}。重新打开后，设备无需新的加入码。`),
    removeWarning: warning(`The VPN ends for every device: ${names.en}. To use it again, you add each one again.`,
      `所有设备的 VPN 都会结束：${names.zh}。以后再使用时，需要重新添加每台设备。`),
  }
}

/** The card's line for the answer of `page` (data contract, one table for every reader); none while not set up. */
function lineOf(page) {
  if (page.state === 'new') return null
  if (page.state === 'starting') return TEXT.starting
  if (page.state === 'member') return page.answers ? TEXT.onVpnOf(page.server) : TEXT.silent(page.server)
  // A domain name that could not be updated does not stop the VPN: it reads as running.
  return { portInUse: TEXT.portInUse, noAddress: TEXT.noAddress, anotherNetwork: TEXT.anotherNetwork, addressChanged: TEXT.addressChanged }[page.problem]
    ?? TEXT.running
}

const readyOf = (page) => (page.state === 'member' ? page.answers === true
  : page.state === 'server' && (!page.problem || page.problem === 'domainRefused' || page.problem === 'domainUnreachable'))

/** One `status()` answer: the line in both languages. */
const card = (line, ready, rest = {}) => ({
  ready, message: line?.en ?? '', ...(line ? { messageTranslations: { 'zh-CN': line.zh } } : {}), ...rest,
})

// ---------------------------------------------------------------------------------------------- files in ctx.dir

const paths = (ctx) => ({
  program: path.join(ctx.dir, 'program'),
  state: path.join(ctx.dir, 'state'),
  installation: path.join(ctx.dir, 'installation.json'),
  lastKnown: path.join(ctx.dir, 'last-known.json'),
})
const binaryName = (platform) => (platform.startsWith('win32') ? 'autobyteus-vpn.exe' : 'autobyteus-vpn')
const exists = (file) => fs.access(file).then(() => true, () => false)

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

/** Writes the file whole: a new file renamed over the old one. */
async function writeJson(file, value) {
  const next = `${file}.new`
  await fs.writeFile(next, `${JSON.stringify(value, null, 2)}\n`)
  await fs.rename(next, file)
}

async function readInstallation(ctx) {
  const installation = await readJson(paths(ctx).installation)
  if (!installation || typeof installation.binary !== 'string') return null
  const binary = path.join(paths(ctx).program, installation.binary)
  return (await exists(binary)) ? { ...installation, binaryPath: binary } : null
}

const readLastKnown = (ctx) => readJson(paths(ctx).lastKnown)
let keeping = Promise.resolve()

/** Keeps what the card and the dialogs say while the program does not run: the role, the server's name, its devices. */
function keepLastKnown(ctx, page, role) {
  keeping = keeping.then(async () => {
    const file = paths(ctx).lastKnown
    if (page.state === 'new') { await fs.rm(file, { force: true }); return }
    if (!role.server) return
    const known = { role: role.server.here ? 'server' : 'member', serverName: role.server.name, devices: role.server.devices ?? [] }
    if (JSON.stringify(await readJson(file)) !== JSON.stringify(known)) await writeJson(file, known)
  }).catch((error) => ctx.log(`could not keep the last known state: ${error.message}`))
  return keeping
}

// ---------------------------------------------------------------------------------------------- download and unpack

const archiveName = (version, platform) => `autobyteus-vpn-${version}-${platform}.${platform.startsWith('win32') ? 'zip' : 'tar.gz'}`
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
    const pattern = new RegExp(`^([0-9a-f]{64})\\s+\\*?(autobyteus-vpn-([^\\s]+)-${platform.replace('-', '\\-')}\\.(?:tar\\.gz|zip))$`)
    for (const line of sums.split('\n')) {
      const match = pattern.exec(line.trim())
      if (match) return { location: joinLocation(override, match[2]), sha256: match[1], version: match[3], fileName: match[2] }
    }
    throw new Error(`The network program folder has no build for ${platform}.`)
  }
  const sha256 = PROGRAM_SHA256[platform]
  if (!sha256) throw new Error(`The network program has no build for ${platform}.`)
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`The network program ${PROGRAM_VERSION} is not released yet, so AutoByteus VPN cannot be installed. Nothing was downloaded.`)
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

let program = null // { child, pending: Map, next, ready: Promise, started, closed, reportTimer }
/** On: `start` was asked for and no `stop` since (a start in progress, a running program, or a restart after a crash). */
let wanted = false
let startFailure = null
let restartTimer = null
let restarts = 0
let startToken = 0

/** Removes anything that could be a code or a key from a line the program wrote. */
export const redact = (line) => String(line).replace(/abvpn_[A-Za-z0-9]+/g, '<code>').replace(/[A-Za-z0-9+/]{43}=/g, '<key>')

function launch(ctx, installation) {
  const socket = ctx.privateNetwork?.callerSocketPath
  if (!socket) throw new Error(TEXT.noSocket)
  const child = spawn(installation.binaryPath, ['--state-dir', paths(ctx).state, '--caller-socket', socket],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const state = { child, pending: new Map(), next: 0, started: false, closed: false, reportTimer: null }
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
      if (message.event === 'ready') {
        state.started = true
        ctx.log(`program ${message.result?.version ?? PROGRAM_VERSION} started`)
        resolveReady()
        keepReporting(ctx, state)
        continue
      }
      if (message.event === 'changed') { void look(ctx).catch(() => undefined); continue }
      if (message.event) continue
      const waiting = state.pending.get(message.id)
      if (!waiting) continue
      state.pending.delete(message.id)
      if (message.ok) waiting.resolve(message.result)
      else waiting.reject(Object.assign(new Error(message.error?.message || 'The network program refused the request.'), { code: message.error?.code }))
    }
  })
  let lastLine = ''
  let rest = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    const lines = `${rest}${chunk}`.split('\n')
    rest = lines.pop().slice(-4000)
    for (const line of lines) {
      if (!line.trim()) continue
      lastLine = redact(line.trim())
      ctx.log(lastLine)
    }
  })
  child.stdin.on('error', () => undefined)
  child.on('error', (error) => rejectReady(error))
  child.on('close', (code) => {
    state.closed = true
    clearTimeout(state.reportTimer)
    rejectReady(new Error(`The network program stopped (exit ${code}).`))
    for (const waiting of state.pending.values()) waiting.reject(new Error('The network program stopped.'))
    state.pending.clear()
    // Stopped on purpose: stopProgram took it first.
    if (program !== state) return
    program = null
    ctx.log(`program stopped unexpectedly (exit ${code})${lastLine ? `: ${lastLine}` : ''}`)
    const delay = RESTART_DELAYS_MS[Math.min(restarts, RESTART_DELAYS_MS.length - 1)]
    restarts += 1
    // One retry waits at a time: a question while it is stopped launches it too, and each failure would add a retry.
    clearTimeout(restartTimer)
    restartTimer = setTimeout(() => { restartTimer = null; void ensureProgram(ctx).catch((error) => { startFailure = error.message }) }, delay)
  })
  return state
}

async function ensureProgram(ctx) {
  if (!wanted) throw new Error(TEXT.turnedOff)
  const installation = await readInstallation(ctx)
  if (!installation) throw new Error(TEXT.missing.en)
  await fs.mkdir(paths(ctx).state, { recursive: true, mode: 0o700 })
  // Turned off, or started by another call, while this one waited for the disk.
  if (!wanted) throw new Error(TEXT.turnedOff)
  if (program) { await program.ready; return program }
  const state = launch(ctx, installation)
  program = state
  let late
  const timeout = new Promise((_, reject) => {
    late = setTimeout(() => reject(new Error('The network program did not start within 20 seconds.')), READY_TIMEOUT_MS)
    late.unref?.()
  })
  try {
    await Promise.race([state.ready, timeout])
  } catch (error) {
    state.child.kill()
    throw error
  } finally {
    clearTimeout(late)
  }
  restarts = 0
  startFailure = null
  return state
}

async function request(ctx, action, input) {
  const state = await ensureProgram(ctx)
  const id = String(++state.next)
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject })
    state.child.stdin.write(`${JSON.stringify({ id, action, input })}\n`)
  })
}

async function stopProgram() {
  clearTimeout(restartTimer)
  restartTimer = null
  const state = program
  program = null
  if (!state) return
  clearTimeout(state.reportTimer)
  if (state.closed) return
  const closed = new Promise((resolve) => state.child.once('close', resolve))
  state.child.stdin.end()
  // The node gives stop() 5 s.
  const kill = setTimeout(() => state.child.kill('SIGKILL'), 4_000)
  await closed
  clearTimeout(kill)
}

// ------------------------------------------------------------------------------------- what the node and program say

/** Tells the program what the node knows about this computer: names, codes and the port note depend on it. */
async function report(ctx) {
  await request(ctx, 'localHost', await ctx.privateNetwork.host())
}

/** At the program's start, then every minute; ends with that program. */
function keepReporting(ctx, state) {
  const turn = async () => {
    if (program !== state || state.closed) return
    let delay = REPORT_MS
    try { await report(ctx) } catch { delay = REPORT_RETRY_MS }
    if (program !== state || state.closed) return
    state.reportTimer = setTimeout(turn, delay)
    state.reportTimer.unref?.()
  }
  void turn()
}

/** What this computer is now: the page's answer and the role status; also kept for when the program does not run. */
async function look(ctx) {
  const [page, role] = await Promise.all([request(ctx, 'page'), request(ctx, 'status')])
  await keepLastKnown(ctx, page, role)
  return { page, role }
}

/** One change the owner asked for; what happened is logged without any code, key, password or address. */
async function change(ctx, action, input) {
  const answer = await request(ctx, action, input)
  ctx.log(`${action}: ${answer?.refused ? `refused (${answer.refused})` : 'done'}`)
  return answer
}

/** The page's answer with the node's facts: this computer's VPN name, and whether AutoByteus on each phone is `paired`. */
async function pageWithPhones(ctx) {
  const page = await request(ctx, 'page')
  if (page.state !== 'server') return page
  const [role, connected] = await Promise.all([request(ctx, 'status'), ctx.privateNetwork.connectedPhones()])
  const paired = new Set(connected)
  return {
    ...page,
    node: role.server?.name ?? '',
    devices: page.devices.map((device) => (device.kind === 'phone' ? { ...device, paired: paired.has(device.id) } : device)),
  }
}

/** The named fields of an action's input, and nothing else. */
const fields = (input, ...names) => Object.fromEntries(names.filter((name) => input?.json?.[name] !== undefined).map((name) => [name, input.json[name]]))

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
    await writeJson(p.installation, { programVersion: source.version, binary })
    ctx.log(`install: network program ${source.version} ready`)
  },

  /** Run at node start and when turned on: the program takes up its saved role. */
  async start(ctx) {
    wanted = true
    startFailure = null
    const token = ++startToken
    try {
      await ensureProgram(ctx)
    } catch (error) {
      // A stop during this start wins: it is no failure.
      if (token !== startToken) return
      startFailure = error.message
      throw error
    }
    if (token !== startToken) await stopProgram()
  },

  async status(ctx) {
    const known = await readLastKnown(ctx)
    const last = { needsSetup: !known, ...warningsOf(known) }
    if (!(await readInstallation(ctx))) return card(TEXT.missing, false)
    if (!wanted) return card(known?.role === 'server' ? TEXT.offServer : TEXT.off, false, last)
    // A program that cannot start is a fault to be seen, not a network still to set up.
    if (startFailure) return { ready: false, message: startFailure, ...warningsOf(known) }
    if (!program?.started) return card(TEXT.starting, false, last)
    try {
      const { page } = await look(ctx)
      const now = await readLastKnown(ctx)
      return card(lineOf(page), readyOf(page), {
        needsSetup: page.state === 'new' || (page.state === 'starting' && !now), ...warningsOf(now),
      })
    } catch (error) {
      return { ready: false, message: error.message, ...last }
    }
  },

  async stop(ctx) {
    wanted = false
    startToken += 1
    if (program) ctx.log('program stopped')
    await stopProgram()
  },

  actions: {
    // The node's role.
    async status(ctx) {
      const { page, role } = await look(ctx)
      return { ...role, message: lineOf(page)?.en ?? '' }
    },
    async machines(ctx) { return request(ctx, 'machines') },
    /** The desktop's proxy: the relay's port and its per-start credential. */
    async relay(ctx) { return request(ctx, 'relay') },
    async phones(ctx) { return request(ctx, 'phones') },
    async namePhone(ctx, input) { return request(ctx, 'namePhone', fields(input, 'device', 'name')) },

    // The extension's page. An answer is the program's (`page` adds the node's facts): a refusal is data, `{refused: "<code>"}`.
    async page(ctx) { return pageWithPhones(ctx) },
    /** A phone's code, new or renewed. The node is told before the page has it: a phone can be faster than the page. */
    async addPhone(ctx, input) {
      const answer = await change(ctx, 'addPhone', fields(input, 'device'))
      if (!answer.refused) await ctx.privateNetwork.phoneAdded(answer.device)
      return answer
    },
    async start(ctx, input) {
      // A code and the port note carry what the node knows now; without it the program keeps what it knew.
      await report(ctx).catch(() => undefined)
      return change(ctx, 'start', fields(input, 'port', 'address'))
    },
    async join(ctx, input) { return change(ctx, 'join', fields(input, 'code')) },
    async leave(ctx) { return change(ctx, 'leave') },
    async addComputer(ctx, input) { return change(ctx, 'addComputer', fields(input, 'device')) },
    async makeFile(ctx, input) { return change(ctx, 'makeFile', fields(input, 'name', 'device')) },
    async remove(ctx, input) {
      const { device } = fields(input, 'device')
      // The node first ends the access a phone got over this VPN: were the removal to fail after it, removing again
      // completes it, while a device taken off first could not be named to the node again.
      if (typeof device === 'string' && device) await ctx.privateNetwork.deviceRemoved(device)
      return change(ctx, 'remove', { device })
    },
    async setAddress(ctx, input) {
      await report(ctx).catch(() => undefined)
      return change(ctx, 'setAddress', fields(input, 'address', 'port', 'domainUpdate'))
    },
    async retry(ctx) { return change(ctx, 'retry') },
  },
}
