// C-1..7 through the real part, a small launcher archive, and a loopback-only endpoint.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test, before, after, beforeEach, afterEach } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { packTarGz } from '../scripts/lib/tar-gz.mjs'
import { VERSION } from '../voice-input/server/index.mjs'

const previousRuntime = 'previous-runtime'

const launcher = `#!/usr/bin/env node
const fs = require('node:fs'), http = require('node:http')
const args = process.argv.slice(2)
const arg = name => args[args.indexOf(name) + 1]
const log = x => fs.appendFileSync(process.env.TEST_EVENTS, x + '\\n')
if (args[0] === 'prepare') {
  if (!arg('--lock-file').endsWith('prepare.lock')) process.exit(2)
  log('prepare')
  if (process.env.TEST_PREPARE_FAIL) { console.error('Preparation failed.'); process.exit(1) }
  if (process.env.TEST_PAUSE) {
    console.error('{"type":"waiting-for-lock"}')
    setInterval(() => {}, 100)
  } else fs.mkdirSync(arg('--model-path'), { recursive: true })
} else {
  const key = process.env.AUTOBYTEUS_TRANSCRIPTION_API_KEY
  if (args[0] !== 'serve-http' || (arg('--host') === '0.0.0.0') !== Boolean(key) || args.includes(key)) process.exit(2)
  const server = http.createServer((req, res) => {
    req.resume()
    if (key && req.headers.authorization !== 'Bearer ' + key) res.writeHead(401)
    res.end(JSON.stringify({text: ' heard ', language: 'en'}))
  })
  server.on('error', () => { console.error('port ' + arg('--port') + ' is in use by another program.'); process.exit(1) })
  if (process.env.TEST_FAIL) { console.error('Could not load.'); process.exit(1) }
  log('start')
  process.stdin.resume().on('end', () => process.exit(0))
  setTimeout(() => server.listen(Number(arg('--port')), '127.0.0.1', () => {
    log('up')
    console.log(JSON.stringify({type: 'listening', port: server.address().port}))
    if (process.env.TEST_CRASH) setTimeout(() => { console.error('Model crashed.'); process.exit(1) }, 100)
  }), Number(process.env.TEST_LOAD_MS ?? 100))
}
`
const archive = packTarGz([{ name: 'bin/voice-input-worker', data: Buffer.from(launcher) }])
const sha = createHash('sha256').update(archive).digest('hex')
const api = http.createServer(async (req, res) => {
  if (req.url === '/manifest') return res.end(JSON.stringify({runtimeVersion:VERSION, assets:[{
    platform:'darwin', arch:'arm64', entrypoint:'bin/voice-input-worker', backendKind:'mlx',
    model:{id:'sample',sourceRepo:'test/sample'}, url:base+'/archive', sha256:checksum,
  }]}))
  if (req.url === '/archive') return res.end(archive)
  const buffers = []
  for await (const chunk of req) buffers.push(chunk)
  calls.push({url:req.url, auth:req.headers.authorization, data:Buffer.concat(buffers)})
  if (req.url.startsWith('/slow')) return
  const models = req.url.endsWith('/models')
  res.writeHead(models ? checkCode : code)
  res.end(JSON.stringify(models ? {} : reply))
})
let part, ctx, base, calls, checksum, checkCode, code, reply, logs, serial = 0
const json = file => fs.readFile(path.join(ctx.dir, file), 'utf8').then(JSON.parse)
const put = (file, value) => fs.writeFile(path.join(ctx.dir, file), JSON.stringify(value))
const events = () => fs.readFile(process.env.TEST_EVENTS, 'utf8').catch(() => '')
const act = (name, json) => part.actions[name](ctx, { json })
const view = () => act('getSettings')
const builtIn = () => act('setProvider', { kind:'built-in' })
const endpoint = (url = base, extra = {}) => act('setProvider', { kind:'endpoint', url, ...extra })
const send = (bytes = wav()) => part.actions.transcribe(ctx, { bytes })
async function until(condition) {
  const end = Date.now() + 6000
  while (!(await condition())) {
    if (Date.now() > end) assert.fail(JSON.stringify(await view()))
    await delay(15)
  }
}
const reach = reason => until(async () => (await view()).status.reason.code === reason)

function wav(rate = 16000, frames = 8000) {
  const data = Buffer.alloc(44 + 2 * frames)
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(2 * frames, 40)
  data.writeInt16LE(300, 44)
  return data
}
before(async () => {
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + api.address().port
  process.env.AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL = base + '/manifest'
})
after(() => { api.close(); api.closeAllConnections(); delete process.env.AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL })
beforeEach(async () => {
  part = (await import('../voice-input/server/index.mjs?n=' + ++serial)).default
  calls = []; logs = []; checksum = sha; code = checkCode = 200; reply = {text:' hi '}
  ctx = {dir:await fs.mkdtemp(path.join(os.tmpdir(),'speech-')), platform:'darwin-arm64', log:x => logs.push(x), progress() {}}
  process.env.TEST_EVENTS = path.join(ctx.dir, 'events')
  await part.start(ctx)
})
afterEach(async () => {
  await part.stop(ctx)
  await fs.rm(ctx.dir, {recursive:true,force:true})
  for (const k of ['TEST_PAUSE','TEST_PREPARE_FAIL','TEST_CRASH','TEST_FAIL','TEST_LOAD_MS','TEST_EVENTS']) delete process.env[k]
})

test('Auto describes language detection in both locales and the HTML fallback', async () => {
  const settings = await fs.readFile('voice-input/ui/settings.js', 'utf8')
  const html = await fs.readFile('voice-input/ui/index.html', 'utf8')
  const english = 'Auto (detects the language)'
  assert.equal(settings.match(/\ben:\s*\{.*?\bauto:\s*'([^']+)'/s)?.[1], english)
  assert.equal(settings.match(/'zh-CN':\s*\{.*?\bauto:\s*'([^']+)'/s)?.[1], '自动（识别语言）')
  assert.ok(html.includes(`<option value="auto" data-i18n="auto">${english}</option>`))
  for (const source of [settings, html]) assert.doesNotMatch(source, /English or Chinese|英文或中文/i)
})

test('fresh install is empty; no-build node can use another server', async () => {
  await part.install(ctx)
  assert.deepEqual(await fs.readdir(ctx.dir), [])
  await reach('none-chosen')
  ctx.platform='linux-arm64'
  await part.start(ctx)
  await reach('enter-server')
  await assert.rejects(builtIn(), /no build/)
  await assert.rejects(act('setLanguage',{language:'de'}), /language/)
  await assert.rejects(send(null), /WAV/)
  assert.equal((await endpoint()).status.reason.code, 'checking')
  await reach('ready-server')
  assert.equal((await view()).builtIn.available, false)
})

test('URL and secret boundary, owner readback and save across origins', async () => {
  await assert.rejects(endpoint('http://8.8.8.8'), /private network/)
  await assert.rejects(endpoint('file:///test'), /Enter an address/)
  const v = await endpoint(' '+base+'/v1/ ', {apiKey:'sample-credential'})
  assert.equal(v.provider.url,base)
  assert.equal(v.provider.hasApiKey,true)
  assert.ok(!JSON.stringify(v).includes('sample-credential'))
  await reach('ready-server')
  assert.equal(calls[0].auth,'Bearer sample-credential')
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(ctx.dir,'settings.json'))).mode & 0o777,0o600)
  await endpoint(base+'/same')
  assert.equal((await act('revealApiKey')).apiKey,'sample-credential')
  await endpoint(base.replace('127.0.0.1','localhost'))
  assert.equal((await json('settings.json')).provider.apiKey,null)
  await endpoint(base,{apiKey:'sample-credential'})
  await endpoint(base,{apiKey:null})
  assert.equal((await view()).provider.hasApiKey,false)
  assert.ok(!logs.join('').includes('sample-credential'))
})

test('same endpoint check, 404, refusal and stale checks', async () => {
  await endpoint(base+'/slow')
  await until(() => calls.length)
  checkCode=401
  await endpoint()
  await reach('key-refused')
  checkCode=404
  await endpoint()
  await reach('ready-server')
  checkCode=500
  await endpoint()
  await reach('server-answered')
  assert.equal((await view()).status.reason.httpStatus,500)
  await endpoint(base+'/slow')
  await reach('unreachable')
  assert.equal((await part.status(ctx)).ready,false)
  assert.equal((await view()).provider.url,base+'/slow')
})

test('multipart 16/48 kHz, model, language, silence and failures', async () => {
  await endpoint(base,{model:'fixture',apiKey:'test-value'})
  await reach('ready-server')
  assert.deepEqual(await send(), {text:'hi',detectedLanguage:null,noSpeech:false})
  assert.equal(calls.at(-1).data.includes('name="language"'),false)
  await act('setLanguage',{language:'zh'})
  reply={text:' ',language:'zh'}
  assert.equal((await send(wav(48000,24000))).noSpeech,true)
  const {data,auth} = calls.at(-1)
  assert.equal(auth,'Bearer test-value')
  for (const field of ['zh','fixture','json']) assert.ok(data.includes('\r\n\r\n'+field+'\r\n'))
  const start = data.indexOf('RIFF')
  assert.equal(data.readUInt32LE(start+24),16000)
  assert.equal(data.readUInt32LE(start+40),16000)
  assert.equal(data.readInt16LE(start+44),100)
  const count = calls.length
  await assert.rejects(send(wav(16000,13107200)), /too long/)
  assert.equal(calls.length,count)
  reply={error:{message:'Unknown model'}}
  for (const [status, message] of [[400,/Unknown model/],[413,/too long/],[429,/busy/],[503,/busy/],[403,/refused/]]) {
    code=status
    if (code===403) checkCode=403
    await assert.rejects(send(),message)
  }
  await reach('key-refused')
  assert.equal((await json('settings.json')).provider.model,'fixture')
})

test('built-in: download only on choice; Try again is inert during preparation, start and listening', async () => {
  assert.equal((await builtIn()).status.reason.code,'preparing')
  await builtIn()
  await reach('loading')
  assert.equal((await part.status(ctx)).ready,true)
  await builtIn()
  assert.equal((await send()).text,'heard')
  await builtIn()
  assert.equal(await events(),'prepare\nstart\nup\n')
  await endpoint()
  await reach('ready-server')
  assert.equal((await view()).builtIn.prepared.modelId,'sample')
  await builtIn()
  await reach('ready-here')
  assert.equal(await events(),'prepare\nstart\nup\nstart\nup\n')
})

test('checksum and startup failures can be retried', async () => {
  checksum='wrong'
  await builtIn()
  await reach('prepare-failed')
  checksum=sha
  process.env.TEST_FAIL='yes'
  await builtIn()
  await reach('start-failed')
  delete process.env.TEST_FAIL
  await builtIn()
  await reach('ready-here')
})

test('sharing saves actual port, new key keeps port, switching off forgets both', async () => {
  await builtIn()
  await reach('ready-here')
  await act('setSharing',{on:true})
  await reach('ready-here')
  const {port,apiKey} = (await json('settings.json')).provider.sharing
  assert.ok(port > 0 && apiKey.length >= 40)
  assert.equal((await send()).text,'heard')
  assert.ok(!JSON.stringify(await view()).includes(apiKey))
  await act('newApiKey')
  await reach('ready-here')
  const next = (await json('settings.json')).provider.sharing
  assert.equal(next.port,port)
  assert.notEqual(next.apiKey,apiKey)
  assert.equal((await fetch('http://127.0.0.1:'+port, {headers:{Authorization:'Bearer '+apiKey}})).status,401)
  await act('setSharing',{on:false})
  await reach('ready-here')
  assert.equal((await json('settings.json')).provider.sharing,null)
  await assert.rejects(act('newApiKey'), /off/)
})

test('unexpected end after Try again restarts just once; retry revives a stopped server', async () => {
  process.env.TEST_CRASH='yes'
  await builtIn()
  await reach('ready-here')
  await builtIn()
  await reach('server-stopped')
  await assert.rejects(send(), /Model crashed/)
  assert.equal(await events(),'prepare\nstart\nup\nstart\nup\n')
  delete process.env.TEST_CRASH
  await builtIn()
  await reach('ready-here')
})

for (const operation of ['Off','Remove','Update','endpoint']) {
  test(operation+' during waiting-for-lock drains preparation before reuse', async () => {
    process.env.TEST_PAUSE='yes'
    await builtIn()
    await until(async () => (await events()).includes('prepare'))
    const then=Date.now()
    if (operation === 'endpoint') {
      await endpoint()
      await reach('ready-server')
    } else {
      await part.stop(ctx)
      if (operation === 'Remove') await fs.rm(ctx.dir,{recursive:true})
      if (operation === 'Update') await part.install(ctx)
    }
    assert.ok(Date.now()-then<4500)
    await assert.rejects(json('installation.json'), /ENOENT/)
  })
}

async function preparedNode(runtimeVersion) {
  await part.stop(ctx)
  await put('settings.json', { language: 'zh', provider: { kind: 'built-in', sharing: null } })
  await put('installation.json', {
    runtimeVersion, backendKind: 'mlx', entrypoint: 'bin/voice-input-worker', modelId: 'sample',
  })
}

test('Update prepares an older runtime in place and preserves settings, model and working folders', async () => {
  await preparedNode(previousRuntime)
  const settings = await fs.readFile(path.join(ctx.dir, 'settings.json'), 'utf8')
  const keep = ['runtime/.venv/keep-file', 'models/sample/weights', 'downloads/old', 'temp/old']
  for (const file of keep) {
    await fs.mkdir(path.dirname(path.join(ctx.dir, file)), { recursive: true })
    await fs.writeFile(path.join(ctx.dir, file), 'keep')
  }
  const progress = []
  ctx.progress = update => progress.push(update)
  await part.install(ctx)
  assert.deepEqual(progress, [{ message: 'Updating the transcription server and keeping the speech model.', percent: null }])
  assert.equal((await json('installation.json')).runtimeVersion, VERSION)
  assert.equal(await fs.readFile(path.join(ctx.dir, 'runtime/bin/voice-input-worker'), 'utf8'), launcher)
  assert.equal(await fs.readFile(path.join(ctx.dir, 'settings.json'), 'utf8'), settings)
  for (const file of keep) assert.equal(await fs.readFile(path.join(ctx.dir, file), 'utf8'), 'keep')
  assert.equal(await events(), 'prepare\n')
  await part.start(ctx)
  await reach('ready-here')
  assert.equal((await view()).builtIn.prepared.runtimeVersion, VERSION)
  assert.equal(await events(), 'prepare\nstart\nup\n')
})

test('Update leaves the installed version intact when the download fails', async t => {
  await preparedNode(previousRuntime)
  const before = await json('installation.json')
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  await assert.rejects(part.install(ctx), /download returned HTTP 503/)
  assert.deepEqual(await json('installation.json'), before)
  assert.equal(await events(), '')
})

test('Update leaves the old record when preparation fails', async () => {
  await preparedNode(previousRuntime)
  const before = await json('installation.json')
  process.env.TEST_PREPARE_FAIL = 'yes'
  await assert.rejects(part.install(ctx), /Preparation failed/)
  assert.equal(await events(), 'prepare\n')
  assert.deepEqual(await json('installation.json'), before)
})

test('stop aborts an Update waiting for the prepare lock; a retry can finish it', async () => {
  await preparedNode(previousRuntime)
  const before = await json('installation.json')
  process.env.TEST_PAUSE = 'yes'
  const pending = assert.rejects(part.install(ctx))
  await until(async () => (await events()).includes('prepare'))
  const then = Date.now()
  await part.stop(ctx)
  await pending
  assert.ok(Date.now() - then < 4500)
  assert.deepEqual(await json('installation.json'), before)
  delete process.env.TEST_PAUSE
  await part.install(ctx)
  assert.equal(await events(), 'prepare\nprepare\n')
  assert.equal((await json('installation.json')).runtimeVersion, VERSION)
})

test('stop during the initial record read prevents an Update from starting preparation', async () => {
  await preparedNode(previousRuntime)
  const pending = assert.rejects(part.install(ctx), { name: 'AbortError' })
  await part.stop(ctx)
  await pending
  assert.equal(await events(), '')
  assert.equal((await json('installation.json')).runtimeVersion, previousRuntime)
})

test('Update with a saved provider and current runtime skips the download and preserves both records', async t => {
  await preparedNode(VERSION)
  const snapshot = () => Promise.all(['settings.json', 'installation.json'].map(file => fs.readFile(path.join(ctx.dir, file))))
  const original = await snapshot()
  const requests = []
  const record = req => requests.push(req.url)
  api.on('request', record)
  t.after(() => api.off('request', record))

  await part.install(ctx)
  assert.deepEqual(requests, [])
  assert.equal(await events(), '')
  assert.deepEqual(await snapshot(), original)
})

test('Update keeps language, environment and model even across interrupted overlay', async () => {
  await part.stop(ctx)
  await put('settings.json',{language:'zh'})
  await put('installation.json',{runtimeVersion:previousRuntime,modelId:'sample'})
  for (const file of ['runtime/.venv/keep-file','models/sample/weights','downloads/old','temp/old']) {
    await fs.mkdir(path.dirname(path.join(ctx.dir,file)),{recursive:true})
    await fs.writeFile(path.join(ctx.dir,file),'keep')
  }
  checksum='wrong'
  await assert.rejects(part.install(ctx),/checksum/)
  assert.deepEqual(await json('settings.json'),{language:'zh'})
  checksum=sha
  await part.install(ctx)
  assert.deepEqual(await json('settings.json'),{language:'zh',provider:{kind:'built-in',sharing:null}})
  assert.equal((await json('installation.json')).runtimeVersion,VERSION)
  await fs.access(path.join(ctx.dir,'runtime/.venv/keep-file'))
  await fs.access(path.join(ctx.dir,'models/sample/weights'))
  await assert.rejects(fs.access(path.join(ctx.dir,'temp')), /ENOENT/)
  assert.equal(await events(), 'prepare\n')
  await part.start(ctx)
  await reach('ready-here')
})

test('one stale status refresh, no secrets from a reflected key', async t => {
  await endpoint(base, { apiKey: 'fixture-secret' })
  await reach('ready-server')
  const later = Date.now() + 31000
  t.mock.method(Date, 'now', () => later)
  checkCode = 403
  const states = await Promise.all([part.status(ctx), part.status(ctx), view()])
  assert.equal(calls.length, 2)
  assert.deepEqual(states.slice(0, 2), Array(2).fill({ ready: false, message: 'The transcription server refused the key.' }))
  assert.equal(states[2].status.reason.code, 'key-refused')
  code = 400
  reply = { error: { message: 'Invalid key: fixture-secret' } }
  await assert.rejects(send(), /failed \(HTTP 400\)/)
  code = 200
  reply = { text: 'Unexpected header: Bearer fixture-secret' }
  await assert.rejects(send(), /Invalid transcription server reply/)
  reply = { text: 'hi', language: 'fixture-secret' }
  await assert.rejects(send(), /Invalid transcription server reply/)
})

test('port taken: the saved address can be turned off and a new one used', async () => {
  await builtIn()
  await reach('ready-here')
  await act('setSharing', { on: true })
  await reach('ready-here')
  await part.stop(ctx)
  const saved = await json('settings.json')
  saved.provider.sharing.port = api.address().port
  await put('settings.json', saved)
  await part.start(ctx)
  await reach('port-in-use')
  assert.equal((await view()).status.reason.port, api.address().port)
  await act('setSharing', { on: false })
  await reach('ready-here')
  assert.equal((await send()).text, 'heard')
})

test('stop aborts start before listening; no stale late start after a provider change', async () => {
  process.env.TEST_LOAD_MS = '60000' // no start of this test comes to listen
  // Server processes of this test: their command lines hold its folder's name (`pgrep` reads a pattern: not the path).
  const servers = () => spawnSync('/usr/bin/pgrep', ['-f', path.basename(ctx.dir)]).status
  await builtIn()
  await reach('loading')
  await until(() => servers() === 0)
  const started = Date.now()
  await part.stop(ctx)
  assert.ok(Date.now() - started < 4500)
  await part.start(ctx)
  await endpoint()
  await reach('ready-server')
  await until(() => servers() === 1)
  assert.doesNotMatch(await events(), /up/)
})
