// Voice Input · extension contract §4. One module per package load, one provider per node.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import fs from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setImmediate } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'

export const VERSION = '0.4.1'
const MANIFEST = `https://github.com/AutoByteus/autobyteus-voice-runtime/releases/download/v${VERSION}/voice-input-runtime-manifest.json`
const MAX_WAV = 25 * 1024 * 1024
const canBuild = ctx => ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64'].includes(ctx.platform)
const badAddress = 'Enter an address that starts with https:// or http://.'
const windows = process.platform === 'win32'

async function read(ctx, file) {
  try { return JSON.parse(await fs.readFile(path.join(ctx.dir, file), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function write(ctx, file, value, signal) {
  const name = path.join(ctx.dir, file), temp = name + '.new'
  await fs.writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
  signal.throwIfAborted()
  await fs.rename(temp, name)
}

// Settings · C-1. These decisions are made before anything contacts an endpoint.
const loadSettings = ctx => read(ctx, 'settings.json')
const saveSettings = (ctx, value, signal) => write(ctx, 'settings.json', value, signal)
const key = () => randomBytes(32).toString('base64url')
const privateHosts = new BlockList()
for (const [ip, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]]) {
  privateHosts.addSubnet(ip, bits)
}
privateHosts.addAddress('::1', 'ipv6')
privateHosts.addSubnet('fc00::', 7, 'ipv6')

async function endpoint(input, saved, signal) {
  const raw = typeof input.url === 'string' ? input.url.trim() : ''
  const url = URL.parse(raw)
  if (!/^https?:\/\/[^/\s]+/i.test(raw) || !url || url.username || url.password || url.search || url.hash) throw new Error(badAddress)
  if (url.protocol === 'http:') {
    const name = url.hostname.replace(/^\[|\]$/g, '')
    const ips = isIP(name) ? [{ address: name }] : await new Promise(resolve => {
      const cancel = () => resolve([])
      signal.addEventListener('abort', cancel, { once: true })
      lookup(name, { all: true }).then(resolve, cancel).finally(() => signal.removeEventListener('abort', cancel))
    })
    if (!ips.length || !ips.every(({ address }) => privateHosts.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'))) {
      throw new Error('Plain http is only for private network addresses: use https.')
    }
  }
  const keep = saved?.kind === 'endpoint' && new URL(saved.url).origin === url.origin
  const apiKey = input.apiKey === undefined ? (keep ? saved.apiKey : null) : input.apiKey?.trim() || null
  if (apiKey && /[^\x21-\x7e]/.test(apiKey)) throw new Error('Enter a valid API key.')
  const base = raw.replace(/\/+$/, '')
  const normalized = /\/v1\/*$/.test(url.pathname) ? base.slice(0, -3).replace(/\/+$/, '') : base
  return { kind: 'endpoint', url: normalized, apiKey, model: input.model?.trim() || null }
}
function providerView(provider) {
  if (!provider) return null
  const { kind, sharing } = provider
  if (kind === 'endpoint') return { kind, url: provider.url, model: provider.model, hasApiKey: Boolean(provider.apiKey) }
  const addresses = sharing?.port ? Object.values(networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4' && !n.internal).map(n => `http://${n.address}:${sharing.port}`) : []
  return { kind, sharing: sharing && { port: sharing.port, addresses } }
}

// Server files · C-1b. Overlay replaces the small program, never its venv or model.
const runtimeDir = ctx => path.join(ctx.dir, 'runtime')
const modelDir = (ctx, record) => path.join(ctx.dir, 'models', record.modelId)
const entry = (ctx, record) => path.join(runtimeDir(ctx), record.entrypoint)
const modelArgs = (ctx, record) => ['--backend', record.backendKind, '--model-path', modelDir(ctx, record)]
const installation = ctx => read(ctx, 'installation.json')
const publish = (ctx, record, signal) => write(ctx, 'installation.json', record, signal)
async function download(url, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`The download returned HTTP ${response.status}.`)
  return Buffer.from(await response.arrayBuffer())
}

/** Unpacks a .tar.gz (files and folders only; GNU and PAX long names) into `target`; any other entry is refused. */
async function unpackTarGz(bytes, target, signal) {
  const tar = gunzipSync(bytes)
  const field = (header, start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '')
  // During Update the old launcher may need to serve again. Publish new imports before their callers.
  const entries = []
  let longName = null
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const size = parseInt(field(header, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const body = tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') { longName = body.toString('utf8').replace(/\0.*$/s, ''); continue }
    if (type === 'x') { longName = body.toString('utf8').match(/\d+ path=([^\n]*)\n/)?.[1] ?? longName; continue }
    if (type === 'g') continue
    const prefix = field(header, 345, 155)
    const name = longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100))
    longName = null
    const relative = path.normalize(name)
    if (relative === '.' || relative === `.${path.sep}`) continue
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error(`The runtime archive holds an unsafe path: ${name}`)
    const destination = path.join(target, relative)
    if (type === '5') continue
    if (type !== '0' && type !== '7') throw new Error(`The runtime archive holds an entry of type ${type}: ${name}`)
    entries.push({ destination, body, header, order: relative.startsWith('bin' + path.sep) ? 2 : relative === 'voice_input_worker.py' ? 1 : 0 })
  }
  for (const { destination, body, header } of entries.sort((a, b) => a.order - b.order)) {
    signal.throwIfAborted()
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(destination + '.new', body)
    if (process.platform !== 'win32') await fs.chmod(destination + '.new', parseInt(field(header, 100, 8).trim() || '644', 8) & 0o777)
    await fs.rename(destination + '.new', destination)
  }
}

async function overlay(ctx, signal) {
  const manifest = JSON.parse(await download(process.env.AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL?.trim() || MANIFEST, signal))
  const asset = manifest.assets.find(a => a.platform + '-' + a.arch === ctx.platform)
  if (!asset || manifest.runtimeVersion !== VERSION) throw new Error(`No transcription server ${VERSION} for ${ctx.platform}.`)
  const archive = await download(asset.url, signal)
  signal.throwIfAborted()
  if (createHash('sha256').update(archive).digest('hex') !== asset.sha256) throw new Error('The runtime download does not match its checksum.')
  await unpackTarGz(archive, runtimeDir(ctx), signal)
  signal.throwIfAborted()
  const record = { runtimeVersion: VERSION, backendKind: asset.backendKind, entrypoint: asset.entrypoint, modelId: asset.model.id }
  if (!windows) await fs.chmod(entry(ctx, record), 0o755)
  return { record, model: asset.model }
}

// Both launchers use stdin as the parent lifeline. Never recover a PID from disk.
function launch(file, args, apiKey, detached = false) {
  const env = { ...process.env }
  delete env.AUTOBYTEUS_TRANSCRIPTION_API_KEY
  if (apiKey) env.AUTOBYTEUS_TRANSCRIPTION_API_KEY = apiKey
  const options = { env, windowsHide: true, detached: detached && !windows }
  if (!windows) return spawn(file, args, options)
  const line = [file, ...args].map(s => '"' + String(s).replaceAll('"', '') + '"').join(' ')
  return spawn('cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { ...options, windowsVerbatimArguments: true })
}
function killTree(child, force = false) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else {
    try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM') }
    catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}
async function prepare(ctx, signal) {
  const { record, model } = await overlay(ctx, signal)
  signal.throwIfAborted()
  const child = launch(entry(ctx, record), ['prepare', ...modelArgs(ctx, record), '--model-source-repo', model.sourceRepo,
    ...(model.sourceRevision ? ['--model-source-revision', model.sourceRevision] : []),
    '--lock-file', path.join(ctx.dir, 'prepare.lock')], null, true)
  let last, timer
  child.stdout.resume()
  createInterface({ input: child.stderr }).on('line', line => { if (line.trim()) last = line.trim() })
  const cancel = () => { killTree(child); timer = setTimeout(() => killTree(child, true), 2000) }
  signal.addEventListener('abort', cancel)
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', code => code === 0 ? resolve() : reject(new Error(last || 'Model preparation failed.')))
    })
  } finally { signal.removeEventListener('abort', cancel); clearTimeout(timer) }
  signal.throwIfAborted()
  await fs.access(modelDir(ctx, record))
  await publish(ctx, record, signal)
  return record
}

// Server process · C-2. The start signal expires at listening. The handle owns the live process.
function startServer(ctx, record, sharing, signal) {
  signal.throwIfAborted()
  const child = launch(entry(ctx, record), ['serve-http', ...modelArgs(ctx, record),
    '--host', sharing ? '0.0.0.0' : '127.0.0.1', '--port', String(sharing?.port || 0)], sharing?.apiKey)
  let lastLine = '', requested = false, timer
  const ended = new Promise(resolve => {
    child.once('error', error => { lastLine = error.message })
    child.once('close', code => { clearTimeout(timer); resolve({ requested, lastLine: lastLine || `exit ${code}` }) })
  })
  const stop = () => {
    if (!requested) {
      requested = true
      if (!windows) child.kill('SIGTERM')
      child.stdin.end()
      timer = setTimeout(() => windows ? killTree(child) : child.kill('SIGKILL'), 4000)
    }
    return ended
  }
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', stop, { once: true })
    createInterface({ input: child.stderr }).on('line', line => {
      if (sharing && line.includes(sharing.apiKey)) return
      if (line.startsWith('{"type": "request"') || line.startsWith('{"type":"request"')) ctx.log(line)
      else if (line.trim()) lastLine = line.trim()
    })
    createInterface({ input: child.stdout }).once('line', line => {
      if (requested) return
      let info
      try { info = JSON.parse(line) } catch {}
      if (info?.type !== 'listening' || !Number.isInteger(info.port) || info.port < 1 || info.port > 65535) {
        lastLine = 'Invalid transcription server reply.'
        return stop()
      }
      signal.removeEventListener('abort', stop)
      resolve({ port: info.port, ended, stop })
    })
    ended.then(report => {
      signal.removeEventListener('abort', stop)
      reject(new Error(signal.aborted ? 'aborted' : report.lastLine))
    })
  })
}

// Transcription client · C-3. Average each source interval into one 16 kHz sample.
class TranscriptionError extends Error {
  constructor(cause, message) { super(message, { cause }) }
}
const tooLarge = () => new TranscriptionError('too-large', 'The recording is too long for the transcription server.')
async function monoWav(bytes, signal) {
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected WAV bytes.')
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = i => b.toString('latin1', i, i + 4)
  const invalid = new Error('Expected a mono PCM16 WAV recording.')
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw invalid
  let rate
  for (let i = 12; i + 8 <= b.length;) {
    const name = tag(i), length = b.readUInt32LE(i + 4), start = i + 8
    if (start + length > b.length) throw invalid
    i = start + length + (length % 2)
    if (name === 'fmt ' && length >= 16) {
      if (b.readUInt16LE(start) !== 1 || b.readUInt16LE(start + 2) !== 1 || b.readUInt16LE(start + 14) !== 16) throw invalid
      rate = b.readUInt32LE(start + 4)
    }
    if (name !== 'data') continue
    if (!rate || length % 2) throw invalid
    const frames = Math.round(length / 2 * 16000 / rate)
    if (44 + frames * 2 > MAX_WAV) throw tooLarge()
    const out = Buffer.alloc(44 + frames * 2)
    out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8)
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
    out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32)
    out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(frames * 2, 40)
    if (rate === 16000) b.copy(out, 44, start, start + length)
    else for (let j = 0; j < frames; j++) {
      if (j % 65536 === 0) await setImmediate(undefined, { signal })
      const first = Math.floor(j * rate / 16000)
      const end = Math.min(length / 2, Math.max(first + 1, Math.floor((j + 1) * rate / 16000)))
      let sum = 0
      for (let k = first; k < end; k++) sum += b.readInt16LE(start + k * 2)
      out.writeInt16LE(Math.round(sum / (end - first)), 44 + j * 2)
    }
    return out
  }
  throw invalid
}
const headers = p => p.apiKey ? { Authorization: 'Bearer ' + p.apiKey } : {}
const refused = 'The transcription server refused the key.'
const unreachable = host => `The transcription server at ${host} cannot be reached.`
async function probe(p, signal) {
  try {
    const response = await fetch(p.url + '/v1/models', { headers: headers(p), redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) })
    response.body?.cancel().catch(() => {})
    return response.status
  } catch { return 0 }
}
async function send(p, bytes, language, signal) {
  const form = new FormData()
  form.append('file', new Blob([await monoWav(bytes, signal)], { type: 'audio/wav' }), 'recording.wav')
  if (p.model) form.append('model', p.model)
  if (language !== 'auto') form.append('language', language)
  form.append('response_format', 'json')
  let response, body
  try {
    response = await fetch(p.url + '/v1/audio/transcriptions', { method: 'POST', headers: headers(p), body: form,
      redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]) })
    body = await response.json().catch(error => { if (!(error instanceof SyntaxError)) throw error })
  } catch { throw new TranscriptionError('unreachable', unreachable(new URL(p.url).host)) }
  const n = response.status
  if (n === 401 || n === 403) throw new TranscriptionError('key-refused', refused)
  if (n === 413) throw tooLarge()
  if (n === 429 || n === 503) throw new TranscriptionError('busy', 'The transcription server is busy: try again.')
  if (n !== 200 || typeof body?.text !== 'string') {
    const reason = body?.error?.message
    const safe = typeof reason === 'string' && !(p.apiKey && reason.includes(p.apiKey))
    throw new TranscriptionError('failed', safe && reason || `The transcription server failed (HTTP ${n}).`)
  }
  if (p.apiKey && [body.text, body.language].some(s => typeof s === 'string' && s.includes(p.apiKey))) {
    throw new TranscriptionError('failed', 'Invalid transcription server reply.')
  }
  const text = body.text.trim()
  return { text, noSpeech: !text, detectedLanguage: typeof body.language === 'string' ? body.language : null }
}

// Provider · the current work signal and the listening server handle have independent lives.
let settings = { language: 'auto', provider: null }, prepared, work, life, status
let tasks = Promise.resolve(), writes = Promise.resolve(), lastRestart = 0, checkedAt = 0, checking
const state = (code, message, fields = {}, phase = 'notReady') => ({
  ready: phase === 'ready' || code === 'loading', state: phase, reason: { code, ...fields }, message,
})
const unchosen = ctx => canBuild(ctx) ? state('none-chosen', 'Choose a transcription provider.')
  : state('enter-server', 'Enter the address of a transcription server.')
const loading = () => state('loading', 'Getting ready: the speech model is loading.', {}, 'gettingReady')
const preparing = () => state('preparing', 'Downloading the transcription server and speech model, up to 1.8 GB. This happens once and takes a few minutes.', {}, 'gettingReady')
const hostOf = p => new URL(p.url).host
function answer(p, n) {
  const host = hostOf(p)
  if (n === 200 || n === 404) return state('ready-server', `Recordings go to ${host}.`, { host }, 'ready')
  if (n === 401 || n === 403) return state('key-refused', refused)
  if (!n) return state('unreachable', unreachable(host), { host })
  return state('server-answered', `The transcription server answered HTTP ${n}.`, { httpStatus: n })
}
function remember(result) { status = result; checkedAt = Date.now() }
function check(p, signal) {
  if (!checking) {
    const started = status
    checking = probe(p, signal).then(n => {
      if (signal.aborted) return
      checking = null
      if (status === started) remember(answer(p, n))
    })
  }
  return checking
}
function serialize(action) {
  const result = writes.then(action)
  writes = result.catch(() => {})
  return result
}
async function persist(ctx, next, signal) {
  signal.throwIfAborted()
  await saveSettings(ctx, next, signal)
  signal.throwIfAborted()
  settings = next
}
function clearWork() {
  work?.abort()
  tasks = Promise.all([tasks, life?.stop(), checking]).then(() => {})
  work = life = checking = null
  checkedAt = 0
  return tasks
}
function takeWork() {
  const previous = clearWork()
  work = new AbortController()
  return { previous, signal: work.signal }
}
function begin(ctx) {
  const { previous, signal } = takeWork(), p = settings.provider
  if (!p) { status = unchosen(ctx); return }
  if (p.kind === 'endpoint') {
    status = state('checking', `Checking ${hostOf(p)}…`, { host: hostOf(p) }, 'gettingReady')
    tasks = previous.then(() => signal.aborted ? undefined : check(p, signal))
    return
  }
  status = prepared ? loading() : preparing()
  tasks = previous.then(async () => {
    if (signal.aborted) return
    if (!prepared) {
      const record = await prepare(ctx, signal)
      signal.throwIfAborted()
      prepared = record
      status = loading()
    }
    const server = await startServer(ctx, prepared, p.sharing, signal)
    if (signal.aborted) return server.stop()
    life = server
    server.ended.then(({ requested, lastLine }) => {
      if (requested || server !== life) return
      life = null
      if (Date.now() - lastRestart > 600000) { lastRestart = Date.now(); begin(ctx) }
      else status = state('server-stopped', `The transcription server stopped: ${lastLine.replace(/\.$/, '')}.`)
    })
    if (p.sharing?.port === 0) {
      await serialize(() => persist(ctx, { ...settings, provider: { ...p, sharing: { ...p.sharing, port: server.port } } }, signal))
    }
    if (server === life) status = state('ready-here', 'Recordings are transcribed on this node.', {}, 'ready')
  }).catch(async error => {
    if (signal.aborted) return
    const reason = error.message.replace(/^Voice Input worker could not start the transcription server: /, '').replace(/\.$/, '') + '.'
    const port = p.sharing?.port
    if (!prepared) status = state('prepare-failed', 'The download did not finish: ' + reason)
    else if (port && reason.includes(`port ${port} is in use`)) status = state('port-in-use', 'The transcription server could not start: ' + reason, { port })
    else status = state('start-failed', 'The transcription server could not start: ' + reason)
    const failed = life
    life = null
    await failed?.stop()
  })
}
async function start(ctx) {
  const { previous, signal } = takeWork()
  lastRestart = 0
  await previous
  const [saved, record] = await Promise.all([loadSettings(ctx), installation(ctx)])
  if (signal.aborted) return
  settings = saved ?? { language: 'auto', provider: null }
  prepared = record
  begin(ctx)
}
async function stop() {
  await Promise.all([clearWork(), writes])
  status = null
}
function view(ctx) {
  return { language: settings.language, provider: providerView(settings.provider), status: status ?? unchosen(ctx),
    builtIn: { available: canBuild(ctx), prepared: prepared ? { runtimeVersion: prepared.runtimeVersion, modelId: prepared.modelId } : null } }
}
async function current(ctx) {
  if (work && settings.provider?.kind === 'endpoint' && checkedAt && Date.now() - checkedAt > 30000) await check(settings.provider, work.signal)
  return view(ctx)
}
async function change(ctx, action, input = {}) {
  const p = settings.provider
  const signal = work?.signal
  if (!signal) throw new Error('Voice Input is off.')
  if (action === 'language') {
    if (!['auto', 'en', 'zh'].includes(input.language)) throw new Error('The language must be auto, en or zh.')
    await persist(ctx, { ...settings, language: input.language }, signal)
    return view(ctx)
  }
  let provider
  if (action === 'provider') {
    if (input.kind === 'endpoint') provider = await endpoint(input, p, signal)
    else if (input.kind === 'built-in') {
      if (!canBuild(ctx)) throw new Error('This node has no build of the transcription server.')
      if (p?.kind === 'built-in' && status.state !== 'notReady') return view(ctx)
      provider = { kind: 'built-in', sharing: p?.sharing ?? null }
    } else throw new Error('Choose a transcription provider.')
  } else {
    if (p?.kind !== 'built-in' || !prepared) throw new Error('Prepare the built-in server first.')
    if (action === 'newKey' && !p.sharing) throw new Error('Sharing is off.')
    if (action === 'sharing' && input.on === Boolean(p.sharing)) return view(ctx)
    if (action === 'sharing' && typeof input.on !== 'boolean') throw new Error('Choose whether to share.')
    const on = action === 'newKey' || input.on
    provider = { ...p, sharing: on ? { port: p.sharing?.port ?? 0, apiKey: key() } : null }
  }
  await persist(ctx, { ...settings, provider }, signal)
  begin(ctx)
  return view(ctx)
}
async function transcribe(bytes) {
  if (!bytes?.length) throw new Error('transcribe needs the WAV recording.')
  const { provider: p, language } = settings
  const signal = work?.signal
  if (!signal || !p) throw new Error(status?.message ?? 'Choose a transcription provider.')
  if (p.kind === 'built-in') {
    if (status.reason.code === 'loading') await tasks
    signal.throwIfAborted()
    if (!life) throw new Error(status.message)
    const result = await send({ url: 'http://127.0.0.1:' + life.port, apiKey: p.sharing?.apiKey }, bytes, language, signal)
    signal.throwIfAborted()
    return result
  }
  try {
    const result = await send(p, bytes, language, signal)
    signal.throwIfAborted()
    remember(answer(p, 200))
    return result
  } catch (error) {
    if (!signal.aborted && ['unreachable', 'key-refused'].includes(error.cause)) {
      remember(answer(p, error.cause === 'unreachable' ? 0 : 401))
      void check(p, signal)
    }
    throw error
  }
}

// Update · refresh the installed program. Only the 1.0 carry-over changes settings and folders.
async function install(ctx) {
  const { previous, signal } = takeWork()
  try {
    await previous
    const installed = await installation(ctx)
    if (!installed) return
    const saved = await loadSettings(ctx), carryOver = !saved || !Object.hasOwn(saved, 'provider')
    if (!carryOver && installed.runtimeVersion === VERSION) return
    signal.throwIfAborted()
    ctx.progress({ message: 'Updating the transcription server and keeping the speech model.', percent: null })
    await prepare(ctx, signal)
    if (!carryOver) return
    for (const dir of ['temp', 'downloads']) await fs.rm(path.join(ctx.dir, dir), { recursive: true, force: true })
    await saveSettings(ctx, { language: saved?.language ?? 'auto', provider: { kind: 'built-in', sharing: null } }, signal)
  } finally { if (work?.signal === signal) work = null }
}

// The extension contract. Only revealApiKey returns a secret.
export default {
  install, start, stop,
  async status(ctx) {
    const { ready, message } = (await current(ctx)).status
    return { ready, message }
  },
  actions: {
    transcribe: (_ctx, input) => transcribe(input.bytes),
    getSettings: current,
    setLanguage: (ctx, input) => serialize(() => change(ctx, 'language', input.json)),
    setProvider: (ctx, input) => serialize(() => change(ctx, 'provider', input.json)),
    setSharing: (ctx, input) => serialize(() => change(ctx, 'sharing', input.json)),
    newApiKey: ctx => serialize(() => change(ctx, 'newKey')),
    async revealApiKey() {
      const p = settings.provider
      return { apiKey: p?.apiKey ?? p?.sharing?.apiKey ?? null }
    },
  },
}
