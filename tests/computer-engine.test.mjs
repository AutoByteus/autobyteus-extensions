// The Computer Engine's server part (id `computer-engine`, contract version 3, `provides: "computer-engine"`,
// autobyteus-770 C-1, C-2) with test pins: small files whose Lima tarball holds a scripted `limactl` and whose CLI
// tarball holds a scripted `docker`. The scripts keep the machine's state in its folder and log every call to a folder
// beside ctx.dir (`fake/`), whose files also steer them: `fail-<command>` (its text is the error), `hang-start`
// (seconds), `hang-stop`. No virtual machine, download or Docker is used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { checkDescription } from '../scripts/lib/extension-package.mjs'
import realPart, { createComputerEngine, PINS, TEXT, DOWNLOADS_ENV, UNIX_PATH_MAX } from '../computer-engine/server/index.mjs'

const LIMACTL = `#!/bin/bash
fake="$(cd "$(dirname "$HOME")/.." && pwd)/fake"
echo "limactl $*" >> "$fake/calls.log"
inst="$LIMA_HOME/ce"
fail() { if [[ -f "$fake/fail-$1" ]]; then cat "$fake/fail-$1" >&2; exit 1; fi; }
case "$1" in
  list) if [[ -f "$inst/status" ]]; then printf '{"name":"ce","status":"%s"}\\n' "$(cat "$inst/status")"; fi; exit 0;;
  start)
    fail start
    if [[ "$2" == "--name" ]]; then mkdir -p "$inst"; cp "$5" "$inst/lima.yaml"; fi
    if [[ ! -d "$inst" ]]; then echo "instance ce does not exist" >&2; exit 1; fi
    if [[ -f "$fake/hang-start" ]]; then sleep "$(cat "$fake/hang-start")"; fi
    echo Running > "$inst/status"; exit 0;;
  stop)
    if [[ "$2" == "--force" ]]; then if [[ -d "$inst" ]]; then echo Stopped > "$inst/status"; fi; exit 0; fi
    if [[ -f "$fake/hang-stop" ]]; then exec sleep 10; fi
    echo Stopped > "$inst/status"; exit 0;;
  delete) rm -rf "$inst"; exit 0;;
  copy) fail copy; exit 0;;
  shell) fail shell; printf '%s' "$6" > "$fake/provision.sh"; exit 0;;
esac
echo "unknown $1" >&2; exit 2
`
const DOCKER = `#!/bin/bash
fake="$(cd "$(dirname "$DOCKER_CONFIG")/.." && pwd)/fake"
echo "docker $* host=$DOCKER_HOST" >> "$fake/calls.log"
echo 29.10.2
`

let root, files, n = 0
const sha256 = async (file) => createHash('sha256').update(await fs.readFile(file)).digest('hex')
const pinOf = async (label, file) => ({ label, file, url: `https://example.invalid/${file}`, sha256: await sha256(path.join(files, file)) })
let PINS_A, PINS_B

before(async () => {
  // A short root: the machine's socket paths must stay under macOS's 104 bytes (os.tmpdir() is long on macOS).
  root = await fs.mkdtemp('/tmp/ce-')
  files = path.join(root, 'files')
  await fs.mkdir(path.join(root, 'stage-lima', 'bin'), { recursive: true })
  await fs.mkdir(path.join(root, 'stage-cli', 'docker'), { recursive: true })
  await fs.mkdir(files, { recursive: true })
  await fs.writeFile(path.join(root, 'stage-lima', 'bin', 'limactl'), LIMACTL, { mode: 0o755 })
  await fs.writeFile(path.join(root, 'stage-cli', 'docker', 'docker'), DOCKER, { mode: 0o755 })
  execFileSync('/usr/bin/tar', ['-czf', path.join(files, 'lima.tar.gz'), '-C', path.join(root, 'stage-lima'), 'bin'])
  execFileSync('/usr/bin/tar', ['-czf', path.join(files, 'cli.tgz'), '-C', path.join(root, 'stage-cli'), 'docker'])
  await fs.writeFile(path.join(files, 'image-1.img'), 'a guest image')
  await fs.writeFile(path.join(files, 'image-2.img'), 'a newer guest image')
  await fs.writeFile(path.join(files, 'engine.tgz'), 'docker engine files')
  const common = { lima: await pinOf('Lima', 'lima.tar.gz'), engine: await pinOf('Docker Engine', 'engine.tgz'), cli: await pinOf('Docker CLI', 'cli.tgz') }
  PINS_A = { lima: common.lima, image: await pinOf('Ubuntu', 'image-1.img'), engine: common.engine, cli: common.cli }
  PINS_B = { ...PINS_A, image: await pinOf('Ubuntu', 'image-2.img') }
})
after(async () => { if (root) await fs.rm(root, { recursive: true, force: true }) })

const engine = (pins = PINS_A) => createComputerEngine({ pins, env: { [DOWNLOADS_ENV]: files } })
const newCase = async () => {
  const caseDir = path.join(root, `case-${++n}`)
  await fs.mkdir(path.join(caseDir, 'fake'), { recursive: true })
  const ctx = { dir: path.join(caseDir, 'data'), platform: 'darwin-arm64', logs: [], progressed: [] }
  ctx.log = (line) => ctx.logs.push(line)
  ctx.progress = (value) => ctx.progressed.push(value)
  return ctx
}
const fake = (ctx, name) => path.join(path.dirname(ctx.dir), 'fake', name)
const calls = async (ctx) => (await fs.readFile(fake(ctx, 'calls.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
const limaCalls = async (ctx) => (await calls(ctx)).filter((line) => line.startsWith('limactl ') && line !== 'limactl list --json')
const steer = (ctx, name, text = '') => fs.writeFile(fake(ctx, name), text)
const unsteer = (ctx, name) => fs.rm(fake(ctx, name), { force: true })
const exists = (file) => fs.access(file).then(() => true, () => false)
const stamp = async (ctx) => JSON.parse(await fs.readFile(path.join(ctx.dir, 'engine.json'), 'utf8').catch(() => 'null'))
const FOLDERS = [{ path: '/Users', writable: false }, { path: '/Volumes', writable: false }, { path: '/private', writable: false },
  { path: '/Users/ann/.autobyteus/server-data/computers', writable: true }]
const installed = async (pins = PINS_A) => {
  const ctx = await newCase()
  await engine(pins).install(ctx)
  return ctx
}

test('the description: contract version 3, provides computer-engine, every node, Apple silicon Macs only', async () => {
  const description = checkDescription(JSON.parse(await fs.readFile('computer-engine/extension.json', 'utf8')), 'computer-engine')
  assert.equal(description.id, 'computer-engine')
  assert.equal(description.name, 'Computer Engine')
  assert.equal(description.contractVersion, 3)
  assert.equal(description.provides, 'computer-engine')
  assert.equal(description.offeredOn, 'every-node')
  assert.deepEqual(description.platforms, ['darwin-arm64'])
  assert.match(description.description, /without Docker Desktop\. Downloads about 1 GB/)
  // REQ-004: the card states the disk it may use before Install (CRR-001 F-2)
  assert.match(description.description, /uses about 4 GB of disk; .* to 100 GB at most, and Remove frees it all\./)
  assert.match(description.translations['zh-CN'].description, /占用约 4 GB 磁盘.*最多 100 GB，移除后全部释放/)
  assert.equal(description.translations['zh-CN'].name, '计算机引擎')
  // The role needs contract version 3 (an older AutoByteus would keep using Docker Desktop); no unknown role.
  assert.throws(() => checkDescription({ ...description, contractVersion: 2 }, 'v2'), /invalid provides/)
  assert.throws(() => checkDescription({ ...description, provides: 'something-else' }, 'role'), /invalid provides/)
})

test('the package packs with the contract layout; every pin is an https URL with a SHA-256', async () => {
  const { packExtension } = await import('../scripts/pack.mjs')
  const { readTarGz } = await import('../scripts/lib/tar-gz.mjs')
  const packed = await packExtension('computer-engine', { outDir: path.join(root, 'pack') })
  assert.deepEqual([...readTarGz(await fs.readFile(packed.file)).keys()].sort(), ['extension.json', 'server/index.mjs', 'ui/index.html'])
  for (const pin of Object.values(PINS)) {
    assert.match(pin.sha256, /^[0-9a-f]{64}$/)
    assert.match(pin.url, /^https:\/\//)
  }
  assert.equal(typeof realPart.install, 'function')
  assert.deepEqual(Object.keys(realPart.actions).sort(), ['start', 'stop'])
})

test('install: every pin downloaded and checked, the machine created and Docker installed offline, stopped, then the stamp', async () => {
  const ctx = await installed()
  assert.deepEqual(await limaCalls(ctx), [
    `limactl start --name ce --tty=false ${path.join(ctx.dir, 'vm.yaml')}`,
    `limactl copy ${path.join(ctx.dir, 'downloads', 'engine.tgz')} ce:/tmp/docker-linux.tgz`,
    'limactl shell ce sudo sh -c set -eu',
    'limactl stop ce',
  ])
  const provision = await fs.readFile(fake(ctx, 'provision.sh'), 'utf8')
  assert.match(provision, /\{"shutdown-timeout": 1\}' > \/etc\/docker\/daemon\.json/)
  assert.match(provision, /ExecStart=\/usr\/local\/bin\/dockerd/)
  assert.match(provision, /systemctl enable --now docker\.service/)
  assert.deepEqual(await stamp(ctx), { pins: Object.fromEntries(Object.entries(PINS_A).map(([name, pin]) => [name, pin.sha256])) })
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli.tgz', 'engine.tgz', 'image-1.img', 'lima.tar.gz'])
  const yaml = await fs.readFile(path.join(ctx.dir, 'vm', 'ce', 'lima.yaml'), 'utf8')
  assert.match(yaml, /vmType: vz/)
  assert.match(yaml, /mounts: \[\]/)
  assert.ok(yaml.includes(`digest: "sha256:${PINS_A.image.sha256}"`))
  assert.ok(yaml.includes('host.docker.internal: host.lima.internal'))
  assert.equal(await fs.readFile(path.join(ctx.dir, 'docker-config', 'config.json'), 'utf8'), '{}\n')
  assert.ok(ctx.progressed.some((value) => value.message === 'Downloading Lima (1 of 4)' && value.percent === 100))
  assert.deepEqual(await engine().status(ctx), { ready: true, message: TEXT.stopped })
})

test('a download that does not match its pin: refused, nothing created, no partial file', async () => {
  const ctx = await newCase()
  const bad = { ...PINS_A, image: { ...PINS_A.image, sha256: '0'.repeat(64) } }
  await assert.rejects(engine(bad).install(ctx), /Ubuntu: the download does not match its SHA-256 pin/)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['lima.tar.gz'])
  assert.equal(await exists(path.join(ctx.dir, 'vm')), false)
  assert.equal(await stamp(ctx), null)
})

test('a failed set-up leaves no machine; the next install clears what an unfinished one left, reusing the checked downloads', async () => {
  const ctx = await newCase()
  await steer(ctx, 'fail-shell', 'systemctl: not found')
  await assert.rejects(engine().install(ctx), /Docker could not be installed in the virtual machine: systemctl: not found/)
  assert.equal(await exists(path.join(ctx.dir, 'vm', 'ce')), false)
  assert.ok((await limaCalls(ctx)).includes('limactl delete --force ce'))
  assert.equal(await stamp(ctx), null)
  await unsteer(ctx, 'fail-shell')

  // A crash before the stamp: the machine left running, no stamp.
  await engine().install(ctx)
  await fs.writeFile(path.join(ctx.dir, 'vm', 'ce', 'status'), 'Running\n')
  await fs.rm(path.join(ctx.dir, 'engine.json'))
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  await engine().install(ctx)
  const lima = await limaCalls(ctx)
  assert.deepEqual(lima.slice(0, 3), ['limactl stop --force ce', 'limactl delete --force ce', `limactl start --name ce --tty=false ${path.join(ctx.dir, 'vm.yaml')}`])
  assert.ok(ctx.logs.includes('install: clearing an earlier install that did not finish'))
  assert.ok(ctx.logs.includes('install: Ubuntu already downloaded'))
  assert.ok(await stamp(ctx))
})

test('an Update whose download fails leaves the old machine and stamp; the old version still starts', async () => {
  const ctx = await installed(PINS_A)
  const before = await stamp(ctx)
  await fs.rm(fake(ctx, 'calls.log'))
  const missing = { ...PINS_B, image: { ...PINS_B.image, file: 'not-there.img' } }
  await assert.rejects(engine(missing).install(ctx), /Could not download Ubuntu/)
  assert.deepEqual(await stamp(ctx), before)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await exists(path.join(ctx.dir, 'downloads', 'not-there.img.part')), false)
  assert.deepEqual(await engine(PINS_A).actions.start(ctx, { json: { hostFolders: FOLDERS }, bytes: null }), {
    dockerCommand: path.join(ctx.dir, 'docker', 'docker'),
    dockerHost: `unix://${path.join(ctx.dir, 'vm', 'ce', 'sock', 'docker.sock')}`,
    dockerConfig: path.join(ctx.dir, 'docker-config'),
  })
})

test('an Update that fails after the old machine was deleted: the old version is not set up, its start says so', async () => {
  const ctx = await installed(PINS_A)
  await steer(ctx, 'fail-start', 'vz: the disk could not be created')
  await assert.rejects(engine(PINS_B).install(ctx), /The virtual machine could not be created: vz: the disk could not be created/)
  await unsteer(ctx, 'fail-start')
  assert.equal(await stamp(ctx), null)
  assert.equal(await exists(path.join(ctx.dir, 'vm', 'ce')), false)
  const old = engine(PINS_A)
  assert.deepEqual(await old.status(ctx), { ready: false, message: 'Not set up: update it again in Settings → Extensions.' })
  await assert.rejects(old.actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.notSetUp })
  // Update again repairs it.
  await engine(PINS_B).install(ctx)
  assert.deepEqual(await engine(PINS_B).status(ctx), { ready: true, message: TEXT.stopped })
})

test('an Update with changed pins recreates the machine and drops the old downloads; with the same pins it keeps it', async () => {
  const ctx = await installed(PINS_A)
  await fs.rm(fake(ctx, 'calls.log'))
  await engine(PINS_B).install(ctx)
  const lima = await limaCalls(ctx)
  assert.deepEqual(lima.slice(0, 3), ['limactl stop --force ce', 'limactl delete --force ce', `limactl start --name ce --tty=false ${path.join(ctx.dir, 'vm.yaml')}`])
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli.tgz', 'engine.tgz', 'image-2.img', 'lima.tar.gz'])
  assert.equal((await stamp(ctx)).pins.image, PINS_B.image.sha256)

  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  await engine(PINS_B).install(ctx)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.ok(ctx.logs.includes('install: the virtual machine is kept: its pinned files did not change'))
})

test('start shares the host folders and answers the endpoint; a running machine answers at once; stop stops it', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  const endpoint = await part.actions.start(ctx, { json: { hostFolders: FOLDERS }, bytes: null })
  assert.equal(endpoint.dockerHost, `unix://${path.join(ctx.dir, 'vm', 'ce', 'sock', 'docker.sock')}`)
  const yaml = await fs.readFile(path.join(ctx.dir, 'vm', 'ce', 'lima.yaml'), 'utf8')
  assert.ok(yaml.includes('- location: "/Users"\n  writable: false'))
  assert.ok(yaml.includes('- location: "/Users/ann/.autobyteus/server-data/computers"\n  writable: true'))
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.running })
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  assert.deepEqual(await limaCalls(ctx), ['limactl start ce --tty=false'])
  assert.equal((await calls(ctx)).filter((line) => line.startsWith('docker info')).length, 2)
  assert.ok((await calls(ctx)).every((line) => !line.startsWith('docker ') || line.endsWith(`host=${endpoint.dockerHost}`)))

  assert.deepEqual(await part.actions.stop(ctx, { json: {} }), {})
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
  await part.actions.stop(ctx, { json: {} })
  assert.deepEqual(await limaCalls(ctx), ['limactl start ce --tty=false', 'limactl stop ce'])
  await assert.rejects(part.actions.start(ctx, { json: { hostFolders: [{ path: 'relative', writable: true }] } }), /start needs hostFolders/)
})

test('start and stop run in call order: a stop during a start stops what it started', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'hang-start', '0.5')
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  const stopping = part.actions.stop(ctx, { json: {} })
  await Promise.all([starting, stopping])
  assert.deepEqual(await limaCalls(ctx), ['limactl start ce --tty=false', 'limactl stop ce'])
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
})

test('the node stop is bounded: graceful for 3 s, then forced, inside core\'s 5 s', async () => {
  const ctx = await installed()
  const part = engine()
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await steer(ctx, 'hang-stop')
  await fs.rm(fake(ctx, 'calls.log'))
  const startedAt = Date.now()
  await part.stop(ctx)
  assert.ok(Date.now() - startedAt < 5_000, `stopped in ${Date.now() - startedAt} ms`)
  assert.deepEqual(await limaCalls(ctx), ['limactl stop ce', 'limactl stop --force ce'])
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
})

test('a start that fails says why; another platform is refused at install', async () => {
  const ctx = await installed()
  await steer(ctx, 'fail-start', 'vz: not enough memory')
  await assert.rejects(engine().actions.start(ctx, { json: { hostFolders: FOLDERS } }), /the virtual machine did not start: vz: not enough memory/)
  const linux = { ...(await newCase()), platform: 'linux-x64' }
  await assert.rejects(engine().install(linux), { message: 'The Computer Engine has no build for linux-x64.' })
})

test('a folder whose socket paths pass macOS\'s limit: Install refused before any download, start refused too (CRR-001 F-1)', async () => {
  const caseDir = path.join(root, `case-${++n}`)
  // Shaped like the default data folder of a Mac account (/Users/<name>/.autobyteus/server-data/…); under /tmp it is
  // longer than that account's, and too long.
  const longDir = path.join(caseDir, 'u'.repeat(13), '.autobyteus', 'server-data', 'extensions', 'computer-engine', 'data')
  await fs.mkdir(longDir, { recursive: true })
  const real = await fs.realpath(longDir)
  const expected = Buffer.byteLength(path.join(real, 'vm', 'ce', 'ssh.sock.1234567890123456'))
  assert.ok(expected >= UNIX_PATH_MAX, `the test folder must be too long (${expected})`)
  const ctx = { dir: longDir, platform: 'darwin-arm64', logs: [], progressed: [], log() {}, progress(value) { ctx.progressed.push(value) } }
  await assert.rejects(engine().install(ctx), { message: TEXT.pathTooLong(longDir, expected) })
  assert.match(TEXT.pathTooLong(longDir, expected), /at most 103 characters, and the virtual machine's would have \d+\. Nothing was downloaded\.$/)
  assert.equal(await exists(path.join(longDir, 'downloads')), false)
  assert.deepEqual(ctx.progressed, [])
  await assert.rejects(engine().actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.pathTooLong(longDir, expected) })
  // A symlink to a short path does not help: Lima measures the real path, and so does the check.
  const link = path.join(root, `l${n}`)
  await fs.symlink(longDir, link)
  await assert.rejects(engine().install({ ...ctx, dir: link }), { message: TEXT.pathTooLong(link, expected) })
})
