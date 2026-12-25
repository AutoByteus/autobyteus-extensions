// Desktop Control's server part (id `desktop-control`, contract version 8; autobyteus-60).
// It lets an agent see and operate the user's own GNOME desktop on Wayland, after the user has allowed it in GNOME's
// own window: AutoByteus gives the agents that have the extension ticked the tools of extension.json, and the skill in
// skills/ says how to use them. Everything that touches the desktop is done by the session program beside this file
// (desktop_session.py, run with /usr/bin/python3; its header holds the messages). This file decides, in sections:
//
//   Permission      ctx.dir/permission.json: the remembered permission, and whether the user stopped control
//   App identity    the app id the desktop keeps the permission under, and its app file in the user's applications
//   Pictures        ctx.dir/pictures/: what each look showed; deleted after 24 hours, at start and at stop
//   DesktopProgram  runs the session program and holds every time limit
//   Control         the state, who holds the desktop, when a session starts and ends, every refusal and its text
//   Tools           the handlers of the tools: what each asks of Control, and what the agent is answered
//
// No typed text, token or picture content is ever logged or thrown: the node logs every thrown message.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const PROGRAM = path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop_session.py')

export const LIMITS = Object.freeze({
  answerMs: 15_000, //          a command, a session's start or a check: then the program is killed
  allowPromptSeconds: 120, //   how long the permission window stays open after Allow
  toolPromptSeconds: 1, //      an agent's call never waits for the user (DEC-008)
  endMs: 2_000, //              a program that was asked to end is killed after this
  forgetMs: 2_500, //           with stop's own work, inside the node's 5 s
  idleMs: 2 * 60_000, //        a session not used for this long is ended, and the top bar's sign goes out
  pictureMs: 24 * 60 * 60_000,
  sweepMs: 60 * 60_000,
})

const MAX_TEXT_LENGTH = 10_000
const DEFAULT_SCROLL_STEPS = 3

/** What an agent is told. */
export const TEXT = Object.freeze({
  needs: 'Desktop Control is missing a system package. Ask the user to open Settings → Extensions → Desktop Control and follow what it says there.',
  notSupported: 'Desktop Control does not work on this desktop: it is not GNOME on Wayland, or it is too old.',
  notAllowed: 'The user has not allowed Desktop Control. Ask them to press Allow control in Settings → Extensions → Desktop Control, and then try again.',
  asking: "The user is answering the desktop's permission window. Wait until they have answered, then try again.",
  stopped: 'The user stopped Desktop Control. Ask them to press Resume in Settings → Extensions → Desktop Control. Do not try again before that.',
  locked: 'The screen is locked. Ask the user to unlock it, then try again.',
  inUse: (name) => `${name ?? 'Another agent'} is using the desktop now. Try again when it has finished.`,
  unknownArgument: (name) => `Unsupported argument '${name}'.`,
  textLength: `text must be 1 to ${MAX_TEXT_LENGTH} characters.`,
  noKeys: 'keys must be key names joined by "+", for example ctrl+l.',
  unknownKey: (name) => `"${name}" is not a key name. Use ctrl, alt, shift, super, enter, tab, escape, backspace, delete, insert, space, up, down, left, right, home, end, pageup, pagedown, f1 to f12, or a single character on the user's keyboard. type_on_desktop types any text.`,
  off: 'Desktop Control was turned off, updated or removed.',
})

/** The generic card's line, with its Chinese in the page's words. */
const line = (message, chinese) => Object.freeze({ message, messageTranslations: Object.freeze({ 'zh-CN': chinese }) })
const STATUS = Object.freeze({
  off: line('', ''),
  needs: line('A system package is missing.', '缺少系统组件。'),
  notSupported: line('Not available on this desktop.', '此桌面不支持。'),
  notAllowed: line('Not allowed yet.', '尚未允许。'),
  asking: line('Waiting for your answer.', '正在等待你的答复。'),
  allowed: line('Allowed.', '已允许。'),
  inUse: line('Allowed. An agent is using the screen.', '已允许。有智能体正在使用屏幕。'),
  stopped: line('Stopped by you.', '已被你停止。'),
})

const refused = (reason, message) => ({ reason, message })
const STATE_REFUSALS = Object.freeze({
  needs: refused('not_ready', TEXT.needs),
  notSupported: refused('not_ready', TEXT.notSupported),
  notAllowed: refused('not_allowed', TEXT.notAllowed),
  asking: refused('not_allowed', TEXT.asking),
  stopped: refused('stopped', TEXT.stopped),
})

const NOTICES = ['cancelled', 'noAnswer', 'incomplete', 'locked', 'permissionGone', 'screenGone', 'failed']
/** Ends of a tool's start after which the stored permission is of no more use. */
const PERMISSION_USELESS = ['permissionGone', 'noAnswer', 'cancelled', 'incomplete', 'screenGone']

// The packages, under their apt names, with the names shown where apt is not the package manager.
const PARTS = new Map([
  ['python3', 'Python 3'],
  ['python3-gi', 'PyGObject'],
  ['gir1.2-gstreamer-1.0', "GStreamer's introspection data"],
  ['gstreamer1.0-pipewire', "GStreamer's PipeWire plugin"],
  ['gstreamer1.0-plugins-base', "GStreamer's base plugins"],
  ['gir1.2-gdkpixbuf-2.0', "GdkPixbuf's introspection data"],
  ['xdg-desktop-portal-gnome', "GNOME's desktop portal"],
])
/** Without Python nothing else can be looked up: all of it is asked for. */
const WITHOUT_PYTHON = ['python3', 'python3-gi', 'gir1.2-gstreamer-1.0', 'gstreamer1.0-pipewire', 'gstreamer1.0-plugins-base', 'gir1.2-gdkpixbuf-2.0']

const plainNames = (missing) => {
  // What cannot be looked up without a part is not named beside it.
  const named = ['python3', 'python3-gi'].find((part) => missing.includes(part))
  return (named ? [named] : missing).map((part) => PARTS.get(part) ?? part)
}

/** Whether /etc/os-release names Debian or Ubuntu in `ID` or `ID_LIKE`. */
const usesApt = (osRelease) => {
  const field = (key) => osRelease.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2').toLowerCase() ?? ''
  const words = [field('ID'), ...field('ID_LIKE').split(/\s+/)]
  return words.includes('debian') || words.includes('ubuntu')
}

/** The permission window's labels, when the session program has not given the system's own. */
const ENGLISH_WORDS = Object.freeze({
  interaction: 'Allow Remote Interaction',
  clipboard: 'Allow Clipboard Access',
  remember: 'Remember This Selection',
  share: 'Share',
  cancel: 'Cancel',
})

// X key symbols.
const KEYS = new Map(Object.entries({
  ctrl: 0xffe3, control: 0xffe3, alt: 0xffe9, shift: 0xffe1, super: 0xffeb, win: 0xffeb, meta: 0xffeb,
  enter: 0xff0d, return: 0xff0d, tab: 0xff09, escape: 0xff1b, esc: 0xff1b, backspace: 0xff08, delete: 0xffff, del: 0xffff,
  insert: 0xff63, space: 0x20, up: 0xff52, down: 0xff54, left: 0xff51, right: 0xff53, home: 0xff50, end: 0xff57,
  pageup: 0xff55, pagedown: 0xff56,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index + 1}`, 0xffbe + index])),
}))

const keysymOf = (name, combined) => {
  const known = KEYS.get(name.toLowerCase())
  if (known !== undefined) return known
  if ([...name].length !== 1) return null
  // "ctrl+L" means Ctrl and the L key, not Ctrl+Shift+L.
  const code = (combined ? name.toLowerCase() : name).codePointAt(0)
  if (code < 0x20 || (code > 0x7e && code < 0xa0)) return null
  return code <= 0xff ? code : 0x01000000 + code
}

/** "ctrl+l" as `{ keysyms }` in the order they are pressed, or `{ unknown: name }`. */
export const keysymsOf = (keys) => {
  // "+" also joins the names: "ctrl++" is Ctrl and the plus key.
  const names = keys === '+' ? ['+'] : keys.endsWith('++') ? [...keys.slice(0, -2).split('+'), '+'] : keys.split('+')
  const keysyms = []
  for (const name of names.map((part) => part.trim())) {
    const keysym = keysymOf(name, names.length > 1)
    if (keysym === null) return { unknown: name }
    keysyms.push(keysym)
  }
  return { keysyms }
}

// ── Permission ───────────────────────────────────────────────────────────────────────────────────────────────────

const permissionFile = (ctx) => path.join(ctx.dir, 'permission.json')

/** `{ restoreToken, stopped }`, or null: a file that is missing or cannot be read is no permission. */
const readPermission = (ctx) => {
  try {
    const { restoreToken, stopped } = JSON.parse(fs.readFileSync(permissionFile(ctx), 'utf8'))
    return typeof restoreToken === 'string' && restoreToken ? { restoreToken, stopped: stopped === true } : null
  } catch {
    return null
  }
}

const writePermission = (ctx, record) => {
  fs.mkdirSync(ctx.dir, { recursive: true })
  const written = `${permissionFile(ctx)}.${randomUUID()}.tmp`
  fs.writeFileSync(written, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  fs.renameSync(written, permissionFile(ctx))
}

const deletePermission = (ctx) => fs.rmSync(permissionFile(ctx), { force: true })

// ── App identity ─────────────────────────────────────────────────────────────────────────────────────────────────

// Without a name of its own the program would be known to the desktop by whatever started the node. The session
// program registers this one, which the desktop accepts only while the app file is there.
const APP_ID = 'com.autobyteus.DesktopControl'
const APP_FILE = '[Desktop Entry]\nType=Application\nName=AutoByteus Desktop Control\nNoDisplay=true\n'
const NAME_NOT_ACCEPTED = 'the desktop did not accept the name of this program' // also said by the session program

const appFile = (env) => path.join(env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), '.local', 'share'),
  'applications', `${APP_ID}.desktop`)

/** Writes the app file when it is missing or different. */
const ensureAppFile = (env) => {
  const file = appFile(env)
  try {
    if (fs.readFileSync(file, 'utf8') === APP_FILE) return
  } catch {
    // missing or unreadable: written below
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const written = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(written, APP_FILE, { mode: 0o644 })
  fs.renameSync(written, file)
}

const deleteAppFile = (env) => fs.rmSync(appFile(env), { force: true })

// ── Pictures ─────────────────────────────────────────────────────────────────────────────────────────────────────

const picturesDir = (ctx) => path.join(ctx.dir, 'pictures')

const newPicturePath = (ctx) => {
  fs.mkdirSync(picturesDir(ctx), { recursive: true, mode: 0o700 })
  return path.join(picturesDir(ctx), `${randomUUID()}.png`)
}

const deleteAllPictures = (ctx) => fs.rmSync(picturesDir(ctx), { recursive: true, force: true })

const deleteOldPictures = (ctx, olderThanMs) => {
  const before = Date.now() - olderThanMs
  try {
    for (const name of fs.readdirSync(picturesDir(ctx))) {
      const file = path.join(picturesDir(ctx), name)
      if (fs.statSync(file).mtimeMs < before) fs.rmSync(file, { force: true })
    }
  } catch (error) {
    if (error.code !== 'ENOENT') ctx.log(`pictures: old ones could not be deleted (${error.code})`)
  }
}

// ── DesktopProgram ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One run of the session program. It ends once: with its own "ended" message, or with `failed` when it stops without
 * one (`noProgram`: there was nothing to start).
 */
class DesktopProgram {
  #child
  #waiting = null
  #resolveEnded
  #killedBecause = null
  #endMs
  end = null

  constructor([file, ...args], job, { env, endMs }) {
    this.#endMs = endMs
    this.ended = new Promise((resolve) => { this.#resolveEnded = resolve })
    this.#child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
    this.#child.on('error', (error) => this.#finish({
      reason: 'failed', message: `the session program could not be started (${error.code})`, noProgram: error.code === 'ENOENT',
    }))
    this.#child.on('close', (code, signal) => this.#finish({
      reason: 'failed', message: this.#killedBecause ?? `the session program stopped without an answer (${signal ?? `exit ${code}`})`,
    }))
    this.#child.stdin.on('error', () => {}) // it is already gone, and "close" says so
    createInterface({ input: this.#child.stdout }).on('line', (line) => this.#receive(line))
    this.send(job)
  }

  #receive(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message?.event !== 'ended') return this.#waiting?.({ message })
    this.#finish(message)
    setTimeout(() => this.kill(), this.#endMs).unref() // it exits by itself; this is for one that hangs
  }

  #finish(end) {
    if (this.end) return
    this.end = end
    this.#waiting?.({ end })
    this.#resolveEnded(end)
  }

  send(message) {
    if (!this.end && this.#child.stdin.writable) this.#child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  /** The next `{ message }`, or the `{ end }`. With neither in `timeoutMs` the program is killed and has failed. */
  next(timeoutMs) {
    if (this.end) return Promise.resolve({ end: this.end })
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.kill(`the session program did not answer within ${timeoutMs / 1000} seconds`), timeoutMs)
      this.#waiting = (answer) => {
        clearTimeout(timer)
        this.#waiting = null
        resolve(answer)
      }
    })
  }

  kill(because) {
    this.#killedBecause ??= because ?? null
    this.#child.kill('SIGKILL')
  }

  /** Asks a session to end, and kills it if it does not. */
  close() {
    this.send({ do: 'end' })
    const timer = setTimeout(() => this.kill(), this.#endMs)
    timer.unref()
    this.ended.then(() => clearTimeout(timer))
  }
}

// ── Control ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a call gets when this part itself ended the session under it. */
const ENDED_BY_US = Object.freeze({
  off: { failed: TEXT.off },
  stopped: { refused: STATE_REFUSALS.stopped },
  forgotten: { refused: STATE_REFUSALS.notAllowed },
  idle: {},
})

class Control {
  #deps
  #running = false
  #readiness = { supported: true, missing: [], words: ENGLISH_WORDS }
  #permission = null
  #asking = null //  the program that holds the permission window
  #notice = null //  why the last Allow, or a call's start, ended without a permission
  #use = null //     { run, program, started, cause, outcome }: the run that holds the desktop
  #idle = null
  #sweeper = null
  #turn = Promise.resolve()
  #commands = 0

  constructor(deps) {
    this.#deps = deps
  }

  async start(ctx) {
    this.#running = true
    this.#notice = null
    deleteAllPictures(ctx)
    this.#permission = readPermission(ctx)
    clearInterval(this.#sweeper)
    this.#sweeper = setInterval(() => deleteOldPictures(ctx, this.#deps.limits.pictureMs), this.#deps.limits.sweepMs)
    this.#sweeper.unref()
    this.#readiness = await this.#checkReadiness(ctx)
    const { missing } = this.#readiness
    ctx.log(`start: ${this.#state()}${missing.length ? ` (missing ${missing.join(' ')})` : ''}`)
  }

  /** Ends everything at once, and fits the node's 5 s. Removing also forgets the permission and the app file. */
  async stop(ctx, { removing = false } = {}) {
    this.#running = false
    clearInterval(this.#sweeper)
    this.#endAsking()
    this.#endUse('off')
    deleteAllPictures(ctx)
    if (!removing) return
    await this.#discard(ctx, readPermission(ctx)?.restoreToken)
    try {
      deleteAppFile(this.#deps.env)
    } catch (error) {
      ctx.log(`remove: the app file could not be deleted (${error.code})`)
    }
  }

  // The card

  #state() {
    if (!this.#readiness.supported) return 'notSupported'
    if (this.#readiness.missing.length) return 'needs'
    if (this.#asking) return 'asking'
    if (!this.#permission) return 'notAllowed'
    return this.#permission.stopped ? 'stopped' : 'allowed'
  }

  partStatus() {
    if (!this.#running) return { ready: false, ...STATUS.off }
    const state = this.#state()
    return { ready: state === 'allowed' || state === 'stopped', ...STATUS[state === 'allowed' && this.#use ? 'inUse' : state] }
  }

  pageStatus() {
    const state = this.#state()
    const { missing, words } = this.#readiness
    const apt = missing.length > 0 && usesApt(this.#deps.osRelease())
    return {
      state,
      notice: state === 'notAllowed' ? this.#notice : null,
      inUse: this.#use !== null,
      agentName: this.#use?.run.agentName ?? null,
      missing: apt ? missing : plainNames(missing),
      command: apt ? `sudo apt install ${missing.join(' ')}` : null,
      words,
    }
  }

  async check(ctx) {
    this.#readiness = await this.#checkReadiness(ctx)
    return this.pageStatus()
  }

  /** Opens the permission window and answers at once; the card asks again until the user has answered. */
  allow(ctx) {
    if (this.#state() === 'notAllowed') {
      const { allowPromptSeconds, answerMs } = this.#deps.limits
      this.#notice = null
      const program = this.#startSession(ctx, null, allowPromptSeconds)
      if (!program) {
        this.#notice = { kind: 'failed' }
        return this.pageStatus()
      }
      this.#asking = program
      this.#allowAnswered(ctx, program, program.next(allowPromptSeconds * 1000 + answerMs))
        .catch((error) => ctx.log(`allow: ${error.message}`))
    }
    return this.pageStatus()
  }

  async #allowAnswered(ctx, program, answer) {
    const { message, end } = await answer
    if (this.#asking !== program) return program.kill() // turned off or forgotten meanwhile
    this.#asking = null
    if (message?.event === 'started') {
      this.#save(ctx, { restoreToken: message.restoreToken, stopped: false })
      program.close() // the session was only there to get the permission
      ctx.log('allow: allowed')
      return
    }
    if (!end) program.kill()
    const reason = end?.reason ?? 'failed'
    ctx.log(`allow: not allowed (${reason}${end?.message ? `: ${end.message}` : ''})`)
    // A stop pressed during the warm-up: the permission was given and control was stopped.
    if (reason === 'stopped' && end.restoreToken) return this.#save(ctx, { restoreToken: end.restoreToken, stopped: true })
    this.#notice = reason === 'incomplete' ? { kind: reason, turnOn: end.turnOn } : { kind: NOTICES.includes(reason) ? reason : 'failed' }
    if (end?.restoreToken) await this.#forgetInStore(ctx, end.restoreToken)
  }

  /** The card's Stop. Stored first: whatever happens next, no agent gets back in before Resume. */
  stopControl(ctx) {
    if (this.#use) {
      this.#save(ctx, { ...this.#permission, stopped: true })
      this.#endUse('stopped')
      ctx.log('stop: the user stopped control')
    }
    return this.pageStatus()
  }

  resume(ctx) {
    if (this.#permission?.stopped) {
      this.#save(ctx, { ...this.#permission, stopped: false })
      ctx.log('resume')
    }
    return this.pageStatus()
  }

  async forget(ctx) {
    this.#endAsking()
    this.#endUse('forgotten')
    this.#notice = null
    await this.#discard(ctx, this.#permission?.restoreToken)
    return this.pageStatus()
  }

  // Looking and acting

  /** `{ picture }`, or `{ refused }`. */
  async view(ctx, run) {
    const done = await this.#perform(ctx, run, () => ({ do: 'view', path: newPicturePath(ctx) }))
    if (done.refused) return done
    const { command: { path: file }, answer: { width, height } } = done
    return { picture: { path: file, width, height } }
  }

  /** `{}`, or `{ refused }`. */
  async act(ctx, run, action) {
    const done = await this.#perform(ctx, run, () => {
      if (action.type !== 'keys') return { do: 'act', action }
      const { keysyms, unknown } = keysymsOf(action.keys)
      return keysyms
        ? { do: 'act', action: { type: 'keys', keysyms } } : { refused: refused('unknown_key', TEXT.unknownKey(unknown)) }
    })
    return done.refused ? done : {}
  }

  /**
   * One command of one run, after the ones before it: refused by the state, or sent to the session, which is opened
   * first when there is none. `{ refused }`, or `{ command, answer }`.
   */
  #perform(ctx, run, commandFor) {
    return this.#inTurn(async () => {
      if (!this.#running) throw new Error(TEXT.off)
      const state = this.#state()
      if (state !== 'allowed') return { refused: STATE_REFUSALS[state] }
      if (this.#use && this.#use.run.id !== run.id) return { refused: refused('in_use', TEXT.inUse(this.#use.run.agentName)) }
      const command = commandFor()
      if (command.refused) return command
      clearTimeout(this.#idle)
      const use = (this.#use ??= { run, program: null, started: false, cause: null, outcome: null })
      try {
        const done = (!use.program && await this.#open(ctx, use)) || await this.#send(ctx, use, command)
        if (done.failed) throw new Error(done.failed)
        return done
      } finally {
        if (this.#use === use) this.#armIdle()
      }
    })
  }

  #inTurn(work) {
    const done = this.#turn.then(work)
    this.#turn = done.catch(() => {})
    return done
  }

  /** Starts a session with the stored permission: null when it has started, else what the call gets. */
  async #open(ctx, use) {
    const { answerMs, toolPromptSeconds } = this.#deps.limits
    const program = this.#startSession(ctx, this.#permission.restoreToken, toolPromptSeconds)
    if (!program) return this.#sessionEnded(ctx, use, { reason: 'failed', message: NAME_NOT_ACCEPTED })
    use.program = program
    const first = use.program.next(answerMs)
    // Also between calls: a stop or a lock then is stored and shown at once.
    use.program.ended.then((end) => this.#sessionEnded(ctx, use, end))
      .catch((error) => ctx.log(`session: its end could not be stored (${error.code ?? error.name})`))
    const { message, end } = await first
    if (message?.event !== 'started') return this.#sessionEnded(ctx, use, end ?? this.#outOfTurn(use))
    use.started = true
    this.#save(ctx, { ...this.#permission, restoreToken: message.restoreToken })
    return null
  }

  async #send(ctx, use, command) {
    const id = ++this.#commands
    use.program.send({ id, ...command })
    const { message, end } = await use.program.next(this.#deps.limits.answerMs)
    if (message?.id !== id) return this.#sessionEnded(ctx, use, end ?? this.#outOfTurn(use))
    if (message.refused) return { refused: refused(message.refused, message.message) }
    return { command, answer: message }
  }

  #outOfTurn(use) {
    use.program.kill()
    return { reason: 'failed', message: 'the session program answered out of turn' }
  }

  /**
   * What the end of a run's session means, worked out once, whether or not a call is waiting for it: what is stored,
   * what the card shows, and what such a call gets (`{ refused }` or `{ failed }`).
   */
  #sessionEnded(ctx, use, end) {
    use.outcome ??= this.#conclude(ctx, use, end)
    return use.outcome
  }

  async #conclude(ctx, use, end) {
    if (this.#use === use) {
      this.#use = null
      clearTimeout(this.#idle)
    }
    if (use.cause) return ENDED_BY_US[use.cause]
    ctx.log(`session: ${end.reason}${end.message ? ` (${end.message})` : ''}`)
    if (end.reason === 'stopped') {
      // Stored before the call is answered. A stop during the warm-up comes with the start's new token.
      this.#save(ctx, { restoreToken: end.restoreToken ?? this.#permission.restoreToken, stopped: true })
      return { refused: STATE_REFUSALS.stopped }
    }
    if (!use.started && PERMISSION_USELESS.includes(end.reason)) {
      this.#notice = { kind: end.reason === 'screenGone' ? 'screenGone' : 'permissionGone' }
      await this.#discard(ctx, this.#permission.restoreToken, end.restoreToken)
      return { refused: STATE_REFUSALS.notAllowed }
    }
    if (end.restoreToken) this.#save(ctx, { ...this.#permission, restoreToken: end.restoreToken })
    if (end.reason === 'locked') return { refused: refused('locked', TEXT.locked) }
    return { failed: end.message ?? `the desktop session ended (${end.reason})` }
  }

  // Ending and forgetting

  /** A desktop that is not used for two minutes is given back: the top bar's sign means "in use". */
  #armIdle() {
    clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {
      const use = this.#use
      this.#use = null
      if (!use) return
      use.cause = 'idle'
      use.program?.close()
    }, this.#deps.limits.idleMs)
    this.#idle.unref()
  }

  /** Takes the desktop from the run that holds it and kills its session at once; `cause` answers a call in flight. */
  #endUse(cause) {
    const use = this.#use
    if (!use) return
    this.#use = null
    clearTimeout(this.#idle)
    use.cause = cause
    use.program?.kill()
  }

  #endAsking() {
    this.#asking?.kill()
    this.#asking = null
  }

  #save(ctx, record) {
    this.#permission = record
    writePermission(ctx, record)
  }

  /** Deletes the permission: from the desktop's store, then the record, also when the store does not answer. */
  async #discard(ctx, ...tokens) {
    this.#permission = null
    for (const token of new Set(tokens.filter(Boolean))) await this.#forgetInStore(ctx, token)
    if (!this.#permission) deletePermission(ctx) // unless a new one was given meanwhile
  }

  async #forgetInStore(ctx, restoreToken) {
    const { message, end } = await this.#job({ do: 'forget', restoreToken }, this.#deps.limits.forgetMs)
    if (message?.done !== true) {
      ctx.log(`forget: the desktop's permission store did not delete the permission (${message?.message ?? end?.message})`)
    }
  }

  // The session program

  /** A session program for this program's app id, or null when the app file cannot be written. */
  #startSession(ctx, restoreToken, promptSeconds) {
    try {
      ensureAppFile(this.#deps.env)
    } catch (error) {
      ctx.log(`app file: not written (${error.code ?? error.name})`)
      return null
    }
    return this.#run({ do: 'session', appId: APP_ID, restoreToken, promptSeconds })
  }

  #run(job) {
    return new DesktopProgram(this.#deps.command, job, { env: this.#deps.env, endMs: this.#deps.limits.endMs })
  }

  /** A job that answers once. */
  async #job(job, timeoutMs) {
    const program = this.#run(job)
    const answer = await program.next(timeoutMs)
    program.kill()
    return answer
  }

  /** Opens no window. What the node's environment says is asked first, without Python. */
  async #checkReadiness(ctx) {
    const { env, limits } = this.#deps
    const supported = env.XDG_SESSION_TYPE === 'wayland' && (env.XDG_CURRENT_DESKTOP ?? '').split(':').includes('GNOME')
      && Boolean(env.DBUS_SESSION_BUS_ADDRESS)
    if (!supported) return { supported, missing: [], words: ENGLISH_WORDS }
    const { message, end } = await this.#job({ do: 'check' }, limits.answerMs)
    if (end?.noProgram) return { supported, missing: WITHOUT_PYTHON, words: ENGLISH_WORDS }
    if (!message) {
      // The next Allow or call says what is wrong: a check that failed is not taken for a missing part.
      ctx.log(`check: ${end.message}`)
      return { supported, missing: [], words: ENGLISH_WORDS }
    }
    return { supported: message.supported === true, missing: message.missing, words: { ...ENGLISH_WORDS, ...message.words } }
  }
}

// ── Tools ────────────────────────────────────────────────────────────────────────────────────────────────────────

// AutoByteus has checked a call's arguments against the tool's declaration in extension.json: the types, the required
// fields, the choices and the ranges. What the declaration cannot say is checked here.

const answered = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })

const refusedAnswer = ({ reason, message }) => ({ isError: true, content: [{ type: 'text', text: message }], structuredContent: { reason } })

const invalid = (message) => refusedAnswer(refused('invalid_arguments', message))

/** One tool: the argument names it takes, what is wrong with their values, and what it does with them. */
const tool = (takes, handle, problem = () => null) => async (ctx, { run, arguments: input }) => {
  const unknown = Object.keys(input).find((name) => !takes.includes(name))
  const wrong = unknown === undefined ? problem(input) : TEXT.unknownArgument(unknown)
  return wrong ? invalid(wrong) : handle(ctx, run, input)
}

const desktopTools = (control) => {
  const action = (takes, actionOf, problem) => tool(takes, async (ctx, run, input) => {
    const done = await control.act(ctx, run, actionOf(input))
    return done.refused ? refusedAnswer(done.refused) : answered({ done: true })
  }, problem)
  return Object.freeze({
    view_desktop: tool([], async (ctx, run) => {
      const done = await control.view(ctx, run)
      return done.refused ? refusedAnswer(done.refused) : answered(done.picture)
    }),
    click_on_desktop: action(['x', 'y', 'button', 'count'],
      ({ x, y, button = 'left', count = 1 }) => ({ type: 'click', x, y, button, count })),
    drag_on_desktop: action(['x', 'y', 'toX', 'toY'], ({ x, y, toX, toY }) => ({ type: 'drag', x, y, toX, toY })),
    scroll_on_desktop: action(['x', 'y', 'direction', 'steps'],
      ({ x, y, direction, steps = DEFAULT_SCROLL_STEPS }) => ({ type: 'scroll', x, y, direction, steps })),
    type_on_desktop: action(['text', 'terminal'], ({ text, terminal = false }) => ({ type: 'type', text, terminal }),
      ({ text }) => (text && text.length <= MAX_TEXT_LENGTH ? null : TEXT.textLength)),
    press_keys_on_desktop: action(['keys'], ({ keys }) => ({ type: 'keys', keys: keys.trim() }),
      ({ keys }) => (keys.trim() ? null : TEXT.noKeys)),
  })
}

// ── The contract object ──────────────────────────────────────────────────────────────────────────────────────────

const readOsRelease = () => {
  try {
    return fs.readFileSync('/etc/os-release', 'utf8')
  } catch {
    return ''
  }
}

/** The server part; the arguments are what a test replaces. */
export const createPart = ({
  command = ['/usr/bin/python3', '-I', '-B', PROGRAM], env = process.env, limits = LIMITS, osRelease = readOsRelease,
} = {}) => {
  const control = new Control({ command, env, limits, osRelease })
  return {
    install: async (ctx) => ctx.log('install: nothing to download; Desktop Control uses what this computer has'),
    start: (ctx) => control.start(ctx),
    status: async () => control.partStatus(),
    stop: (ctx, options) => control.stop(ctx, options),
    agentTools: desktopTools(control),
    actions: {
      status: async () => control.pageStatus(),
      allow: async (ctx) => control.allow(ctx),
      stop: async (ctx) => control.stopControl(ctx),
      resume: async (ctx) => control.resume(ctx),
      forget: (ctx) => control.forget(ctx),
      check: (ctx) => control.check(ctx),
    },
  }
}

export default createPart()
