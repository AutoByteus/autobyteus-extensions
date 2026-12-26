// Shared File System · AutoByteus extension contract 5, `provides: "shared-file-system"` (autobyteus-834).
// One computer shares one folder; the owner's other computers use it at the same path. The AutoByteus file server, a
// program this part downloads, serves the folder and holds each mount's local port; the node carries the encrypted
// stream between two computers. No byte of a file passes through this part.
//
// Owners, in the order of the flow: the stored records · the program · the shared location · this computer's own share ·
// the connections to shares of other computers · what the other computers share · the words of the card · the contract
// object, which only calls them.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'

/**
 * The pinned program release: each platform's archive SHA-256, copied from that release's SHA256SUMS. A pin that is not
 * a SHA-256 refuses every install from the release (never unchecked); a package is never released with one.
 */
export const PROGRAM_VERSION = '0.3.0'
export const PROGRAM_SHA256 = Object.freeze({
  'darwin-arm64': '4aa1d01276bd5294bfa727aaf5e6e2db29f45217a6880d086046c31406f04ea3',
  'darwin-x64': '4b1ded2a59630190b58f242f2c83fb57c287aa213002b774e4b15a70100b79b6',
  'linux-x64': 'ce4cc283897d1c33877d7a71c8b71aaf69a5bf638486d9fde7677740dfa3f83e',
  'linux-arm64': 'a42f13bc1ab9e86e1486f5dfed0f3d5b210a5b62b8a4fbd23b579d0db2cec837',
})
const RELEASE_URL = `https://github.com/AutoByteus/autobyteus-file-server/releases/download/v${PROGRAM_VERSION}`
/** An extension developer's own program build: a folder (http(s) URL or local path) with the archives and SHA256SUMS. */
export const PROGRAM_URL_ENV = 'AUTOBYTEUS_FILE_SERVER_PROGRAM_URL'
const BINARY = 'autobyteus-file-server'
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/
const SYSTEMS = ['darwin', 'linux']

export const LIMITS = Object.freeze({
  askEveryMs: 5_000, // a computer is asked again this long after its answer
  listEveryMs: 5_000,
  disksEveryMs: 5_000,
  pageOpenMs: 5_000, // the page is open while it read its state this recently
  firstReadMs: 1_000,
  tickMs: 500,
  reopenMs: 1_000, // after a stream ended or was not opened
  readyPollMs: 1_000,
  lookAgainMs: 5_000,
  commandMs: 30_000,
  programStopMs: 2_000,
  restartMs: 1_000, // the share program that ended by itself; doubled up to restartMaxMs
  restartMaxMs: 30_000,
  stopMs: 4_500, // AutoByteus gives stop() 5 s
})

/** Where this computer keeps things and which system tools do them. Tests give their own. */
export function thisComputer() {
  const account = os.userInfo()
  return {
    root: '/Volumes/autobyteus-files',
    home: os.homedir(),
    uid: account.uid,
    gid: account.gid,
    user: account.username,
    helperDir: '/usr/local/lib/autobyteus-files',
    sudoers: '/etc/sudoers.d/autobyteus-files',
    toolPath: '/usr/sbin:/usr/bin:/sbin:/bin',
    mountinfo: '/proc/self/mountinfo',
    sudo: '/usr/bin/sudo',
    osascript: '/usr/bin/osascript',
    mount: '/sbin/mount',
    mountNfs: '/sbin/mount_nfs',
    umount: '/sbin/umount',
    diskutil: '/usr/sbin/diskutil',
  }
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const exists = (file) => fs.access(file).then(() => true, () => false)
const nothing = () => {}
/** For the log: a system error's message names files, which are the user's; its code does not. */
const words = (error) => (error?.code ? `${error.syscall ?? 'failed'} ${error.code}` : error?.message ?? String(error))
/** For the log: no mount token. */
const scrub = (line) => String(line).replace(/[A-Za-z0-9_-]{24,}/g, '…')
const toolEnv = (host) => ({ PATH: process.env.PATH ?? host.toolPath, HOME: host.home })

/** A command to its end, never through a shell. */
function run(command, args, { env, input = '', timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    const err = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    const kill = () => child.kill('SIGKILL')
    const timer = timeoutMs ? setTimeout(kill, timeoutMs) : null
    signal?.addEventListener('abort', kill, { once: true })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString().trim() })
    })
    child.stdin.on('error', nothing)
    child.stdin.end(input)
  })
}

/**
 * A file written whole: it is on the disk before it takes its place, so a write cut short, also by a power cut, leaves
 * the earlier file and never an empty one. Every file written here is the user's alone.
 */
async function writeWhole(file, content, mode = 0o600) {
  const fresh = `${file}.new`
  const handle = await fs.open(fresh, 'w', mode)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fs.rename(fresh, file)
}

// ---------------------------------------------------------------------------------------------------- stored records
// `share.json` (this computer's share) and `connections.json`, in ctx.dir. Read once, by whichever call comes first: the
// part can be asked before `start` is done, and never answers "no share" while its record exists.

function createRecords() {
  let dir = null
  let loading = null
  let writes = Promise.resolve()
  const stored = { share: null, connections: [] }
  const read = async (name) => {
    let text
    try {
      text = await fs.readFile(path.join(dir, name), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
    return JSON.parse(text)
  }
  const write = (name, value) => {
    const job = writes.then(() => (value === null ? fs.rm(path.join(dir, name), { force: true })
      : writeWhole(path.join(dir, name), `${JSON.stringify(value)}\n`)))
    writes = job.catch(nothing)
    return job
  }
  return {
    stored,
    load(folder) {
      dir = folder
      loading ??= Promise.all([read('share.json'), read('connections.json')]).then(([share, connections]) => {
        stored.share = share
        stored.connections = connections ?? []
      }).catch((error) => {
        loading = null
        throw error
      })
      return loading
    },
    saveShare(share) {
      stored.share = share
      return write('share.json', share)
    },
    saveConnections() {
      return write('connections.json', stored.connections)
    },
  }
}

// ---------------------------------------------------------------------------------------------------- the program

const isRemote = (location) => /^https?:\/\//i.test(location)
const joinLocation = (base, name) => (isRemote(base) ? `${base.replace(/\/+$/, '')}/${name}` : path.join(base, name))

async function fetchBytes(location, onProgress) {
  if (!isRemote(location)) return fs.readFile(location)
  const response = await fetch(location, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Could not download the file server: HTTP ${response.status}.`)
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

function createProgram(host, limits, pins) {
  const folder = (dir) => path.join(dir, 'program', PROGRAM_VERSION)
  const binary = (dir) => path.join(folder(dir), BINARY)

  /** Where the archive for `platform` comes from and the SHA-256 it must have. */
  async function source(platform) {
    const override = process.env[PROGRAM_URL_ENV]?.trim()
    if (override) {
      const sums = (await fetchBytes(joinLocation(override, 'SHA256SUMS'))).toString('utf8')
      const line = new RegExp(`^([0-9a-f]{64})\\s+\\*?(${BINARY}-\\S+-${platform}\\.tar\\.gz)$`, 'm').exec(sums)
      if (!line) throw new Error(`The file server folder has no build for ${platform}.`)
      return { location: joinLocation(override, line[2]), sum: line[1] }
    }
    const sum = pins[platform]
    if (!sum) throw new Error(`The file server has no build for ${platform}.`)
    if (!/^[0-9a-f]{64}$/.test(sum)) {
      throw new Error(`The file server ${PROGRAM_VERSION} is not released yet, so Shared File System cannot be installed. Nothing was downloaded.`)
    }
    return { location: `${RELEASE_URL}/${BINARY}-${PROGRAM_VERSION}-${platform}.tar.gz`, sum }
  }

  return {
    async install(ctx) {
      if (!process.env[PROGRAM_URL_ENV]?.trim() && await exists(binary(ctx.dir))) return
      const { location, sum } = await source(ctx.platform)
      const report = (percent) => ctx.progress({ message: 'Downloading the file server', percent })
      report(null)
      const bytes = await fetchBytes(location, (received, total) => report(total ? (100 * received) / total : null))
      if (sha256(bytes) !== sum) throw new Error('The file server download does not match its checksum.')
      const file = fileFromTarGz(bytes, BINARY)
      if (!file) throw new Error('The file server download holds no program.')
      const fresh = `${folder(ctx.dir)}.new`
      await fs.rm(fresh, { recursive: true, force: true })
      await fs.mkdir(fresh, { recursive: true })
      await writeWhole(path.join(fresh, BINARY), file, 0o755)
      await fs.rm(folder(ctx.dir), { recursive: true, force: true })
      await fs.rename(fresh, folder(ctx.dir))
    },
    /** Programs of earlier versions stay until the new part runs: an Update that fails leaves the old one whole. */
    async dropOthers(dir) {
      const all = path.join(dir, 'program')
      for (const name of await fs.readdir(all).catch(() => [])) {
        if (name !== PROGRAM_VERSION) await fs.rm(path.join(all, name), { recursive: true, force: true })
      }
    },
    /** A command that answers one JSON value and ends. */
    async answer(dir, args, { signal, timeoutMs = limits.commandMs } = {}) {
      const result = await run(binary(dir), args, { env: toolEnv(host), timeoutMs, signal })
      if (result.code !== 0) throw new Error(result.stderr.split('\n').pop() || `the file server ended with ${result.code}`)
      return JSON.parse(result.stdout)
    },
    /** A command that serves until its standard input closes. `onLine` gets every JSON line it writes. */
    serve(dir, args, settings, { onLine, log }) {
      const child = spawn(binary(dir), args, { env: toolEnv(host), stdio: ['pipe', 'pipe', 'pipe'] })
      child.stdin.on('error', nothing)
      child.stdin.write(`${JSON.stringify(settings)}\n`)
      createInterface({ input: child.stdout }).on('line', (line) => {
        let value
        try {
          value = JSON.parse(line)
        } catch {
          return log('The file server wrote a line that is not JSON.')
        }
        onLine(value)
      })
      createInterface({ input: child.stderr }).on('line', (line) => { if (line.trim()) log(scrub(line)) })
      const ended = new Promise((resolve) => {
        child.once('error', (error) => {
          log(`The file server did not start: ${words(error)}`)
          resolve()
        })
        child.once('close', () => resolve())
      })
      let stopping = false
      return {
        ended,
        get stopping() { return stopping },
        stop() {
          stopping = true
          child.stdin.end()
          const timer = setTimeout(() => child.kill('SIGKILL'), limits.programStopMs)
          return ended.finally(() => clearTimeout(timer))
        },
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------------- shared location
// `/Volumes/autobyteus-files`, the same on every computer, with one entry per share: a link for this computer's own
// share, a mount for another computer's. It is locked: nothing can be written at a path that is not mounted.
// macOS: the folder is the user's, mode 555, opened only while an entry changes; the user mounts by himself.
// Linux: the folder is root's; a small root-owned helper makes its entries and mounts from this computer into it.

/** Linux: the only thing AutoByteus does as root. The one-time step installs it, root's own, with one sudo rule. */
export const helperScript = ({ root, toolPath, mountinfo }) => `#!/bin/sh
# AutoByteus Shared File System: all it may do as root. It touches only direct entries of one root-owned folder, so no
# program of the user can swap a path between a check and the mount.
set -eu
PATH=${toolPath}; export PATH; LC_ALL=C; export LC_ALL; umask 022
ROOT=${root}
no() { echo "refused: $1" >&2; exit 64; }
[ $# -ge 2 ] || no arguments
case "$2" in ''|[!a-z0-9]*|*[!a-z0-9_-]*) no name;; esac
[ "\${#2}" -le 40 ] || no name
at="$ROOT/$2"
# From the kernel's list: asking the folder itself waits for a minute when the storage or AutoByteus is gone.
mounted() { while read -r _ _ _ _ point _; do [ "$point" != "$at" ] || return 0; done < ${mountinfo}; return 1; }
case "$1" in
  mount)
    [ $# -eq 3 ] || no arguments
    case "$3" in ''|*[!0-9]*) no port;; esac
    [ "\${#3}" -le 5 ] && [ "$3" -ge 1024 ] && [ "$3" -le 65535 ] || no port
    IFS= read -r token || no token
    case "$token" in ''|*[!A-Za-z0-9_-]*) no token;; esac
    [ "\${#token}" -le 64 ] || no token
    ! mounted || no "already mounted"
    [ ! -L "$at" ] || rm -f "$at"
    mkdir -p "$at"
    chmod 555 "$at"
    exec mount -i -t nfs -o "vers=3,proto=tcp,mountproto=tcp,addr=127.0.0.1,mountaddr=127.0.0.1,port=$3,mountport=$3,nolock,soft,timeo=600,retrans=0,actimeo=3,lookupcache=positive,noresvport,nosuid,nodev" "127.0.0.1:/$token" "$at" ;;
  unmount)
    [ $# -eq 2 ] || no arguments
    while mounted; do umount -c -f -l "$at"; done ;;
  link)
    [ $# -eq 3 ] || no arguments
    case "$3" in /*) ;; *) no folder;; esac
    ! mounted || no mounted
    [ -L "$at" ] || [ ! -d "$at" ] || rmdir "$at"
    ln -sfn -- "$3" "$at" ;;
  unlink)
    [ $# -eq 2 ] || no arguments
    ! mounted || no mounted
    if [ -L "$at" ]; then rm -f "$at"; elif [ -d "$at" ]; then rmdir "$at"; fi ;;
  *) no command ;;
esac
`

/** Linux: what the shown command runs as root, once. The helper is in it, so the command's checksum covers both. */
export const setupScript = (host) => `#!/bin/sh
# AutoByteus Shared File System: the one administrator step. It makes ${host.root}, writes the
# helper and lets one user run that helper. The command on the page checks this file before it runs it.
set -eu
PATH=${host.toolPath}; export PATH; umask 022
uid=$(id -u -- "$1"); gid=$(id -g -- "$1")
install -d -o root -g root -m 755 ${host.helperDir}
mkdir -p ${path.dirname(host.root)}
install -d -o root -g root -m 755 ${host.root}
install -d -o "$uid" -g "$gid" -m 755 ${host.root}/.skills
cat > ${host.helperDir}/helper.new <<'AUTOBYTEUS_HELPER'
${helperScript(host)}AUTOBYTEUS_HELPER
chmod 755 ${host.helperDir}/helper.new
printf '#%s ALL=(root) NOPASSWD: %s/helper\\n' "$uid" ${host.helperDir} > ${host.helperDir}/rule
visudo -cqf ${host.helperDir}/rule
install -o root -g root -m 440 ${host.helperDir}/rule ${host.sudoers}
rm -f ${host.helperDir}/rule
mv ${host.helperDir}/helper.new ${host.helperDir}/helper
`

const quoted = (value) => (/^[A-Za-z0-9_./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`)

/** Root copies the script first and checks the copy, so changing the file afterwards does not help. */
export const shownCommand = (host, file, sum) => `sudo sh -c 'd=${host.helperDir}; install -d -m 755 $d && install -m 600 "$1" $d/setup && echo "$2  $d/setup" | sha256sum -c --quiet - && sh $d/setup "$3"' _ ${quoted(file)} ${sum} ${quoted(host.user)}`

// Files, and names that were not found, are not remembered, so that a program that opens a file gets its current text;
// folders are remembered for 3 s. Asking about a file at every read costs little: the program's door repeats an answer.
const macMountOptions = (port) => `vers=3,tcp,port=${port},mountport=${port},noresvport,locallocks,soft,intr,timeo=100,retrans=2,acregmin=0,acregmax=0,acdirmin=3,acdirmax=3,acrootdirmin=3,acrootdirmax=3,nonegnamecache,dumbtimer`

function createLocation(host, limits) {
  const { root } = host
  const entry = (name) => path.join(root, name)
  const skillLinksDir = entry('.skills')
  const helper = path.join(host.helperDir, 'helper')
  let mac = false
  let changes = Promise.resolve()

  /** macOS: the location opens only while one of its entries is added or removed. */
  const unlocked = (change) => {
    const next = changes.then(async () => {
      await fs.chmod(root, 0o755)
      try {
        return await change()
      } finally {
        await fs.chmod(root, 0o555)
      }
    })
    changes = next.catch(nothing)
    return next
  }

  /**
   * The entries that are mounted, from the system's own list: a lost mount is never touched to find out. On a Mac each
   * with where it is mounted from, which tells one mount of a name from the next one.
   */
  async function mountPoints() {
    const points = new Map()
    if (mac) {
      const { stdout } = await run(host.mount, [], { env: toolEnv(host), timeoutMs: limits.commandMs })
      for (const line of stdout.split('\n')) {
        const [, source, point] = /^(.+?) on (\/.*) \([^()]*\)$/.exec(line) ?? []
        if (point && path.dirname(point) === root) points.set(point, source)
      }
    } else {
      for (const line of (await fs.readFile(host.mountinfo, 'utf8')).split('\n')) {
        const point = line.split(' ')[4]?.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)))
        if (point && path.dirname(point) === root) points.set(point, null)
      }
    }
    return points
  }
  const mounted = async (name) => (await mountPoints()).has(entry(name))

  async function removeEntry(file) {
    const found = await fs.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (found?.isSymbolicLink()) await fs.unlink(file)
    else if (found?.isDirectory()) await fs.rmdir(file)
  }

  async function asRoot(args, input) {
    const result = await run(host.sudo, ['-n', helper, ...args], { env: toolEnv(host), input, timeoutMs: limits.commandMs })
    if (result.code !== 0) throw new Error(`the mount helper failed (${scrub(result.stderr.split('\n').pop() || result.code)})`)
  }

  /** Takes away the link of this computer's share, or the empty folder a connection had. Never a mounted one. */
  async function remove(name) {
    if (!mac) return asRoot(['unlink', name])
    if (await mounted(name)) throw new Error('a share is mounted at this name')
    await unlocked(() => removeEntry(entry(name)))
  }

  async function unmount(name) {
    if (!mac) return asRoot(['unmount', name])
    const source = (await mountPoints()).get(entry(name))
    if (source === undefined) return
    // This mount, not any at the name: the disk service can still be at work when stop() has returned, and a new part
    // may have mounted the name again by then.
    const stillMountedAfter = async (command, args) => {
      await run(command, [...args, entry(name)], { env: toolEnv(host), timeoutMs: limits.commandMs })
      return (await mountPoints()).get(entry(name)) === source
    }
    // macOS can refuse AutoByteus `umount` for a folder its user chose "Don't Allow" for, without ever asking about it.
    // Its disk service can still take such a folder away.
    if (await stillMountedAfter(host.umount, ['-f']) && await stillMountedAfter(host.diskutil, ['unmount', 'force'])) {
      throw new Error('unmounting failed')
    }
  }

  return {
    skillLinksDir,
    entry,
    remove,
    unmount,
    get mac() { return mac },
    /** Whose file client uses the folder here: the program answers some of its calls by it. */
    get system() { return mac ? 'darwin' : 'linux' },
    use(platform) { mac = platform.startsWith('darwin') },
    /** "Set up" is never recorded: it is read from the folder and, on Linux, the helper this version carries. */
    async ready() {
      const ours = async (folder) => {
        const found = await fs.stat(folder).catch(() => null)
        return Boolean(found?.isDirectory()) && found.uid === host.uid
      }
      if (mac) return await ours(root) && ours(skillLinksDir)
      const installed = await fs.readFile(helper, 'utf8').catch(() => null)
      return installed === helperScript(host) && ours(skillLinksDir)
    },
    /** Linux: the command the page shows, after writing the script it runs. */
    async command(dir) {
      const file = path.join(dir, 'setup.sh')
      const script = setupScript(host)
      await writeWhole(file, script)
      return shownCommand(host, file, sha256(script))
    },
    /** macOS: the system's own password window. `closed` when the user closed it. */
    async askOnMac(signal) {
      const commands = `/bin/mkdir -p ${skillLinksDir} && /usr/sbin/chown ${host.uid}:${host.gid} ${root} ${skillLinksDir} && /bin/chmod 755 ${skillLinksDir} && /bin/chmod 555 ${root}`
      const script = `do shell script "${commands}" with prompt "Shared File System wants to create ${root} for your shared folders." with administrator privileges`
      const result = await run(host.osascript, ['-e', script], { env: toolEnv(host), signal })
      if (result.code === 0) return 'done'
      if (/-128\b/.test(result.stderr)) return 'closed'
      if (signal.aborted) return 'closed'
      throw new Error(`the password step failed (${result.stderr.split('\n').pop() || result.code})`)
    },
    async link(name, folder) {
      if (!mac) return asRoot(['link', name, folder])
      if (await mounted(name)) throw new Error('a share is mounted at this name')
      await unlocked(async () => {
        await removeEntry(entry(name))
        await fs.symlink(folder, entry(name))
      })
    },
    async mount(name, port, token) {
      if (!mac) return asRoot(['mount', name, String(port)], `${token}\n`)
      if (await mounted(name)) await unmount(name)
      await unlocked(async () => {
        if ((await fs.lstat(entry(name)).catch(() => null))?.isDirectory()) return
        await removeEntry(entry(name))
        await fs.mkdir(entry(name), { mode: 0o555 })
      })
      const result = await run(host.mountNfs, ['-o', macMountOptions(port), `127.0.0.1:/${token}`, entry(name)],
        { env: toolEnv(host), timeoutMs: limits.commandMs })
      if (result.code !== 0) {
        const error = new Error(`mounting failed (${scrub(result.stderr.split('\n').pop() || result.code)})`)
        // For a while after "Don't Allow", macOS refuses AutoByteus the mount too.
        error.notAllowed = /Operation not permitted/.test(result.stderr)
        throw error
      }
    },
    /** What a node that was killed left behind: its mounts go, and so do entries no record names. */
    async clear(keep, log) {
      for (const point of (await mountPoints()).keys()) await unmount(path.basename(point)).catch((error) => log(words(error)))
      for (const name of await fs.readdir(root)) {
        if (NAME.test(name) && !keep.has(name)) await remove(name).catch((error) => log(words(error)))
      }
      if (mac) await unlocked(nothing)
    },
  }
}

// ---------------------------------------------------------------------------------------------------- this computer's share

/** Which share it is, for a computer that had mounted it: not the secret, and another after sharing again. */
const instanceOf = (share) => sha256(`instance\n${share.secret}`).slice(0, 16)

function createOwnShare({ records, program, location, limits }) {
  let server = null // the running program
  let report = null // its last line
  let open = false // other computers get it once AutoByteus knows the share (its links are moved first)
  let restart = null
  let delayMs = limits.restartMs
  let failure = null
  let halts = 0
  const computers = new Map() // stream → the computer's name

  const socket = (ctx) => path.join(ctx.shortDir, 's.sock')
  const state = () => (records.stored.share ? (open && report ? report.state : 'starting') : null)

  /** The program that serves the folder. Its first line answers; if it ends by itself it is started again. */
  function serve(ctx, share, make) {
    return new Promise((resolve, reject) => {
      const mine = program.serve(ctx.dir, ['share', '--socket', socket(ctx), ...(make ? ['--make'] : [])], share, {
        log: ctx.log,
        onLine: (line) => {
          report = line
          delayMs = limits.restartMs
          resolve(line)
        },
      })
      server = mine
      void mine.ended.then(() => {
        reject(new Error('the file server ended'))
        if (mine.stopping || server !== mine) return
        server = report = null
        ctx.log('The file server ended: starting it again.')
        restart = setTimeout(() => void serve(ctx, share, false).catch(nothing), delayMs)
        delayMs = Math.min(delayMs * 2, limits.restartMaxMs)
      })
    })
  }

  async function halt() {
    halts += 1
    clearTimeout(restart)
    const mine = server
    server = report = null
    open = false
    await mine?.stop()
  }

  const hangUp = () => {
    for (const stream of computers.keys()) stream.end()
    computers.clear()
  }

  return {
    state,
    get failure() { return failure },
    fail() { failure = { code: 'failed' } },
    forget() { failure = null },
    /** Serves the folder, links it, remembers it, tells AutoByteus; then the other computers may have it. */
    async create(ctx, share, make) {
      failure = null
      const before = halts
      try {
        const first = await serve(ctx, share, make) // macOS may ask the user about the disk now
        if (first.state !== 'ok') {
          failure = first.state === 'notAllowed' ? { code: 'notAllowed', disk: first.disk } : { code: 'failed' }
          return await halt()
        }
        // The share is known by its real folder, so a path reached without the links the user went through is in it too.
        const record = { ...share, folder: await fs.realpath(share.folder).catch(() => share.folder) }
        await location.link(record.name, record.folder)
        await records.saveShare(record)
        await ctx.sharesChanged()
        open = true
      } catch (error) {
        if (halts !== before) return // turned off meanwhile
        ctx.log(`Sharing failed: ${words(error)}`)
        failure = { code: 'failed' }
        await halt()
        if (!records.stored.share) await location.remove(share.name).catch(nothing)
      }
    },
    /** After a restart: the link first, so that the path works here; `run` then serves it. */
    async link(ctx) {
      const share = records.stored.share
      if (share) await location.link(share.name, share.folder).catch((error) => ctx.log(`The share was not linked: ${words(error)}`))
    },
    run(ctx) {
      const share = records.stored.share
      if (!share) return
      open = true
      void serve(ctx, share, false).catch((error) => ctx.log(`Serving failed: ${words(error)}`))
    },
    /** Stop sharing. The folder and its files stay. */
    async end(ctx) {
      const share = records.stored.share
      if (!share) return
      failure = null
      hangUp()
      await halt()
      await location.remove(share.name)
      await records.saveShare(null)
      await ctx.sharesChanged()
    },
    /** Turn off, Update, quit: the share is not served; its record stays. */
    async stop() {
      failure = null
      hangUp()
      await halt()
      const share = records.stored.share
      if (share && await location.ready()) await location.remove(share.name)
    },
    /** To the question another computer asks: what is shared here. */
    answer() {
      const share = records.stored.share
      if (!share) return { share: null }
      return {
        share: {
          name: share.name, state: state(), disk: report?.disk ?? null,
          freeBytes: report?.state === 'ok' ? report.freeBytes : null, sizeBytes: report?.sizeBytes || null,
        },
      }
    },
    /** Another computer's stream: joined to the program, which is told the account, the token and the system first. */
    accept(ctx, from, input) {
      const share = records.stored.share
      if (!share || share.name !== input.name) return { refused: { code: 'noShare' } }
      if (state() !== 'ok') return { refused: { code: state() } }
      const { uid, gid, token, system } = input
      if (![uid, gid].every((id) => Number.isInteger(id) && id >= 0) || typeof token !== 'string' || !TOKEN.test(token) || !SYSTEMS.includes(system)) {
        throw new Error('Not an opening of a shared folder.')
      }
      return {
        output: { instance: instanceOf(share) },
        to: { socketPath: socket(ctx), firstLine: JSON.stringify({ uid, gid, token, system }) },
        joined: (stream) => {
          computers.set(stream, from.name)
          void stream.ended.then(() => computers.delete(stream))
        },
      }
    },
    /** For the page. */
    view() {
      const share = records.stored.share
      if (!share) return null
      return {
        name: share.name, folder: share.folder, path: location.entry(share.name), state: state(),
        disk: report?.disk ?? null, mount: report?.mount ?? null,
        freeBytes: report?.state === 'ok' ? report.freeBytes : null, sizeBytes: report?.sizeBytes || null,
        computers: [...new Set(computers.values())],
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------------- connections
// One per share of another computer that is used here: its door (a local port the operating system mounts), its stream
// to the storage computer (opened again whenever it ends) and its mount.

const keyOf = (nodeId, name) => `${nodeId}/${name}`
const untilEnded = async (stream, signal) => {
  let abort
  const aborted = new Promise((resolve) => {
    abort = resolve
    signal.addEventListener('abort', abort, { once: true })
  })
  await Promise.race([stream.ended, aborted])
  signal.removeEventListener('abort', abort)
}

function createConnections({ records, program, location, limits, host, shareThere, askNow }) {
  const live = new Map() // "nodeId/name" → connection
  const failures = new Map() // "nodeId/name" → why the last Connect did not work
  let doors = 0

  const ended = (connection) => Boolean(connection.record?.ended)
  /** Who else has this name here: there is one entry per name. */
  const holder = (name, nodeId) => [...live.values()].find((c) => c.name === name && c.nodeId !== nodeId && !ended(c))
  const create = (nodeId, name, computer, record = null) => ({
    nodeId, name, computer, record, abort: new AbortController(), door: null, stream: null, mounted: false,
    instance: null, refusal: null, denied: false, first: null, turn: Promise.resolve(),
  })
  /** Mounting and unmounting of one connection never overlap. */
  const exclusively = (c, job) => {
    const next = c.turn.then(job)
    c.turn = next.catch(nothing)
    return next
  }

  /**
   * The stream ends, the folder is unmounted by force, the door stops. A folder macOS refuses is unmounted while its
   * stream is still there: the disk service that takes it away may ask the file client something, which would else wait
   * for the door.
   */
  const release = (c) => exclusively(c, async () => {
    const unmount = async () => {
      if (!c.mounted) return
      await location.unmount(c.name)
      c.mounted = false
    }
    if (c.denied) await unmount()
    c.stream?.end()
    c.stream = null
    await unmount()
    const door = c.door
    c.door = null
    await door?.server.stop()
  })

  async function openDoor(ctx, c) {
    const token = randomBytes(24).toString('base64url')
    const socket = path.join(ctx.shortDir, `d${++doors}.sock`)
    let listening
    const port = new Promise((resolve, reject) => { listening = { resolve, reject } })
    const server = program.serve(ctx.dir, ['door', '--socket', socket], { token }, {
      log: ctx.log,
      onLine: (line) => { if (Number.isInteger(line.port)) listening.resolve(line.port) },
    })
    void server.ended.then(() => {
      listening.reject(new Error('the door ended'))
      if (server.stopping || c.door?.server !== server) return
      ctx.log('A door ended: mounting again.')
      void release(c).catch((error) => ctx.log(words(error)))
    })
    c.door = { token, socket, server, port: await port }
  }

  /** macOS may refuse AutoByteus the mounted folder; then it is asked again until it is allowed. */
  async function look(ctx, c) {
    if (!location.mac) return
    const { signal } = c.abort
    const { allowed } = await program.answer(ctx.dir, ['look', location.entry(c.name)], { signal, timeoutMs: 0 })
      .catch(() => ({ allowed: true }))
    // A look cut off because the connection is being given up is no answer: what was last known stays, for `release`.
    // Asked of the signal it began with: a late end comes when a failed Disconnect has already put a new one.
    if (signal.aborted) return
    c.denied = allowed === false
    if (c.denied) {
      setTimeout(() => { if (c.denied && c.stream) void look(ctx, c) }, limits.lookAgainMs).unref()
    }
  }

  async function remember(ctx, c) {
    if (c.record) return
    c.record = { nodeId: c.nodeId, nodeName: c.computer, name: c.name, ended: false }
    records.stored.connections.push(c.record)
    await records.saveConnections()
    await ctx.sharesChanged()
    c.first?.(true)
    c.first = null
  }

  /** What a stream that was not opened means. True when this connection has nothing more to try. */
  async function refuse(c, answer) {
    const code = answer.reason === 'refused' ? answer.output?.code : null
    if (code === 'noShare' || answer.reason === 'notInstalled' || answer.reason === 'notOwnNode') {
      await release(c)
      if (c.record) {
        c.record.ended = true
        await records.saveConnections()
      }
      return true
    }
    c.refusal = { starting: 'connecting', diskAway: 'diskAway', notAllowed: 'notAllowedThere', folderGone: 'ended' }[code]
      ?? (answer.reason === 'off' ? 'off' : 'unreachable')
    // "No longer shared": the folder is unmounted until it is back, and mounted anew then.
    if (code === 'folderGone' && c.mounted) await release(c)
    return false
  }

  /** One stream: open it, mount when not mounted, and wait until it ends. True when there is nothing more to do. */
  async function attempt(ctx, c) {
    const { signal } = c.abort
    if (!(await location.ready())) return false // the administrator step is waiting
    if (!c.door) await openDoor(ctx, c)
    const answer = signal.aborted ? null : await ctx.ownNodes.open(c.nodeId,
      { kind: 'files', name: c.name, uid: host.uid, gid: host.gid, token: c.door.token, system: location.system }, { socketPath: c.door.socket })
    // Dropped meanwhile: what was opened just now is given up too.
    if (signal.aborted) {
      answer?.connection?.end()
      // Unless it was taken up again meanwhile: what it holds now is the new loop's.
      if (c.abort.signal === signal) await release(c)
      return true
    }
    if (!answer.ok) return refuse(c, answer)
    const stream = answer.connection
    const instance = answer.output?.instance ?? null
    // Another share under the same name: the mount's file handles are the old one's.
    if (c.mounted && c.instance !== instance) {
      stream.end()
      await release(c)
      return false
    }
    c.stream = stream
    // A mount that macOS refused is said until one works.
    if (c.refusal !== 'notAllowedHere') c.refusal = null
    await exclusively(c, async () => {
      if (signal.aborted || c.mounted || c.stream !== stream) return
      await location.mount(c.name, c.door.port, c.door.token)
      c.mounted = true
      c.refusal = null
      c.instance = instance
    })
    if (signal.aborted) return true
    if (c.mounted) {
      await look(ctx, c)
      await remember(ctx, c)
    }
    askNow(c.nodeId)
    await untilEnded(stream, signal)
    if (signal.aborted) return true
    c.stream = null
    c.refusal = 'unreachable'
    askNow(c.nodeId)
    return false
  }

  async function keep(ctx, c) {
    const { signal } = c.abort
    while (!signal.aborted) {
      let done = false
      try {
        done = await attempt(ctx, c)
      } catch (error) {
        // Taken up again meanwhile: what the connection holds now is the new loop's.
        if (c.abort.signal !== signal) return
        const refused = error.notAllowed === true
        // macOS can refuse the mount for minutes: one line when that begins, not one for each try.
        if (!(refused && c.refusal === 'notAllowedHere')) ctx.log(`A connection failed: ${words(error)}`)
        await release(c).catch((again) => ctx.log(words(again)))
        c.refusal = refused ? 'notAllowedHere' : 'unreachable'
        // Kept, as a mounted folder that macOS refuses is, so that its row stays. An error here must not end the loop.
        if (refused && !signal.aborted) await remember(ctx, c).catch((again) => ctx.log(words(again)))
      }
      // The user's own Connect is tried once; then the page says that it did not work.
      if (done || c.first) break
      const pause = c.refusal === 'notAllowedHere' ? limits.lookAgainMs : limits.reopenMs
      await sleep(pause, undefined, { signal }).catch(nothing)
    }
    c.first?.(false)
    c.first = null
  }

  /** A connection whose folder could not be unmounted goes on: a new loop with a new stream, its buttons as before. */
  function takeUp(ctx, c) {
    c.abort.abort() // another press may have taken it up already
    c.abort = new AbortController()
    c.stream?.end()
    c.stream = null
    void keep(ctx, c)
  }

  /**
   * Disconnect and Dismiss: a connection is over once its folder is unmounted, and then nothing of it stays here, but
   * for the empty, locked folder where macOS refuses to remove it. The files stay on the storage computer.
   */
  async function drop(ctx, c) {
    const key = keyOf(c.nodeId, c.name)
    c.abort.abort()
    try {
      await release(c)
    } catch (error) {
      // Not for one that was turned off meanwhile: an unmount can take long.
      if (c.record && !c.record.ended && live.get(key) === c) takeUp(ctx, c)
      throw error
    }
    live.delete(key)
    if (c.record) {
      records.stored.connections = records.stored.connections.filter((record) => record !== c.record)
      await records.saveConnections()
    }
    // A folder that stays is removed at the next start, or used again when the name is.
    if (records.stored.share?.name !== c.name && !holder(c.name, c.nodeId)) {
      await location.remove(c.name).catch((error) => ctx.log(`The empty folder stays: ${words(error)}`))
    }
    if (c.record) await ctx.sharesChanged()
  }

  function stateOf(c) {
    if (ended(c)) return 'ended'
    if (!c.stream || !c.mounted) return c.refusal ?? 'connecting'
    const said = shareThere(c.nodeId, c.name)?.state
    return { diskAway: 'diskAway', notAllowed: 'notAllowedThere', folderGone: 'ended' }[said] ?? (c.denied ? 'notAllowedHere' : 'connected')
  }

  return {
    /** Why a Connect cannot start: the name has a folder here already. The reason stays in the row. */
    blocked(nodeId, name) {
      const key = keyOf(nodeId, name)
      failures.delete(key)
      const other = holder(name, nodeId)
      if (records.stored.share?.name === name) failures.set(key, { code: 'nameUsedByOwnShare' })
      else if (other) failures.set(key, { code: 'nameUsedByOther', computer: other.computer })
      return failures.has(key)
    },
    async connect(ctx, nodeId, name, computer) {
      const key = keyOf(nodeId, name)
      const held = live.get(key)
      if (held && !ended(held)) return
      for (const old of [...live.values()]) if (old.name === name && ended(old)) await drop(ctx, old)
      const c = create(nodeId, name, computer)
      live.set(key, c)
      const worked = new Promise((resolve) => { c.first = resolve })
      void keep(ctx, c)
      if (!(await worked)) {
        await drop(ctx, c)
        failures.set(key, { code: 'failed' })
      }
    },
    fail(nodeId, name) { failures.set(keyOf(nodeId, name), { code: 'failed' }) },
    /** A share that ended gives up its name, when this name is wanted for another folder. */
    async giveUp(ctx, name) {
      for (const old of [...live.values()]) if (old.name === name && ended(old)) await drop(ctx, old)
    },
    async remove(ctx, nodeId, name) {
      failures.delete(keyOf(nodeId, name))
      const c = live.get(keyOf(nodeId, name))
      if (c) await drop(ctx, c)
    },
    start(ctx) {
      for (const record of records.stored.connections) {
        const c = create(record.nodeId, record.name, record.nodeName, record)
        live.set(keyOf(c.nodeId, c.name), c)
        if (!record.ended) void keep(ctx, c)
      }
    },
    async stop(log) {
      const all = [...live.values()]
      live.clear()
      failures.clear()
      for (const c of all) c.abort.abort()
      await Promise.all(all.map((c) => release(c).catch((error) => log(words(error)))))
    },
    /** A computer used here is asked also while no page is open. */
    uses: (nodeId) => records.stored.connections.some((record) => record.nodeId === nodeId),
    /** What a computer last said: a folder that is gone ends the stream, and the next opening unmounts it. */
    answered(node) {
      for (const c of live.values()) {
        if (c.nodeId === node.nodeId && c.mounted && node.share?.name === c.name && node.share.state === 'folderGone') c.stream?.end()
      }
    },
    renamed(listed) {
      let changed = false
      for (const { nodeId, name } of listed) {
        for (const c of live.values()) {
          if (c.nodeId !== nodeId) continue
          c.computer = name
          if (c.record && c.record.nodeName !== name) {
            c.record.nodeName = name
            changed = true
          }
        }
      }
      if (changed) void records.saveConnections().catch(nothing)
    },
    /** The connections that have a record: what `shares`, the page and the card speak of. */
    recorded: () => records.stored.connections.map((record) => {
      const c = live.get(keyOf(record.nodeId, record.name))
      return {
        nodeId: record.nodeId, name: record.name, computer: c?.computer ?? record.nodeName, ended: record.ended,
        state: c ? stateOf(c) : record.ended ? 'ended' : 'connecting',
      }
    }),
    /** A name's failure goes when the name is free again. */
    failure(nodeId, name) {
      const key = keyOf(nodeId, name)
      const code = failures.get(key)?.code
      if ((code === 'nameUsedByOther' && !holder(name, nodeId))
        || (code === 'nameUsedByOwnShare' && records.stored.share?.name !== name)) failures.delete(key)
      return failures.get(key) ?? null
    },
  }
}

// ---------------------------------------------------------------------------------------------------- what others share
// One question at a time to each of the owner's other computers, again 5 s after its answer. Computers used here are
// asked always, for the card, the menu and the warnings; the others only while the page is open.

const SHARE_STATES = ['starting', 'ok', 'diskAway', 'notAllowed', 'folderGone']
const sizeIn = (value) => (Number.isFinite(value) && value >= 0 ? value : null)

function shareIn(output) {
  const share = output?.share
  if (!share || !NAME.test(share.name) || !SHARE_STATES.includes(share.state)) return null
  return {
    name: share.name, state: share.state, disk: typeof share.disk === 'string' ? share.disk : null,
    freeBytes: sizeIn(share.freeBytes), sizeBytes: sizeIn(share.sizeBytes),
  }
}

function createOthers({ limits, used, answered, listed }) {
  const nodes = new Map() // nodeId → what that computer last said
  let ctx = null
  let timer = null
  let life = 0
  let pageUntil = 0
  let listedAt = 0
  let listing = null

  function list() {
    listing ??= (async () => {
      const mine = life
      listedAt = Date.now()
      const found = await ctx.ownNodes.list()
      if (mine !== life) return
      for (const { nodeId, name } of found) {
        const node = nodes.get(nodeId)
        if (node) node.name = name
        else nodes.set(nodeId, { nodeId, name, share: null, reason: null, dueAt: 0, asking: null, again: false })
      }
      for (const nodeId of nodes.keys()) if (!found.some((node) => node.nodeId === nodeId)) nodes.delete(nodeId)
      listed(found)
    })().catch((error) => ctx?.log(`Your computers could not be listed: ${words(error)}`)).finally(() => { listing = null })
    return listing
  }

  function ask(node) {
    const mine = life
    node.asking ??= (async () => {
      const answer = await ctx.ownNodes.ask(node.nodeId, { kind: 'share' }).catch(() => ({ ok: false, reason: 'failed' }))
      node.asking = null
      if (mine !== life) return
      node.dueAt = node.again ? 0 : Date.now() + limits.askEveryMs
      node.again = false
      if (answer.ok) {
        node.share = shareIn(answer.output)
        node.reason = null
      } else if (answer.reason === 'notInstalled' || answer.reason === 'notOwnNode') {
        node.share = node.reason = null
      } else {
        node.reason = answer.reason === 'off' ? 'off' : 'unreachable'
      }
      answered(node)
    })()
    return node.asking
  }

  function tick() {
    if (!ctx) return
    if (Date.now() - listedAt >= limits.listEveryMs) void list()
    for (const node of nodes.values()) {
      if ((Date.now() < pageUntil || used(node.nodeId)) && Date.now() >= node.dueAt) void ask(node)
    }
  }

  return {
    start(context) {
      life += 1
      ctx = context
      listedAt = 0
      timer = setInterval(tick, limits.tickMs)
      timer.unref?.()
      tick()
    },
    stop() {
      life += 1
      clearInterval(timer)
      ctx = null
      nodes.clear()
      pageUntil = 0
    },
    node: (nodeId) => nodes.get(nodeId),
    all: () => [...nodes.values()],
    shareThere(nodeId, name) {
      const share = nodes.get(nodeId)?.share
      return share?.name === name ? share : null
    },
    askNow(nodeId) {
      const node = nodes.get(nodeId)
      if (!node) return
      if (node.asking) node.again = true
      else {
        node.dueAt = 0
        tick()
      }
    },
    /** The page read its state. When it has just opened, the first answers are waited for, shortly. */
    async watched() {
      if (!ctx) return
      const opening = Date.now() >= pageUntil
      pageUntil = Date.now() + limits.pageOpenMs
      if (!opening) return
      const first = list().then(() => Promise.all([...nodes.values()].map(ask)))
      await Promise.race([first, sleep(limits.firstReadMs, undefined, { ref: false })])
    },
  }
}

// ---------------------------------------------------------------------------------------------------- words of the card
// The page writes its own sentences; these are the lines AutoByteus shows on the card and before turning it off.

export const TEXT = Object.freeze({
  en: Object.freeze({
    off: 'While it is off, nothing is shared or connected.',
    nothing: 'Not sharing or connected yet.',
    itsDisk: 'its disk',
    between: ' ',
    sharing: (name) => `Sharing ${name} with your other computers.`,
    connected: (name, computer) => `Connected to ${name} on ${computer}.`,
    connectedMany: (count) => `Connected to ${count} shares.`,
    stopped: (name, computer) => `${computer} stopped sharing ${name}.`,
    own: Object.freeze({
      diskAway: (name, disk) => `${name} can’t be used: ${disk} isn’t connected.`,
      notAllowed: (name, disk) => `${name} can’t be used: macOS doesn’t let AutoByteus use ${disk}.`,
      folderGone: (name) => `${name} can’t be used: its folder is gone.`,
    }),
    there: Object.freeze({
      diskAway: (name, computer) => `${name} on ${computer} can’t be used: its disk isn’t connected.`,
      notAllowedHere: (name, computer) => `${name} on ${computer} can’t be used: macOS doesn’t let AutoByteus use it.`,
      notAllowedThere: (name, computer) => `${name} on ${computer} can’t be used: macOS there doesn’t let AutoByteus use its disk.`,
      off: (name, computer) => `${name} on ${computer} can’t be used: Shared File System is off there.`,
      unreachable: (name, computer) => `${name} on ${computer} can’t be reached.`,
      connecting: (name, computer) => `Connecting to ${name} on ${computer}…`,
    }),
    turnOff({ shared, connected }) {
      const names = connected.length > 1 ? `${connected.slice(0, -1).join(', ')} and ${connected.at(-1)}` : connected[0]
      const stops = [shared && `stops sharing ${shared}`, connected.length && `disconnects from ${names}`].filter(Boolean).join(' and ')
      const folders = (shared ? 1 : 0) + connected.length > 1 ? 'those folders' : 'that folder'
      return `{node} ${stops}. Agents working in ${folders} get errors until you turn it on again. The files stay where they are.`
    },
  }),
  'zh-CN': Object.freeze({
    off: '关闭期间，不共享也不连接任何文件夹。',
    nothing: '还没有共享或连接。',
    itsDisk: '它的磁盘',
    between: '',
    sharing: (name) => `正在与你的其他电脑共享 ${name}。`,
    connected: (name, computer) => `已连接 ${computer} 上的 ${name}。`,
    connectedMany: (count) => `已连接 ${count} 个共享。`,
    stopped: (name, computer) => `${computer} 已停止共享 ${name}。`,
    own: Object.freeze({
      diskAway: (name, disk) => `${name} 无法使用：${disk} 未连接。`,
      notAllowed: (name, disk) => `${name} 无法使用：macOS 不允许 AutoByteus 使用 ${disk}。`,
      folderGone: (name) => `${name} 无法使用：它的文件夹已不存在。`,
    }),
    there: Object.freeze({
      diskAway: (name, computer) => `无法使用 ${computer} 上的 ${name}：它的磁盘未连接。`,
      notAllowedHere: (name, computer) => `无法使用 ${computer} 上的 ${name}：macOS 不允许 AutoByteus 使用它。`,
      notAllowedThere: (name, computer) => `无法使用 ${computer} 上的 ${name}：那里的 macOS 不允许 AutoByteus 使用它的磁盘。`,
      off: (name, computer) => `无法使用 ${computer} 上的 ${name}：那里的共享文件系统已关闭。`,
      unreachable: (name, computer) => `无法访问 ${computer} 上的 ${name}。`,
      connecting: (name, computer) => `正在连接 ${computer} 上的 ${name}…`,
    }),
    turnOff({ shared, connected }) {
      const names = connected.length > 1 ? `${connected.slice(0, -1).join('、')} 和 ${connected.at(-1)}` : connected[0]
      const stops = [shared && `停止共享 ${shared}`, connected.length && `断开 ${names}`].filter(Boolean).join('并')
      return `{node} 会${stops}。在你重新打开之前，在其中工作的智能体会收到错误。文件保持原样。`
    },
  }),
})

/** One line, and whether something shared or connected cannot be used now. */
function cardLine(text, share, connected) {
  const broken = [
    share && text.own[share.state]?.(share.name, share.disk ?? text.itsDisk),
    ...connected.map((c) => text.there[c.state]?.(c.name, c.computer)),
  ].filter(Boolean)
  if (broken.length) return { ready: false, message: broken[0] }
  const here = connected.filter((c) => c.state === 'connected')
  const lines = [
    share && text.sharing(share.name),
    here.length === 1 && text.connected(here[0].name, here[0].computer),
    here.length > 1 && text.connectedMany(here.length),
    ...connected.filter((c) => c.state === 'ended').map((c) => text.stopped(c.name, c.computer)),
  ].filter(Boolean)
  return { ready: true, message: lines.join(text.between) || text.nothing }
}

// ---------------------------------------------------------------------------------------------------- contract object

export function createSharedFileSystem({ host = thisComputer(), limits: changedLimits = {}, pins = PROGRAM_SHA256 } = {}) {
  const limits = { ...LIMITS, ...changedLimits }
  const records = createRecords()
  const program = createProgram(host, limits, pins)
  const location = createLocation(host, limits)
  const own = createOwnShare({ records, program, location, limits })
  const others = createOthers({
    limits,
    used: (nodeId) => connections.uses(nodeId),
    answered: (node) => connections.answered(node),
    listed: (found) => connections.renamed(found),
  })
  const connections = createConnections({
    records, program, location, limits, host, shareThere: others.shareThere, askNow: others.askNow,
  })

  let running = false
  let life = 0
  let step = null // the one administrator step, while the page shows it
  let busy = null // what is being done now, for the page
  let asked = null // what the last Share asked for, so that a page opened again after it failed shows it
  let disks = null
  let disksAt = 0
  let disksRead = null

  async function prepare(ctx) {
    location.use(ctx.platform)
    await records.load(ctx.dir)
  }
  async function active(ctx) {
    await prepare(ctx)
    if (!running) throw new Error('Shared File System is starting.')
  }

  async function working(label, job) {
    busy = label
    try {
      return await job()
    } finally {
      busy = null
    }
  }

  /** Makes the shared location with the one administrator step, when it is not there. False when the user cancelled. */
  async function locate(ctx, subject, shown) {
    if (await location.ready()) return true
    if (step) throw new Error('One step is already waiting.')
    const abort = new AbortController()
    let again = nothing
    const mine = { for: subject, state: 'waiting', command: null, retry: () => again(), cancel: () => { step = null; abort.abort() } }
    step = mine
    try {
      if (!location.mac) mine.command = await location.command(ctx.dir)
      shown()
      while (!abort.signal.aborted) {
        if (location.mac) {
          const outcome = await location.askOnMac(abort.signal)
          if (abort.signal.aborted) break
          if (outcome === 'closed') {
            mine.state = 'closed'
            await new Promise((resolve) => {
              again = resolve
              abort.signal.addEventListener('abort', resolve, { once: true })
            })
            mine.state = 'waiting'
            continue
          }
          if (!(await location.ready())) throw new Error('the shared location is not there after the password step')
          return true
        }
        await sleep(limits.readyPollMs, undefined, { signal: abort.signal }).catch(nothing)
        if (!abort.signal.aborted && await location.ready()) return true
      }
      return false
    } finally {
      if (step === mine) step = null
    }
  }

  /** Runs `job` once the shared location is there. Answers when it is done, or as soon as the page has a step to show. */
  async function whenLocated(ctx, subject, job, failed) {
    let shown
    const stepShown = new Promise((resolve) => { shown = resolve })
    const work = (async () => { if (await locate(ctx, subject, shown)) await job() })().catch((error) => {
      ctx.log(`${subject === 'share' ? 'Sharing' : 'Connecting'} failed: ${words(error)}`)
      failed()
    })
    await Promise.race([work, stepShown])
    return {}
  }

  /** The computer that already uses this name, or null. */
  const nameTaken = (name) => connections.recorded().find((c) => c.name === name && !c.ended)?.computer
    ?? others.all().find((node) => node.share?.name === name)?.name ?? null

  /** `~` for the home folder, and a full path without a trailing slash. */
  const expanded = (folder) => path.resolve(folder === '~' || folder.startsWith('~/') ? host.home + folder.slice(1) : folder)

  const subjectOf = (json) => {
    const nodeId = json?.nodeId
    const name = json?.name
    if (typeof nodeId !== 'string' || !nodeId || typeof name !== 'string' || !NAME.test(name)) throw new Error('No such shared folder.')
    return { nodeId, name }
  }

  /** The page's list of others' shares: those used here, then those that can be connected or cannot be reached. */
  function rows() {
    // `used`: there is a connection here, so a share that can't be used now still has its path and Disconnect.
    const row = (nodeId, computer, name, state, there, used) => ({
      nodeId, computer, name, path: location.entry(name), state, used, disk: there?.disk ?? null,
      freeBytes: there?.freeBytes ?? null, sizeBytes: there?.sizeBytes ?? null, failure: connections.failure(nodeId, name),
    })
    const recorded = connections.recorded()
    const list = recorded.map((c) => {
      const there = others.shareThere(c.nodeId, c.name)
      // A share that ended and is there again can be connected like any other.
      const offered = c.ended && there?.state === 'ok' && !others.node(c.nodeId).reason
      return row(c.nodeId, c.computer, c.name, offered ? 'available' : c.state, there, true)
    })
    for (const node of others.all()) {
      const there = node.share
      if (!there || recorded.some((c) => c.nodeId === node.nodeId && c.name === there.name)) continue
      const state = node.reason ?? { ok: 'available', diskAway: 'diskAway', notAllowed: 'notAllowedThere' }[there.state]
      if (state) list.push(row(node.nodeId, node.name, there.name, state, there, false))
    }
    return list
  }

  /** Disconnect and Dismiss are one thing: nothing of the connection stays here. */
  async function disconnect(ctx, { json }) {
    await active(ctx)
    const { nodeId, name } = subjectOf(json)
    await working({ doing: 'disconnect', nodeId, name }, () => connections.remove(ctx, nodeId, name))
    return {}
  }

  function readDisks(ctx) {
    if (Date.now() - disksAt >= limits.disksEveryMs) {
      disksAt = Date.now()
      disksRead = program.answer(ctx.dir, ['disks']).then((list) => { disks = list },
        (error) => ctx.log(`The disks could not be listed: ${words(error)}`))
    }
    return disks ? null : disksRead
  }

  return {
    async install(ctx) {
      await program.install(ctx)
    },

    /** Leftover mounts, the own link, AutoByteus told of the shares, the program, the connections. */
    async start(ctx) {
      const mine = ++life
      running = true
      await prepare(ctx)
      await fs.mkdir(ctx.shortDir, { recursive: true, mode: 0o700 })
      await program.dropOthers(ctx.dir)
      const ready = await location.ready()
      if (ready) {
        await location.clear(new Set(records.stored.connections.map((record) => record.name)), ctx.log)
        await own.link(ctx)
      }
      await ctx.sharesChanged()
      if (mine !== life) return
      own.run(ctx)
      connections.start(ctx)
      others.start(ctx)
      // The location is needed and is not there (a later version's helper, or it was removed): the step again.
      const needed = records.stored.share ? 'share' : records.stored.connections.find((record) => !record.ended)
      if (!ready && needed) {
        const subject = needed === 'share' ? needed : { nodeId: needed.nodeId, name: needed.name }
        void whenLocated(ctx, subject, () => own.link(ctx), nothing)
      }
    },

    async status(ctx) {
      await prepare(ctx)
      if (!running) return { ready: false, message: TEXT.en.off, messageTranslations: { 'zh-CN': TEXT['zh-CN'].off } }
      const share = own.view()
      const connected = connections.recorded()
        .filter((c) => !(c.ended && others.shareThere(c.nodeId, c.name)?.state === 'ok'))
        .sort((a, b) => a.name.localeCompare(b.name))
      const line = cardLine(TEXT.en, share, connected)
      const stopped = { shared: share?.name ?? null, connected: connected.filter((c) => !c.ended).map((c) => c.name) }
      return {
        ...line,
        messageTranslations: { 'zh-CN': cardLine(TEXT['zh-CN'], share, connected).message },
        ...(stopped.shared || stopped.connected.length
          ? { turnOffWarning: { text: TEXT.en.turnOff(stopped), translations: { 'zh-CN': TEXT['zh-CN'].turnOff(stopped) } } }
          : {}),
      }
    },

    async stop(ctx) {
      life += 1
      running = false
      others.stop()
      step?.cancel()
      busy = null
      location.use(ctx.platform)
      await records.load(ctx.dir).catch((error) => ctx.log(`The records could not be read: ${words(error)}`))
      const ending = Promise.allSettled([connections.stop(ctx.log), own.stop()])
      await Promise.race([ending, sleep(limits.stopMs, undefined, { ref: false })])
    },

    actions: {
      async state(ctx) {
        await prepare(ctx)
        if (running) await Promise.all([others.watched(), readDisks(ctx)])
        return {
          platform: ctx.platform,
          step: step && { for: step.for, state: step.state, command: step.command },
          busy,
          disks: disks ?? [],
          share: own.view(),
          shareFailure: own.failure && { ...own.failure, ...asked },
          others: rows(),
        }
      },

      async checkFolder(ctx, { json }) {
        await prepare(ctx)
        const checked = await program.answer(ctx.dir, ['check', String(json?.folder ?? '').trim()])
        return checked.refused ? { refused: { folder: checked.refused } } : { exists: checked.exists }
      },

      async share(ctx, { json }) {
        await active(ctx)
        if (records.stored.share) throw new Error('A folder is already shared from this computer.')
        if (step || busy?.doing === 'share') throw new Error('A folder is being shared.')
        const name = String(json?.name ?? '').trim()
        const folder = String(json?.folder ?? '').trim()
        const refused = {}
        const taken = nameTaken(name)
        if (!name) refused.name = { code: 'missing' }
        else if (!NAME.test(name)) refused.name = { code: 'invalid' }
        else if (taken) refused.name = { code: 'inUse', computer: taken }
        let checked = null
        if (!folder) refused.folder = { code: 'missing' }
        else {
          checked = await program.answer(ctx.dir, ['check', folder])
          if (checked.refused) refused.folder = checked.refused
        }
        if (refused.name || refused.folder) return { refused }
        const share = { name, folder: expanded(folder), volume: checked.volume, secret: randomBytes(32).toString('base64url') }
        asked = { name, folder }
        own.forget()
        return whenLocated(ctx, 'share', () => working({ doing: 'share', nodeId: null, name }, async () => {
          await connections.giveUp(ctx, name)
          await own.create(ctx, share, !checked.exists)
        }), () => own.fail())
      },

      async connect(ctx, { json }) {
        await active(ctx)
        const { nodeId, name } = subjectOf(json)
        if (step) throw new Error('One step is already waiting.')
        if (connections.blocked(nodeId, name)) return {}
        const computer = others.node(nodeId)?.name ?? (await ctx.ownNodes.list()).find((node) => node.nodeId === nodeId)?.name
        if (!computer) throw new Error('That computer is not one of yours.')
        return whenLocated(ctx, { nodeId, name },
          () => working({ doing: 'connect', nodeId, name }, () => connections.connect(ctx, nodeId, name, computer)),
          () => connections.fail(nodeId, name))
      },

      async stopSharing(ctx) {
        await active(ctx)
        const name = records.stored.share?.name ?? null
        await working({ doing: 'stop', nodeId: null, name }, () => own.end(ctx))
        return {}
      },

      async retryStep() {
        step?.retry()
        return {}
      },

      async cancelStep() {
        step?.cancel()
        return {}
      },

      disconnect,
      dismiss: disconnect,

      /** For AutoByteus: the workspace menu, files by reference and skills. */
      async shares(ctx) {
        await prepare(ctx)
        const share = records.stored.share
        return {
          skillLinksDir: location.skillLinksDir,
          shares: [
            ...(share ? [{ from: null, name: share.name, path: location.entry(share.name), folder: share.folder, state: own.state() }] : []),
            ...connections.recorded().map((c) => ({
              from: { nodeId: c.nodeId, name: c.computer }, name: c.name, path: location.entry(c.name), folder: null, state: c.state,
            })),
          ],
        }
      },
    },

    /** The same extension on another of the owner's computers. */
    fromOwnNode: {
      async ask(ctx, _from, input) {
        await prepare(ctx)
        if (input?.kind !== 'share') throw new Error('Not a question about a shared folder.')
        return own.answer()
      },
      async open(ctx, from, input) {
        await prepare(ctx)
        if (input?.kind !== 'files') throw new Error('Not an opening of a shared folder.')
        return own.accept(ctx, from, input)
      },
    },
  }
}

export default createSharedFileSystem()
