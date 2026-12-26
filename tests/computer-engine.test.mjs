// The Computer Engine's server part (id `computer-engine`, contract version 4, `provides: "computer-engine"`,
// autobyteus-770 C-1, C-2; autobyteus-808 C-2 `mountPoint`, C-D stamp, DS-015 in-place update) with test pins: small
// files whose Lima tarball holds a scripted `limactl` and whose CLI tarball holds a scripted `docker` (each version's
// script carries its own `# version` line). The scripts keep the machine's state in its folder and log every call to a folder
// beside ctx.dir (`fake/`), whose files also steer them: `fail-<command>` (its text is the error; `fail-docker` makes
// Docker not answer), `hang-start` (seconds), `hang-stop`; a boot of the kept machine copies the stamp it finds to
// `stamp-at-boot.json`. No virtual machine, download or Docker is used.
import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, mock, test } from 'node:test'
import { checkDescription } from '../scripts/lib/extension-package.mjs'
import realPart, { createComputerEngine, BUILDS, TEXT, DOWNLOADS_ENV, LIMITS } from '../computer-engine/server/index.mjs'

const LIMACTL = `#!/bin/bash
fake="$(cd "$(dirname "$HOME")/.." && pwd)/fake"
echo "limactl $*" >> "$fake/calls.log"
inst="$LIMA_HOME/c"
fail() { if [[ -f "$fake/fail-$1" ]]; then cat "$fake/fail-$1" >&2; exit 1; fi; }
case "$1" in
  list) fail list; if [[ -f "$inst/status" ]]; then printf '{"name":"c","status":"%s"}\\n' "$(cat "$inst/status")"; fi; exit 0;;
  start)
    if [[ "$2" != "--name" ]]; then cp "$fake/../data/engine.json" "$fake/stamp-at-boot.json" 2>/dev/null || true; fi
    fail start
    if [[ "$2" == "--name" ]]; then mkdir -p "$inst"; cp "$5" "$inst/lima.yaml"; fi
    if [[ ! -d "$inst" ]]; then echo "instance c does not exist" >&2; exit 1; fi
    if [[ -f "$fake/hang-start" ]]; then sleep "$(cat "$fake/hang-start")"; fi
    echo Running > "$inst/status"; exit 0;;
  stop)
    fail stop
    if [[ "$2" == "--force" ]]; then if [[ -d "$inst" ]]; then echo Stopped > "$inst/status"; fi; exit 0; fi
    if [[ -f "$fake/hang-stop" ]]; then exec sleep 10; fi
    echo Stopped > "$inst/status"; exit 0;;
  delete) rm -rf "$inst"; exit 0;;
  copy) fail copy; exit 0;;
  shell)
    fail shell
    printf '%s' "$6" > "$fake/provision.sh"
    # Only model the ordering of guest steps. Never execute the supplied script.
    printf '%s\\n' "$6" | while IFS= read -r line; do
      case "$line" in
        "systemctl stop docker.service") step=stop;;
        "tar -xzf "*) step=unpack;;
        "systemctl start docker.service") step=start;;
        *) continue;;
      esac
      echo "$step" >> "$fake/guest-steps"
      fail "guest-$step"
    done
    exit $?;;
esac
echo "unknown $1" >&2; exit 2
`
const DOCKER = `#!/bin/bash
fake="$(cd "$(dirname "$DOCKER_CONFIG")/.." && pwd)/fake"
echo "docker $* host=$DOCKER_HOST" >> "$fake/calls.log"
if [[ -f "$fake/fail-docker" ]]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi
if [[ -f "$fake/first-reply" ]]; then
  cat "$fake/first-reply"
  rm "$fake/first-reply"
  if [[ -f "$fake/nonzero" ]]; then exit 1; fi
  exit 0
fi
if [[ -f "$fake/version" ]]; then cat "$fake/version"; exit 0; fi
echo 29.10.2
`

// Check the request before spawning: a wrong command must fail immediately, not poll for a minute.
const cliCases = new Map()
const registerCli = (ctx) => cliCases.set(path.join(ctx.dir, 'docker', 'docker'), ctx)
let guardedSpawn
before(() => {
  const { spawn } = childProcess
  guardedSpawn = mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command === '/usr/bin/tar' || (command.startsWith(root + '/') && command.endsWith('/lima/bin/limactl'))) {
      return spawn(command, args, options)
    }
    const ctx = cliCases.get(command)
    assert.ok(ctx, `not a private scripted CLI: ${command}`)
    assert.deepEqual(args, ['version', '--format', '{{.Server.Version}}'])
    assert.deepEqual(options, {
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        DOCKER_HOST: `unix://${path.join(ctx.shortDir, 'c', 'sock', 'docker.sock')}`,
        DOCKER_CONFIG: path.join(ctx.dir, 'docker-config'),
      },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    })
    const child = spawn(command, args, options)
    if (ctx.afterReply) child.once('exit', () => child.once('close', ctx.afterReply))
    return child
  })
  syncBuiltinESMExports()
})
after(() => { guardedSpawn.mock.restore(); syncBuiltinESMExports() })

let root, files, n = 0
const sha256 = async (file) => createHash('sha256').update(await fs.readFile(file)).digest('hex')
const pinOf = async (label, file) => ({ label, file, url: `https://example.invalid/${file}`, sha256: await sha256(path.join(files, file)) })
let PINS_A, PINS_B, PINS_NEW, PINS_LINUX, LINUX_NEW

before(async () => {
  // macOS has a long per-user tmpdir. Linux uses the caller's short, isolated TMPDIR.
  root = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'ce-'))
  files = path.join(root, 'files')
  await fs.mkdir(path.join(root, 'stage-lima', 'bin'), { recursive: true })
  await fs.mkdir(path.join(root, 'stage-cli', 'docker'), { recursive: true })
  await fs.mkdir(files, { recursive: true })
  for (const version of ['1', '2']) {
    await fs.writeFile(path.join(root, 'stage-lima', 'bin', 'limactl'), `${LIMACTL}# version ${version}\n`, { mode: 0o755 })
    await fs.writeFile(path.join(root, 'stage-cli', 'docker', 'docker'), `${DOCKER}# version ${version}\n`, { mode: 0o755 })
    const suffix = version === '1' ? '' : '-2'
    execFileSync('/usr/bin/tar', ['-czf', path.join(files, `lima${suffix}.tar.gz`), '-C', path.join(root, 'stage-lima'), 'bin'])
    execFileSync('/usr/bin/tar', ['-czf', path.join(files, `cli${suffix}.tgz`), '-C', path.join(root, 'stage-cli'), 'docker'])
    await fs.writeFile(path.join(root, 'stage-cli', 'docker', 'dockerd'), `guest daemon ${version}`)
    execFileSync('/usr/bin/tar', ['-czf', path.join(files, `linux${suffix}.tgz`), '-C', path.join(root, 'stage-cli'), 'docker'])
    await fs.rm(path.join(root, 'stage-cli', 'docker', 'dockerd'))
  }
  await fs.writeFile(path.join(files, 'engine-2.tgz'), 'newer docker engine files')
  await fs.writeFile(path.join(files, 'image-1.img'), 'a guest image')
  await fs.writeFile(path.join(files, 'image-2.img'), 'a newer guest image')
  await fs.writeFile(path.join(files, 'engine.tgz'), 'docker engine files')
  const common = { lima: await pinOf('Lima', 'lima.tar.gz'), engine: await pinOf('Docker Engine', 'engine.tgz'), cli: await pinOf('Docker CLI', 'cli.tgz') }
  PINS_A = { lima: common.lima, image: await pinOf('Ubuntu', 'image-1.img'), engine: common.engine, cli: common.cli }
  PINS_B = { ...PINS_A, image: await pinOf('Ubuntu', 'image-2.img') }
  PINS_NEW = { lima: await pinOf('Lima 2', 'lima-2.tar.gz'), image: PINS_B.image, engine: await pinOf('Docker Engine 2', 'engine-2.tgz'),
    cli: await pinOf('Docker CLI 2', 'cli-2.tgz') }
  const docker = await pinOf('Docker', 'linux.tgz')
  const next = await pinOf('Docker 2', 'linux-2.tgz')
  PINS_LINUX = { ...PINS_A, engine: docker, cli: docker }
  LINUX_NEW = { ...PINS_NEW, engine: next, cli: next }
})
after(async () => { if (root) await fs.rm(root, { recursive: true, force: true }) })

const engine = (pins = PINS_A) => createComputerEngine({
  builds: { 'darwin-arm64': { ...BUILDS['darwin-arm64'], pins } }, env: { [DOWNLOADS_ENV]: files },
})
const newCase = async (platform = 'darwin-arm64') => {
  const caseDir = path.join(root, `case-${++n}`)
  await fs.mkdir(path.join(caseDir, 'fake'), { recursive: true })
  // ctx.shortDir as core gives it to this role (SR-007): another folder than ctx.dir, made by the part.
  const ctx = { dir: path.join(caseDir, 'data'), shortDir: path.join(caseDir, 'vm', 'a1b2c3'), platform, logs: [], progressed: [] }
  ctx.log = (line) => ctx.logs.push(line)
  ctx.progress = (value) => ctx.progressed.push(value)
  registerCli(ctx)
  return ctx
}
const fake = (ctx, name) => path.join(path.dirname(ctx.dir), 'fake', name)
const calls = async (ctx) => (await fs.readFile(fake(ctx, 'calls.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
const limaCalls = async (ctx) => (await calls(ctx)).filter((line) => line.startsWith('limactl ') && line !== 'limactl list --json')
const probeCount = async (ctx) => (await calls(ctx)).filter((line) => line.startsWith('docker ')).length
const steer = (ctx, name, text = '') => fs.writeFile(fake(ctx, name), text)
const unsteer = (ctx, name) => fs.rm(fake(ctx, name), { force: true })
const exists = (file) => fs.access(file).then(() => true, () => false)
const stamp = async (ctx) => JSON.parse(await fs.readFile(path.join(ctx.dir, 'engine.json'), 'utf8').catch(() => 'null'))
const FOLDERS = [{ path: '/Users/ann/AutoByteus-Shared', writable: true, mountPoint: '/host/w/Users/ann/AutoByteus-Shared' },
  { path: '/Users/ann/Documents/Tax 2025', writable: false, mountPoint: '/host/r/Users/ann/Documents/Tax 2025' },
  { path: '/Users/ann/.autobyteus/server-data/computers', writable: true, mountPoint: '/host/w/Users/ann/.autobyteus/server-data/computers' }]
/** The stamp (C-D) of a machine made by `pins`, its image `image`. */
const stampOf = (pins, image = pins.image) => ({
  pins: { lima: pins.lima.sha256, cli: pins.cli.sha256, engine: pins.engine.sha256 }, image: { file: image.file, sha256: image.sha256 },
})
/** The stamp an update leaves once it has begun to replace `names` (C-D, SR-025): those `"replacing"`, the rest kept. */
const markedOf = (pins, names) => {
  const kept = stampOf(pins)
  return { ...kept, pins: { ...kept.pins, ...Object.fromEntries(names.map((name) => [name, 'replacing'])) } }
}
const versionOf = async (file) => (await fs.readFile(file, 'utf8')).match(/# version (\d)/)[1]
const installed = async (pins = PINS_A) => {
  const ctx = await newCase()
  await engine(pins).install(ctx)
  return ctx
}

test('the description: contract version 10, provides computer-engine, every node, Apple silicon and Linux x86_64', async () => {
  const description = checkDescription(JSON.parse(await fs.readFile('computer-engine/extension.json', 'utf8')), 'computer-engine')
  assert.equal(description.id, 'computer-engine')
  assert.equal(description.name, 'Computer Engine')
  assert.equal(description.contractVersion, 10)
  assert.equal(description.provides, 'computer-engine')
  assert.equal(description.offeredOn, 'every-node')
  assert.deepEqual(description.platforms, ['darwin-arm64', 'linux-x64'])
  assert.deepEqual(Object.keys(BUILDS), description.platforms)
  assert.match(description.description, /0\.90 GiB on Linux.*No administrator password is needed on Mac\..*On Linux you need QEMU and KVM/)
  assert.match(description.translations['zh-CN'].description, /Linux 上下载约 0\.90 GiB.*Mac 上无需管理员密码.*Linux 上需要 QEMU 和 KVM/)
  assert.match(description.description, /^Runs computers for you and your agents .* without Docker Desktop\. An agent with Computer Engine ticked under Extensions gets the computer tools and their skill\. Downloads about 1 GB/)
  assert.match(description.translations['zh-CN'].description, /在智能体的“扩展”中勾选计算机引擎后，它会获得计算机工具和相应的技能。/)
  assert.match(description.description, /about 1\.2 GB, or 2\.3 GB with AutoByteus/)
  assert.match(description.translations['zh-CN'].description, /为你和你的智能体运行计算机/)
  // REQ-004: the card states the disk it may use before Install (CRR-001 F-2)
  assert.match(description.description, /uses about 4 GB of disk; .* to 100 GB at most, and Remove frees it all\./)
  assert.match(description.translations['zh-CN'].description, /占用约 4 GB 磁盘.*最多 100 GB，移除后全部释放/)
  // Remove frees the engine's disk, not the distribution's QEMU packages.
  assert.match(description.description, /Remove leaves QEMU packages installed\..*uninstall them separately.*distribution’s package manager/)
  assert.match(description.translations['zh-CN'].description, /移除计算机引擎不会卸载 QEMU 软件包。.*发行版的软件包管理器单独卸载/)
  assert.equal(description.translations['zh-CN'].name, '计算机引擎')
  // Its tools need contract version 8 and `ctx.computers` version 10, so an older AutoByteus keeps what it has and shows
  // "Needs a newer AutoByteus". The role needs contract version 4 (autobyteus-808 SR-027): the released apps at 3 send the broad roots without
  // `mountPoint`, so the packer refuses the engine at 3 or lower; no unknown role.
  assert.throws(() => checkDescription({ ...description, contractVersion: 3 }, 'v3'), /invalid provides/)
  assert.throws(() => checkDescription({ ...description, contractVersion: 2 }, 'v2'), /invalid provides/)
  assert.throws(() => checkDescription({ ...description, provides: 'something-else' }, 'role'), /invalid provides/)
})

test('the package packs with the contract layout; every pin is an https URL with a SHA-256', async () => {
  const { packExtension } = await import('../scripts/pack.mjs')
  const { readTarGz } = await import('../scripts/lib/tar-gz.mjs')
  const packed = await packExtension('computer-engine', { outDir: path.join(root, 'pack') })
  const contents = readTarGz(await fs.readFile(packed.file))
  assert.deepEqual([...contents.keys()].sort(),
    ['extension.json', 'server/index.mjs', 'skills/autobyteus-computers/SKILL.md', 'ui/index.html'])
  const manifest = JSON.parse(contents.get('extension.json').toString())
  assert.equal(manifest.contractVersion, 10)
  assert.match(contents.get('skills/autobyteus-computers/SKILL.md').toString(), /^---\nname: autobyteus-computers\n/)
  assert.equal(manifest.provides, 'computer-engine')
  assert.deepEqual(manifest.platforms, Object.keys(BUILDS))
  for (const pin of Object.values(BUILDS).flatMap((build) => Object.values(build.pins))) {
    assert.match(pin.sha256, /^[0-9a-f]{64}$/)
    assert.match(pin.url, /^https:\/\//)
  }
  assert.equal(typeof realPart.install, 'function')
  // The page tells its frame its height (contract §5) and says what the machine sees (autobyteus-808 flow §7).
  const page = await fs.readFile('computer-engine/ui/index.html', 'utf8')
  for (const name of ['Docker CLI 29.10.2', 'Docker Engine 29.10.2 (Moby)', 'Lima 2.3.1']) {
    assert.ok(page.includes(`${name}, Apache License 2.0`))
  }
  assert.match(page, /Ubuntu 26\.04 cloud image .*packages under their own licences/)
  assert.match(page, /parent\.postMessage\(\{ resize: \{ height:/)
  assert.match(page, /It sees only your AutoByteus-Shared folder, the folders you add to Shared\s+folders, and each computer's own workspace\./)
  assert.equal(TEXT.stopped, 'Stopped: starts when a computer starts')
  assert.deepEqual(Object.keys(realPart.actions).sort(), ['start', 'stop'])
})

for (const [label, first, nonzero] of [
  ['nonzero exit with plausible output', '29.10.2', true],
  ['blank', '  \n'],
  ['placeholder', '<no value>'],
  ['incomplete', '29.10'],
  ['multiple lines', '29.10.1\n29.10.2'],
]) {
  test(`Docker readiness ignores ${label} and waits for the server version`, async () => {
    const ctx = await newCase('linux-x64')
    await steer(ctx, 'first-reply', first)
    if (nonzero) await steer(ctx, 'nonzero')
    await steer(ctx, 'version', '  29.10.1-rc.1+build.2\n')
    await linuxEngine().install(ctx)
    assert.equal(await probeCount(ctx), 2)
    assert.deepEqual(ctx.logs.filter((line) => line.includes(' answers in the virtual machine')),
      ['install: Docker 29.10.1-rc.1+build.2 answers in the virtual machine'])
    assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  })
}

test('a lifecycle stop wins even after a successful Docker reply, before setup publishes readiness', async () => {
  const part = engine()
  const ctx = await newCase()
  let exit, stopping
  // The close listener runs after run() settles and before the awaiting readiness loop resumes.
  ctx.afterReply = (code) => { exit = code; stopping = part.stop(ctx) }
  await assert.rejects(part.install(ctx), { message: TEXT.cancelled })
  await stopping
  assert.equal(exit, 0)
  assert.equal(await probeCount(ctx), 1)
  assert.ok(!ctx.logs.some((line) => line.includes(' answers in the virtual machine')))
  assert.equal(await stamp(ctx), null)
  assert.equal((await limaCalls(ctx)).at(-1), 'limactl stop --force c')
})

test('install: every pin downloaded and checked, the machine created and Docker installed offline, stopped, then the stamp', async () => {
  const ctx = await installed()
  assert.equal(await probeCount(ctx), 1)
  assert.deepEqual(await limaCalls(ctx), [
    `limactl start --name c --tty=false ${path.join(ctx.dir, 'vm.yaml')}`,
    `limactl copy ${path.join(ctx.dir, 'downloads', 'engine.tgz')} c:/tmp/docker-linux.tgz`,
    'limactl shell c sudo sh -c set -eu',
    'limactl stop c',
  ])
  const provision = await fs.readFile(fake(ctx, 'provision.sh'), 'utf8')
  assert.match(provision, /\{"shutdown-timeout": 1\}' > \/etc\/docker\/daemon\.json/)
  assert.match(provision, /ExecStart=\/usr\/local\/bin\/dockerd/)
  assert.match(provision, /systemctl enable --now docker\.service/)
  assert.deepEqual(await stamp(ctx), stampOf(PINS_A))
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli.tgz', 'engine.tgz', 'image-1.img', 'lima.tar.gz'])
  const yaml = await fs.readFile(path.join(ctx.shortDir, 'c', 'lima.yaml'), 'utf8')
  assert.match(yaml, /vmType: vz/)
  assert.match(yaml, /arch: aarch64/)
  assert.match(yaml, /mountType: virtiofs/)
  assert.doesNotMatch(yaml, /legacyBIOS|9p:/)
  assert.match(yaml, /mounts: \[\]/)
  assert.ok(yaml.includes(`digest: "sha256:${PINS_A.image.sha256}"`))
  assert.ok(yaml.includes('host.docker.internal: host.lima.internal'))
  assert.equal(await fs.readFile(path.join(ctx.dir, 'docker-config', 'config.json'), 'utf8'), '{}\n')
  assert.ok(ctx.progressed.some((value) => value.message === 'Downloading Lima (1 of 4)' && value.percent === 100))
  assert.deepEqual(await engine().status(ctx), { ready: true, message: TEXT.stopped })
})

// TEST_LIMACTL=/absolute/path/to/limactl node --test --test-name-pattern=AC-A5 tests/computer-engine.test.mjs
// Boot stays scripted. With the pinned Lima binary, also validate both descriptions as written to disk.
test('792 AC-A5: Ubuntu networking is optional for first setup and in-place update boots', async (t) => {
  const ctx = await installed()
  const check = async (file) => {
    const yaml = await fs.readFile(file, 'utf8')
    assert.match(yaml, /^param:\n  internal_netplanOptional: "true"\nhostResolver:$/m)
    if (process.env.TEST_LIMACTL) {
      execFileSync(process.env.TEST_LIMACTL, ['validate', file], {
        env: { PATH: process.env.PATH, HOME: root, LIMA_HOME: path.join(root, 'validate'), TMPDIR: root },
      })
      t.diagnostic(`limactl validate ${path.basename(file)} passed`)
    }
  }
  await check(path.join(ctx.dir, 'vm.yaml'))
  await engine({ ...PINS_A, engine: PINS_NEW.engine }).install(ctx)
  await check(path.join(ctx.shortDir, 'c', 'lima.yaml'))
})

test('a download that does not match its pin: refused, nothing created, no partial file', async () => {
  const ctx = await newCase()
  const bad = { ...PINS_A, image: { ...PINS_A.image, sha256: '0'.repeat(64) } }
  await assert.rejects(engine(bad).install(ctx), /Ubuntu: the download does not match its SHA-256 pin/)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['lima.tar.gz'])
  assert.equal(await exists(ctx.shortDir), false)
  assert.equal(await stamp(ctx), null)
})

test('a failed set-up leaves no machine; the next install clears what an unfinished one left, reusing the checked downloads', async () => {
  const ctx = await newCase()
  await steer(ctx, 'fail-shell', 'systemctl: not found')
  await assert.rejects(engine().install(ctx), /Docker could not be installed in the virtual machine: systemctl: not found/)
  assert.equal(await exists(path.join(ctx.shortDir, 'c')), false)
  assert.ok((await limaCalls(ctx)).includes('limactl delete --force c'))
  assert.equal(await stamp(ctx), null)
  await unsteer(ctx, 'fail-shell')

  // A crash before the stamp: the machine left running, no stamp.
  await engine().install(ctx)
  await fs.writeFile(path.join(ctx.shortDir, 'c', 'status'), 'Running\n')
  await fs.rm(path.join(ctx.dir, 'engine.json'))
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  await engine().install(ctx)
  const lima = await limaCalls(ctx)
  assert.deepEqual(lima.slice(0, 3), ['limactl stop --force c', 'limactl delete --force c', `limactl start --name c --tty=false ${path.join(ctx.dir, 'vm.yaml')}`])
  assert.ok(ctx.logs.includes('install: clearing an earlier install that did not finish'))
  assert.ok(ctx.logs.includes('install: Ubuntu already downloaded'))
  assert.ok(await stamp(ctx))
})

test('an Update whose download fails leaves the old machine and stamp; the old version still starts', async () => {
  const ctx = await installed(PINS_A)
  const before = await stamp(ctx)
  await fs.rm(fake(ctx, 'calls.log'))
  const missing = { ...PINS_NEW, engine: { ...PINS_NEW.engine, file: 'not-there.tgz' } }
  await assert.rejects(engine(missing).install(ctx), /Could not download Docker Engine 2/)
  assert.deepEqual(await stamp(ctx), before)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await exists(path.join(ctx.dir, 'downloads', 'not-there.tgz.part')), false)
  assert.deepEqual(await engine(PINS_A).actions.start(ctx, { json: { hostFolders: FOLDERS }, bytes: null }), {
    dockerCommand: path.join(ctx.dir, 'docker', 'docker'),
    dockerHost: `unix://${path.join(ctx.shortDir, 'c', 'sock', 'docker.sock')}`,
    dockerConfig: path.join(ctx.dir, 'docker-config'),
  })
})

test('DS-015: an Update with new programs replaces them in place; the machine and its image are kept, the stamp last', async () => {
  const ctx = await installed(PINS_A)
  const disk = path.join(ctx.shortDir, 'c', 'diffdisk')
  await fs.writeFile(disk, 'the computers\' volumes')
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.progressed.length = 0
  await engine(PINS_NEW).install(ctx)
  // Only the programs were downloaded: the image is the machine's own (DEC-022), kept in downloads/.
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli-2.tgz', 'engine-2.tgz', 'image-1.img', 'lima-2.tar.gz'])
  assert.equal(await versionOf(path.join(ctx.dir, 'lima', 'bin', 'limactl')), '2')
  assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), '2')
  assert.deepEqual((await fs.readdir(ctx.dir)).filter((name) => /\.(new|old)$/.test(name)), [])
  // The kept machine started (no shared folders), Docker replaced in it, Docker asked, the machine stopped; never deleted.
  assert.deepEqual(await limaCalls(ctx), [
    'limactl start c --tty=false',
    `limactl copy ${path.join(ctx.dir, 'downloads', 'engine-2.tgz')} c:/tmp/docker-linux.tgz`,
    'limactl shell c sudo sh -c set -eu',
    'limactl stop c',
  ])
  const script = await fs.readFile(fake(ctx, 'provision.sh'), 'utf8')
  assert.deepEqual(script.split('\n'), ['set -eu', 'systemctl stop docker.service',
    'tar -xzf /tmp/docker-linux.tgz -C /usr/local/bin --strip-components=1', 'rm /tmp/docker-linux.tgz', 'systemctl start docker.service'])
  assert.equal(await probeCount(ctx), 1)
  assert.equal(await fs.readFile(disk, 'utf8'), 'the computers\' volumes')
  const yaml = await fs.readFile(path.join(ctx.shortDir, 'c', 'lima.yaml'), 'utf8')
  assert.match(yaml, /mounts: \[\]/)
  assert.ok(yaml.includes(`digest: "sha256:${PINS_A.image.sha256}"`))
  assert.deepEqual(await stamp(ctx), stampOf(PINS_NEW, PINS_A.image))
  assert.deepEqual(ctx.progressed.filter((value) => !value.message.startsWith('Downloading')).map((value) => value.message), [
    'Updating to Lima 2', 'Updating to Docker CLI 2', 'Starting the virtual machine', 'Updating Docker in the virtual machine to Docker Engine 2'])
  const part = engine(PINS_NEW)
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  assert.ok((await fs.readFile(path.join(ctx.shortDir, 'c', 'lima.yaml'), 'utf8')).includes(`digest: "sha256:${PINS_A.image.sha256}"`))
  // The old version is not set up any more.
  assert.deepEqual(await engine(PINS_A).status(ctx), { ready: false, message: TEXT.notSetUp })
})

test('an Update with only a new Lima swaps it without starting the machine; a new image alone changes nothing', async () => {
  const ctx = await installed(PINS_A)
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  await engine(PINS_B).install(ctx)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.ok(ctx.logs.includes('install: the virtual machine is kept: its programs did not change'))
  assert.deepEqual(await stamp(ctx), stampOf(PINS_A))
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli.tgz', 'engine.tgz', 'image-1.img', 'lima.tar.gz'])

  const newLima = { ...PINS_B, lima: PINS_NEW.lima }
  await engine(newLima).install(ctx)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await probeCount(ctx), 0)
  assert.equal(await versionOf(path.join(ctx.dir, 'lima', 'bin', 'limactl')), '2')
  assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), '1')
  assert.deepEqual(await stamp(ctx), stampOf(newLima, PINS_A.image))
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['cli.tgz', 'engine.tgz', 'image-1.img', 'lima-2.tar.gz'])
})

test('an Update whose Docker step fails: the machine stopped by force and kept, the stamp marks what it replaced; the next Update finishes it', async () => {
  const ctx = await installed(PINS_A)
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'fail-shell', 'systemctl: unit docker.service not found')
  await assert.rejects(engine(PINS_NEW).install(ctx), /Docker could not be updated in the virtual machine: systemctl: unit docker\.service not found/)
  await unsteer(ctx, 'fail-shell')
  assert.deepEqual((await limaCalls(ctx)).slice(-1), ['limactl stop --force c'])
  assert.ok(!(await limaCalls(ctx)).includes('limactl delete --force c'))
  // SR-025 (AR27-005): Lima and the CLI were replaced, the engine maybe: no version may certify them.
  assert.deepEqual(await stamp(ctx), markedOf(PINS_A, ['lima', 'cli', 'engine']))
  assert.equal(await exists(path.join(ctx.shortDir, 'c')), true)
  for (const pins of [PINS_A, PINS_NEW]) assert.deepEqual(await engine(pins).status(ctx), { ready: false, message: TEXT.notSetUp })
  await assert.rejects(engine(PINS_A).actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.notSetUp })
  await fs.rm(fake(ctx, 'calls.log'))
  await engine(PINS_NEW).install(ctx)
  assert.ok(!(await limaCalls(ctx)).some((line) => line.startsWith('limactl delete')))
  assert.deepEqual(await stamp(ctx), stampOf(PINS_NEW, PINS_A.image))
  assert.deepEqual(await engine(PINS_NEW).status(ctx), { ready: true, message: TEXT.stopped })
})

test('SR-025: an Update cut short inside a program\'s replacement: the stamp already marks both programs; the retry keeps the machine and finishes', async (t) => {
  const ctx = await installed(PINS_A)
  const disk = path.join(ctx.shortDir, 'c', 'diffdisk')
  await fs.writeFile(disk, 'the computers\' volumes')
  await fs.rm(fake(ctx, 'calls.log'))
  // Only docker/docker is extracted. Interrupt the actual second rename rather than supplying a missing tar member.
  const rename = fs.rename
  const interrupted = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === path.join(ctx.dir, 'docker')) throw new Error('interrupted CLI placement')
    return rename(from, to)
  })
  await assert.rejects(engine({ ...PINS_A, lima: PINS_NEW.lima, cli: PINS_NEW.cli }).install(ctx), /interrupted CLI placement/)
  interrupted.mock.restore()
  assert.equal(await versionOf(path.join(ctx.dir, 'lima', 'bin', 'limactl')), '2')
  assert.equal(await exists(path.join(ctx.dir, 'docker')), false)
  assert.deepEqual(await stamp(ctx), markedOf(PINS_A, ['lima', 'cli']))
  assert.deepEqual(await engine(PINS_A).status(ctx), { ready: false, message: TEXT.notSetUp })
  await assert.rejects(engine(PINS_A).actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.notSetUp })
  const retry = { ...PINS_A, lima: PINS_NEW.lima, cli: PINS_NEW.cli }
  await engine(retry).install(ctx)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), '2')
  assert.deepEqual((await fs.readdir(ctx.dir)).filter((name) => /\.(new|old|tmp)$/.test(name)), [])
  assert.equal(await fs.readFile(disk, 'utf8'), 'the computers\' volumes')
  assert.deepEqual(await stamp(ctx), stampOf(retry, PINS_A.image))
  assert.deepEqual(await engine(retry).status(ctx), { ready: true, message: TEXT.stopped })
})

test('SR-025: a new engine alone: the stamp is marked before the machine boots; a machine that does not boot is kept, and the retry boots it and finishes', async () => {
  const ctx = await installed(PINS_A)
  const newEngine = { ...PINS_A, engine: PINS_NEW.engine }
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'fail-start', 'did not receive an event with the "running" status')
  await assert.rejects(engine(newEngine).install(ctx), /The virtual machine did not start: did not receive an event/)
  await unsteer(ctx, 'fail-start')
  assert.deepEqual(JSON.parse(await fs.readFile(fake(ctx, 'stamp-at-boot.json'), 'utf8')), markedOf(PINS_A, ['engine']))
  assert.deepEqual(await stamp(ctx), markedOf(PINS_A, ['engine']))
  assert.ok(!(await limaCalls(ctx)).some((line) => line.startsWith('limactl delete')))
  assert.deepEqual(await engine(PINS_A).status(ctx), { ready: false, message: TEXT.notSetUp })
  await fs.rm(fake(ctx, 'calls.log'))
  await engine(newEngine).install(ctx)
  assert.deepEqual(await limaCalls(ctx), [
    'limactl start c --tty=false',
    `limactl copy ${path.join(ctx.dir, 'downloads', 'engine-2.tgz')} c:/tmp/docker-linux.tgz`,
    'limactl shell c sudo sh -c set -eu',
    'limactl stop c',
  ])
  assert.deepEqual(await stamp(ctx), stampOf(newEngine))
})

test('SR-025: the stamp is replaced by a rename, never written in place; a write cut short leaves the earlier stamp', async () => {
  const ctx = await installed(PINS_A)
  const file = path.join(ctx.dir, 'engine.json')
  const before = (await fs.stat(file)).ino
  await engine({ ...PINS_A, lima: PINS_NEW.lima }).install(ctx)
  assert.notEqual((await fs.stat(file)).ino, before)
  assert.equal(await exists(`${file}.tmp`), false)
  // A write cut short: only the temporary file is torn; the stamp is the earlier one and the machine is kept.
  await fs.writeFile(`${file}.tmp`, '{"pins":{"li')
  assert.deepEqual(await engine({ ...PINS_A, lima: PINS_NEW.lima }).status(ctx), { ready: true, message: TEXT.stopped })
  await fs.rm(fake(ctx, 'calls.log'))
  await engine({ ...PINS_A, cli: PINS_NEW.cli }).install(ctx)
  assert.ok(!(await limaCalls(ctx)).some((line) => line.startsWith('limactl delete')))
  assert.deepEqual(await stamp(ctx), stampOf({ ...PINS_A, cli: PINS_NEW.cli }))
})

// The unreleased writer stored all four hashes inside pins, including the image.
const originalPins = () => ({ ...stampOf(PINS_A).pins, image: PINS_A.image.sha256 })

test('792 AC-A2: the genuine 770 record with four hashes is cleared and set up again', async () => {
  const ctx = await installed(PINS_A)
  await fs.writeFile(path.join(ctx.dir, 'engine.json'), JSON.stringify({ pins: originalPins() }))
  assert.deepEqual(await engine().status(ctx), { ready: false, message: TEXT.notSetUp })
  await assert.rejects(engine().actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.notSetUp })
  await fs.rm(fake(ctx, 'calls.log'))
  await engine().install(ctx)
  assert.deepEqual((await limaCalls(ctx)).slice(0, 3), ['limactl stop --force c', 'limactl delete --force c', `limactl start --name c --tty=false ${path.join(ctx.dir, 'vm.yaml')}`])
  assert.deepEqual(await stamp(ctx), stampOf(PINS_A))
})

test('792 REQ-A1: an unreadable setup record blocks install, status and start without touching the machine', async (t) => {
  const ctx = await installed()
  const file = path.join(ctx.dir, 'engine.json')
  const disk = path.join(ctx.shortDir, 'c', 'diffdisk')
  await fs.writeFile(disk, 'kept volumes')
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  ctx.progressed.length = 0

  const refuses = async (reason) => {
    const message = `Its setup record cannot be read: ${reason}. Nothing was deleted.`
    await assert.rejects(engine(PINS_NEW).install(ctx), { message })
    assert.deepEqual(await engine().status(ctx), { ready: false, message })
    await assert.rejects(engine().actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message })
    assert.deepEqual(await calls(ctx), [])
    assert.deepEqual(ctx.logs, [])
    assert.deepEqual(ctx.progressed, [])
    assert.equal(await fs.readFile(disk, 'utf8'), 'kept volumes')
    assert.equal(await sha256(path.join(ctx.dir, 'downloads', PINS_A.image.file)), PINS_A.image.sha256)
    for (const name of ['lima', 'docker', 'engine.json']) assert.ok(await exists(path.join(ctx.dir, name)), name)
  }
  const original = await fs.readFile(file)
  await t.test('EIO on the record only', async (sub) => {
    const read = fs.readFile
    sub.mock.method(fs, 'readFile', async (target, ...args) => {
      if (target === file) throw Object.assign(new Error('read failed'), { code: 'EIO' })
      return read(target, ...args)
    })
    await refuses('EIO')
    assert.deepEqual(await read(file), original)
  })
  // Root can still read a mode-000 file.
  if (process.getuid() !== 0) await t.test('EACCES', async () => {
    await fs.chmod(file, 0o000)
    try { await refuses('EACCES') } finally { await fs.chmod(file, 0o600) }
    assert.deepEqual(await fs.readFile(file), original)
  })
  await t.test('EISDIR', async () => {
    await fs.rm(file)
    await fs.mkdir(file)
    try { await refuses('EISDIR') } finally { await fs.rmdir(file) }
  })
  await t.test('invalid JSON', async () => {
    await fs.writeFile(file, '{"pins":')
    await refuses('it is not valid JSON')
    assert.equal(await fs.readFile(file, 'utf8'), '{"pins":')
  })

  // SR-002: missing or malformed fields must not look like the disposable 770 record.
  const four = originalPins()
  const current = stampOf(PINS_A)
  for (const [label, record] of [
    ['null', null],
    ['null pins', { pins: null }],
    ['array pins', { pins: [] }],
    ['bad image fields', { ...current, image: { file: 1 } }],
    ['null top-level image', { ...current, image: null }],
    ['missing programs with image', { ...current, pins: { cli: four.cli } }],
    ['empty pins', { pins: {} }],
    ['three pins without image', { pins: current.pins }],
    ['three pins with replacing but no image', { pins: markedOf(PINS_A, ['engine']).pins }],
    ['wrong fourth key', { pins: { ...current.pins, other: four.image } }],
    ['null image pin', { pins: { ...four, image: null } }],
    ['extra pin', { pins: { ...four, other: four.engine } }],
    ['replacing instead of hash', { pins: { ...four, engine: 'replacing' } }],
    ['uppercase hash', { pins: { ...four, image: 'A'.repeat(64) } }],
    ['short hash', { pins: { ...four, cli: 'a'.repeat(63) } }],
    ['array instead of hash', { pins: { ...four, lima: [four.lima] } }],
    ['extra top-level key', { pins: four, extra: true }],
  ]) {
    await t.test(label, async () => {
      const bytes = Buffer.from(JSON.stringify(record, null, 2) + '\n')
      await fs.writeFile(file, bytes)
      await refuses('its content is not a setup record')
      assert.deepEqual(await fs.readFile(file), bytes)
    })
  }
})

test('792 REQ-A1: status still propagates a machine query failure after reading a valid record', async () => {
  const ctx = await installed()
  await steer(ctx, 'fail-list', 'cannot query the machine')
  await assert.rejects(engine().status(ctx), { message: 'limactl list failed: cannot query the machine' })
})

test('792 REQ-A2: an Update downloads only changed programs, even when unchanged archives are missing', async () => {
  const ctx = await installed()
  const downloads = path.join(ctx.dir, 'downloads')
  for (const pin of [PINS_A.lima, PINS_A.cli]) await fs.rm(path.join(downloads, pin.file))
  ctx.progressed.length = 0
  ctx.logs.length = 0
  await engine().install(ctx)
  assert.deepEqual(ctx.progressed, [])
  assert.deepEqual((await fs.readdir(downloads)).sort(), ['engine.tgz', 'image-1.img'])
  assert.ok(ctx.logs.includes('install: the virtual machine is kept: its programs did not change'))

  const newEngine = { ...PINS_A, engine: PINS_NEW.engine }
  await engine(newEngine).install(ctx)
  assert.ok(ctx.progressed.some((value) => value.message === 'Downloading Docker Engine 2 (1 of 1)' && value.percent === 100))
  assert.deepEqual(await stamp(ctx), stampOf(newEngine))
  assert.deepEqual((await fs.readdir(downloads)).sort(), ['engine-2.tgz', 'image-1.img'])
})

test('start shares the host folders and answers the endpoint; a running machine answers at once; stop stops it', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  const endpoint = await part.actions.start(ctx, { json: { hostFolders: FOLDERS }, bytes: null })
  assert.equal(await probeCount(ctx), 1)
  assert.equal(endpoint.dockerHost, `unix://${path.join(ctx.shortDir, 'c', 'sock', 'docker.sock')}`)
  const yaml = await fs.readFile(path.join(ctx.shortDir, 'c', 'lima.yaml'), 'utf8')
  assert.ok(yaml.includes('- location: "/Users/ann/Documents/Tax 2025"\n  mountPoint: "/host/r/Users/ann/Documents/Tax 2025"\n  writable: false'))
  assert.ok(yaml.includes('- location: "/Users/ann/.autobyteus/server-data/computers"\n'
    + '  mountPoint: "/host/w/Users/ann/.autobyteus/server-data/computers"\n  writable: true'))
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.running })
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false'])
  assert.equal(await probeCount(ctx), 2)
  assert.ok((await calls(ctx)).every((line) => !line.startsWith('docker ') || line.endsWith(`host=${endpoint.dockerHost}`)))

  assert.deepEqual(await part.actions.stop(ctx, { json: {} }), {})
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
  await part.actions.stop(ctx, { json: {} })
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false', 'limactl stop c'])
  await assert.rejects(part.actions.start(ctx, { json: { hostFolders: [{ path: 'relative', writable: true, mountPoint: '/host/w/x' }] } }), /start needs hostFolders/)
})

test('CRR-003 CR-6: a running machine with other folders stops, gets its new lima.yaml and boots; with the same folders it answers at once', async () => {
  const ctx = await installed()
  const part = engine()
  // A machine left running with two folders (as a start that failed after the boot leaves it).
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS.slice(0, 2) } })
  const yamlOf = () => fs.readFile(path.join(ctx.shortDir, 'c', 'lima.yaml'), 'utf8')
  const restarts = async (hostFolders) => {
    await fs.rm(fake(ctx, 'calls.log'))
    await part.actions.start(ctx, { json: { hostFolders } })
    assert.equal(await probeCount(ctx), 1)
    return limaCalls(ctx)
  }
  // A folder added: the machine starts again with three.
  assert.deepEqual(await restarts(FOLDERS), ['limactl stop c', 'limactl start c --tty=false'])
  assert.ok((await yamlOf()).includes('mountPoint: "/host/w/Users/ann/.autobyteus/server-data/computers"'))
  assert.ok(ctx.logs.includes('start: the running virtual machine shares other folders; it starts again with these'))
  // The same folders: no restart.
  assert.deepEqual(await restarts(FOLDERS), [])
  // An access changed, and a folder removed: each starts it again, and the machine shares exactly what it was given.
  const readOnly = FOLDERS.map((folder, index) => (index === 0 ? { ...folder, writable: false, mountPoint: '/host/r/Users/ann/AutoByteus-Shared' } : folder))
  assert.deepEqual(await restarts(readOnly), ['limactl stop c', 'limactl start c --tty=false'])
  assert.ok((await yamlOf()).includes('- location: "/Users/ann/AutoByteus-Shared"\n  mountPoint: "/host/r/Users/ann/AutoByteus-Shared"\n  writable: false'))
  assert.deepEqual(await restarts(readOnly.slice(1)), ['limactl stop c', 'limactl start c --tty=false'])
  assert.ok(!(await yamlOf()).includes('AutoByteus-Shared'))
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.running })
})

test('C-2: a mount point that is not a normalized path under /host/r/ or /host/w/ refuses the start before the machine starts', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  for (const mountPoint of [undefined, '', 'host/r/Users/ann', '/host/x/Users/ann', '/host/r/', '/host/r', '/Users/ann', '/host/r/Users/../../etc',
    '/host/w/Users/ann/..', '/host/r//Users', '/host/r/Users/./ann', 42]) {
    const folders = [FOLDERS[0], { path: '/Users/ann', writable: false, mountPoint }]
    await assert.rejects(part.actions.start(ctx, { json: { hostFolders: folders } }), /start refuses the mount point .*under \/host\/r\/ or \/host\/w\//,
      `mount point ${JSON.stringify(mountPoint)}`)
  }
  assert.deepEqual(await limaCalls(ctx), [])
  // A name with spaces and other letters is fine.
  await part.actions.start(ctx, { json: { hostFolders: [{ path: '/Users/ann/Fotos 2025 é', writable: true, mountPoint: '/host/w/Users/ann/Fotos 2025 é' }] } })
})

/** The seconds of a scripted `sleep`, with this process's id: a second run of the suite on this computer is not seen. */
const seconds = (mark) => `${mark}.${process.pid}`
/** Whether the scripted limactl's `sleep` of `mark` runs (`pgrep` looks at the whole computer). */
const sleeping = (mark) => spawnSync('/usr/bin/pgrep', ['-f', `sleep ${seconds(mark)}$`]).status === 0
const until = async (check, what) => {
  const deadline = Date.now() + 5_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
const started = (ctx) => until(async () => (await limaCalls(ctx)).includes('limactl start c --tty=false'), 'the machine starting')

test('a stop during a start cancels it: limactl\'s process group killed, the machine stopped by force, the start rejects (SR-008)', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'hang-start', seconds(41))
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await started(ctx)
  await until(async () => sleeping(41), 'the start\'s program running')
  const startedAt = Date.now()
  assert.deepEqual(await part.actions.stop(ctx, { json: {} }), {})
  await assert.rejects(starting, { message: TEXT.cancelled })
  assert.ok(Date.now() - startedAt < 5_000, `stopped in ${Date.now() - startedAt} ms`)
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false', 'limactl stop --force c'])
  await until(async () => !sleeping(41), 'the start\'s process group gone')
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
  // Later calls go on in call order.
  await unsteer(ctx, 'hang-start')
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.running })
})

test('a stop while the start waits for Docker in the machine ends the wait at once', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'fail-docker')
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await until(async () => (await probeCount(ctx)) > 0, 'Docker asked during start')
  const startedAt = Date.now()
  await part.actions.stop(ctx, { json: {} })
  await assert.rejects(starting, { message: TEXT.cancelled })
  assert.ok(Date.now() - startedAt < 2_000, `stopped in ${Date.now() - startedAt} ms`)
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
})

test('the lifecycle stop during a start cancels it within the bound, behind no action', async () => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'hang-start', seconds(42))
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  const queued = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await started(ctx)
  await until(async () => sleeping(42), 'the start\'s program running')
  const startedAt = Date.now()
  await part.stop(ctx)
  assert.ok(Date.now() - startedAt < 5_000, `stopped in ${Date.now() - startedAt} ms`)
  await assert.rejects(starting, { message: TEXT.cancelled })
  await assert.rejects(queued, { message: TEXT.cancelled })
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false', 'limactl stop --force c'])
  await until(async () => !sleeping(42), 'the start\'s process group gone')
})

test('a program that one kill of the group misses is ended too', async (t) => {
  const ctx = await installed()
  const part = engine()
  await fs.rm(fake(ctx, 'calls.log'))
  await steer(ctx, 'hang-start', seconds(43))
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await until(async () => sleeping(43), 'the start\'s program running')
  const { kill } = process
  let missed = false
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0 && !missed) { missed = true; return kill.call(process, -pid, signal) }
    return kill.call(process, pid, signal)
  })
  await part.stop(ctx)
  await assert.rejects(starting, { message: TEXT.cancelled })
  await until(async () => !sleeping(43), 'the start\'s process group gone')
  assert.ok(missed)
})

test('the lifecycle stop joins a stop action in flight and forces it: both answer within the bound (AR-010)', async () => {
  const ctx = await installed()
  const part = engine()
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await steer(ctx, 'hang-stop')
  await fs.rm(fake(ctx, 'calls.log'))
  const action = part.actions.stop(ctx, { json: {} })
  await until(async () => (await limaCalls(ctx)).includes('limactl stop c'), 'the graceful stop')
  const startedAt = Date.now()
  await part.stop(ctx)
  assert.deepEqual(await action, {})
  assert.ok(Date.now() - startedAt < 5_000, `stopped in ${Date.now() - startedAt} ms`)
  assert.deepEqual(await limaCalls(ctx), ['limactl stop c', 'limactl stop --force c'])
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
})

test('start and stop otherwise run in call order: a start after a stop waits for it', async () => {
  const ctx = await installed()
  const part = engine()
  await part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await fs.rm(fake(ctx, 'calls.log'))
  const stopping = part.actions.stop(ctx, { json: {} })
  const starting = part.actions.start(ctx, { json: { hostFolders: FOLDERS } })
  await Promise.all([stopping, starting])
  assert.deepEqual(await limaCalls(ctx), ['limactl stop c', 'limactl start c --tty=false'])
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.running })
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
  assert.deepEqual(await limaCalls(ctx), ['limactl stop c', 'limactl stop --force c'])
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
})

test('a start that fails says why; another platform is refused at install', async () => {
  const ctx = await installed()
  await steer(ctx, 'fail-start', 'vz: not enough memory')
  await assert.rejects(engine().actions.start(ctx, { json: { hostFolders: FOLDERS } }), /the virtual machine did not start: vz: not enough memory/)
  const unsupported = await newCase('linux-arm64')
  await assert.rejects(realPart.install(unsupported), { message: TEXT.noBuild('linux-arm64') })
  await assert.rejects(realPart.actions.start(unsupported, { json: { hostFolders: [] } }), { message: TEXT.noBuild('linux-arm64') })
})

test('SR-007: the machine is in ctx.shortDir, so a long ctx.dir installs; nothing of it is in ctx.dir', async () => {
  const caseDir = path.join(root, `case-${++n}`)
  // ctx.dir as core gives it to a 34-character account name: alone it would be too long.
  const dir = path.join(caseDir, 'u'.repeat(34), '.autobyteus', 'server-data', 'extensions', 'computer-engine', 'data')
  await fs.mkdir(path.join(path.dirname(dir), 'fake'), { recursive: true })
  await fs.mkdir(dir, { recursive: true })
  const ctx = { dir, shortDir: path.join(caseDir, 'vm', 'a1b2c3'), platform: 'darwin-arm64', logs: [], progressed: [] }
  ctx.log = (line) => ctx.logs.push(line)
  ctx.progress = (value) => ctx.progressed.push(value)
  assert.ok(Buffer.byteLength(path.join(await fs.realpath(dir), 'vm', 'ce', 'ssh.sock.1234567890123456')) >= BUILDS[ctx.platform].socketLimit)
  registerCli(ctx)
  await engine().install(ctx)
  assert.equal(await exists(path.join(ctx.shortDir, 'c', 'lima.yaml')), true)
  assert.equal(await exists(path.join(dir, 'vm')), false)
  assert.deepEqual((await stamp(ctx)).image.sha256, PINS_A.image.sha256)
  const endpoint = await engine().actions.start(ctx, { json: { hostFolders: FOLDERS } })
  assert.equal(endpoint.dockerHost, `unix://${path.join(ctx.shortDir, 'c', 'sock', 'docker.sock')}`)
})

test('an AutoByteus that gives no ctx.shortDir: refused with what to do', async () => {
  const ctx = await newCase()
  delete ctx.shortDir
  await assert.rejects(engine().install(ctx), { message: TEXT.noShortDir })
  assert.equal(await exists(path.join(ctx.dir, 'downloads')), false)
})

// ── linux-x64 (autobyteus-27): the build, and the host check against a scripted host.

const UBUNTU = 'PRETTY_NAME="Ubuntu 26.04 LTS"\nNAME="Ubuntu"\nVERSION_ID="26.04"\nID=ubuntu\nID_LIKE=debian\n'
const DEBIAN = 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nVERSION_ID="12"\nID=debian\n'
const FEDORA = 'NAME="Fedora Linux"\nVERSION_ID=41\nID=fedora\n'
const ARCH = 'NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n'
const GENTOO = 'NAME=Gentoo\nID=gentoo\n'
const MINT = 'NAME="Linux Mint"\nID=linuxmint\nID_LIKE="ubuntu debian"\n'
const MANJARO = 'NAME="Manjaro Linux"\nID=manjaro\nID_LIKE=arch\n'
const CENTOS = 'NAME="CentOS Stream"\nID="centos"\nID_LIKE="rhel fedora"\n'

/** A host whose facts the test sets; it records what was asked. Default: everything there. */
const scriptedHost = ({ kvm = 'ok', missing = [], version = '10.2.1', osRelease = UBUNTU } = {}) => {
  const host = {
    asked: [],
    openKvm: async () => { host.asked.push('kvm'); return kvm },
    findProgram: async (name) => { host.asked.push(`find ${name}`); return missing.includes(name) ? null : `/usr/bin/${name}` },
    qemuVersion: async (program, timeoutMs) => { host.asked.push(`version ${program} ${timeoutMs}`); return version },
    osRelease: async () => { host.asked.push('os-release'); return osRelease },
  }
  return host
}
const QEMU = ['qemu-system-x86_64', 'qemu-img']
const linuxEngine = (host = scriptedHost(), pins = PINS_LINUX) =>
  createComputerEngine({ builds: { 'linux-x64': { ...BUILDS['linux-x64'], pins } }, env: { [DOWNLOADS_ENV]: files }, host })

/** The step install refuses with on `host`; nothing is created first (not even ctx.dir/downloads). */
const refusal = async (host) => {
  const ctx = await newCase('linux-x64')
  const error = await linuxEngine(host).install(ctx).then(() => null, (e) => e)
  assert.ok(error, 'install refused')
  assert.equal(await exists(path.join(ctx.dir, 'downloads')), false)
  assert.equal(await exists(ctx.shortDir), false)
  assert.deepEqual(ctx.progressed, [])
  assert.deepEqual(await limaCalls(ctx), [])
  return error.message
}

test('linux-x64: every pin https with a SHA-256; the engine and the CLI are one Docker file', () => {
  const pins = BUILDS['linux-x64'].pins
  assert.deepEqual(Object.keys(pins), ['lima', 'image', 'engine', 'cli'])
  assert.equal(pins.engine, pins.cli)
  assert.equal(pins.lima.file, 'lima-2.3.1-Linux-x86_64.tar.gz')
  assert.equal(pins.image.sha256, '28e6cfe70a195c262710462f8047639f7948b48adcb4a3f1417fe1a53850ab6d')
  assert.equal(pins.cli.url, 'https://download.docker.com/linux/static/stable/x86_64/docker-29.10.2.tgz')
  assert.equal(BUILDS['darwin-arm64'].hostCheck, null)
})


test('the host check: the exact line for each example of the design (examples 1–6), before anything is created', async () => {
  assert.equal(await refusal(scriptedHost({ missing: QEMU })),
    'The Computer Engine needs QEMU (qemu-system-x86_64 and qemu-img in /usr/bin). '
    + 'Run: sudo apt install --no-install-recommends qemu-system-x86 qemu-utils, and Install again.')
  assert.equal(await refusal(scriptedHost({ kvm: 'denied', missing: [...QEMU, 'ssh'], osRelease: DEBIAN })),
    'The Computer Engine needs access to /dev/kvm, QEMU (qemu-system-x86_64 and qemu-img in /usr/bin) and the OpenSSH client (ssh). '
    + 'Run: sudo apt install --no-install-recommends qemu-system-x86 qemu-utils openssh-client && sudo usermod -aG kvm $USER, '
    + 'then log out and back in, and Install again.')
  assert.equal(await refusal(scriptedHost({ kvm: 'denied', version: '4.2.1' })),
    'The Computer Engine needs access to /dev/kvm and QEMU 6.2 or newer (this computer has 4.2.1). '
    + 'Update to a release of your distribution with QEMU 6.2 or newer (for example Ubuntu 22.04, Debian 12 or Fedora 36); '
    + 'then run: sudo usermod -aG kvm $USER, then log out and back in, and Install again.')
  assert.equal(await refusal(scriptedHost({ kvm: 'absent', missing: QEMU, osRelease: FEDORA })),
    'The Computer Engine needs hardware virtualization (/dev/kvm is missing) and QEMU (qemu-system-x86_64 and qemu-img in /usr/bin). '
    + "Turn on virtualization (Intel VT-x or AMD-V) in this computer's firmware settings; "
    + 'then run: sudo dnf install qemu-system-x86-core qemu-img, and Install again.')
  assert.equal(await refusal(scriptedHost({ missing: [...QEMU, 'ssh'], osRelease: GENTOO })),
    'The Computer Engine needs QEMU (qemu-system-x86_64 and qemu-img in /usr/bin) and the OpenSSH client (ssh). '
    + "Install QEMU (qemu-system-x86_64 and qemu-img) and the OpenSSH client with your distribution's packages, and Install again.")
  assert.equal(await refusal(scriptedHost({ missing: ['ssh'], osRelease: ARCH })),
    'The Computer Engine needs the OpenSSH client (ssh). Run: sudo pacman -S openssh, and Install again.')
})

test('the host check: KVM denied alone; QEMU 6.1 too old, 6.2.0 accepted; an unreadable version accepted; read within 1 s', async () => {
  assert.equal(await refusal(scriptedHost({ kvm: 'denied' })),
    'The Computer Engine needs access to /dev/kvm. Run: sudo usermod -aG kvm $USER, then log out and back in, and Install again.')
  assert.equal(await refusal(scriptedHost({ version: '6.1.1' })),
    'The Computer Engine needs QEMU 6.2 or newer (this computer has 6.1.1). Update to a release of your distribution with QEMU '
    + '6.2 or newer (for example Ubuntu 22.04, Debian 12 or Fedora 36), and Install again.')
  // Only qemu-img missing counts as QEMU missing; its version is then not read.
  const imgOnly = scriptedHost({ missing: ['qemu-img'] })
  assert.match(await refusal(imgOnly), /needs QEMU \(qemu-system-x86_64 and qemu-img in \/usr\/bin\)\. Run: sudo apt install/)
  assert.ok(!imgOnly.asked.some((line) => line.startsWith('version')))
  for (const host of [scriptedHost({ version: '6.2.0' }), scriptedHost({ version: null }), scriptedHost({ version: '7.0' })]) {
    const ctx = await newCase('linux-x64')
    await linuxEngine(host).install(ctx)
    assert.ok(await stamp(ctx))
    // The version is read with its 1 s bound, so status stays inside core's 5 s; os-release only when a package is missing.
    assert.equal(LIMITS.qemuVersion, 1_000)
    const checks = ['kvm', 'find qemu-system-x86_64', 'find qemu-img', 'find ssh', 'version /usr/bin/qemu-system-x86_64 1000']
    assert.deepEqual(host.asked, [...checks, ...checks]) // before downloads, then immediately before creation
    assert.ok(LIMITS.qemuVersion + LIMITS.statusListLinux < 5_000)
  }
})

test('the host check: the distribution family from os-release, by whole words of ID and ID_LIKE', async () => {
  const step = async (osRelease) => (await refusal(scriptedHost({ missing: QEMU, osRelease }))).match(/Run: (sudo \S+ \S+)|(Install QEMU)/)[0]
  assert.equal(await step(MINT), 'Run: sudo apt install')
  assert.equal(await step(MANJARO), 'Run: sudo pacman -S')
  assert.equal(await step(CENTOS), 'Install QEMU')
  assert.equal(await step(''), 'Install QEMU')
  // Whole words only: an ID_LIKE word that merely contains "arch" or "debian" is another distribution.
  assert.equal(await step('ID=archlinuxarm-like\nID_LIKE="debianish monarch"\n'), 'Install QEMU')
})

for (const [platform, limit] of [['darwin-arm64', 104], ['linux-x64', 108]]) {
  test(`${platform}: socket limits count bytes, the NUL and resolved symlinks before download and boot`, async () => {
    const part = platform === 'linux-x64' ? linuxEngine() : engine()
    assert.equal(BUILDS[platform].socketLimit, limit)
    const caseDir = path.join(root, `case-${++n}`)
    await fs.mkdir(caseDir, { recursive: true })
    const realCase = await fs.realpath(caseDir)
    // The longest socket is <shortDir>/c/ssh.sock.<16 digits>: a shortDir whose real path leaves one byte for the NUL still works.
    const fill = (bytes) => 'é' + 'x'.repeat(bytes - Buffer.byteLength(path.join(realCase, 'é', 'c', 'ssh.sock.1234567890123456')))
    const fits = { dir: path.join(caseDir, 'data'), shortDir: path.join(caseDir, fill(limit - 1)), platform, log() {}, progress() {} }
    await fs.mkdir(path.join(caseDir, 'fake'), { recursive: true })
    registerCli(fits)
    await part.install(fits)
    const tooLong = path.join(caseDir, fill(limit))
    const progressed = []
    const ctx = { dir: path.join(caseDir, 'data2'), shortDir: tooLong, platform, log() {}, progress(value) { progressed.push(value) } }
    await assert.rejects(part.install(ctx), { message: TEXT.pathTooLong(tooLong, limit, limit) })
    assert.ok(TEXT.pathTooLong(tooLong, limit, limit).includes(`at most ${limit - 1} bytes, and the virtual machine's would have ${limit}. Nothing was downloaded.`))
    assert.equal(await exists(path.join(ctx.dir, 'downloads')), false)
    assert.equal(await exists(tooLong), false)
    assert.deepEqual(progressed, [])
    await assert.rejects(part.actions.start(ctx, { json: { hostFolders: FOLDERS } }), { message: TEXT.pathTooLong(tooLong, limit, limit) })
    // A symlink with a short path does not help: Lima measures the real path, and so does the check.
    const target = path.join(caseDir, 'y'.repeat(60))
    await fs.mkdir(target)
    const link = path.join(root, `l${n}`)
    await fs.symlink(target, link)
    const viaLink = Buffer.byteLength(path.join(await fs.realpath(target), 'c', 'ssh.sock.1234567890123456'))
    assert.ok(viaLink >= limit)
    await assert.rejects(part.install({ ...ctx, shortDir: link }), { message: TEXT.pathTooLong(link, viaLink, limit) })
  })
}

const LINUX_FOLDERS = [
  { path: '/home/ann/AutoByteus-Shared', writable: true, mountPoint: '/host/w/home/ann/AutoByteus-Shared' },
  { path: '/home/ann/Tax 2025', writable: false, mountPoint: '/host/r/home/ann/Tax 2025' },
  { path: '/data/computers', writable: true, mountPoint: '/host/w/data/computers' },
]
const startWith = (part, ctx, hostFolders = LINUX_FOLDERS) => part.actions.start(ctx, { json: { hostFolders } })
const machineFile = (ctx, name) => path.join(ctx.shortDir, 'c', name)
const yamlOf = (ctx) => fs.readFile(machineFile(ctx, 'lima.yaml'), 'utf8')
// Check the description on disk, including the original image when an update offers a newer one.
const assertLinuxBoot = (ctx, yaml, folders) => {
  assert.match(yaml, /^vmType: qemu\nos: Linux\narch: x86_64\n/)
  assert.match(yaml, /^firmware:\n  legacyBIOS: true\nimages:$/m)
  const image = PINS_LINUX.image
  const location = JSON.stringify(path.join(ctx.dir, 'downloads', image.file))
  assert.ok(yaml.includes(`images:\n- location: ${location}\n  arch: x86_64\n  digest: "sha256:${image.sha256}"\nmountType: 9p\n`))
  const mounts = folders.map(({ path, mountPoint, writable }) =>
    `- location: "${path}"\n  mountPoint: "${mountPoint}"\n  writable: ${writable}\n  9p:\n    cache: "mmap"`).join('\n')
  assert.equal(yaml.match(/^mounts:(.*?)^containerd:/ms)?.[1], mounts ? `\n${mounts}\n` : ' []\n')
  assert.match(yaml, /^containerd: \{ system: false, user: false \}$/m)
  assert.equal(yaml.match(/^param:/gm)?.length, 1)
  assert.equal(yaml.match(/internal_netplanOptional/g)?.length, 1)
  assert.match(yaml, /^param:\n  internal_netplanOptional: "true"\nhostResolver:$/m)
  assert.ok(yaml.includes('  hostSocket: "{{.Dir}}/sock/docker.sock"'))
}
const installedLinux = async () => {
  const ctx = await newCase('linux-x64')
  await linuxEngine().install(ctx)
  await fs.writeFile(machineFile(ctx, 'diffdisk'), 'original disk')
  await fs.writeFile(machineFile(ctx, 'kept-marker'), 'kept volumes')
  await fs.rm(fake(ctx, 'calls.log'))
  ctx.logs.length = 0
  ctx.progressed.length = 0
  return ctx
}
const assertRetained = async (ctx) => {
  assert.equal(await fs.readFile(machineFile(ctx, 'diffdisk'), 'utf8'), 'original disk')
  assert.equal(await fs.readFile(machineFile(ctx, 'kept-marker'), 'utf8'), 'kept volumes')
  assert.ok(!(await limaCalls(ctx)).some((line) => /delete|start --name/.test(line)))
}
const downloads = (ctx) => ctx.progressed.filter((p) => p.message.startsWith('Downloading') && p.percent === null).map((p) => p.message)
const denial = 'The Computer Engine needs access to /dev/kvm. Run: sudo usermod -aG kvm $USER, then log out and back in'
const startDenied = denial + '. When the Computer Engine is on, try starting a computer again.'
const updateDenied = denial + '. Reopen Settings → Extensions and retry the action you chose when it is available.'
const loseAccess = () => {
  let checked = false
  return { ...scriptedHost(), openKvm: async () => {
    if (checked) return 'denied'
    checked = true
    return 'ok'
  } }
}

test('Linux setup: three checked files for four roles, only the CLI on the host; QEMU with SeaBIOS', async () => {
  const part = linuxEngine()
  const ctx = await newCase('linux-x64')
  await part.install(ctx)
  assert.equal(await probeCount(ctx), 1)
  assert.deepEqual(downloads(ctx), ['Downloading Lima (1 of 3)', 'Downloading Ubuntu (2 of 3)', 'Downloading Docker (3 of 3)'])
  assert.deepEqual((await fs.readdir(path.join(ctx.dir, 'downloads'))).sort(), ['image-1.img', 'lima.tar.gz', 'linux.tgz'])
  assert.deepEqual(await fs.readdir(path.join(ctx.dir, 'docker')), ['docker'])
  assert.ok((await limaCalls(ctx)).includes(`limactl copy ${path.join(ctx.dir, 'downloads', 'linux.tgz')} c:/tmp/docker-linux.tgz`))
  assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  const created = await fs.readFile(path.join(ctx.dir, 'vm.yaml'), 'utf8')
  assertLinuxBoot(ctx, created, [])
  assert.equal(await yamlOf(ctx), created)
  assert.deepEqual(await part.status(ctx), { ready: true, message: TEXT.stopped })
  const endpoint = await startWith(part, ctx)
  assert.equal(endpoint.dockerHost, `unix://${machineFile(ctx, 'sock/docker.sock')}`)
  assert.equal(await probeCount(ctx), 2)
  assertLinuxBoot(ctx, await yamlOf(ctx), LINUX_FOLDERS)
})

test('Linux: conflicting file identities fail before changes; a corrupted shared archive never provisions', async () => {
  const ctx = await newCase('linux-x64')
  const corrupt = { ...PINS_LINUX.cli, sha256: '0'.repeat(64) }
  const install = (engine) => linuxEngine(scriptedHost(), { ...PINS_LINUX, cli: corrupt, engine }).install(ctx)
  await assert.rejects(install(PINS_LINUX.engine), /Conflicting SHA-256/)
  assert.equal(await exists(ctx.dir), false)
  await assert.rejects(install(corrupt), /does not match its SHA-256 pin/)
  assert.equal(await stamp(ctx), null)
  assert.deepEqual(await calls(ctx), [])
})

test('Linux DS-004: recheck after staging on fresh setup, no machine or stamp on access loss', async () => {
  const ctx = await newCase('linux-x64')
  await assert.rejects(linuxEngine(loseAccess()).install(ctx), { message: denial + ', and Install again.' })
  assert.equal(downloads(ctx).length, 3)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await stamp(ctx), null)
})

test('Linux CR-6: KVM loss blocks a boot, not a running machine with identical triples', async () => {
  const ctx = await installedLinux()
  const host = scriptedHost({ kvm: 'denied' })
  const denied = linuxEngine(host)
  assert.deepEqual(await denied.status(ctx), { ready: false, message: startDenied })
  await assert.rejects(startWith(denied, ctx), { message: startDenied })
  assert.deepEqual(await limaCalls(ctx), [])
  assert.equal(await probeCount(ctx), 0)
  const endpoint = await startWith(linuxEngine(), ctx)
  assert.equal(await probeCount(ctx), 1)
  const runningYaml = await yamlOf(ctx)
  assertLinuxBoot(ctx, runningYaml, LINUX_FOLDERS)
  host.asked.length = 0
  assert.deepEqual(await denied.status(ctx), { ready: true, message: TEXT.running })
  assert.deepEqual(await startWith(denied, ctx), endpoint)
  assert.equal(await probeCount(ctx), 2)
  assert.deepEqual(host.asked, [])
  const changed = LINUX_FOLDERS.map((f) => ({ ...f, writable: true, mountPoint: '/host/w' + f.path }))
  await assert.rejects(startWith(denied, ctx, changed), { message: startDenied })
  assert.equal(await probeCount(ctx), 2)
  assert.equal(await yamlOf(ctx), runningYaml)
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false', 'limactl stop c'])
  await startWith(linuxEngine(), ctx, changed)
  assert.equal(await probeCount(ctx), 3)
  assertLinuxBoot(ctx, await yamlOf(ctx), changed)
  await startWith(linuxEngine(), ctx)
  assert.equal(await yamlOf(ctx), runningYaml)
})

test('Linux: a failed forced stop cannot rewrite a broken machine; uncertain list never returns ready', async () => {
  const ctx = await installedLinux()
  const part = linuxEngine()
  const prior = await yamlOf(ctx)
  await fs.writeFile(machineFile(ctx, 'status'), 'Broken')
  assert.equal((await part.status(ctx)).ready, false)
  await steer(ctx, 'fail-stop', 'scripted failure')
  await assert.rejects(startWith(part, ctx), /virtual machine did not stop/)
  assert.equal(await yamlOf(ctx), prior)
  assert.deepEqual(await limaCalls(ctx), ['limactl stop --force c'])
  await steer(ctx, 'fail-list', 'unavailable')
  assert.deepEqual(await part.status(ctx), { ready: false, message: 'limactl list failed: unavailable' })
})

test('Linux DS-015: no unchanged transfers, one shared transfer for two placements, original image and disk', async () => {
  const ctx = await installedLinux()
  // Start with grants so stale setup YAML cannot be mistaken for a maintenance rewrite.
  const current = linuxEngine()
  await startWith(current, ctx)
  await current.actions.stop(ctx)
  const granted = await yamlOf(ctx)
  assertLinuxBoot(ctx, granted, LINUX_FOLDERS)
  await fs.rm(fake(ctx, 'calls.log'))
  const folder = path.join(ctx.dir, 'downloads')
  await fs.rm(path.join(folder, PINS_LINUX.lima.file))
  await fs.rm(path.join(folder, PINS_LINUX.cli.file))
  const imageOnly = { ...PINS_LINUX, image: LINUX_NEW.image }
  for (const pins of [PINS_LINUX, imageOnly]) await linuxEngine(scriptedHost(), pins).install(ctx)
  assert.deepEqual(ctx.progressed, [])
  assert.equal(await yamlOf(ctx), granted)
  assert.deepEqual(await limaCalls(ctx), [])
  assert.deepEqual(await fs.readdir(folder), [PINS_LINUX.image.file])
  assert.equal(await probeCount(ctx), 0)
  const part = linuxEngine(scriptedHost(), { ...LINUX_NEW, lima: PINS_LINUX.lima })
  await part.install(ctx)
  assert.equal(await probeCount(ctx), 1)
  assert.deepEqual(downloads(ctx), ['Downloading Docker 2 (1 of 1)'])
  assert.deepEqual((await fs.readdir(folder)).sort(), ['image-1.img', 'linux-2.tgz'])
  assert.deepEqual(await fs.readdir(path.join(ctx.dir, 'docker')), ['docker'])
  assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), '2')
  assert.deepEqual(await limaCalls(ctx), [
    'limactl start c --tty=false',
    `limactl copy ${path.join(folder, 'linux-2.tgz')} c:/tmp/docker-linux.tgz`,
    'limactl shell c sudo sh -c set -eu',
    'limactl stop c',
  ])
  const script = await fs.readFile(fake(ctx, 'provision.sh'), 'utf8')
  assert.deepEqual(script.split('\n'), ['set -eu', 'systemctl stop docker.service',
    'tar -xzf /tmp/docker-linux.tgz -C /usr/local/bin --strip-components=1', 'rm /tmp/docker-linux.tgz', 'systemctl start docker.service'])
  assert.deepEqual(JSON.parse(await fs.readFile(fake(ctx, 'stamp-at-boot.json'), 'utf8')), markedOf(PINS_LINUX, ['cli', 'engine']))
  assertLinuxBoot(ctx, await yamlOf(ctx), [])
  assert.deepEqual(await stamp(ctx), stampOf({ ...PINS_LINUX, engine: LINUX_NEW.engine, cli: LINUX_NEW.cli }))
  await assertRetained(ctx)
})

test('Linux: retained hook explains the right retry before downloads and after host program placement', async () => {
  const ctx = await installedLinux()
  const denied = linuxEngine(scriptedHost({ kvm: 'denied' }), LINUX_NEW)
  await assert.rejects(denied.install(ctx), { message: updateDenied })
  assert.deepEqual(ctx.progressed, [])
  assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  await assert.rejects(linuxEngine(loseAccess(), LINUX_NEW).install(ctx), { message: updateDenied })
  assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), '2')
  assert.deepEqual(await limaCalls(ctx), [])
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  for (const pins of [PINS_LINUX, LINUX_NEW]) {
    const reloaded = linuxEngine(scriptedHost(), pins)
    assert.deepEqual(await reloaded.status(ctx), { ready: false, message: TEXT.notSetUp })
    await assert.rejects(startWith(reloaded, ctx), { message: TEXT.notSetUp })
  }
  ctx.progressed.length = 0
  await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
  assert.deepEqual(downloads(ctx), [])
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

test('Linux: refusal on a v4 stamp without image wins over missing host prerequisites, preserves evidence and permits repair', async () => {
  const ctx = await installedLinux()
  const file = path.join(ctx.dir, 'engine.json')
  const original = await fs.readFile(file)
  const bad = JSON.stringify({ pins: stampOf(PINS_LINUX).pins })
  await fs.writeFile(file, bad)
  const host = scriptedHost({ kvm: 'absent' })
  const part = linuxEngine(host)
  const message = TEXT.stampUnreadable('its content is not a setup record')
  await assert.rejects(part.install(ctx), { message })
  assert.deepEqual(await part.status(ctx), { ready: false, message })
  await assert.rejects(startWith(part, ctx), { message })
  assert.equal(await fs.readFile(file, 'utf8'), bad)
  assert.deepEqual(host.asked, [])
  assert.deepEqual(await calls(ctx), [])
  await fs.writeFile(file, original)
  await linuxEngine().install(ctx)
  assert.deepEqual(ctx.progressed, [])
  await assertRetained(ctx)
})

test('Linux: a missing retained machine is not a fresh setup or a usable endpoint', async () => {
  const ctx = await installedLinux()
  await fs.rename(machineFile(ctx, ''), path.join(ctx.shortDir, 'missing'))
  const part = linuxEngine()
  assert.deepEqual(await part.status(ctx), { ready: false, message: TEXT.notSetUp })
  await assert.rejects(startWith(part, ctx), { message: TEXT.notSetUp })
  await assert.rejects(linuxEngine(scriptedHost(), LINUX_NEW).install(ctx), { message: TEXT.notSetUp })
  assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  assert.deepEqual(await limaCalls(ctx), [])
})

test('Linux: maintenance cannot rewrite a live machine or commit if it fails to stop', async () => {
  const ctx = await installedLinux()
  const part = linuxEngine()
  await startWith(part, ctx)
  const running = await yamlOf(ctx)
  const next = linuxEngine(scriptedHost(), LINUX_NEW)
  await assert.rejects(next.install(ctx), /virtual machine did not stop/)
  assert.equal(await yamlOf(ctx), running)
  assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  assert.deepEqual(downloads(ctx), [])
  assert.deepEqual(await limaCalls(ctx), ['limactl start c --tty=false'])
  await part.actions.stop(ctx)
  await steer(ctx, 'fail-stop', 'still running')
  await assert.rejects(next.install(ctx), /virtual machine did not stop/)
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  await unsteer(ctx, 'fail-stop')
  await next.actions.stop(ctx)
  await next.install(ctx)
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

for (const stage of ['marker', 'final']) {
  test(`Linux: failed ${stage} stamp rename keeps the prior readable state and retries in place`, async (t) => {
    const ctx = await installedLinux()
    const file = path.join(ctx.dir, 'engine.json')
    const rename = fs.rename
    let writes = 0
    const fault = t.mock.method(fs, 'rename', async (from, to) => {
      if (to === file && ++writes === (stage === 'marker' ? 1 : 2)) throw new Error('injected stamp interruption')
      return rename(from, to)
    })
    await assert.rejects(linuxEngine(scriptedHost(), LINUX_NEW).install(ctx), /injected stamp interruption/)
    fault.mock.restore()
    const expected = stage === 'marker' ? stampOf(PINS_LINUX) : markedOf(PINS_LINUX, ['lima', 'cli', 'engine'])
    assert.deepEqual(await stamp(ctx), expected)
    assert.equal((await linuxEngine().status(ctx)).ready, stage === 'marker')
    assert.equal(await versionOf(path.join(ctx.dir, 'docker', 'docker')), stage === 'marker' ? '1' : '2')
    const reloaded = linuxEngine(scriptedHost(), LINUX_NEW)
    await reloaded.install(ctx)
    assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
    assert.deepEqual(await reloaded.status(ctx), { ready: true, message: TEXT.stopped })
    await assertRetained(ctx)
  })
}

test('Linux lifecycle stop at the second host check invalidates a prepared fresh boot', async () => {
  const ctx = await newCase('linux-x64')
  let checks = 0
  const host = scriptedHost()
  const part = linuxEngine(host)
  host.openKvm = async () => {
    if (++checks === 2) await part.stop(ctx)
    return 'ok'
  }
  await assert.rejects(part.install(ctx), { message: TEXT.cancelled })
  assert.equal(checks, 2)
  assert.ok(!(await limaCalls(ctx)).some((line) => line.startsWith('limactl start')))
  assert.equal(await stamp(ctx), null)
})

for (const stage of ['boot', 'readiness']) {
  test(`Linux lifecycle stop during maintenance ${stage} leaves the marker, never certifies the update`, async () => {
    const ctx = await installedLinux()
    const part = linuxEngine(scriptedHost(), LINUX_NEW)
    const control = stage === 'boot' ? 'hang-start' : 'fail-docker'
    await steer(ctx, control, '39.25')
    const cancelled = assert.rejects(part.install(ctx), { message: TEXT.cancelled })
    if (stage === 'boot') await started(ctx)
    else await until(async () => (await probeCount(ctx)) > 0, 'Docker asked during maintenance')
    await part.stop(ctx)
    await cancelled
    assert.ok(!ctx.logs.some((line) => line.includes(' answers in the virtual machine')))
    assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
    assert.equal((await limaCalls(ctx)).at(-1), 'limactl stop --force c')
    assert.deepEqual(await part.status(ctx), { ready: false, message: TEXT.notSetUp })
    await unsteer(ctx, control)
    await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
    assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
    await assertRetained(ctx)
  })
}

test('Linux: an action stop while checking the host cannot publish an endpoint or boot afterwards', async () => {
  const ctx = await installedLinux()
  const host = scriptedHost()
  const part = linuxEngine(host)
  let stopped
  host.openKvm = async () => {
    stopped = part.actions.stop(ctx)
    return 'ok'
  }
  await assert.rejects(startWith(part, ctx), { message: TEXT.cancelled })
  await stopped
  assert.deepEqual(await limaCalls(ctx), ['limactl stop --force c'])
  assert.match(await yamlOf(ctx), /mounts: \[\]/)
})

test('Linux: a changed program cannot overwrite the retained image even when the candidate image changed', async () => {
  const ctx = await installedLinux()
  const alias = { ...LINUX_NEW.lima, file: PINS_LINUX.image.file }
  await assert.rejects(linuxEngine(scriptedHost(), { ...LINUX_NEW, lima: alias }).install(ctx), /Conflicting SHA-256/)
  assert.deepEqual(ctx.progressed, [])
  assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
  assert.equal(await sha256(path.join(ctx.dir, 'downloads', alias.file)), PINS_LINUX.image.sha256)
  await assertRetained(ctx)
})

for (const name of ['cli', 'engine']) {
  test(`Linux: retry only the marked ${name} from the shared archive without fetching Lima or changing the image`, async () => {
    const ctx = await installedLinux()
    const cli = path.join(ctx.dir, 'docker', 'docker')
    const before = await fs.stat(cli)
    await fs.writeFile(path.join(ctx.dir, 'engine.json'), JSON.stringify(markedOf(PINS_LINUX, [name])))
    for (const pin of [PINS_LINUX.lima, PINS_LINUX.cli]) await fs.rm(path.join(ctx.dir, 'downloads', pin.file))
    await linuxEngine(scriptedHost(), { ...PINS_LINUX, image: LINUX_NEW.image }).install(ctx)
    assert.deepEqual(downloads(ctx), ['Downloading Docker (1 of 1)'])
    assert.equal((await fs.stat(cli)).ino !== before.ino, name === 'cli')
    assert.equal((await limaCalls(ctx)).includes('limactl start c --tty=false'), name === 'engine')
    assert.deepEqual(await stamp(ctx), stampOf(PINS_LINUX))
    await assertRetained(ctx)
  })
}

test('Linux: interrupted guest script keeps both Docker roles marked and forces a stop', async () => {
  const ctx = await installedLinux()
  const candidate = { ...PINS_LINUX, cli: LINUX_NEW.cli, engine: LINUX_NEW.engine }
  const steps = ['stop', 'unpack', 'start']
  for (const [index, failure] of steps.entries()) {
    await unsteer(ctx, 'guest-steps')
    await steer(ctx, `fail-guest-${failure}`, failure)
    await assert.rejects(linuxEngine(scriptedHost(), candidate).install(ctx), {
      message: `Docker could not be updated in the virtual machine: ${failure}`,
    })
    await unsteer(ctx, `fail-guest-${failure}`)
    assert.deepEqual((await fs.readFile(fake(ctx, 'guest-steps'), 'utf8')).trim().split('\n'), steps.slice(0, index + 1))
    assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['cli', 'engine']))
    assert.equal((await limaCalls(ctx)).at(-1), 'limactl stop --force c')
    await assertRetained(ctx)
  }
  await linuxEngine(scriptedHost(), candidate).install(ctx)
  assert.deepEqual(await stamp(ctx), stampOf(candidate))
  await assertRetained(ctx)
})

test('Linux: the new Docker cannot be copied into the machine: no guest step runs, the machine is stopped by force and kept, the retry finishes', async () => {
  const ctx = await installedLinux()
  await steer(ctx, 'fail-copy', 'scp: write failed')
  await assert.rejects(linuxEngine(scriptedHost(), LINUX_NEW).install(ctx), {
    message: 'Docker could not be copied into the virtual machine: scp: write failed',
  })
  assert.ok(!(await limaCalls(ctx)).some((line) => line.startsWith('limactl shell')))
  assert.equal((await limaCalls(ctx)).at(-1), 'limactl stop --force c')
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  assert.deepEqual(await linuxEngine().status(ctx), { ready: false, message: TEXT.notSetUp })
  await assertRetained(ctx)
  await unsteer(ctx, 'fail-copy')
  await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

test('Linux: a new program archive that cannot be unpacked leaves the old program in place and the machine stopped; the retry finishes', async () => {
  const ctx = await installedLinux()
  await fs.writeFile(path.join(files, 'lima-broken.tar.gz'), 'not an archive')
  const broken = { ...LINUX_NEW, lima: await pinOf('Lima 2', 'lima-broken.tar.gz') }
  await assert.rejects(linuxEngine(scriptedHost(), broken).install(ctx), /lima-broken\.tar\.gz could not be unpacked/)
  assert.equal(await versionOf(path.join(ctx.dir, 'lima', 'bin', 'limactl')), '1')
  assert.deepEqual(await limaCalls(ctx), [])
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  assert.deepEqual(await linuxEngine().status(ctx), { ready: false, message: TEXT.notSetUp })
  await assertRetained(ctx)
  await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
  assert.deepEqual((await fs.readdir(ctx.dir)).filter((name) => /\.(new|old|tmp)$/.test(name)), [])
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

test('Linux: Docker that does not answer after the swap: the machine stopped by force and kept, the update unfinished; the retry finishes', async (t) => {
  const ctx = await installedLinux()
  await steer(ctx, 'fail-docker')
  // The engine waits LIMITS.docker by the clock: move the clock past it after the first unanswered question.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  ctx.afterReply = () => t.mock.timers.tick(LIMITS.docker + 1)
  await assert.rejects(linuxEngine(scriptedHost(), LINUX_NEW).install(ctx), {
    message: 'Docker in the virtual machine did not answer: Cannot connect to the Docker daemon',
  })
  t.mock.timers.reset()
  ctx.afterReply = undefined
  assert.equal(await probeCount(ctx), 1)
  assert.equal((await limaCalls(ctx)).at(-1), 'limactl stop --force c')
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  assert.deepEqual(await linuxEngine().status(ctx), { ready: false, message: TEXT.notSetUp })
  await assertRetained(ctx)
  await unsteer(ctx, 'fail-docker')
  await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

test('Linux: the replaced program cannot be removed after the swap: the update stays unfinished; the retry clears it and finishes', async (t) => {
  const ctx = await installedLinux()
  const old = path.join(ctx.dir, 'lima.old')
  const rm = fs.rm
  let removals = 0
  // The first removal of lima.old clears a leftover before the swap; the second follows it.
  const fault = t.mock.method(fs, 'rm', async (target, options) => {
    if (target === old && ++removals === 2) throw new Error('injected cleanup failure')
    return rm(target, options)
  })
  await assert.rejects(linuxEngine(scriptedHost(), LINUX_NEW).install(ctx), /injected cleanup failure/)
  fault.mock.restore()
  assert.equal(await exists(old), true)
  assert.equal(await versionOf(path.join(ctx.dir, 'lima', 'bin', 'limactl')), '2')
  assert.deepEqual(await stamp(ctx), markedOf(PINS_LINUX, ['lima', 'cli', 'engine']))
  assert.deepEqual(await linuxEngine().status(ctx), { ready: false, message: TEXT.notSetUp })
  await assertRetained(ctx)
  await linuxEngine(scriptedHost(), LINUX_NEW).install(ctx)
  assert.deepEqual((await fs.readdir(ctx.dir)).filter((name) => /\.(new|old|tmp)$/.test(name)), [])
  assert.deepEqual(await stamp(ctx), stampOf(LINUX_NEW, PINS_LINUX.image))
  await assertRetained(ctx)
})

// ── The tools an agent gets (contract version 8), handled here; AutoByteus manages the computers (`ctx.computers`). ──

/** `ctx.computers` as the node gives it, with what each call was asked and a scripted answer or refusal. */
const scriptedComputers = (answer = { ok: true }) => {
  const calls = []
  const method = (name) => async (...args) => {
    calls.push([name, ...args])
    if (answer instanceof Error) throw answer
    return answer
  }
  return { calls, ctx: { computers: Object.fromEntries(['create', 'runIn', 'stop', 'destroy', 'list'].map((name) => [name, method(name)])) } }
}
const callTool = (ctx, name, input) => realPart.agentTools[name](ctx, { run: { id: 'run-1', agentName: 'Writer' }, arguments: input })

test('the tools are those AutoByteus released: names, texts and parameters, each handled', async () => {
  // Written by AutoByteus's released contract; the one change: "Studio's Computers tab" reads "the Computers tab". The
  // declared types also decide two arguments: `name: null` and `autobyteus: null` are refused by the node now.
  const released = JSON.parse(await fs.readFile('tests/computer-engine-released-tools.json', 'utf8'))
  const declared = JSON.parse(await fs.readFile('computer-engine/extension.json', 'utf8')).agentTools
  assert.deepEqual(declared, released)
  assert.deepEqual(Object.keys(realPart.agentTools), released.map((tool) => tool.name))
})

test('each tool asks the computers for the calling run, with its arguments trimmed and empty ones explicit', async () => {
  const { calls, ctx } = scriptedComputers()
  await callTool(ctx, 'create_computer', {})
  await callTool(ctx, 'create_computer', { name: ' Marketing computer ' })
  await callTool(ctx, 'create_computer', {
    sharedFolders: [{ name: ' Tax 2025 ' }, { path: '/data/articles', name: 'articles' }], autobyteus: { agentPackages: [' /pkg/writer '] } })
  await callTool(ctx, 'run_in_computer', { computerName: ' Books ', argv: ['ls'] })
  await callTool(ctx, 'run_in_computer', { computerId: 'cmp_1', argv: ['sleep', ' 5 '], timeoutSeconds: 10 })
  await callTool(ctx, 'stop_computer', { computerId: ' cmp_1 ' })
  await callTool(ctx, 'destroy_computer', { computerId: ' cmp_1 ' })
  await callTool(ctx, 'list_computers', {})
  assert.deepEqual(calls, [
    ['create', 'run-1', { name: null, sharedFolders: [], autobyteus: null }],
    ['create', 'run-1', { name: 'Marketing computer', sharedFolders: [], autobyteus: null }],
    ['create', 'run-1', { name: null, sharedFolders: [{ name: 'Tax 2025' }, { path: '/data/articles', name: 'articles' }],
      autobyteus: { agentPackages: ['/pkg/writer'] } }],
    ['runIn', 'run-1', { computerName: 'Books' }, ['ls'], null],
    ['runIn', 'run-1', { computerId: 'cmp_1' }, ['sleep', '5'], 10],
    ['stop', 'run-1', { computerId: 'cmp_1' }],
    ['destroy', 'run-1', 'cmp_1'],
    ['list', 'run-1'],
  ])
})

test('an answer is the value as text and structured; a refusal of the computers keeps its code and message', async () => {
  const value = { computers: [{ computerId: 'cmp_1', temporary: false, folders: ['tax'] }] }
  const answered = await callTool(scriptedComputers(value).ctx, 'list_computers', {})
  assert.deepEqual(answered, { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })

  // As the tools AutoByteus released answered: a field with no value is left out, at any depth; false and 0 stay.
  const sparse = { computerId: 'cmp_1', name: null, sharedFolders: [], node: { peerName: 'n', agents: [], teams: {} },
    exitCode: 0, timedOut: false, stdout: '', folders: ['', 'tax'] }
  const given = { computerId: 'cmp_1', node: { peerName: 'n' }, exitCode: 0, timedOut: false, folders: ['', 'tax'] }
  const pruned = await callTool(scriptedComputers(sparse).ctx, 'run_in_computer', { computerId: 'cmp_1', argv: ['ls'] })
  assert.deepEqual(pruned, { content: [{ type: 'text', text: JSON.stringify(given) }], structuredContent: given })
  const none = await callTool(scriptedComputers({ computers: [] }).ctx, 'list_computers', {})
  assert.deepEqual(none.structuredContent, {})

  const gone = Object.assign(new Error('The computer cmp_1 no longer exists.'), { code: 'COMPUTER_NOT_FOUND' })
  const refused = await callTool(scriptedComputers(gone).ctx, 'destroy_computer', { computerId: 'cmp_1' })
  const error = { error: { code: 'COMPUTER_NOT_FOUND', message: 'The computer cmp_1 no longer exists.' } }
  assert.deepEqual(refused, { content: [{ type: 'text', text: JSON.stringify(error) }], structuredContent: error, isError: true })
})

test('an argument the declaration cannot describe is refused here, before any computer is asked', async () => {
  const { calls, ctx } = scriptedComputers()
  const refusals = [
    ['create_computer', { name: '  ' }, /^name must be a non-empty string\.$/],
    ['create_computer', { name: 'Books', autobyteus: { agentPackages: ['/pkg'] } },
      /^A computer with a name is a plain one: leave out autobyteus, or leave out name for a temporary computer with AutoByteus\.$/],
    ['create_computer', { lifetimeMinutes: 60 }, /^Unsupported argument 'lifetimeMinutes'\.$/],
    ['create_computer', { agentPackages: ['/pkg'] }, /^Unsupported argument 'agentPackages'\.$/],
    ['create_computer', { autobyteus: { agentPackages: [] } }, /^autobyteus\.agentPackages must be a non-empty list of strings\.$/],
    ['create_computer', { autobyteus: { agentPackages: ['/pkg'], image: 'x' } }, /^Unsupported argument 'image'\.$/],
    ['create_computer', { sharedFolders: [{ name: ' ' }] }, /^sharedFolders must be a list of \{name\} or \{path, name\}\.$/],
    ['create_computer', { sharedFolders: [{ name: 'x', writable: true }] }, /^sharedFolders must be a list of \{name\} or \{path, name\}\.$/],
    ['run_in_computer', { argv: ['ls'] }, /exactly one of computerId and computerName/],
    ['run_in_computer', { computerId: 'cmp_1', computerName: 'Books', argv: ['ls'] }, /exactly one of computerId and computerName/],
    ['run_in_computer', { computerName: ' ', argv: ['ls'] }, /^computerName must be a non-empty string\.$/],
    ['run_in_computer', { computerId: 'cmp_1', argv: [] }, /^argv must be a non-empty list of strings\.$/],
    ['run_in_computer', { computerId: 'cmp_1', argv: ['ls', ' '] }, /^argv must be a non-empty list of strings\.$/],
    ['run_in_computer', { computerId: 'cmp_1', argv: ['ls'], sandboxId: 'sbx_1' }, /^Unsupported argument 'sandboxId'\.$/],
    ['stop_computer', {}, /exactly one of computerId and computerName/],
    ['stop_computer', { computerId: 'cmp_1', force: true }, /^Unsupported argument 'force'\.$/],
    ['destroy_computer', { computerId: ' ' }, /^computerId must be a non-empty string\.$/],
    ['list_computers', { all: true }, /^Unsupported argument 'all'\.$/],
  ]
  for (const [name, input, message] of refusals) {
    const result = await callTool(ctx, name, input)
    assert.equal(result.isError, true, `${name} ${JSON.stringify(input)}`)
    assert.equal(result.structuredContent.error.code, 'COMPUTER_ARGUMENT_INVALID', `${name} ${JSON.stringify(input)}`)
    assert.match(result.structuredContent.error.message, message)
  }
  assert.deepEqual(calls, [])
})
