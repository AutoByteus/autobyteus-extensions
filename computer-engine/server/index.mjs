// The Computer Engine's server part (id `computer-engine`; AutoByteus extension contract, version 10, §4;
// `provides: "computer-engine"`, autobyteus-770 C-2, autobyteus-808 C-2). It brings agents the five computer tools
// (contract version 8) and handles them: AutoByteus manages the computers themselves and gives this part
// `ctx.computers` (contract version 10, autobyteus-961).
//
// Lima runs a Linux machine with rootful Docker inside: vz on Apple silicon, QEMU with KVM on Linux x86_64.
// The part installs nothing outside ctx.dir and ctx.shortDir. It checks Linux prerequisites but never installs them.
// An update replaces only the changed programs and keeps the machine (DS-015).
// Core calls its role actions: `start { hostFolders }` (each folder at its own `mountPoint`, autobyteus-808 C-2) answers where its Docker listens, `stop {}` stops the machine
// (every container in it stops with it). A stop never waits behind a start: it cancels it (autobyteus-770 C-2, SR-008).
// One self-contained module: Node built-ins only.
//
// ctx.dir holds:
//   downloads/      the pinned files, each checked by SHA-256 (kept: a later install with the same pins reuses them)
//   lima/           Lima (limactl and its guest agent)
//   docker/docker   the Docker CLI core calls
//   docker-config/  the CLI's own config, so the user's ~/.docker (contexts, credential helpers) never applies
//   home/           HOME for limactl
//   engine.json     the stamp (autobyteus-808 C-D) { pins: { lima, cli, engine }, image: { file, sha256 } }: the programs
//                   set up and the original image; its absence (not an unreadable record) means not set up
// ctx.shortDir (core's short folder for this role, `<app data>/vm/<6 hex>`; created here) is LIMA_HOME: the machine `c`
// (its disk and sockets), whose socket paths must stay under the platform's limit (autobyteus-770 SR-007).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants as fsConstants, createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'

// ── 1. Pins and layout: what it is made of, where everything is, how it runs a program and shares a folder ──

/** The pinned files: each upstream's own checksum (Lima's SHA256SUMS, Ubuntu's SHA256SUMS; Docker's static files hashed). */
const DARWIN_ARM64_PINS = Object.freeze({
  lima: Object.freeze({
    label: 'Lima 2.3.1', file: 'lima-2.3.1-Darwin-arm64.tar.gz',
    url: 'https://github.com/lima-vm/lima/releases/download/v2.3.1/lima-2.3.1-Darwin-arm64.tar.gz',
    sha256: '79d2b6c357cfd1c4a93ead440d7f545c5b5e159d1c2090c4a2b418cfa4198bc1',
  }),
  image: Object.freeze({
    label: 'Ubuntu 26.04', file: 'ubuntu-26.04-server-cloudimg-arm64-20261129.img',
    url: 'https://cloud-images.ubuntu.com/releases/resolute/release-20261129/ubuntu-26.04-server-cloudimg-arm64.img',
    sha256: 'acb311a9343b123eab094ffd2bc21ba29dea96a39d40f24f0aff3feef1492a89',
  }),
  engine: Object.freeze({
    label: 'Docker Engine 29.10.2', file: 'docker-29.10.2-linux-aarch64.tgz',
    url: 'https://download.docker.com/linux/static/stable/aarch64/docker-29.10.2.tgz',
    sha256: '99b00c61e432feedd1c723fb95c9d8b639e7d46948d527346764f467611d205f',
  }),
  cli: Object.freeze({
    label: 'Docker CLI 29.10.2', file: 'docker-29.10.2-darwin-aarch64.tgz',
    url: 'https://download.docker.com/mac/static/stable/aarch64/docker-29.10.2.tgz',
    sha256: 'd014808f55a299eb8f61c8c13c47fc673bf8092a92ff87c48b33dc975fe895f6',
  }),
})
// One archive supplies two independently replaceable programs on Linux.
const DOCKER_LINUX_X86_64 = Object.freeze({
  label: 'Docker 29.10.2', file: 'docker-29.10.2-linux-x86_64.tgz',
  url: 'https://download.docker.com/linux/static/stable/x86_64/docker-29.10.2.tgz',
  sha256: '6813af07af22b513006ef8c5a06ce9de8e19342274fdd300999ebd11ef5501d9',
})
const LINUX_X64_PINS = Object.freeze({
  lima: Object.freeze({
    label: 'Lima 2.3.1', file: 'lima-2.3.1-Linux-x86_64.tar.gz',
    url: 'https://github.com/lima-vm/lima/releases/download/v2.3.1/lima-2.3.1-Linux-x86_64.tar.gz',
    sha256: '7689effbf7725295236084c620d8f6c53e3a5a8d262f14c92fd2e19459e51f13',
  }),
  image: Object.freeze({
    label: 'Ubuntu 26.04', file: 'ubuntu-26.04-server-cloudimg-amd64-20261129.img',
    url: 'https://cloud-images.ubuntu.com/releases/resolute/release-20261129/ubuntu-26.04-server-cloudimg-amd64.img',
    sha256: '28e6cfe70a195c262710462f8047639f7948b48adcb4a3f1417fe1a53850ab6d',
  }),
  engine: DOCKER_LINUX_X86_64,
  cli: DOCKER_LINUX_X86_64,
})

// Limits include the socket's terminating NUL. Linux uses SeaBIOS and QEMU-enforced Read;
// mmap on every 9p mount avoids stale host contents with the default Read cache.
export const BUILDS = Object.freeze({
  'darwin-arm64': Object.freeze({
    pins: DARWIN_ARM64_PINS,
    vm: Object.freeze({ vmType: 'vz', arch: 'aarch64', mountType: 'virtiofs' }),
    socketLimit: 104,
    hostCheck: null,
  }),
  'linux-x64': Object.freeze({
    pins: LINUX_X64_PINS,
    vm: Object.freeze({ vmType: 'qemu', arch: 'x86_64', mountType: '9p', ninePCache: 'mmap', legacyBIOS: true }),
    socketLimit: 108,
    hostCheck: checkLinuxX64Host,
  }),
})
/** A developer's folder of the pinned files (named as each pin's `file`), read at each install; each is still SHA-checked. */
export const DOWNLOADS_ENV = 'AUTOBYTEUS_COMPUTER_ENGINE_DOWNLOADS'
const INSTANCE = 'c'
const TOOL_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const LONGEST_LIMA_SOCKET = 'ssh.sock.1234567890123456'

export const TEXT = Object.freeze({
  running: 'Running',
  stopped: 'Stopped: starts when a computer starts',
  notSetUp: 'Not set up: update it again in Settings → Extensions.',
  stampUnreadable: (reason) => `Its setup record cannot be read: ${reason}. Nothing was deleted.`,
  cancelled: 'The Computer Engine was stopped while it started.',
  noBuild: (platform) => `The Computer Engine has no build for ${platform}.`,
  noShortDir: 'This AutoByteus gives the Computer Engine no short folder (ctx.shortDir): update AutoByteus.',
  pathTooLong: (dir, bytes, limit) => `The Computer Engine cannot run from ${dir}: this system allows a socket path of at most `
    + `${limit - 1} bytes, and the virtual machine's would have ${bytes}. Nothing was downloaded.`,
})

/** Bounds, in ms: core stops a server part within 5 s (graceful 3 s, then forced). */
export const LIMITS = Object.freeze({
  create: 600_000, boot: 180_000, docker: 60_000, list: 4_000, lifecycleList: 400,
  statusListLinux: 3_000, qemuVersion: 1_000,
  stopGraceful: 60_000, stopForced: 10_000, lifecycleGraceful: 3_000, lifecycleForced: 1_400,
})

// ── Linux host requirements and guidance (DS-004). No privileged operations. ──
/** The host's facts, read on this computer; tests give a scripted one. */
const realHost = Object.freeze({
  /** 'ok', 'absent' (no /dev/kvm) or 'denied' (it cannot be opened read-write). */
  openKvm: () => fs.open('/dev/kvm', fsConstants.O_RDWR)
    .then((handle) => handle.close().then(() => 'ok'), (error) => (error.code === 'ENOENT' ? 'absent' : 'denied')),
  /** The program's path on TOOL_PATH (the PATH limactl gets), or null. */
  findProgram: async (name) => {
    for (const dir of TOOL_PATH.split(':')) {
      const file = path.join(dir, name)
      if (await fs.access(file, fsConstants.X_OK).then(() => true, () => false)) return file
    }
    return null
  },
  /** `x.y.z` from `<program> --version` within `timeoutMs`, or null. */
  qemuVersion: async (program, timeoutMs) =>
    (await run(program, ['--version'], { env: { PATH: TOOL_PATH }, timeoutMs })).stdout.match(/version (\d+\.\d+(?:\.\d+)?)/)?.[1] ?? null,
  osRelease: () => fs.readFile('/etc/os-release', 'utf8').catch(() => ''),
})

/** The host check's texts for x86_64 (autobyteus-27 design § The host check's steps). */
export const HOST_STEPS = Object.freeze({
  qemuProgram: 'qemu-system-x86_64',
  minQemu: Object.freeze([6, 2]),
  retry: Object.freeze({
    fresh: ', and Install again.',
    retained: '. Reopen Settings → Extensions and retry the action you chose when it is available.',
    start: '. When the Computer Engine is on, try starting a computer again.',
  }),
  /** Packages per distribution family: its install command, QEMU's packages, ssh's package. */
  families: Object.freeze({
    debian: Object.freeze({ install: 'sudo apt install --no-install-recommends', qemu: 'qemu-system-x86 qemu-utils', ssh: 'openssh-client' }),
    fedora: Object.freeze({ install: 'sudo dnf install', qemu: 'qemu-system-x86-core qemu-img', ssh: 'openssh-clients' }),
    arch: Object.freeze({ install: 'sudo pacman -S', qemu: 'qemu-base', ssh: 'openssh' }),
  }),
  /** Another distribution: what to install, named. */
  other: Object.freeze({ qemu: 'QEMU (qemu-system-x86_64 and qemu-img)', ssh: 'the OpenSSH client' }),
  needs: Object.freeze({
    kvmAbsent: 'hardware virtualization (/dev/kvm is missing)',
    kvmDenied: 'access to /dev/kvm',
    qemuMissing: 'QEMU (qemu-system-x86_64 and qemu-img in /usr/bin)',
    qemuOld: (found) => `QEMU 6.2 or newer (this computer has ${found})`,
    sshMissing: 'the OpenSSH client (ssh)',
  }),
  firmware: "turn on virtualization (Intel VT-x or AMD-V) in this computer's firmware settings",
  update: 'update to a release of your distribution with QEMU 6.2 or newer (for example Ubuntu 22.04, Debian 12 or Fedora 36)',
  group: 'sudo usermod -aG kvm $USER',
})

const joinAnd = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

/** The family from /etc/os-release: `ID` and the whole words of `ID_LIKE`. RHEL-like systems ship QEMU outside TOOL_PATH. */
const familyOf = (osRelease) => {
  const field = (key) => osRelease.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2').toLowerCase() ?? ''
  const words = [field('ID'), ...field('ID_LIKE').split(/\s+/)]
  if (words.includes('debian') || words.includes('ubuntu')) return 'debian'
  if (field('ID') === 'fedora') return 'fedora'
  if (words.includes('arch')) return 'arch'
  return 'other'
}

const olderThan = (version, [major, minor]) => {
  const [foundMajor, foundMinor] = version.split('.').map(Number)
  return foundMajor < major || (foundMajor === major && foundMinor < minor)
}

/** linux-x64's host check: null, or one line naming what is missing and the one step that adds it (REQ-002). */
async function checkLinuxX64Host(host, context) {
  const s = HOST_STEPS
  const kvm = await host.openKvm()
  const [qemuPath, imgPath, sshPath] = await Promise.all([s.qemuProgram, 'qemu-img', 'ssh'].map((name) => host.findProgram(name)))
  const found = qemuPath && imgPath ? await host.qemuVersion(qemuPath, LIMITS.qemuVersion) : null
  // A version that cannot be read counts as ok: Lima then fails at boot with its own message.
  const qemu = !(qemuPath && imgPath) ? 'missing' : found && olderThan(found, s.minQemu) ? 'old' : 'ok'
  const ssh = sshPath ? 'ok' : 'missing'
  const needs = [
    kvm === 'absent' && s.needs.kvmAbsent, kvm === 'denied' && s.needs.kvmDenied,
    qemu === 'missing' && s.needs.qemuMissing, qemu === 'old' && s.needs.qemuOld(found),
    ssh === 'missing' && s.needs.sshMissing,
  ].filter(Boolean)
  if (needs.length === 0) return null
  const parts = [kvm === 'absent' && s.firmware, qemu === 'old' && s.update].filter(Boolean)
  const commands = []
  if (qemu === 'missing' || ssh === 'missing') {
    const family = familyOf(await host.osRelease())
    const packages = s.families[family]
    const which = [qemu === 'missing' && 'qemu', ssh === 'missing' && 'ssh'].filter(Boolean)
    if (packages) commands.push(`${packages.install} ${which.map((name) => packages[name]).join(' ')}`)
    else parts.push(`install ${joinAnd(which.map((name) => s.other[name]))} with your distribution's packages`)
  }
  if (kvm === 'denied') commands.push(s.group)
  if (commands.length) parts.push(`run: ${commands.join(' && ')}`)
  const todo = parts.join('; then ')
  return `The Computer Engine needs ${joinAnd(needs)}. ${todo[0].toUpperCase()}${todo.slice(1)}`
    + `${kvm === 'denied' ? ', then log out and back in' : ''}${s.retry[context]}`
}

/** Where everything is: the machine in ctx.shortDir, the rest in ctx.dir. */
const layout = (ctx) => {
  if (!ctx.shortDir) throw new Error(TEXT.noShortDir)
  return layoutIn(ctx.dir, ctx.shortDir)
}
const layoutIn = (dir, shortDir) => ({
  downloads: path.join(dir, 'downloads'),
  lima: path.join(dir, 'lima'),
  limactl: path.join(dir, 'lima', 'bin', 'limactl'),
  limaHome: shortDir,
  instance: path.join(shortDir, INSTANCE),
  home: path.join(dir, 'home'),
  cli: path.join(dir, 'docker'),
  docker: path.join(dir, 'docker', 'docker'),
  dockerConfig: path.join(dir, 'docker-config'),
  createYaml: path.join(dir, 'vm.yaml'),
  instanceYaml: path.join(shortDir, INSTANCE, 'lima.yaml'),
  stamp: path.join(dir, 'engine.json'),
})

const dockerSocket = (l) => path.join(l.instance, 'sock', 'docker.sock')

/**
 * Refuses a ctx.shortDir whose machine's sockets would reach the platform limit, before anything is downloaded or created
 * (CRR-001 F-1): the longest of Lima's own sockets and Docker's, measured on its real path as Lima measures it.
 */
const realPathOf = async (dir) => {
  const resolved = path.resolve(dir)
  const parent = path.dirname(resolved)
  return fs.realpath(resolved).catch(async () => (parent === resolved ? resolved : path.join(await realPathOf(parent), path.basename(resolved))))
}

const checkSocketPaths = async (ctx, limit) => {
  const real = layoutIn(ctx.dir, await realPathOf(layout(ctx).limaHome))
  const bytes = Math.max(...[path.join(real.instance, LONGEST_LIMA_SOCKET), dockerSocket(real)].map((p) => Buffer.byteLength(p)))
  if (bytes >= limit) throw new Error(TEXT.pathTooLong(ctx.shortDir, bytes, limit))
}

const exists = (file) => fs.access(file).then(() => true, () => false)
const lastLines = (text, count = 3) => String(text).trim().split('\n').slice(-count).join(' | ').slice(0, 400) || 'no message'

/**
 * One program run, never a shell, in its own process group. The group is killed at `timeoutMs`, or when `signal` aborts
 * (a stop cancelling the operation; then `cancelled`), and answered then (a child it left may hold its output open).
 */
const run = (command, args, { env, timeoutMs, signal }) => new Promise((resolve) => {
  if (signal?.aborted) {
    resolve({ code: null, stdout: '', stderr: 'cancelled', cancelled: true })
    return
  }
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let stdout = ''
  let stderr = ''
  let settled = false
  const killGroup = (rounds = 100) => {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
      return
    }
    if (rounds > 1) setTimeout(killGroup, 10, rounds - 1)
  }
  const onAbort = () => { killGroup(); settle({ code: null, stdout, stderr: `${stderr}\ncancelled`, cancelled: true }) }
  const settle = (result) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    resolve(result)
  }
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const timer = setTimeout(() => { killGroup(); settle({ code: null, stdout, stderr: `${stderr}\ntimed out after ${timeoutMs} ms` }) }, timeoutMs)
  signal?.addEventListener('abort', onAbort, { once: true })
  child.on('close', (code) => settle({ code, stdout, stderr }))
  child.on('error', (error) => settle({ code: null, stdout, stderr: String(error.message) }))
})

const sha256Of = (file) => new Promise((resolve, reject) => {
  const hash = createHash('sha256')
  createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject)
})

/**
 * The machine's description: our own, no Lima template, nothing downloaded by Lima; `image` the one it was made from
 * (the stamp's); the host folders it shares, each at its own mount point (C-2).
 */
const vmYaml = (ctx, vm, image, hostFolders) => {
  const memoryGiB = Math.max(4, Math.floor(os.totalmem() / 2 ** 30 / 2))
  const cache = vm.ninePCache ? `\n  9p:\n    cache: ${JSON.stringify(vm.ninePCache)}` : ''
  const mounts = hostFolders.map((folder) => `- location: ${JSON.stringify(folder.path)}\n  mountPoint: ${JSON.stringify(folder.mountPoint)}`
    + `\n  writable: ${folder.writable}${cache}`).join('\n')
  return `vmType: ${vm.vmType}
os: Linux
arch: ${vm.arch}
cpus: ${os.cpus().length}
memory: ${memoryGiB}GiB
disk: 100GiB
${vm.legacyBIOS ? 'firmware:\n  legacyBIOS: true\n' : ''}images:
- location: ${JSON.stringify(path.join(layout(ctx).downloads, image.file))}
  arch: ${vm.arch}
  digest: "sha256:${image.sha256}"
mountType: ${vm.mountType}
mounts:${hostFolders.length ? `\n${mounts}` : ' []'}
containerd: { system: false, user: false }
ssh:
  loadDotSSHPubKeys: false
param:
  internal_netplanOptional: "true"
hostResolver:
  hosts:
    host.docker.internal: host.lima.internal
portForwards:
- guestSocket: /var/run/docker.sock
  hostSocket: "{{.Dir}}/sock/docker.sock"
`
}

/** The `mounts:` block of a lima.yaml as `vmYaml` writes it: the folders a machine shares. */
const mountsOf = (yaml) => /^mounts:(.*?)^[a-zA-Z]\w*:/ms.exec(yaml)?.[1] ?? null

/** Deduplicate only the selected transfers, not the program replacements or their stamp entries. */
const transfers = (pins, names, retainedImage) => {
  const files = new Map()
  for (const name of names) files.set(pins[name].file, pins[name])
  // A transfer must not overwrite an unchanged program's archive or this machine's original image.
  for (const pin of [pins.lima, pins.cli, pins.engine, retainedImage ?? pins.image]) {
    const selected = files.get(pin.file)
    if (selected && selected.sha256 !== pin.sha256) throw new Error(`Conflicting SHA-256 pins for ${pin.file}.`)
  }
  return [...files.values()]
}
const goOn = (signal) => { if (signal.aborted) throw new Error(TEXT.cancelled) }

/** Tests supply local builds, a scripted host and archives with scripted limactl and docker. */
export function createComputerEngine({ builds = BUILDS, host = realHost, env = process.env } = {}) {
  // ── 1. Pins and layout (continued): the programs, the stamp, the machine's own commands, program placement ──
  const buildFor = (ctx) => {
    if (!Object.hasOwn(builds, ctx.platform)) throw new Error(TEXT.noBuild(ctx.platform))
    return builds[ctx.platform]
  }
  const checkHost = async (build, context, signal) => {
    goOn(signal)
    const reason = await build.hostCheck?.(host, context)
    goOn(signal)
    if (reason) throw new Error(reason)
  }
  // Updates replace only changed programs. A machine keeps its original image (DEC-022).
  const PROGRAMS = ['lima', 'cli', 'engine']
  const ownPins = (pins) => Object.fromEntries(PROGRAMS.map((name) => [name, pins[name].sha256]))
  /** A program an update has begun to replace (C-D, SR-025): equal to no pin, so no version reads as set up. */
  const REPLACING = 'replacing'
  const limactl = (ctx, args, timeoutMs, signal) => {
    const l = layout(ctx)
    // Only what limactl needs; HOME in ctx.dir and LIMA_HOME in ctx.shortDir, so nothing lands in ~/.lima or
    // the user's Lima cache.
    return run(l.limactl, args, { env: { PATH: TOOL_PATH, HOME: l.home, LIMA_HOME: l.limaHome }, timeoutMs, signal })
  }

  class StampUnreadable extends Error {}
  const hasExactKeys = (obj, ...keys) => obj != null && Object.keys(obj).length === keys.length && keys.every((key) => Object.hasOwn(obj, key))
  const readStamp = async (file) => {
    let stamp
    try {
      stamp = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw new StampUnreadable(TEXT.stampUnreadable(error.code ?? 'it is not valid JSON'))
    }
    const { pins: recorded, image } = stamp ?? {}
    // Only 770's exact four hashes, including the image inside pins, permit rebuilding a recorded machine.
    if (hasExactKeys(stamp, 'pins') && hasExactKeys(recorded, 'lima', 'image', 'engine', 'cli')
      && Object.values(recorded).every((hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash))) return null
    const valid = hasExactKeys(recorded, ...PROGRAMS) && Object.values(recorded).every((pin) => typeof pin === 'string')
      && typeof image?.file === 'string' && typeof image.sha256 === 'string'
    if (!valid) throw new StampUnreadable(TEXT.stampUnreadable('its content is not a setup record'))
    return { pins: recorded, image: { file: image.file, sha256: image.sha256 } }
  }
  /** Atomic (SR-025): a write cut short leaves the earlier stamp. */
  const writeStamp = async (ctx, stampPins, image, signal) => {
    goOn(signal)
    const file = layout(ctx).stamp
    await fs.writeFile(`${file}.tmp`, `${JSON.stringify({ pins: stampPins, image }, null, 2)}\n`)
    goOn(signal)
    await fs.rename(`${file}.tmp`, file)
  }
  const changedPrograms = (stamp, pins) => PROGRAMS.filter((name) => stamp.pins[name] !== pins[name].sha256)
  const setUpStamp = (ctx, pins) => readStamp(layout(ctx).stamp)
    .then((stamp) => stamp && changedPrograms(stamp, pins).length === 0 ? stamp : null)

  /** The machine's status from `limactl list --json` (one JSON object a line): Running, Stopped, Broken, or Absent. */
  const vmState = async (ctx, timeoutMs = LIMITS.list, signal) => {
    if (!(await exists(layout(ctx).limactl))) return 'Absent'
    const listed = await limactl(ctx, ['list', '--json'], timeoutMs, signal)
    if (listed.cancelled) throw new Error(TEXT.cancelled)
    if (listed.code !== 0) throw new Error(`limactl list failed: ${lastLines(listed.stderr)}`)
    for (const line of listed.stdout.split('\n')) {
      try {
        const instance = JSON.parse(line)
        if (instance?.name === INSTANCE) return String(instance.status ?? 'Broken')
      } catch { /* not an instance line */ }
    }
    return 'Absent'
  }

  const requireStopped = async (ctx, signal) => {
    const state = await vmState(ctx, LIMITS.list, signal)
    if (state !== 'Stopped') throw new Error(state === 'Absent' ? TEXT.notSetUp : 'The virtual machine did not stop.')
  }

  const endpointOf = (ctx) => ({
    dockerCommand: layout(ctx).docker,
    dockerHost: `unix://${dockerSocket(layout(ctx))}`,
    dockerConfig: layout(ctx).dockerConfig,
  })

  const waitForDocker = async (ctx, deadlineMs, signal) => {
    const endpoint = endpointOf(ctx)
    const dockerEnv = { PATH: TOOL_PATH, DOCKER_HOST: endpoint.dockerHost, DOCKER_CONFIG: endpoint.dockerConfig }
    // The built-in version command asks the daemon without info's discovery of host CLI plugins.
    const args = ['version', '--format', '{{.Server.Version}}']
    const serverVersion = /^\d+\.\d+\.\d+(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i
    const until = Date.now() + deadlineMs
    for (;;) {
      const reply = await run(endpoint.dockerCommand, args, { env: dockerEnv, timeoutMs: 10_000, signal })
      goOn(signal)
      const version = reply.stdout.trim()
      if (reply.code === 0 && serverVersion.test(version)) return version
      if (Date.now() > until) {
        const reason = reply.code === 0 ? 'invalid Docker server version' : lastLines(reply.stderr, 1)
        throw new Error(`Docker in the virtual machine did not answer: ${reason}`)
      }
      await sleep(500, undefined, { signal }).catch(() => undefined)
    }
  }

  /**
   * Stops the machine: graceful, then forced; a stopped or absent machine answers at once. `forced` (a start or a stop
   * was cancelled): by force at once, also when listed stopped (a cancelled `limactl start` may have left its host
   * agent). A listing that does not answer in `listMs` (a bounded stop) counts as running. Cancelled through `signal`:
   * returns, and the stop that cancelled it stops the machine.
   */
  const stopVm = async (ctx, { gracefulMs, forcedMs, listMs = LIMITS.list, forced = false, signal }) => {
    const state = await vmState(ctx, listMs, signal).catch(() => 'Running')
    if (state === 'Absent' || (state === 'Stopped' && !forced)) return
    if (!forced) {
      const graceful = await limactl(ctx, ['stop', INSTANCE], gracefulMs, signal)
      if (graceful.code === 0 || graceful.cancelled) return
      ctx.log(`stop: not stopped in time (${lastLines(graceful.stderr, 1)}); stopping it by force`)
    }
    const stopped = await limactl(ctx, ['stop', '--force', INSTANCE], forcedMs, signal)
    if (stopped.code !== 0 && !stopped.cancelled) throw new Error(`The virtual machine did not stop: ${lastLines(stopped.stderr)}`)
  }

  const unpack = async (archive, into, members) => {
    await fs.mkdir(into, { recursive: true })
    const unpacked = await run('/usr/bin/tar', ['-xzf', archive, '-C', into, ...members], { env: { PATH: TOOL_PATH }, timeoutMs: 120_000 })
    if (unpacked.code !== 0) throw new Error(`${path.basename(archive)} could not be unpacked: ${lastLines(unpacked.stderr)}`)
  }

  /** A program's files: unpacked beside its folder (`lima.new`, `docker.new`), then renamed over it (DS-015). */
  const placeProgram = async (ctx, name, pins) => {
    const l = layout(ctx)
    const [target, inside] = name === 'lima' ? [l.lima, ''] : [l.cli, 'docker']
    const [staged, old] = [`${target}.new`, `${target}.old`]
    for (const folder of [staged, old]) await fs.rm(folder, { recursive: true, force: true })
    await unpack(path.join(l.downloads, pins[name].file), staged, name === 'cli' ? ['docker/docker'] : [])
    await fs.rename(target, old).catch((error) => { if (error.code !== 'ENOENT') throw error })
    await fs.rename(path.join(staged, inside), target)
    for (const folder of [staged, old]) await fs.rm(folder, { recursive: true, force: true })
  }

  /** Docker Engine's static files into the running machine by `script` (installing or updating), then Docker asked. */
  const engineIntoVm = async (ctx, script, done, signal) => {
    const archive = path.join(layout(ctx).downloads, buildFor(ctx).pins.engine.file)
    let step = await limactl(ctx, ['copy', archive, `${INSTANCE}:/tmp/docker-linux.tgz`], LIMITS.docker, signal)
    goOn(signal)
    if (step.code !== 0) throw new Error(`Docker could not be copied into the virtual machine: ${lastLines(step.stderr)}`)
    step = await limactl(ctx, ['shell', INSTANCE, 'sudo', 'sh', '-c', script], LIMITS.create, signal)
    goOn(signal)
    if (step.code !== 0) throw new Error(`Docker could not be ${done} in the virtual machine: ${lastLines(step.stderr)}`)
    ctx.log(`install: Docker ${await waitForDocker(ctx, LIMITS.docker, signal)} answers in the virtual machine`)
  }

  // ── 2. Set-up: a new machine ──
  const UNPACK_ENGINE = ['tar -xzf /tmp/docker-linux.tgz -C /usr/local/bin --strip-components=1', 'rm /tmp/docker-linux.tgz']

  /** Docker in the machine, from the static files: rootful, started at boot, containers stopped within 1 s at shutdown. */
  const provisionScript = () => [
    'set -eu',
    ...UNPACK_ENGINE,
    'mkdir -p /etc/docker',
    `printf '%s\\n' '{"shutdown-timeout": 1}' > /etc/docker/daemon.json`,
    "cat > /etc/systemd/system/docker.service <<'UNIT'",
    '[Unit]',
    'Description=Docker Engine (AutoByteus Computer Engine)',
    'After=network-online.target',
    'Wants=network-online.target',
    '[Service]',
    'ExecStart=/usr/local/bin/dockerd',
    'Delegate=yes',
    'KillMode=process',
    'LimitNOFILE=infinity',
    '[Install]',
    'WantedBy=multi-user.target',
    'UNIT',
    'systemctl daemon-reload',
    'systemctl enable --now docker.service',
  ].join('\n')

  /** Deletes the machine, stopped by force first; nothing of it is left in ctx.shortDir. */
  const deleteVm = async (ctx) => {
    const l = layout(ctx)
    if (!(await exists(l.instance))) return
    if (await exists(l.limactl)) {
      await limactl(ctx, ['stop', '--force', INSTANCE], 30_000)
      await limactl(ctx, ['delete', '--force', INSTANCE], 60_000)
    }
    await fs.rm(l.instance, { recursive: true, force: true })
  }

  /** An earlier run of its own that did not finish (no stamp): its machine, its unpacked files, partial downloads. */
  const clearUnfinished = async (ctx) => {
    const l = layout(ctx)
    const left = await Promise.all([l.instance, l.lima, l.cli, l.home, l.dockerConfig, l.createYaml].map(exists))
    if (left.some(Boolean)) ctx.log('install: clearing an earlier install that did not finish')
    await deleteVm(ctx)
    for (const folder of [l.limaHome, l.lima, l.cli, l.home, l.dockerConfig, l.createYaml]) await fs.rm(folder, { recursive: true, force: true })
    await removePartials(l)
  }

  const removePartials = async (l) => {
    for (const name of await fs.readdir(l.downloads).catch(() => [])) {
      if (name.endsWith('.part')) await fs.rm(path.join(l.downloads, name), { force: true })
    }
  }

  /** One pinned file into downloads/, streamed and hashed; a kept file that matches its pin is not fetched again. */
  const download = async (ctx, pin, index, count, signal) => {
    goOn(signal)
    const l = layout(ctx)
    const target = path.join(l.downloads, pin.file)
    if ((await exists(target)) && (await sha256Of(target)) === pin.sha256) {
      ctx.log(`install: ${pin.label} already downloaded`)
      return
    }
    await fs.rm(target, { force: true })
    const part = `${target}.part`
    const folder = env[DOWNLOADS_ENV]?.trim()
    const source = folder ? path.join(folder, pin.file) : pin.url
    const message = `Downloading ${pin.label} (${index + 1} of ${count})`
    ctx.progress({ message, percent: null })
    ctx.log(`install: downloading ${pin.label} from ${source}`)
    const hash = createHash('sha256')
    let lastPercent = -1
    try {
      let body
      let total
      if (folder) {
        total = (await fs.stat(source)).size
        body = createReadStream(source)
      } else {
        const response = await fetch(source, { redirect: 'follow', signal })
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
        total = Number(response.headers.get('content-length')) || 0
        body = Readable.fromWeb(response.body)
      }
      let received = 0
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          hash.update(chunk)
          received += chunk.length
          const percent = total ? Math.floor((received / total) * 100) : null
          if (percent !== null && percent !== lastPercent) { lastPercent = percent; ctx.progress({ message, percent }) }
          callback(null, chunk)
        },
      })
      await pipeline(body, meter, createWriteStream(part), { signal })
    } catch (error) {
      await fs.rm(part, { force: true })
      throw new Error(`Could not download ${pin.label}: ${error.message}`)
    }
    if (hash.digest('hex') !== pin.sha256) {
      await fs.rm(part, { force: true })
      throw new Error(`${pin.label}: the download does not match its SHA-256 pin; nothing was changed.`)
    }
    await fs.rename(part, target)
  }

  /** A new machine: created from this version's image and provisioned offline, stopped, then the stamp. */
  const setUp = async (ctx, build, signal) => {
    const l = layout(ctx)
    const { pins, vm } = build
    await fs.rm(l.stamp, { force: true })
    await deleteVm(ctx)
    try {
      for (const folder of [l.home, l.dockerConfig]) await fs.rm(folder, { recursive: true, force: true })
      for (const name of ['lima', 'cli']) await placeProgram(ctx, name, pins)
      await fs.mkdir(l.home, { recursive: true })
      await fs.mkdir(l.dockerConfig, { recursive: true })
      await fs.writeFile(path.join(l.dockerConfig, 'config.json'), '{}\n')
      await fs.mkdir(l.limaHome, { recursive: true })
      await fs.writeFile(l.createYaml, vmYaml(ctx, vm, pins.image, []))
      await checkHost(build, 'fresh', signal)
      ctx.progress({ message: 'Creating the virtual machine', percent: null })
      ctx.log('install: creating the virtual machine')
      const step = await limactl(ctx, ['start', '--name', INSTANCE, '--tty=false', l.createYaml], LIMITS.create, signal)
      goOn(signal)
      if (step.code !== 0) throw new Error(`The virtual machine could not be created: ${lastLines(step.stderr)}`)
      ctx.progress({ message: 'Installing Docker in the virtual machine', percent: null })
      ctx.log('install: installing Docker in the virtual machine')
      await engineIntoVm(ctx, provisionScript(), 'installed', signal)
      await stopVm(ctx, { gracefulMs: LIMITS.stopGraceful, forcedMs: LIMITS.stopForced, signal })
      await requireStopped(ctx, signal)
      await writeStamp(ctx, ownPins(pins), { file: pins.image.file, sha256: pins.image.sha256 }, signal)
      ctx.log('install: the virtual machine is set up and stopped')
    } catch (error) {
      if (!signal.aborted) await deleteVm(ctx).catch(() => undefined)
      throw error
    }
  }

  // ── 3. In-place update, and install, which sets up or updates ──
  /** A newer Docker Engine in the kept machine (DS-015): its programs replaced while it is stopped; its data stays. */
  const updateEngineScript = () => ['set -eu', 'systemctl stop docker.service', ...UNPACK_ENGINE, 'systemctl start docker.service'].join('\n')

  // Keep the disk and volumes. Boot without shared folders only to update Docker Engine (DS-015).
  // Mark the changed programs before replacing any: a retry repeats them until the final stamp (SR-025).
  const updateInPlace = async (ctx, stamp, changed, build, signal) => {
    const { pins, vm } = build
    ctx.log(`install: updating ${changed.map((name) => pins[name].label).join(', ')}; the virtual machine is kept`)
    await writeStamp(ctx, { ...stamp.pins, ...Object.fromEntries(changed.map((name) => [name, REPLACING])) }, stamp.image, signal)
    for (const name of changed.filter((name) => name !== 'engine')) {
      goOn(signal)
      ctx.progress({ message: `Updating to ${pins[name].label}`, percent: null })
      await placeProgram(ctx, name, pins)
    }
    if (changed.includes('engine')) {
      await requireStopped(ctx, signal)
      await checkHost(build, 'retained', signal)
      ctx.progress({ message: 'Starting the virtual machine', percent: null })
      await fs.writeFile(layout(ctx).instanceYaml, vmYaml(ctx, vm, stamp.image, []))
      try {
        const started = await limactl(ctx, ['start', INSTANCE, '--tty=false'], LIMITS.boot, signal)
        goOn(signal)
        if (started.code !== 0) throw new Error(`The virtual machine did not start: ${lastLines(started.stderr)}`)
        ctx.progress({ message: `Updating Docker in the virtual machine to ${pins.engine.label}`, percent: null })
        await engineIntoVm(ctx, updateEngineScript(), 'updated', signal)
      } catch (error) {
        if (!signal.aborted) await stopVm(ctx, { forced: true, forcedMs: LIMITS.stopForced, signal }).catch(() => undefined)
        throw error
      }
      await stopVm(ctx, { gracefulMs: LIMITS.stopGraceful, forcedMs: LIMITS.stopForced, signal })
      await requireStopped(ctx, signal)
    }
    await writeStamp(ctx, ownPins(pins), stamp.image, signal)
    ctx.log('install: updated; the virtual machine is kept and stopped')
  }

  const prepare = async (ctx, signal) => {
    const build = buildFor(ctx)
    const { pins } = build
    await checkSocketPaths(ctx, build.socketLimit)
    const l = layout(ctx)
    const stamp = await readStamp(l.stamp)
    const needed = stamp ? changedPrograms(stamp, pins) : Object.keys(pins)
    const files = transfers(pins, needed, stamp?.image)
    await checkHost(build, stamp ? 'retained' : 'fresh', signal)
    if (stamp && !(await exists(l.instance))) throw new Error(TEXT.notSetUp)
    // An interrupted Lima placement may itself need repair before we can list the kept machine.
    if (stamp && needed.length && await exists(l.limactl)) await requireStopped(ctx, signal)
    if (!stamp) await clearUnfinished(ctx)
    await fs.mkdir(l.downloads, { recursive: true })
    try {
      for (const [index, pin] of files.entries()) await download(ctx, pin, index, files.length, signal)
    } finally {
      await removePartials(l)
    }
    goOn(signal)
    if (!stamp) await setUp(ctx, build, signal)
    else if (needed.length === 0) ctx.log('install: the virtual machine is kept: its programs did not change')
    else await updateInPlace(ctx, stamp, needed, build, signal)
    goOn(signal)
    const keep = new Set([...PROGRAMS.map((name) => pins[name].file), (stamp?.image ?? pins.image).file])
    for (const name of await fs.readdir(l.downloads)) {
      if (!keep.has(name)) await fs.rm(path.join(l.downloads, name), { recursive: true, force: true })
    }
  }

  // ── 4. Start and stop ──
  // The actions run one at a time, in call order, except that a stop never waits behind a start: it cancels it
  // (C-2, SR-008). The lifecycle stop waits behind nothing: it cancels every action, and a stop action it cancelled
  // answers with it (AR-010). Later actions wait for it.
  let queue = Promise.resolve()
  const active = new Set()
  let lifecycleStop = Promise.resolve()
  // Core serializes install separately. Register it for cancellation without making lifecycle stop wait behind it.
  const install = async (ctx) => {
    const entry = { kind: 'install', controller: new AbortController() }
    active.add(entry)
    try { await prepare(ctx, entry.controller.signal) } finally { active.delete(entry) }
  }
  const enqueue = (kind, operation) => {
    const entry = { kind, controller: new AbortController() }
    active.add(entry)
    const next = queue.then(() => operation(entry.controller.signal))
    queue = next.then(() => undefined, () => undefined).finally(() => active.delete(entry))
    return next
  }
  /** Cancels the actions of `kinds` in flight or queued: each one's program killed, its wait ended. Whether there were any. */
  const cancel = (kinds) => {
    const cancelled = [...active].filter((entry) => kinds.includes(entry.kind))
    for (const entry of cancelled) entry.controller.abort()
    return cancelled.length > 0
  }

  /** C-2 `mountPoint`: absolute, normalized, under /host/r/ or /host/w/, no `..`; anything else refuses the start. */
  const mountPointOf = (mountPoint) => {
    const valid = typeof mountPoint === 'string' && /^\/host\/[rw]\/[^/]/.test(mountPoint)
      && path.posix.normalize(mountPoint) === mountPoint && !mountPoint.split('/').includes('..')
    if (!valid) throw new Error(`start refuses the mount point ${JSON.stringify(mountPoint)}: it must be a normalized path under /host/r/ or /host/w/.`)
    return mountPoint
  }

  const hostFoldersOf = (json) => {
    const folders = json?.hostFolders
    const valid = Array.isArray(folders) && folders.every((folder) =>
      typeof folder?.path === 'string' && path.isAbsolute(folder.path) && typeof folder.writable === 'boolean')
    if (!valid) throw new Error('start needs hostFolders: a list of { path, writable, mountPoint } with absolute paths.')
    return folders.map((folder) => ({ path: folder.path, writable: folder.writable, mountPoint: mountPointOf(folder.mountPoint) }))
  }

  const start = (ctx, input) => {
    return enqueue('start', async (signal) => {
      goOn(signal)
      const build = buildFor(ctx)
      const hostFolders = hostFoldersOf(input?.json)
      await checkSocketPaths(ctx, build.socketLimit)
      const stamp = await setUpStamp(ctx, build.pins)
      if (!stamp) throw new Error(TEXT.notSetUp)
      let state = await vmState(ctx, LIMITS.list, signal)
      goOn(signal)
      if (state === 'Absent') throw new Error(TEXT.notSetUp)
      const yaml = vmYaml(ctx, build.vm, stamp.image, hostFolders)
      // Never an endpoint with other folders than these (C-2): a machine left running with others starts again.
      if (state === 'Running' && mountsOf(await fs.readFile(layout(ctx).instanceYaml, 'utf8').catch(() => '')) !== mountsOf(yaml)) {
        ctx.log('start: the running virtual machine shares other folders; it starts again with these')
        await stopVm(ctx, { gracefulMs: LIMITS.stopGraceful, forcedMs: LIMITS.stopForced, signal })
        await requireStopped(ctx, signal)
        state = 'Stopped'
      }
      if (state !== 'Running') {
        if (state !== 'Stopped') {
          await stopVm(ctx, { forced: true, forcedMs: LIMITS.stopForced, signal })
          await requireStopped(ctx, signal)
        }
        await checkHost(build, 'start', signal)
        // The folders apply at each start: the machine's own lima.yaml is rewritten while it is stopped.
        await fs.writeFile(layout(ctx).instanceYaml, yaml)
        ctx.log(`start: starting the virtual machine with ${hostFolders.length} shared folder(s)`)
        const started = await limactl(ctx, ['start', INSTANCE, '--tty=false'], LIMITS.boot, signal)
        goOn(signal)
        if (started.code !== 0) throw new Error(`the virtual machine did not start: ${lastLines(started.stderr)}`)
      }
      await waitForDocker(ctx, LIMITS.docker, signal)
      goOn(signal)
      return endpointOf(ctx)
    })
  }

  const stop = (ctx) => {
    // A start in flight or queued is cancelled; the machine it began is then stopped by force.
    const forced = cancel(['start'])
    return enqueue('stop', async (signal) => {
      if (!signal.aborted) await stopVm(ctx, { gracefulMs: LIMITS.stopGraceful, forcedMs: LIMITS.stopForced, forced, signal })
      // Joined by the lifecycle stop: it stops the machine, and this stop answers with it.
      if (signal.aborted) await lifecycleStop
      return {}
    })
  }

  /**
   * The node stops, or the extension is turned off, updated or removed: bounded, inside core's 5 s, behind no action.
   * Every install and action in flight is cancelled (a stop action then answers with this one), and the machine
   * stopped by force; with nothing in flight, graceful for 3 s first.
   */
  const stopForLifecycle = (ctx) => {
    const forced = cancel(['start', 'stop', 'install'])
    const listMs = LIMITS.lifecycleList
    const stopping = stopVm(ctx, forced
      ? { forced, forcedMs: LIMITS.lifecycleGraceful + LIMITS.lifecycleForced, listMs }
      : { gracefulMs: LIMITS.lifecycleGraceful, forcedMs: LIMITS.lifecycleForced, listMs })
    lifecycleStop = stopping
    queue = Promise.all([queue, stopping.catch(() => undefined)]).then(() => undefined)
    return stopping
  }

  // ── 5. Status ──
  const status = async (ctx) => {
    const build = buildFor(ctx)
    try {
      const budget = build.hostCheck ? LIMITS.statusListLinux : LIMITS.list
      const state = (await setUpStamp(ctx, build.pins)) ? await vmState(ctx, budget) : 'Absent'
      if (state === 'Absent') return { ready: false, message: TEXT.notSetUp }
      if (build.hostCheck && state !== 'Running') {
        if (state !== 'Stopped') return { ready: false, message: `Virtual machine status: ${state}.` }
        const message = await build.hostCheck(host, 'start')
        if (message) return { ready: false, message }
      }
      return { ready: true, message: state === 'Running' ? TEXT.running : TEXT.stopped }
    } catch (error) {
      if (!(error instanceof StampUnreadable) && !build.hostCheck) throw error
      return { ready: false, message: error.message }
    }
  }

  return { install, status, stop: stopForLifecycle, actions: { start, stop }, agentTools: computerTools }
}

// ── 6. Tools: what an agent asks of its computers ──

/** A result carries only fields with a value, as AutoByteus's own tools do: no null, '', [] or {}, at any depth. */
const withValues = (value) => {
  if (Array.isArray(value)) return value.map(withValues)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withValues(child)])
    .filter(([, child]) => !(child === null || child === '' || (typeof child === 'object' && Object.keys(child).length === 0))))
}
/** The tool result every runtime reads: the value as text and structured. */
const answered = (value) => {
  const text = JSON.stringify(withValues(JSON.parse(JSON.stringify(value))))
  return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) }
}
/** `{ error: { code, message } }` in the text too: the native runtime hands the agent only the text of a refusal. */
const refused = (code, message) => ({ ...answered({ error: { code, message } }), isError: true })

/** What a handler refuses itself: an argument the declaration cannot describe. */
class ArgumentError extends Error { code = 'COMPUTER_ARGUMENT_INVALID' }
const must = (condition, message) => { if (!condition) throw new ArgumentError(message) }
const isText = (value) => value.trim() !== ''
const only = (input, takes) => {
  const unknown = Object.keys(input).find((name) => !takes.includes(name))
  must(unknown === undefined, `Unsupported argument '${unknown}'.`)
}
const texts = (list, name) => {
  must(list.length > 0 && list.every(isText), `${name} must be a non-empty list of strings.`)
  return list.map((entry) => entry.trim())
}
/** Which computer is meant: exactly one of its ID and the user's name for it. */
const selectorOf = ({ computerId, computerName }) => {
  must((computerId === undefined) !== (computerName === undefined), 'Give exactly one of computerId and computerName.')
  const [key, value] = computerId !== undefined ? ['computerId', computerId] : ['computerName', computerName]
  must(isText(value), `${key} must be a non-empty string.`)
  return { [key]: value.trim() }
}

/**
 * One tool: the argument names it takes and what it asks of the node for the calling run. The node checked the
 * arguments' types against the declaration. Every error of `ctx.computers` has the `code` the agent reads (contract
 * version 10), so nothing is decided here.
 */
const tool = (takes, handle) => async (ctx, { run, arguments: input }) => {
  try {
    only(input, takes)
    return answered(await handle(ctx.computers, run.id, input))
  } catch (error) {
    return refused(error.code, error.message)
  }
}

const computerTools = Object.freeze({
  create_computer: tool(['sharedFolders', 'autobyteus', 'name'], (computers, runId, { sharedFolders = [], autobyteus, name }) => {
    must(sharedFolders.every((folder) => isText(folder.name) && Object.keys(folder).every((key) => key === 'name' || key === 'path')),
      'sharedFolders must be a list of {name} or {path, name}.')
    if (autobyteus) only(autobyteus, ['agentPackages'])
    const node = autobyteus ? { agentPackages: texts(autobyteus.agentPackages, 'autobyteus.agentPackages') } : null
    must(name === undefined || isText(name), 'name must be a non-empty string.')
    must(name === undefined || !autobyteus, 'A computer with a name is a plain one: leave out autobyteus, or leave out name '
      + 'for a temporary computer with AutoByteus.')
    return computers.create(runId, {
      name: name?.trim() ?? null,
      sharedFolders: sharedFolders.map((folder) => ({ ...folder, name: folder.name.trim() })),
      autobyteus: node,
    })
  }),
  run_in_computer: tool(['computerId', 'computerName', 'argv', 'timeoutSeconds'], (computers, runId, input) =>
    computers.runIn(runId, selectorOf(input), texts(input.argv, 'argv'), input.timeoutSeconds ?? null)),
  stop_computer: tool(['computerId', 'computerName'], (computers, runId, input) => computers.stop(runId, selectorOf(input))),
  destroy_computer: tool(['computerId'], (computers, runId, { computerId }) => {
    must(isText(computerId), 'computerId must be a non-empty string.')
    return computers.destroy(runId, computerId.trim())
  }),
  list_computers: tool([], (computers, runId) => computers.list(runId)),
})

export default createComputerEngine()
