// The Desktop Control extension's server part (id `desktop-control`, contract version 8, autobyteus-60) against a
// scripted session program: the tools, every end of a session, what is stored, what the card shows and what an agent is
// told.
// Nothing here touches a desktop; the real program is run by tests/desktop-control-live/, on request.
import assert from 'node:assert/strict'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkDescription } from '../scripts/lib/extension-package.mjs'
import { createPart, keysymsOf, TEXT } from '../desktop-control/server/index.mjs'
import { actAs, lookAs } from './desktop-tool-calls.mjs'

// The stand-in: one process per job, as the real program. It answers from the scenario file and records what it got.
const SCRIPTED_PROGRAM = `
import fs from 'node:fs'
import { createInterface } from 'node:readline'
const file = process.argv[2]
const scenario = () => JSON.parse(fs.readFileSync(file, 'utf8'))
const say = (message) => fs.writeSync(1, JSON.stringify(message) + '\\n')
let session = null
createInterface({ input: process.stdin }).on('line', (line) => {
  const got = JSON.parse(line)
  fs.appendFileSync(file + '.got', line + '\\n')
  if (got.do === 'check' || got.do === 'forget') {
    const answer = scenario()[got.do]
    if (answer === 'hang') return
    say(answer)
    process.exit(0)
  }
  if (got.do === 'session') {
    const all = scenario()
    session = all.sessions.shift() ?? {}
    fs.writeFileSync(file, JSON.stringify(all))
    const first = session.first ?? { event: 'started', restoreToken: 'token-next' }
    if (first === 'crash') process.exit(3)
    if (first !== 'hang') setTimeout(() => say(first), session.delayMs ?? 0)
    if (session.later) setTimeout(() => { say(session.later.message); process.exit(0) }, session.later.afterMs)
    return
  }
  if (got.do === 'end') { say({ event: 'ended', reason: 'ended' }); process.exit(0) }
  const reply = session.replies?.shift() ?? {}
  if (reply === 'hang') return
  if (reply === 'crash') process.exit(3)
  if (reply.event) { say(reply); process.exit(0) }
  if (got.do === 'view') fs.writeFileSync(got.path, 'png')
  say({ id: got.id, ...(reply.refused ? reply : { ok: true, ...(got.do === 'view' ? { width: 1280, height: 800 } : {}) }) })
})
process.stdin.on('end', () => process.exit(0))
`

const WORDS = { interaction: 'Fernzugriff zulassen', clipboard: 'Zwischenablage erlauben', remember: 'Auswahl merken', share: 'Freigeben', cancel: 'Abbrechen' }
const DESKTOP = { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere' }
const LIMITS = { answerMs: 5_000, allowPromptSeconds: 120, toolPromptSeconds: 1, endMs: 1_000, forgetMs: 2_000, idleMs: 60_000, pictureMs: 86_400_000, sweepMs: 3_600_000 }
const A = { id: 'run-a', agentName: 'Computer Use Operator' }
const B = { id: 'run-b', agentName: null }
const CLICK = { type: 'click', x: 10, y: 20, button: 'left', count: 1 }
const APP_ID = 'com.autobyteus.DesktopControl'
const APP_FILE = '[Desktop Entry]\nType=Application\nName=AutoByteus Desktop Control\nNoDisplay=true\n'
const NOT_ACCEPTED = 'the desktop did not accept the name of this program'

// A stand-in for PyGObject, for the real program's "check": a portal that answers with these interfaces' versions.
// The names given after the program's folder are absent.
const STAND_IN_GI = `
import sys

VERSIONS = {'org.freedesktop.portal.RemoteDesktop': 2, 'org.freedesktop.portal.Clipboard': 1,
            'org.freedesktop.host.portal.Registry': 1}
for absent in sys.argv[3:]:
    del VERSIONS[absent]

class GLib:
    class Error(Exception):
        pass

    @staticmethod
    def Variant(_signature, values):
        return values

class Reply:
    def __init__(self, value):
        self.value = value

    def unpack(self):
        return (self.value,)

class Bus:
    def call_sync(self, _name, _path, _interface, _method, asked, *_rest):
        if asked[0] not in VERSIONS:
            raise GLib.Error()
        return Reply(VERSIONS[asked[0]])

class Gio:
    class BusType:
        SESSION = None

    class DBusCallFlags:
        NONE = None

    @staticmethod
    def bus_get_sync(*_):
        return Bus()

class Gst:
    @staticmethod
    def init(_):
        pass

    class ElementFactory:
        @staticmethod
        def find(_):
            return True

GdkPixbuf = None
`
const RUN_WITH_STAND_IN = `
import sys
sys.path[:0] = [sys.argv[1], sys.argv[2]]
import desktop_session
desktop_session.main()
`

let root, program, n = 0, part, ctx, logs, parts

const scenarioFile = () => path.join(root, `case-${n}`, 'scenario.json')
const script = (scenario) => fsSync.writeFileSync(scenarioFile(), JSON.stringify({
  check: { supported: true, missing: [], words: WORDS }, forget: { done: true }, sessions: [], ...scenario,
}))
const got = () => {
  try { return fsSync.readFileSync(`${scenarioFile()}.got`, 'utf8').trim().split('\n').map(JSON.parse) } catch { return [] }
}
const jobs = (name) => got().filter((message) => message.do === name)
const record = () => {
  try { return JSON.parse(fsSync.readFileSync(path.join(ctx.dir, 'permission.json'), 'utf8')) } catch { return null }
}
const pictures = () => {
  try { return fsSync.readdirSync(path.join(ctx.dir, 'pictures')) } catch { return [] }
}
// The user's data folder of each case: the app file never goes into the real one.
const dataHome = () => path.join(root, `case-${n}`, 'share')
const appFile = () => path.join(dataHome(), 'applications', `${APP_ID}.desktop`)
const appFileText = () => {
  try { return fsSync.readFileSync(appFile(), 'utf8') } catch { return null }
}
const make = (over = {}) => {
  const made = createPart({
    command: [process.execPath, program, scenarioFile()], osRelease: () => 'ID=ubuntu\nID_LIKE=debian\n',
    ...over, limits: { ...LIMITS, ...over.limits },
    env: { HOME: path.join(root, `case-${n}`, 'home'), XDG_DATA_HOME: dataHome(), ...(over.env ?? DESKTOP) },
  })
  parts.push(made)
  return made
}
const page = () => part.actions.status(ctx)
// The generic card's answer: its line in English and in Chinese.
const card = (ready, message, chinese) => ({ ready, message, messageTranslations: { 'zh-CN': chinese } })
const view = (run = A) => lookAs(part, ctx, run)
const act = (action = CLICK, run = A) => actAs(part, ctx, run, action)
const until = async (condition, ms = 4_000) => {
  const end = Date.now() + ms
  while (!(await condition())) {
    assert.ok(Date.now() < end, 'the condition did not come true in time')
    await sleep(10)
  }
}
/** A started part that the user has allowed: the permission is on disk. */
const allowed = async (scenario = {}, over = {}) => {
  script(scenario)
  await fs.mkdir(ctx.dir, { recursive: true })
  await fs.writeFile(path.join(ctx.dir, 'permission.json'), JSON.stringify({ restoreToken: 'token-first', stopped: false }))
  part = make(over)
  await part.start(ctx)
}

beforeEach(async () => {
  if (!root) {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-control-'))
    program = path.join(root, 'scripted-session.mjs')
    await fs.writeFile(program, SCRIPTED_PROGRAM)
  }
  n += 1
  await fs.mkdir(path.join(root, `case-${n}`), { recursive: true })
  logs = []
  parts = []
  ctx = { dir: path.join(root, `case-${n}`, 'data'), platform: 'linux-x64', log: (line) => logs.push(line) }
  script({})
})
afterEach(async () => {
  for (const made of parts) await made.stop(ctx)
  // Whatever happened in the test, no token and nothing typed reached the log.
  assert.doesNotMatch(logs.join('\n'), /token-|secret words/)
})
after(async () => { if (root) await fs.rm(root, { recursive: true, force: true }) })

const described = async () => checkDescription(JSON.parse(await fs.readFile('desktop-control/extension.json', 'utf8')), 'desktop-control')

test('the description: contract version 8, the six tools, this computer, Linux only, on every node, two languages', async () => {
  const description = await described()
  assert.equal(description.id, 'desktop-control')
  assert.equal(description.contractVersion, 8)
  assert.equal(description.provides, undefined)
  assert.equal(description.needsThisComputer, true)
  // autobyteus-94: what a node must see before it offers Install. The part still checks the session it is about to use.
  assert.deepEqual(description.requires, { desktop: [{ name: 'GNOME', session: 'wayland', minVersion: '48' }] })
  assert.equal(description.offeredOn, 'every-node')
  assert.deepEqual(description.platforms, ['linux-x64'])
  assert.equal(description.translations['zh-CN'].name, '桌面控制')
  assert.deepEqual(description.agentTools.map((tool) => tool.name), ['view_desktop', 'click_on_desktop', 'drag_on_desktop',
    'scroll_on_desktop', 'type_on_desktop', 'press_keys_on_desktop'])
  // 1.0.0, which the catalog lists until this version is released, filled the role that only contract 7 has.
  const released = { ...description, contractVersion: 7, provides: 'desktop-control', needsThisComputer: undefined, agentTools: undefined }
  checkDescription(released, 'v1.0.0')
  assert.throws(() => checkDescription({ ...description, provides: 'desktop-control' }, 'v8'), /provides/)
})

test('the part has one handler for each declared tool, and no action that looks or acts', async () => {
  part = make()
  assert.deepEqual(Object.keys(part.agentTools), (await described()).agentTools.map((tool) => tool.name))
  assert.deepEqual(Object.keys(part.actions), ['status', 'allow', 'stop', 'resume', 'forget', 'check'])
})

test('what a tool answers: a text for the agent and the same as data; a refusal is an error with its reason', async () => {
  await allowed()
  const looked = await part.agentTools.view_desktop(ctx, { run: A, arguments: {} })
  assert.deepEqual(Object.keys(looked), ['content', 'structuredContent'])
  assert.deepEqual(looked.content, [{ type: 'text', text: JSON.stringify(looked.structuredContent) }])
  assert.deepEqual(Object.keys(looked.structuredContent), ['path', 'width', 'height'])
  assert.deepEqual(await part.agentTools.click_on_desktop(ctx, { run: A, arguments: { x: 1, y: 2 } }),
    { content: [{ type: 'text', text: '{"done":true}' }], structuredContent: { done: true } })
  await part.actions.stop(ctx)
  assert.deepEqual(await part.agentTools.view_desktop(ctx, { run: A, arguments: {} }),
    { isError: true, content: [{ type: 'text', text: TEXT.stopped }], structuredContent: { reason: 'stopped' } })
})

test('what a call leaves out is filled in, and key names are trimmed', async () => {
  await allowed()
  const given = [
    ['click_on_desktop', { x: 1, y: 2 }, { type: 'click', x: 1, y: 2, button: 'left', count: 1 }],
    ['drag_on_desktop', { x: 1, y: 2, toX: 3, toY: 4 }, { type: 'drag', x: 1, y: 2, toX: 3, toY: 4 }],
    ['scroll_on_desktop', { x: 1, y: 2, direction: 'down' }, { type: 'scroll', x: 1, y: 2, direction: 'down', steps: 3 }],
    ['type_on_desktop', { text: 'secret words' }, { type: 'type', text: 'secret words', terminal: false }],
    ['press_keys_on_desktop', { keys: ' ctrl+l ' }, { type: 'keys', keysyms: keysymsOf('ctrl+l').keysyms }],
  ]
  for (const [name, input] of given) {
    assert.deepEqual((await part.agentTools[name](ctx, { run: A, arguments: input })).structuredContent, { done: true })
  }
  assert.deepEqual(jobs('act').map((job) => job.action), given.map(([, , action]) => action))
})

test('arguments a declaration cannot refuse: named to the agent, and nothing reaches the desktop', async () => {
  await allowed()
  const refusals = [
    ['view_desktop', { window: 'all' }, TEXT.unknownArgument('window')],
    ['click_on_desktop', { x: 1, y: 2, modifier: 'ctrl' }, TEXT.unknownArgument('modifier')],
    ['type_on_desktop', { text: '' }, TEXT.textLength],
    ['type_on_desktop', { text: 'a'.repeat(10_001) }, TEXT.textLength],
    ['press_keys_on_desktop', { keys: '  ' }, TEXT.noKeys],
  ]
  for (const [name, input, message] of refusals) {
    assert.deepEqual(await part.agentTools[name](ctx, { run: A, arguments: input }),
      { isError: true, content: [{ type: 'text', text: message }], structuredContent: { reason: 'invalid_arguments' } })
  }
  assert.deepEqual(jobs('session'), [])
  assert.equal((await page()).inUse, false)
  assert.equal((await part.agentTools.type_on_desktop(ctx, { run: A, arguments: { text: 'a'.repeat(10_000) } })).isError, undefined)
})

test('loaded and not started (Off): not ready, no message', async () => {
  part = make()
  assert.deepEqual(await part.status(ctx), card(false, '', ''))
})

test('another desktop, another session type or no session bus: not available, and no program is started', async () => {
  for (const env of [{ ...DESKTOP, XDG_SESSION_TYPE: 'x11' }, { ...DESKTOP, XDG_CURRENT_DESKTOP: 'KDE' }, { ...DESKTOP, DBUS_SESSION_BUS_ADDRESS: '' }]) {
    part = make({ env })
    await part.start(ctx)
    assert.equal((await page()).state, 'notSupported')
    assert.deepEqual(await part.status(ctx), card(false, 'Not available on this desktop.', '此桌面不支持。'))
    assert.deepEqual(await view(), { outcome: 'refused', reason: 'not_ready', message: TEXT.notSupported })
  }
  assert.deepEqual(got(), [])
})

test('a desktop too old for it is not available', async () => {
  script({ check: { supported: false, missing: [], words: WORDS } })
  part = make()
  await part.start(ctx)
  assert.equal((await page()).state, 'notSupported')
})

test('a missing package: named for apt with its command, by name elsewhere; Check again reads it anew', async () => {
  script({ check: { supported: true, missing: ['gstreamer1.0-pipewire'], words: WORDS } })
  part = make()
  await part.start(ctx)
  const needs = await page()
  assert.equal(needs.state, 'needs')
  assert.deepEqual(needs.missing, ['gstreamer1.0-pipewire'])
  assert.equal(needs.command, 'sudo apt install gstreamer1.0-pipewire')
  assert.deepEqual(await part.status(ctx), card(false, 'A system package is missing.', '缺少系统组件。'))
  assert.deepEqual(await act(), { outcome: 'refused', reason: 'not_ready', message: TEXT.needs })

  const elsewhere = make({ osRelease: () => 'ID=fedora\n' })
  await elsewhere.start(ctx)
  const named = await elsewhere.actions.status(ctx)
  assert.deepEqual(named.missing, ["GStreamer's PipeWire plugin"])
  assert.equal(named.command, null)

  script({})
  assert.equal((await part.actions.check(ctx)).state, 'notAllowed')
})

test('without /usr/bin/python3 everything it needs is asked for', async () => {
  part = make({ command: [path.join(root, 'no-python')] })
  await part.start(ctx)
  const needs = await page()
  assert.equal(needs.state, 'needs')
  assert.equal(needs.command, 'sudo apt install python3 python3-gi gir1.2-gstreamer-1.0 gstreamer1.0-pipewire gstreamer1.0-plugins-base gir1.2-gdkpixbuf-2.0')
  const elsewhere = make({ command: [path.join(root, 'no-python')], osRelease: () => 'ID=arch\n' })
  await elsewhere.start(ctx)
  assert.deepEqual((await elsewhere.actions.status(ctx)).missing, ['Python 3'])
})

test('a check that fails is logged and is not taken for a missing package', async () => {
  script({ check: 'hang' })
  part = make({ limits: { answerMs: 300 } })
  await part.start(ctx)
  assert.equal((await page()).state, 'notAllowed')
  assert.ok(logs.some((line) => line === 'check: the session program did not answer within 0.3 seconds'))
})

test('Allow opens the window for two minutes, stores the token for the user alone and ends the session', async () => {
  script({ sessions: [{ delayMs: 150, first: { event: 'started', restoreToken: 'token-allow' } }] })
  part = make()
  await part.start(ctx)
  assert.deepEqual(await page(), { state: 'notAllowed', notice: null, inUse: false, agentName: null, missing: [], command: null, words: WORDS })
  assert.deepEqual(await part.status(ctx), card(false, 'Not allowed yet.', '尚未允许。'))
  assert.equal((await part.actions.allow(ctx)).state, 'asking')
  assert.deepEqual(await part.status(ctx), card(false, 'Waiting for your answer.', '正在等待你的答复。'))
  assert.deepEqual(await view(), { outcome: 'refused', reason: 'not_allowed', message: TEXT.asking })
  assert.equal((await part.actions.allow(ctx)).state, 'asking') // a second press opens no second window
  await until(async () => (await page()).state === 'allowed')
  assert.deepEqual(record(), { restoreToken: 'token-allow', stopped: false })
  assert.equal((await fs.stat(path.join(ctx.dir, 'permission.json'))).mode & 0o777, 0o600)
  await until(() => jobs('end').length === 1)
  assert.deepEqual(jobs('session'), [{ do: 'session', appId: APP_ID, restoreToken: null, promptSeconds: 120 }])
  assert.deepEqual(await part.status(ctx), card(true, 'Allowed.', '已允许。'))
})

for (const [reason, extra, notice] of [
  ['cancelled', {}, { kind: 'cancelled' }],
  ['noAnswer', {}, { kind: 'noAnswer' }],
  ['incomplete', { turnOn: ['clipboard', 'remember'] }, { kind: 'incomplete', turnOn: ['clipboard', 'remember'] }],
  ['incomplete', { turnOn: ['interaction'], restoreToken: 'token-useless' }, { kind: 'incomplete', turnOn: ['interaction'] }],
  ['screenGone', {}, { kind: 'screenGone' }],
  ['locked', {}, { kind: 'locked' }],
  ['failed', { message: 'the desktop answered Start with an error' }, { kind: 'failed' }],
]) {
  test(`Allow that ends ${reason}${extra.restoreToken ? ' with a token' : ''}: the card says so and nothing is stored`, async () => {
    script({ sessions: [{ first: { event: 'ended', reason, ...extra } }] })
    part = make()
    await part.start(ctx)
    await part.actions.allow(ctx)
    await until(async () => (await page()).state === 'notAllowed')
    assert.deepEqual((await page()).notice, notice)
    assert.equal(record(), null)
    if (extra.restoreToken) await until(() => jobs('forget').length === 1)
    assert.deepEqual(jobs('forget').map((job) => job.restoreToken), extra.restoreToken ? [extra.restoreToken] : [])
  })
}

test('a stop pressed during the warm-up of Allow is stored as a stop', async () => {
  script({ sessions: [{ first: { event: 'ended', reason: 'stopped', restoreToken: 'token-allow' } }] })
  part = make()
  await part.start(ctx)
  await part.actions.allow(ctx)
  await until(async () => (await page()).state === 'stopped')
  assert.deepEqual(record(), { restoreToken: 'token-allow', stopped: true })
})

test('a look: one session with the stored permission and no waiting window; the new token is kept', async () => {
  await allowed({ sessions: [{ first: { event: 'started', restoreToken: 'token-second' } }] })
  const looked = await view()
  assert.equal(looked.outcome, 'done')
  assert.deepEqual([looked.picture.width, looked.picture.height], [1280, 800])
  assert.equal(path.dirname(looked.picture.path), path.join(ctx.dir, 'pictures'))
  assert.equal((await fs.stat(path.dirname(looked.picture.path))).mode & 0o777, 0o700)
  assert.deepEqual(await act(), { outcome: 'done' })
  assert.deepEqual(jobs('session'), [{ do: 'session', appId: APP_ID, restoreToken: 'token-first', promptSeconds: 1 }])
  assert.deepEqual(record(), { restoreToken: 'token-second', stopped: false })
  assert.deepEqual(jobs('act')[0].action, CLICK)
  assert.equal((await page()).inUse, true)
  assert.equal((await page()).agentName, A.agentName)
  assert.deepEqual(await part.status(ctx), card(true, 'Allowed. An agent is using the screen.', '已允许。有智能体正在使用屏幕。'))
})

test('keys go to the program as key symbols; an unknown name is refused before anything is sent', async () => {
  await allowed()
  assert.deepEqual(await act({ type: 'keys', keys: 'ctrl+Shift+T' }), { outcome: 'done' })
  assert.deepEqual(jobs('act')[0].action, { type: 'keys', keysyms: [0xffe3, 0xffe1, 't'.codePointAt(0)] })
  assert.deepEqual(await act({ type: 'keys', keys: 'ctrl+hyper' }), { outcome: 'refused', reason: 'unknown_key', message: TEXT.unknownKey('hyper') })
  assert.equal(jobs('act').length, 1)
})

test('key names', () => {
  assert.deepEqual(keysymsOf('enter'), { keysyms: [0xff0d] })
  assert.deepEqual(keysymsOf('Escape'), { keysyms: [0xff1b] })
  assert.deepEqual(keysymsOf(' super + l '), { keysyms: [0xffeb, 0x6c] })
  assert.deepEqual(keysymsOf('alt+F4'), { keysyms: [0xffe9, 0xffc1] })
  assert.deepEqual(keysymsOf('A'), { keysyms: [0x41] })
  assert.deepEqual(keysymsOf('ctrl++'), { keysyms: [0xffe3, 0x2b] })
  assert.deepEqual(keysymsOf('+'), { keysyms: [0x2b] })
  assert.deepEqual(keysymsOf('€'), { keysyms: [0x010020ac] })
  assert.deepEqual(keysymsOf('ü'), { keysyms: [0xfc] })
  for (const keys of ['', 'ctrl+', 'return2', 'constructor', 'ab', '\u0007']) assert.ok('unknown' in keysymsOf(keys), keys)
})

test('a refusal of the program is passed on and the session goes on', async () => {
  const refusal = { refused: 'outside_picture', message: '(9999, 1) is outside the picture, which is 1280×800 pixels.' }
  await allowed({ sessions: [{ replies: [refusal] }] })
  assert.deepEqual(await act(), { outcome: 'refused', reason: 'outside_picture', message: refusal.message })
  assert.deepEqual(await act({ type: 'type', text: 'secret words', terminal: false }), { outcome: 'done' })
  assert.equal(jobs('session').length, 1)
})

test('one run at a time: another is told who has the desktop', async () => {
  await allowed()
  await view(B)
  assert.deepEqual(await view(A), { outcome: 'refused', reason: 'in_use', message: TEXT.inUse(null) })
  assert.deepEqual(await act(CLICK, B), { outcome: 'done' })
  assert.deepEqual([(await page()).inUse, (await page()).agentName], [true, null])
})

test('two minutes without use: the session is ended and the desktop is free for another run', async () => {
  await allowed({}, { limits: { idleMs: 200 } })
  await view(A)
  await until(async () => (await page()).inUse === false)
  await until(() => jobs('end').length === 1)
  assert.equal((await page()).state, 'allowed')
  assert.equal((await view(B)).outcome, 'done')
  assert.equal(jobs('session').length, 2)
})

test("the top bar's stop between calls: stored at once, kept over a restart, until Resume", async () => {
  await allowed({ sessions: [{ later: { afterMs: 500, message: { event: 'ended', reason: 'stopped' } } }] })
  await view()
  await until(async () => (await page()).state === 'stopped')
  assert.deepEqual(record(), { restoreToken: 'token-next', stopped: true })
  assert.deepEqual(await view(), { outcome: 'refused', reason: 'stopped', message: TEXT.stopped })
  assert.deepEqual(await part.status(ctx), card(true, 'Stopped by you.', '已被你停止。'))

  await part.stop(ctx)
  part = make()
  await part.start(ctx)
  assert.equal((await page()).state, 'stopped')
  assert.deepEqual(await act(), { outcome: 'refused', reason: 'stopped', message: TEXT.stopped })
  assert.equal(jobs('session').length, 1) // no session while stopped

  assert.equal((await part.actions.resume(ctx)).state, 'allowed')
  assert.deepEqual(await act(), { outcome: 'done' })
})

test("the top bar's stop during an action: stored before the agent is answered", async () => {
  await allowed({ sessions: [{ replies: [{ event: 'ended', reason: 'stopped' }] }] })
  assert.deepEqual(await act(), { outcome: 'refused', reason: 'stopped', message: TEXT.stopped })
  assert.equal(record().stopped, true)
  assert.equal((await page()).inUse, false)
})

test("the top bar's stop during a start's warm-up: stored with the start's new token", async () => {
  await allowed({ sessions: [{ first: { event: 'ended', reason: 'stopped', restoreToken: 'token-warm' } }] })
  assert.deepEqual(await view(), { outcome: 'refused', reason: 'stopped', message: TEXT.stopped })
  assert.deepEqual(record(), { restoreToken: 'token-warm', stopped: true })
})

test("the card's Stop ends a running action at once and is remembered", async () => {
  await allowed({ sessions: [{ replies: ['hang'] }] })
  const running = act()
  await until(() => jobs('act').length === 1)
  const after = await part.actions.stop(ctx)
  assert.deepEqual([after.state, after.inUse], ['stopped', false])
  assert.deepEqual(await running, { outcome: 'refused', reason: 'stopped', message: TEXT.stopped })
  assert.equal(record().stopped, true)
  assert.equal((await part.actions.stop(ctx)).state, 'stopped') // nothing to stop: nothing changes
})

test('a locked screen keeps the permission: at a start and during a session', async () => {
  await allowed({ sessions: [{ first: { event: 'ended', reason: 'locked' } }, { replies: [{ event: 'ended', reason: 'locked' }] }] })
  const locked = { outcome: 'refused', reason: 'locked', message: TEXT.locked }
  assert.deepEqual(await view(), locked)
  assert.deepEqual(await view(), locked)
  assert.deepEqual(record(), { restoreToken: 'token-next', stopped: false })
  assert.equal((await page()).state, 'allowed')
  assert.equal((await view()).outcome, 'done')
})

for (const [name, sessions, message] of [
  ['reports a failure', [{ replies: [{ event: 'ended', reason: 'failed', message: 'no picture of the screen arrived' }] }], 'no picture of the screen arrived'],
  ['stops without an answer', [{ replies: ['crash'] }], 'the session program stopped without an answer (exit 3)'],
  ['does not answer', [{ replies: ['hang'] }], 'the session program did not answer within 0.6 seconds'],
  ['does not start', [{ first: 'crash' }], 'the session program stopped without an answer (exit 3)'],
]) {
  test(`a session program that ${name}: the call fails with the reason, the permission stays, the next call starts anew`, async () => {
    await allowed({ sessions }, { limits: { answerMs: 600 } })
    await assert.rejects(view(), { message })
    assert.equal((await page()).state, 'allowed')
    assert.equal((await page()).inUse, false)
    assert.equal(record().stopped, false)
    assert.equal((await view()).outcome, 'done')
    assert.equal(jobs('session').length, 2)
  })
}

for (const [reason, notice] of [
  ['permissionGone', 'permissionGone'], ['noAnswer', 'permissionGone'], ['cancelled', 'permissionGone'],
  ['incomplete', 'permissionGone'], ['screenGone', 'screenGone'],
]) {
  test(`a call whose start ends ${reason}: the useless permission is deleted and the card asks for Allow`, async () => {
    await allowed({ sessions: [{ first: { event: 'ended', reason, restoreToken: 'token-returned' } }] })
    assert.deepEqual(await view(), { outcome: 'refused', reason: 'not_allowed', message: TEXT.notAllowed })
    assert.equal(record(), null)
    assert.deepEqual(jobs('forget').map((job) => job.restoreToken), ['token-first', 'token-returned'])
    assert.deepEqual([(await page()).state, (await page()).notice], ['notAllowed', { kind: notice }])
    assert.deepEqual(await view(), { outcome: 'refused', reason: 'not_allowed', message: TEXT.notAllowed })
    assert.equal(jobs('session').length, 1) // and no further window
  })
}

test('Forget deletes the permission from the desktop and from the node', async () => {
  await allowed()
  await view()
  const after = await part.actions.forget(ctx)
  assert.deepEqual([after.state, after.inUse, after.notice], ['notAllowed', false, null])
  assert.equal(record(), null)
  assert.deepEqual(jobs('forget'), [{ do: 'forget', restoreToken: 'token-next' }]) // the start's new one
  assert.equal(appFileText(), APP_FILE) // the next Allow needs it as this one did
})

test('Forget still deletes the record when the desktop does not answer, and the log says so', async () => {
  await allowed({ forget: 'hang' }, { limits: { forgetMs: 300 } })
  await part.actions.forget(ctx)
  assert.equal(record(), null)
  assert.ok(logs.some((line) => line.startsWith("forget: the desktop's permission store did not delete the permission")))
})

test('turned off during a call: the call fails, pictures are deleted, the permission stays', async () => {
  await allowed({ sessions: [{ replies: [{}, 'hang'] }] })
  await view()
  assert.equal(pictures().length, 1)
  const running = assert.rejects(act(), { message: TEXT.off })
  await until(() => jobs('act').length === 1)
  const started = Date.now()
  await part.stop(ctx, { removing: false })
  assert.ok(Date.now() - started < 2_000)
  await running
  assert.deepEqual(pictures(), [])
  assert.ok(record())
  assert.equal(appFileText(), APP_FILE)
  assert.deepEqual(jobs('forget'), [])
  await assert.rejects(view(), { message: TEXT.off })
  assert.deepEqual(await part.status(ctx), card(false, '', ''))
})

test('removed, also while off: the permission and the app file are deleted, the permission from the desktop too', async () => {
  await fs.mkdir(path.dirname(appFile()), { recursive: true })
  await fs.writeFile(appFile(), APP_FILE)
  await fs.mkdir(ctx.dir, { recursive: true })
  await fs.writeFile(path.join(ctx.dir, 'permission.json'), JSON.stringify({ restoreToken: 'token-first', stopped: true }))
  part = make()
  await part.stop(ctx, { removing: true }) // a freshly loaded part that was never started
  assert.equal(record(), null)
  assert.equal(appFileText(), null)
  assert.deepEqual(jobs('forget'), [{ do: 'forget', restoreToken: 'token-first' }])
})

test('every session has the app file of its name: written when it is missing or different, else left alone', async () => {
  script({ sessions: [{ first: { event: 'started', restoreToken: 'token-allow' } }] })
  part = make()
  await part.start(ctx)
  assert.equal(appFileText(), null) // a check needs no name
  await part.actions.allow(ctx)
  assert.equal(appFileText(), APP_FILE) // before the program that opens the window
  await until(() => record())
  for (const change of [() => fs.rm(appFile()), () => fs.writeFile(appFile(), '[Desktop Entry]\nName=Changed\n')]) {
    await change()
    await view()
    assert.equal(appFileText(), APP_FILE)
    await part.stop(ctx)
    await part.start(ctx)
  }
  const written = (await fs.stat(appFile())).ino
  await view()
  assert.equal((await fs.stat(appFile())).ino, written)
  assert.deepEqual(await fs.readdir(path.dirname(appFile())), [`${APP_ID}.desktop`])
})

test('without XDG_DATA_HOME the app file is under the home folder', async () => {
  await allowed({}, { env: { ...DESKTOP, XDG_DATA_HOME: undefined } })
  await view()
  const file = path.join(root, `case-${n}`, 'home', '.local', 'share', 'applications', `${APP_ID}.desktop`)
  assert.equal(await fs.readFile(file, 'utf8'), APP_FILE)
  assert.equal(appFileText(), null)
})

test('an app file that cannot be written: no session under another name, and the permission stays', async () => {
  await fs.writeFile(dataHome(), 'a file where the folder should be')
  await allowed()
  await assert.rejects(view(), { message: NOT_ACCEPTED })
  await assert.rejects(act(), { message: NOT_ACCEPTED })
  assert.deepEqual(jobs('session'), [])
  assert.deepEqual([(await page()).state, (await page()).inUse, record().restoreToken], ['allowed', false, 'token-first'])
  assert.ok(logs.includes('app file: not written (ENOTDIR)'))
  await assert.rejects(view(B), { message: NOT_ACCEPTED }) // nobody holds the desktop meanwhile

  await part.actions.forget(ctx)
  const answered = await part.actions.allow(ctx)
  assert.deepEqual([answered.state, answered.notice], ['notAllowed', { kind: 'failed' }])
  assert.deepEqual(jobs('session'), [])
})

test('a portal without the app registry is too old for it', { skip: process.platform !== 'linux' && 'runs /usr/bin/python3' }, async () => {
  const standIn = path.join(root, `case-${n}`, 'stand-in')
  await fs.mkdir(path.join(standIn, 'gi'), { recursive: true })
  await fs.writeFile(path.join(standIn, 'gi', '__init__.py'), 'def require_version(*_):\n    pass\n')
  await fs.writeFile(path.join(standIn, 'gi', 'repository.py'), STAND_IN_GI)
  await fs.writeFile(path.join(standIn, 'run.py'), RUN_WITH_STAND_IN)
  const command = ['/usr/bin/python3', '-I', '-B', path.join(standIn, 'run.py'), standIn, path.resolve('desktop-control/server')]
  for (const [absent, state] of [[[], 'notAllowed'], [['org.freedesktop.host.portal.Registry'], 'notSupported']]) {
    part = make({ command: [...command, ...absent] })
    await part.start(ctx)
    assert.equal((await page()).state, state)
    assert.ok(!logs.some((line) => line.startsWith('check:')), logs.join('\n'))
  }
})

test('pictures are deleted after their time, and all of them at start', async () => {
  await allowed({}, { limits: { pictureMs: 300, sweepMs: 100 } })
  await view()
  assert.equal(pictures().length, 1)
  await until(() => pictures().length === 0)
  await view()
  await part.stop(ctx)
  await fs.mkdir(path.join(ctx.dir, 'pictures'), { recursive: true })
  await fs.writeFile(path.join(ctx.dir, 'pictures', 'left-by-a-crash.png'), 'png')
  await part.start(ctx)
  assert.deepEqual(pictures(), [])
})

test('a permission file that cannot be read is no permission', async () => {
  await fs.mkdir(ctx.dir, { recursive: true })
  await fs.writeFile(path.join(ctx.dir, 'permission.json'), '{"restoreToken":')
  part = make()
  await part.start(ctx)
  assert.equal((await page()).state, 'notAllowed')
})

test('the package: all of server/, its skill, the page and nothing else; it downloads nothing', async () => {
  const { packExtension } = await import('../scripts/pack.mjs')
  const { readTarGz } = await import('../scripts/lib/tar-gz.mjs')
  const packed = await packExtension('desktop-control', { outDir: path.join(root, 'pack') })
  assert.deepEqual([...readTarGz(await fs.readFile(packed.file)).keys()].sort(), [
    'extension.json', 'server/desktop_bus.py', 'server/desktop_clipboard.py', 'server/desktop_session.py', 'server/index.mjs',
    'skills/desktop-control/SKILL.md', 'ui/index.html',
  ])
  const server = await fs.readFile('desktop-control/server/index.mjs', 'utf8')
  assert.ok(!/fetch\(|node:https?['"]|node:net['"]|from ['"]\./.test(server), 'one self-contained module that downloads nothing')
  // The programs reach the desktop through the portals only.
  for (const name of ['desktop_bus.py', 'desktop_clipboard.py', 'desktop_session.py']) {
    assert.doesNotMatch(await fs.readFile(`desktop-control/server/${name}`, 'utf8'), /org\.gnome\.Mutter/)
  }
})
