// The live tests' test desktop: a headless GNOME in its own container, and the server part whose session program runs
// inside it. Nothing here reaches the host's desktop: the program and every helper are started with `docker exec`.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createPart, LIMITS } from '../../desktop-control/server/index.mjs'
import { actAs, lookAs } from '../desktop-tool-calls.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const server = path.resolve(here, '../../desktop-control/server')
const IMAGE = 'desktop-control-live'
const BUS = ['-e', 'XDG_RUNTIME_DIR=/run/user/1500', '-e', 'DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1500/bus']
const IN_DESKTOP = ['-u', 'tester', '-e', 'HOME=/home/tester', ...BUS, '-e', 'WAYLAND_DISPLAY=wayland-0', '-e', 'XDG_SESSION_TYPE=wayland',
  '-e', 'XDG_CURRENT_DESKTOP=GNOME', '-e', 'LANG=C.UTF-8', '-e', 'GSK_RENDERER=cairo', '-e', 'LIBGL_ALWAYS_SOFTWARE=1']

const docker = (args, options = {}) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'], ...options })

export const until = async (condition, ms = 40_000) => {
  const end = Date.now() + ms
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await sleep(200)
  }
}

// Where the permission window's parts are, from the middle of the first screen (GNOME 50). `secondScreen` is the second
// screen's picture in the window's choice of screens, which it shows when there are two.
const PROMPT = {
  title: [0, -211], cancel: [-280, -211], share: [282, -211], remember: [-96, -142], interaction: [256, -77], clipboard: [256, -22],
  secondScreen: [84, 150],
}

// Scopes named as systemd names what a desktop or a service manager starts: without a registered name, the portal
// reads a program's app id from its scope, here `autobyteus-managed` and `other`.
const SCOPES = { autobyteus: 'app-gnome-autobyteus\\x2dmanaged-111.scope', other: 'app-gnome-other-333.scope' }
const scopeDir = (scope) => `/sys/fs/cgroup/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/app.slice/${SCOPES[scope]}`

/** One test desktop. `screen` is its virtual monitor, in pixels. */
export const testDesktop = async ({ screen = [1280, 800] } = {}) => {
  try {
    docker(['image', 'inspect', IMAGE])
  } catch {
    docker(['build', '-t', IMAGE, path.join(here, 'desktop')], { timeout: 30 * 60_000, stdio: 'inherit' })
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-control-live-'))
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  // XDG_DATA_HOME of the server part, which runs here: never the host user's own. The desktop sees its applications.
  const share = path.join(root, 'share')
  const applications = path.join(share, 'applications')
  fs.mkdirSync(path.join(applications, 'autobyteus'), { recursive: true })
  fs.writeFileSync(path.join(applications, 'autobyteus', 'managed.desktop'), '[Desktop Entry]\nType=Application\nName=AutoByteus\nExec=/bin/true\n')
  const name = `desktop-control-live-${process.pid}-${screen[0]}`
  // The test user gets the caller's user id, so that the pictures it writes (mode 0600) can be read here.
  // Writable cgroups are for the scopes above, inside the container's own cgroup tree.
  docker(['run', '-d', '--name', name, '--init', '--shm-size', '512m', '--cap-add', 'SYS_NICE', '--security-opt', 'writable-cgroups=true',
    '-e', `MONITOR=${screen.join('x')}`, '-v', `${path.join(here, 'desktop')}:/test:ro`, '-v', `${server}:/ext:ro`, '-v', `${data}:${data}`,
    '-v', `${applications}:/home/tester/.local/share/applications`, IMAGE, 'bash', '-c',
    `userdel -r ubuntu >/dev/null 2>&1; usermod -o -u ${process.getuid()} tester >/dev/null; chown -R ${process.getuid()} /home/tester; `
    + 'mkdir -p /run/dbus /run/user/1500 && chown tester /run/user/1500 && chmod 700 /run/user/1500 && dbus-daemon --system --fork; '
    + '(python3 -m dbusmock --system --template logind >/tmp/logind.log 2>&1 &); sleep 2; '
    + `exec setpriv --reuid ${process.getuid()} --regid 1500 --init-groups bash /test/start.sh`])

  const run = (...command) => docker(['exec', ...IN_DESKTOP, name, ...command])
  const sh = (script) => run('sh', '-c', script)
  const background = (script) => docker(['exec', '-d', ...IN_DESKTOP, name, 'sh', '-c', script])
  const gdbus = (destination, object, method, ...args) => run('gdbus', 'call', '--session', '--dest', destination, '--object-path', object, '--method', method, ...args)
  await until(() => sh('test -f /tmp/desktop-ready && echo yes || true').trim() === 'yes', 90_000)
  docker(['exec', '-u', 'root', name, 'sh', '-c', [...Object.keys(SCOPES).map((scope) => `mkdir -p '${scopeDir(scope)}' && chown ${process.getuid()} '${scopeDir(scope)}/cgroup.procs'`),
    `chown ${process.getuid()} /sys/fs/cgroup/cgroup.procs`].join(' && ')])

  const logs = []
  const ctx = { dir: data, platform: 'linux-x64', log: (line) => logs.push(line) }
  const parts = []
  const desktop = {
    ctx, logs, sh, root,
    /** The file that names the extension's program to the desktop. */
    appFile: path.join(applications, 'com.autobyteus.DesktopControl.desktop'),
    /**
     * The real server part, its session program in the container, with `variables` in the program's environment.
     * `scope` starts the program in one of SCOPES; `dataHome` is where this part puts the app file.
     */
    async part(limits = {}, variables = {}, { scope, dataHome = share } = {}) {
      const added = Object.entries(variables).flatMap(([key, value]) => ['-e', `${key}=${value}`])
      // The shell moves itself into the scope and becomes the program.
      const inScope = scope ? ['sh', '-c', 'echo $$ > "$0/cgroup.procs" && exec "$@"', scopeDir(scope)] : []
      const made = createPart({
        command: ['docker', 'exec', '-i', ...IN_DESKTOP, ...added, name, ...inScope, '/usr/bin/python3', '-I', '-B', '/ext/desktop_session.py'],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, XDG_DATA_HOME: dataHome, XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME', DBUS_SESSION_BUS_ADDRESS: 'the-containers' },
        osRelease: () => 'ID=ubuntu\n', limits: { ...LIMITS, ...limits },
      })
      parts.push(made)
      await made.start(ctx)
      return made
    },
    page: (part) => part.actions.status(ctx),
    view: (part, id = 'run-a') => lookAs(part, ctx, { id, agentName: 'Live test' }),
    act: (part, action, id = 'run-a') => actAs(part, ctx, { id, agentName: 'Live test' }, action),
    record: () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'permission.json'), 'utf8')) } catch { return null } },
    /** The permissions the desktop holds. */
    store: () => gdbus('org.freedesktop.impl.portal.PermissionStore', '/org/freedesktop/impl/portal/PermissionStore', 'org.freedesktop.impl.portal.PermissionStore.List', 'remote-desktop'),
    setStore: (token) => gdbus('org.freedesktop.impl.portal.PermissionStore', '/org/freedesktop/impl/portal/PermissionStore', 'org.freedesktop.impl.portal.PermissionStore.Set',
      'remote-desktop', 'true', token, "{'': ['yes']}", "<('GNOME', uint32 1, <'unusable'>)>"),
    /** Under which app ids the desktop holds this permission. */
    grantedTo: (token) => [...gdbus('org.freedesktop.impl.portal.PermissionStore', '/org/freedesktop/impl/portal/PermissionStore', 'org.freedesktop.impl.portal.PermissionStore.Lookup',
      'remote-desktop', token).split('}')[0].matchAll(/'([^']*)': \[/g)].map((match) => match[1]),
    /** The extension's open portal sessions: its session tokens start with "ab" (the test window has one of its own). */
    sessions: () => Number(sh('gdbus introspect --session --dest org.freedesktop.portal.Desktop --object-path /org/freedesktop/portal/desktop/session'
      + " --recurse 2>/dev/null | grep -cE 'node /org/freedesktop/portal/desktop/session/[^ ]+/ab' || true").trim()),
    /** The program reports the end of a session just before it closes it. */
    noSessions: () => until(() => desktop.sessions() === 0, 5_000),
    shell: (js) => gdbus('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Eval', js),
    /** Clicks on the screen itself, as the desktop's user would. */
    click: (...points) => {
      try {
        run('python3', '/test/answer.py', ...points.map(([x, y]) => `${x},${y}`))
      } catch (error) {
        // Pressing the top bar's stop sign stops the clicking session too, before it can end itself.
        if (!/Object does not exist/.test(error.stderr ?? '')) throw error
      }
    },
    /** Answers the permission window: names of PROMPT, in the order they are clicked. */
    async answer(part, ...names) {
      if (names.length) {
        await until(() => desktop.shell("global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'xdg-desktop-portal-gnome'"
          + ' && a.meta_window.get_frame_rect().width > 0)').includes("'true'"))
        await sleep(1_500)
        // The title first: this desktop's very first click into a permission window does nothing.
        desktop.click(...['title', ...names].map((name_) => [screen[0] / 2 + PROMPT[name_][0], screen[1] / 2 + PROMPT[name_][1]]))
      }
      await until(async () => (await desktop.page(part)).state !== 'asking')
    },
    async allow(part) {
      assertState(await part.actions.allow(ctx), 'asking')
      await desktop.answer(part, 'interaction', 'share')
      assertState(await desktop.page(part), 'allowed')
    },
    pressStopSign: () => desktop.click([screen[0] - 108, 16]),
    screens: () => Number(/'(\d+)'/.exec(desktop.shell('global.display.get_n_monitors()'))?.[1]),
    /** Plugs a second screen in, to the right of the first; `pullScreen` pulls it out. */
    async plugScreen() {
      background('python3 /test/second-screen.py >/tmp/second-screen.log 2>&1')
      await until(() => desktop.screens() === 2)
      await sleep(2_000)
    },
    async pullScreen() {
      sh('pkill -f "[s]econd-screen.py"')
      await until(() => desktop.screens() === 1)
      await sleep(2_000)
    },
    keyboard: async () => {
      sh('pkill -f "[k]eyboard.py" || true')
      background('python3 /test/keyboard.py >/tmp/keyboard.log 2>&1')
      await sleep(2_000)
    },
    lockService: async () => {
      background('python3 /test/lock.py >/tmp/lock.log 2>&1')
      await sleep(2_000)
    },
    lock: () => sh('pkill -USR1 -f "[l]ock.py"'),
    unlock: () => sh('pkill -USR2 -f "[l]ock.py"'),
    /** A fresh test window; `events()` is what has reached it. */
    async window() {
      sh('pkill -f "[w]indow.py"; rm -f /tmp/window.log; true')
      background('python3 /test/window.py >/tmp/window.out 2>&1')
      await until(() => desktop.events().some((entry) => entry.event === 'window'), 90_000)
      await sleep(1_500)
    },
    events: () => sh('cat /tmp/window.log 2>/dev/null || true').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    /** The events that `action` brought to the window. */
    async reaching(action, settleMs = 500) {
      const before = desktop.events().length
      const answer = await action()
      await sleep(settleMs)
      return { answer, got: desktop.events().slice(before) }
    },
    async remove() {
      for (const made of parts) await made.stop(ctx).catch(() => {})
      docker(['rm', '-f', name])
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
  await desktop.keyboard()
  return desktop
}

function assertState(status, state) {
  if (status.state !== state) throw new Error(`expected the state ${state}, got ${JSON.stringify(status)}`)
}
