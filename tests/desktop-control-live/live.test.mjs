// Desktop Control against a real GNOME on Wayland (autobyteus-60), run on request:
//
//   node --test --test-concurrency=1 tests/desktop-control-live/live.test.mjs
//
// It needs Docker on a Linux host. The first run builds the test desktop's image (about 1.8 GB). The permission window
// that is answered here is the test desktop's own; the host's desktop is never touched.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { testDesktop, until } from './test-desktop.mjs'

const refusal = (answer) => answer.reason ?? answer.outcome
const click = (x, y, button = 'left', count = 1) => ({ type: 'click', x, y, button, count })
const type = (text, terminal = false) => ({ type: 'type', text, terminal })
const keys = (names) => ({ type: 'keys', keys: names })
// What a person's hand would have done in the window.
const input = (events) => events.filter((event) => ['press', 'key', 'vscroll', 'hscroll', 'text', 'drag'].includes(event.event))
// In the 1280x800 test desktop the window starts 32 px down, below the top bar.
const BUTTON = [640, 111]
const ENTRY = [640, 196]
const LIST = { x: 640, y: 600 }

describe('the test desktop, 1280x800', () => {
  let desktop, part
  before(async () => {
    desktop = await testDesktop()
    await desktop.window()
  }, { timeout: 45 * 60_000 })
  after(async () => { await desktop?.remove() })

  test('nothing is missing; asked, the user can cancel, leave each switch off or not answer', { timeout: 180_000 }, async () => {
    part = await desktop.part()
    const first = await desktop.page(part)
    assert.deepEqual([first.state, first.missing, first.words.share], ['notAllowed', [], 'Share'])
    for (const [clicks, notice] of [
      [['cancel'], { kind: 'cancelled' }],
      [['share'], { kind: 'incomplete', turnOn: ['interaction'] }], // interaction is off in GNOME's window
      [['interaction', 'clipboard', 'share'], { kind: 'incomplete', turnOn: ['clipboard'] }],
      [['interaction', 'remember', 'share'], { kind: 'incomplete', turnOn: ['remember'] }],
    ]) {
      await part.actions.allow(desktop.ctx)
      await desktop.answer(part, ...clicks)
      assert.deepEqual((await desktop.page(part)).notice, notice)
      assert.equal(desktop.record(), null)
    }
    const short = await desktop.part({ allowPromptSeconds: 6 })
    await short.actions.allow(desktop.ctx)
    await desktop.answer(short)
    assert.deepEqual((await desktop.page(short)).notice, { kind: 'noAnswer' })
    await until(() => desktop.store().includes('@as []'), 5_000) // every useless permission was deleted
  })

  test('a part that is really missing is named, with its command', { timeout: 60_000 }, async () => {
    const without = await desktop.part({}, { GST_PLUGIN_SYSTEM_PATH_1_0: '/nowhere', GST_REGISTRY_1_0: '/tmp/without-plugins.bin' })
    const status = await desktop.page(without)
    assert.deepEqual([status.state, status.missing, status.command],
      ['needs', ['gstreamer1.0-pipewire', 'gstreamer1.0-plugins-base'], 'sudo apt install gstreamer1.0-pipewire gstreamer1.0-plugins-base'])
    await without.stop(desktop.ctx)
  })

  test('allowed once, an agent looks and clicks, and the pictures are its own files', { timeout: 120_000 }, async () => {
    await desktop.allow(part)
    assert.equal(fs.statSync(path.join(desktop.ctx.dir, 'permission.json')).mode & 0o777, 0o600)
    const { picture } = await desktop.view(part)
    assert.deepEqual([picture.width, picture.height], [1280, 800])
    assert.equal(fs.statSync(picture.path).mode & 0o777, 0o600)
    assert.equal(fs.readFileSync(picture.path).subarray(1, 4).toString(), 'PNG')
    for (const [action, expected] of [
      [click(...BUTTON), [[1, 1]]], [click(...BUTTON, 'left', 2), [[1, 1], [1, 2]]],
      [click(100, 340, 'right'), [[3, 1]]], [click(100, 340, 'middle'), [[2, 1]]],
    ]) {
      const { got } = await desktop.reaching(() => desktop.act(part, action))
      assert.deepEqual(got.filter((event) => event.event === 'press').map((event) => [event.button, event.count]), expected)
    }
    assert.equal(refusal(await desktop.act(part, click(1280, 10))), 'outside_picture')
    const { got } = await desktop.reaching(() => desktop.act(part, { type: 'drag', x: 300, y: 316, toX: 900, toY: 350 }))
    const drag = got.find((event) => event.event === 'drag')
    assert.deepEqual([Math.round(drag.dx), Math.round(drag.dy)], [600, 34])
  })

  test('looking again and again holds nothing more open', { timeout: 60_000 }, async () => {
    const open = () => Number(desktop.sh('ls /proc/$(pgrep -f "[d]esktop_session.py")/fd | wc -l').trim())
    await desktop.view(part)
    const before = open()
    for (let look = 0; look < 10; look += 1) await desktop.view(part)
    const after = open()
    assert.ok(after < before + 5, `${before} descriptors after one look, ${after} after eleven`)
  })

  test('the first click of a new session counts, once', { timeout: 90_000 }, async () => {
    for (let round = 0; round < 3; round += 1) {
      await part.stop(desktop.ctx)
      part = await desktop.part()
      assert.equal(desktop.sessions(), 0)
      const { answer, got } = await desktop.reaching(() => desktop.act(part, click(...BUTTON)))
      assert.equal(answer.outcome, 'done')
      assert.deepEqual(got.filter((event) => event.event === 'press').map((event) => [event.button, event.count]), [[1, 1]])
    }
  })

  test('typed text arrives exactly, twice in a row, and the clipboard is put back', { timeout: 120_000 }, async () => {
    desktop.sh("printf %s 'the users own text' | timeout 10 wl-copy >/dev/null 2>&1; true")
    const SENT = 'Grüße 你好 äöü ß € ^`~@ "q" \\ 🙂'
    const text = () => desktop.events().filter((event) => event.event === 'text').at(-1)?.value
    await desktop.act(part, click(...ENTRY))
    await desktop.reaching(() => desktop.act(part, type(SENT)))
    assert.equal(text(), SENT)
    await desktop.reaching(() => desktop.act(part, type(' and again')))
    assert.equal(text(), `${SENT} and again`)
    await desktop.act(part, keys('ctrl+a'))
    await desktop.reaching(() => desktop.act(part, keys('backspace')))
    assert.equal(text(), '')
    const { got } = await desktop.reaching(() => desktop.act(part, type('ls', true)))
    assert.ok(got.some((event) => event.key === 'V' && event.mods.join('+') === 'ctrl+shift'), 'a terminal is pasted into with Ctrl+Shift+V')
    await desktop.act(part, click(...BUTTON)) // the button has the focus: no text field
    assert.equal(refusal(await desktop.act(part, type('nowhere'))), 'not_pasted')
    assert.equal(desktop.sh('timeout 5 wl-paste -n'), 'the users own text')
  })

  test('scrolls by notches in all four directions; a still screen still gives a picture', { timeout: 120_000 }, async () => {
    const position = async (direction, steps, axis) => {
      const { got } = await desktop.reaching(() => desktop.act(part, { type: 'scroll', ...LIST, direction, steps }), 2_500)
      return got.filter((event) => event.event === axis).at(-1)?.value
    }
    const down = await position('down', 1, 'vscroll')
    assert.ok(down > 0)
    assert.ok((await position('down', 3, 'vscroll')) > 3 * down)
    assert.equal(await position('up', 20, 'vscroll'), 0)
    assert.ok((await position('right', 2, 'hscroll')) > 0)
    assert.ok((await position('left', 20, 'hscroll')) < 1)
    await sleep(3_000)
    assert.equal((await desktop.view(part)).outcome, 'done')
  })

  test("the top bar's sign stops control at once; it stays stopped over a restart, until Resume", { timeout: 120_000 }, async () => {
    assert.equal((await desktop.view(part)).outcome, 'done')
    desktop.pressStopSign()
    await until(async () => (await desktop.page(part)).state === 'stopped', 10_000)
    assert.equal(desktop.record().stopped, true)
    await desktop.noSessions()
    assert.equal(refusal(await desktop.act(part, click(...BUTTON))), 'stopped')
    await part.stop(desktop.ctx)
    part = await desktop.part()
    assert.equal(refusal(await desktop.view(part)), 'stopped')
    await part.actions.resume(desktop.ctx)
    await desktop.keyboard() // the stop sign stopped its session too
    assert.equal((await desktop.view(part)).outcome, 'done')
  })

  test("the card's Stop ends a running action", { timeout: 60_000 }, async () => {
    const running = desktop.act(part, { type: 'drag', x: 250, y: 316, toX: 1000, toY: 316 })
    await sleep(120)
    await part.actions.stop(desktop.ctx)
    assert.equal(refusal(await running), 'stopped')
    await desktop.noSessions()
    await part.actions.resume(desktop.ctx)
  })

  test("a stop during a start's warm-up is a stop", { timeout: 60_000 }, async () => {
    desktop.shell("const c = global.backend.get_remote_access_controller(); const GLib = imports.gi.GLib; const id = c.connect('new-handle', (_c, h) => { c.disconnect(id); GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => { h.stop(); return false }) }); 'armed'")
    assert.equal(refusal(await desktop.view(part)), 'stopped')
    assert.equal(desktop.record().stopped, true)
    await desktop.noSessions()
    await part.actions.resume(desktop.ctx)
    await desktop.keyboard()
  })

  test('a lock ends the session and keeps the permission', { timeout: 90_000 }, async () => {
    await desktop.lockService()
    assert.equal((await desktop.view(part)).outcome, 'done')
    const locking = desktop.act(part, { type: 'drag', x: 250, y: 316, toX: 1000, toY: 316 })
    desktop.lock()
    assert.equal(refusal(await locking), 'locked')
    assert.equal(refusal(await desktop.view(part)), 'locked')
    await desktop.noSessions()
    assert.deepEqual([(await desktop.page(part)).state, desktop.record().stopped], ['allowed', false])
    desktop.unlock()
    await sleep(2_000)
    await desktop.keyboard()
    assert.equal((await desktop.view(part)).outcome, 'done')
  })

  test('an unused session is ended, and a killed program leaves none behind', { timeout: 90_000 }, async () => {
    await part.stop(desktop.ctx)
    const short = await desktop.part({ idleMs: 3_000 })
    await desktop.view(short)
    assert.equal(desktop.sessions(), 1)
    await until(() => desktop.sessions() === 0, 15_000)
    assert.equal((await desktop.page(short)).inUse, false)
    await desktop.view(short, 'run-b')
    desktop.sh('pkill -9 -f "[d]esktop_session.py"')
    await desktop.noSessions()
    await until(async () => (await desktop.page(short)).inUse === false, 5_000)
    assert.equal((await desktop.view(short)).outcome, 'done')
    await short.stop(desktop.ctx)
  })

  test('Forget deletes exactly this permission: a copy of it is of no use, and Allow asks again', { timeout: 90_000 }, async () => {
    part = await desktop.part()
    const copy = desktop.record()
    const { restoreToken } = copy
    assert.ok(desktop.store().includes(restoreToken))
    await part.actions.forget(desktop.ctx)
    assert.equal(desktop.record(), null)
    assert.ok(!desktop.store().includes(restoreToken))
    fs.writeFileSync(path.join(desktop.ctx.dir, 'permission.json'), JSON.stringify(copy))
    await part.stop(desktop.ctx)
    part = await desktop.part()
    assert.equal(refusal(await desktop.view(part)), 'not_allowed')
    assert.deepEqual([(await desktop.page(part)).notice, desktop.record()], [{ kind: 'permissionGone' }, null])
    await part.actions.allow(desktop.ctx)
    await desktop.answer(part, 'cancel')
    assert.deepEqual((await desktop.page(part)).notice, { kind: 'cancelled' })
  })

  test('a permission the desktop cannot restore: its window shows for at most a second, once', { timeout: 60_000 }, async () => {
    const restoreToken = '11111111-2222-3333-4444-555555555555'
    desktop.setStore(restoreToken)
    fs.writeFileSync(path.join(desktop.ctx.dir, 'permission.json'), JSON.stringify({ restoreToken, stopped: false }))
    await part.stop(desktop.ctx)
    part = await desktop.part()
    const started = Date.now()
    assert.equal(refusal(await desktop.view(part)), 'not_allowed')
    assert.ok(Date.now() - started < 5_000)
    assert.deepEqual((await desktop.page(part)).notice, { kind: 'permissionGone' })
    assert.ok(!desktop.store().includes(restoreToken))
  })

  test('removing the extension, also while it is off, deletes the permission', { timeout: 90_000 }, async () => {
    await desktop.allow(part)
    const { restoreToken } = desktop.record()
    await part.stop(desktop.ctx)
    const fresh = await desktop.part()
    await fresh.stop(desktop.ctx)
    await fresh.stop(desktop.ctx, { removing: true })
    assert.equal(desktop.record(), null)
    assert.ok(!desktop.store().includes(restoreToken))
    assert.doesNotMatch(desktop.logs.join('\n'), new RegExp(`${restoreToken}|Grüße|users own text`))
  })
})

describe('a scaled 2560x1600 screen', () => {
  let desktop
  before(async () => { desktop = await testDesktop({ screen: [2560, 1600] }) }, { timeout: 45 * 60_000 })
  after(async () => { await desktop?.remove() })

  test('clicks arrive where the picture shows them, at scales 1, 1.25 and 2', { timeout: 300_000 }, async () => {
    const part = await desktop.part()
    await desktop.allow(part)
    await part.stop(desktop.ctx)
    for (const scale of [1, 1.25, 2]) {
      desktop.sh(`gdctl set --logical-monitor --primary --scale ${scale} --monitor Meta-0`)
      await sleep(2_000)
      await desktop.window()
      const window = desktop.events().filter((event) => event.event === 'window').at(-1)
      const scaled = await desktop.part()
      const { picture } = await desktop.view(scaled)
      assert.equal(picture.width, 1568)
      // Window coordinates, the top bar's 32 px above them: (screen point) x scale = screen pixels, x picture/screen.
      for (const [x, y] of [[100, 200], [window.w - 100, 300], [window.w / 2, window.h - 60]]) {
        const at = [x, y + 32].map((value) => Math.round(value * scale * picture.width / 2560))
        const { got } = await desktop.reaching(() => desktop.act(scaled, click(...at, 'right')))
        const press = got.find((event) => event.event === 'press')
        assert.ok(press && Math.abs(press.x - x) <= 1.5 && Math.abs(press.y - y) <= 1.5, `scale ${scale}: aimed (${x}, ${y}), arrived ${JSON.stringify(press)}`)
      }
      await scaled.stop(desktop.ctx)
    }
  })

  test('a scale or orientation changed during a session: nothing is sent, and the next look works', { timeout: 300_000 }, async () => {
    const set = (change) => desktop.sh(`gdctl set --logical-monitor --primary ${change} --monitor Meta-0`)
    for (const [change, seen] of [['--scale 2', [1568, 980]], ['--transform 90', [980, 1568]]]) {
      set('--scale 1') // while no session is held
      await sleep(2_000)
      const part = await desktop.part()
      if ((await desktop.page(part)).state !== 'allowed') await desktop.allow(part) // when this case is run alone
      await desktop.window()
      const { got: first } = await desktop.reaching(async () => {
        await desktop.view(part)
        await desktop.act(part, click(784, 490))
      })
      assert.ok(first.some((event) => event.event === 'press'))
      set(change)
      await sleep(3_000)
      const { got } = await desktop.reaching(() => assert.rejects(desktop.act(part, click(784, 490)), /so nothing was sent/))
      assert.deepEqual(input(got), [], change)
      const { picture } = await desktop.view(part)
      assert.deepEqual([picture.width, picture.height], seen)
      const { got: again } = await desktop.reaching(() => desktop.act(part, click(picture.width / 2, picture.height / 2)))
      assert.equal(again.filter((event) => event.event === 'press').length, 1, change)
      await part.stop(desktop.ctx)
    }
    set('--scale 1')
  })
})

describe('two screens, the second one shared', () => {
  let desktop
  before(async () => { desktop = await testDesktop() }, { timeout: 45 * 60_000 })
  after(async () => { await desktop?.remove() })

  test('the shared screen pulled out during a session: nothing reaches the other screen', { timeout: 180_000 }, async () => {
    await desktop.plugScreen()
    const part = await desktop.part()
    await part.actions.allow(desktop.ctx)
    await desktop.answer(part, 'secondScreen', 'interaction', 'share')
    assert.equal((await desktop.page(part)).state, 'allowed')
    // The window that reports what reaches it is on the first screen, which is not shared.
    await desktop.window()
    desktop.shell("global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'TEST WINDOW').move_to_monitor(0)")
    await sleep(1_500)
    await desktop.view(part)
    const { got: shared } = await desktop.reaching(() => desktop.act(part, click(784, 441)))
    assert.deepEqual(input(shared), [], 'the agent works on the shared screen')

    await desktop.pullScreen()
    // Keys name no screen at all: without a look at the shared screen they would arrive here.
    const { got } = await desktop.reaching(() => assert.rejects(desktop.act(part, keys('enter')), /so nothing was sent/))
    assert.deepEqual(input(got), [])
    const { got: later } = await desktop.reaching(async () => assert.equal(refusal(await desktop.act(part, click(100, 100))), 'not_allowed'))
    assert.deepEqual(input(later), [])
    assert.deepEqual((await desktop.page(part)).notice, { kind: 'screenGone' })
  })
})

// The desktop keeps a permission under an app id. Without a name of its own the program would be known by whatever
// started the node, and a node started another way would have to ask again.
describe('the app id: the desktop knows the program by one name', () => {
  let desktop
  before(async () => { desktop = await testDesktop() }, { timeout: 45 * 60_000 })
  after(async () => { await desktop?.remove() })

  const allowedPart = async (options = {}) => {
    const part = await desktop.part({}, {}, options)
    if ((await desktop.page(part)).state !== 'allowed') await desktop.allow(part) // the first case, or one run alone
    return part
  }
  /** One look in a session of its own: the part is stopped again, so that nothing is held. */
  const looks = async (options = {}) => {
    const part = await desktop.part({}, {}, options)
    const answer = await desktop.view(part)
    await part.stop(desktop.ctx)
    await desktop.noSessions()
    return answer.reason ?? answer.outcome
  }

  test('allowed in one scope, used in another and in none', { timeout: 180_000 }, async () => {
    const part = await allowedPart({ scope: 'autobyteus' })
    await part.stop(desktop.ctx)
    await desktop.noSessions()
    assert.equal(await looks({ scope: 'other' }), 'done')
    assert.equal(await looks(), 'done')
    assert.equal(await looks({ scope: 'autobyteus' }), 'done')
    assert.deepEqual(desktop.grantedTo(desktop.record().restoreToken), ['com.autobyteus.DesktopControl'])
  })

  test('the app file deleted, as another node removing the extension does: a held session goes on, the next writes it again', { timeout: 120_000 }, async () => {
    const part = await allowedPart()
    await desktop.view(part)
    fs.rmSync(desktop.appFile)
    await sleep(2_000) // the desktop has seen that it is gone
    assert.equal((await desktop.view(part)).outcome, 'done')
    assert.ok(!fs.existsSync(desktop.appFile))
    await part.stop(desktop.ctx)
    await desktop.noSessions()
    assert.equal(await looks(), 'done')
    assert.match(fs.readFileSync(desktop.appFile, 'utf8'), /Name=AutoByteus Desktop Control/)
  })

  test('a name the desktop does not accept: the call fails and the permission stays', { timeout: 120_000 }, async () => {
    await (await allowedPart()).stop(desktop.ctx)
    const token = desktop.record().restoreToken
    fs.rmSync(desktop.appFile)
    await sleep(2_000)
    // This part's app file goes where the desktop does not look.
    const unseen = await desktop.part({}, {}, { dataHome: path.join(desktop.root, 'unseen') })
    await assert.rejects(desktop.view(unseen), { message: 'the desktop did not accept the name of this program' })
    assert.equal((await desktop.page(unseen)).state, 'allowed')
    assert.equal(desktop.record().restoreToken, token)
    assert.ok(desktop.store().includes(token))
    await unseen.stop(desktop.ctx)
    assert.equal(await looks(), 'done') // without asking again
  })

  test('Off keeps the app file, Remove deletes it', { timeout: 120_000 }, async () => {
    const part = await allowedPart()
    await desktop.view(part)
    await part.stop(desktop.ctx)
    assert.ok(fs.existsSync(desktop.appFile))
    await part.stop(desktop.ctx, { removing: true })
    assert.ok(!fs.existsSync(desktop.appFile))
    assert.equal(desktop.record(), null)
  })
})
