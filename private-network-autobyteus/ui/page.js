// AutoByteus VPN's page (AutoByteus extension contract §5). It talks to the part's own actions only through the message
// bridge; it has no network. It asks `page` every 2 seconds while it is open. The actions answer values and refusal
// codes; every sentence is in texts.js. A phone's code is the program's drawing: the page never has its key as text.

// What a cloud server runs to start the VPN there (the launcher's `vpn` command).
const COMMAND = 'curl -fsSL https://raw.githubusercontent.com/AutoByteus/autobyteus-workspace/personal/scripts/public/docker/autobyteus-docker.sh | bash -s -- vpn';
const PROVIDERS = [['strato', 'STRATO'], ['noip', 'No-IP'], ['dynu', 'Dynu']];
/** While the computer has one of these problems, a device that is added could not connect. */
const NO_NEW_DEVICE = ['portInUse', 'anotherNetwork'];
/** A refusal code whose sentence has another name in texts.js. */
const SENTENCE_OF = { NO_ADDRESS: 'unknownTitle', NAME_MISSING: 'nameFirst', CANNOT_START: 'windowsText' };

// ---------------------------------------------------------------- the bridge
let sent = 0;
const answers = new Map();
const post = (message) => parent.postMessage(message, '*');
const call = (name, input) => new Promise((resolve, reject) => {
  const id = String(++sent);
  answers.set(id, { resolve, reject });
  post({ id, call: name, input: input ?? null });
});
/** An action whose refusal is an answer: `{refused: "<code>", …}` changes nothing and has its sentence here. */
async function act(name, input) {
  const answer = await call(name, input);
  if (answer?.refused) throw Object.assign(new Error(answer.refused), { answer });
  return answer;
}

let language = null;
/** What another page of AutoByteus asked this one to open (contract §5, the first message), until `page` has answered. */
let toOpen = null;
addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const message = event.data || {};
  if (typeof message.locale === 'string') {
    language = message.locale === 'zh-CN' ? 'zh-CN' : 'en';
    document.documentElement.lang = language;
    if (message.open) toOpen = message.open;
    refresh();
    return;
  }
  const answer = answers.get(message.id);
  if (!answer) return;
  answers.delete(message.id);
  if (message.ok) answer.resolve(message.output);
  else answer.reject(Object.assign(new Error(message.error || ''), { code: message.code }));
});
const tellHeight = () => post({ resize: { height: Math.ceil(document.documentElement.getBoundingClientRect().height) } });
new ResizeObserver(tellHeight).observe(document.documentElement);

// ---------------------------------------------------------------- sentences
const t = (key, values = {}) => TEXT[key][language === 'zh-CN' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** A sentence as HTML: the sentence and its values are text. */
const h = (key, values) => esc(t(key, values));
const listed = (names) => (language === 'zh-CN' ? names.join('、') : new Intl.ListFormat('en').format(names));
const when = (time) => {
  const minutes = Math.round((Date.parse(time) - Date.now()) / 60000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  if (minutes > -60) return format.format(minutes, 'minute');
  return minutes > -1440 ? format.format(Math.round(minutes / 60), 'hour') : format.format(Math.round(minutes / 1440), 'day');
};
/** The sentence for what went wrong: a refusal's own, else the general one. */
function sentenceOf(error) {
  const refused = error.answer?.refused;
  const key = SENTENCE_OF[refused] ?? refused;
  return t(key && TEXT[key] ? key : 'FAILED', error.answer);
}

// ---------------------------------------------------------------- what the page knows
let view = null; // the last `page` answer
// What is open on the page, besides what `page` says.
const ui = {
  off: false, unanswered: false, busy: '', error: {}, help: false, cloud: false, copied: false, ask: '',
  panel: '', from: '', code: null, joined: '', file: false, saved: false, renew: null, keep: null, provider: '',
  // The phone being added or given a new code, and what is open in its panel.
  phone: null, portHow: false, portEdit: false, trouble: false,
};

// ---------------------------------------------------------------- drawing
const root = document.getElementById('root');
const chevron = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m7.5 4.5 5.5 5.5-5.5 5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const error = (key) => (ui.error[key] ? `<p class="error" role="alert">${esc(ui.error[key])}</p>` : '');
const button = (id, kind, label, busyLabel) => `<button type="button" id="${id}" class="${kind}${ui.busy === id ? ' busy' : ''}">${h(ui.busy === id && busyLabel ? busyLabel : label)}</button>`;
const fold = (id, open, label, look = '') => `<button type="button" class="fold${look}" id="${id}" aria-expanded="${open}">${chevron}${h(label)}</button>`;
const codeField = (id, code) => `<input id="${id}" class="mono wide" readonly aria-label="${h('code')}" value="${esc(code)}">`;
const copyButton = (kind) => button('copy', kind, ui.copied ? 'copied' : 'copy');

const joinField = () => `${error('join')}<div class="row wide"><input id="code" class="mono grow" autocomplete="off" spellcheck="false" aria-label="${h('code')}" placeholder="abvpn_…">${button('join', 'secondary', 'join', 'joining')}</div>`;

/** Not set up: start it here, or join one. In the Windows app (`canStart` false) it can only be joined. */
function notSetUp() {
  const cloud = ui.cloud ? `<div class="panel"><p class="text">${h('cloudText')}</p><textarea id="command" class="mono wide" rows="4" readonly spellcheck="false" aria-label="${h('command')}">${esc(COMMAND)}</textarea>${error('copy')}<div class="row">${button('copyCommand', 'secondary', ui.copied ? 'copied' : 'copy')}</div></div>` : '';
  const start = view.canStart === false ? `<h3>${h('windowsTitle')}</h3><p class="text">${h('windowsText')}</p>`
    : `<h3>${h('startTitle')}</h3><p class="text">${h('startText')}</p>${error('start')}${button('start', 'primary', 'start', 'starting')}`;
  return `<div class="part">${start}
    ${fold('cloud', ui.cloud, 'cloudLink', ' link')}${cloud}</div>
    <hr><div class="part"><h3>${h('joinTitle')}</h3><p class="text">${h('joinText')}</p>${joinField()}</div>`;
}

/** "Change the port" opens where the port is named: the address form below may be out of view. */
const portForm = (cancel) => `<label for="port">${h('port')}</label><div class="row">${portInput()}${button('savePort', 'primary', 'save', 'saving')}${button(cancel, 'secondary', 'cancel')}</div>${error('address')}`;
const portInput = () => `<input id="port" inputmode="numeric" autocomplete="off" style="width:110px" value="${esc(view.port)}">`;

/** What must be done first, else the note about the UDP port until a device has connected from outside. */
function notice() {
  const box = (title, text, action = '') => `<div class="note warn" role="status"><h3>${title}</h3><p>${text}</p>${action}</div>`;
  const values = { port: view.port, domain: view.address };
  const addressOpen = ui.panel === 'address';
  if (view.problem === 'noAddress') {
    return `<div class="part"><h3>${h('unknownTitle')}</h3><p class="text">${h('unknownText')}</p><div class="wide">${addressForm(true)}</div></div>`;
  }
  if (view.problem === 'portInUse') {
    const actions = ui.panel === 'port' ? portForm('closePanel') : `${error('tryAgain')}<div class="row">${button('tryAgain', 'primary', 'tryAgain', 'starting')}${button('changePort', 'secondary', 'changePort')}</div>`;
    return box(h('portUsedTitle', values), h(listedDevices().length ? 'portUsedText' : 'portUsedFirst'), actions);
  }
  if (view.problem === 'addressChanged') return box(h('changedTitle'), h('changedText'), addressOpen ? '' : button('useDomain', 'primary', 'useDomain'));
  if (view.problem === 'anotherNetwork') return box(h('awayTitle'), h('awayText'));
  if (view.problem === 'domainRefused') return box(h('refusedTitle', values), h('refusedText'), addressOpen ? '' : button('changeAddress', 'primary', 'enterPassword'));
  if (view.problem === 'domainUnreachable') return box(h('refusedTitle', values), h('unreachText'));
  // A phone's panel says it itself: once on the page.
  return view.portProven || ui.phone ? '' : portNote();
}

/**
 * Where the UDP port is opened, and the way to another port: in the note at the top and in a phone's panel, each with
 * its own `change` button. None in the cloud, and none on another network: what is saved there would become the
 * computer's home.
 */
function portSteps(editing, change, cancel) {
  const cloud = view.placement === 'cloud';
  const values = { port: view.port, lan: view.localAddress };
  let where;
  if (cloud) where = `<p>${h('portOnlyCloud')}</p>`;
  else if (view.placement === 'container') where = `<p>${h('portDocker', values)}</p><p>${h('portHomeDocker')}</p><p>${h('portCloud')}</p>`;
  else where = `<p>${h(view.localAddress ? 'portHome' : 'portHomeNoLan', values)}</p><p>${h('portCloud')}</p>`;
  const otherPort = cloud || view.problem === 'anotherNetwork' ? '' : editing ? portForm(cancel)
    : `<p>${h('portTaken')} <button type="button" class="link inline" id="${change}">${h('changePort')}</button></p>`;
  return `${where}${otherPort}`;
}

/** What shows that the port is open, and on a Mac what macOS may ask when the first device connects. */
const proofLine = () => `<p>${h('portProof')}${view.onMac ? `${language === 'zh-CN' ? '' : ' '}${h('portMac')}` : ''}</p>`;

function portNote() {
  const cloud = view.placement === 'cloud';
  const values = { port: view.port };
  const help = ui.help ? `<ul>${view.onMac ? `<li>${h('helpMac')}</li>` : ''}<li>${h('help1')}</li>${cloud ? '' : `<li>${h('help2')}</li><li>${h('help3')}</li>`}</ul>` : '';
  return `<div class="note"><h3>${h('portTitle', values)}</h3>${portSteps(ui.panel === 'port', 'changePort', 'closePanel')}${proofLine()}
    ${fold('help', ui.help, 'portHelp')}${help}</div>`;
}

/** A phone that has not connected is not a device yet: its code is all there is of it. */
const listedDevices = () => view.devices.filter((device) => !(device.kind === 'phone' && device.state === 'new'));

function deviceRow(device) {
  const old = device.state === 'old';
  const state = old ? t('oldAddress') : device.state === 'moving' ? t('moving') : device.state === 'connected' ? t('connected')
    : device.state === 'new' ? t('fresh') : t('away', { when: when(device.lastSeenAt) });
  const id = esc(device.id);
  const name = { name: device.name };
  const ask = ui.ask === device.id ? `<div class="ask"><p>${h(device.kind === 'phone' ? 'removePhone' : 'removeAsk', name)}</p>${error('remove')}<div class="row">${button('cancelAsk', 'secondary', 'cancel')}${button('removeYes', 'danger', 'remove')}</div></div>` : '';
  // A new code for a device that stays in the list: a computer pastes it, a file is saved at once, a phone scans it here.
  const renew = ui.renew?.id === device.id && old ? renewPanel(device) : '';
  const panel = ui.phone?.id === device.id;
  const renewLabel = { file: 'newFile', phone: 'newQr' }[device.kind] ?? 'newCode';
  const rowLink = (kind, label) => `<button type="button" class="link" id="${kind}-${id}" data-${kind}="${id}" aria-label="${h(label)}: ${esc(device.name)}">${h(label)}</button>`;
  const connect = device.kind === 'phone' && device.state === 'connected' && !device.paired && !panel ? rowLink('connect', 'connectAb') : '';
  const actions = ui.ask === device.id ? '<span></span>' : `<span class="row" style="gap:14px;justify-content:flex-end">${connect}${old && !renew && !panel ? rowLink('renew', renewLabel) : ''
  }<button type="button" class="quiet" id="remove-${id}" data-remove="${id}" aria-label="${h('remove')} ${esc(device.name)}">${h('remove')}</button></span>`;
  const code = panel && ui.phone.renew ? `<div style="margin-top:8px">${phonePanel()}</div>` : '';
  return `<li><div class="device"><span class="dot${device.state === 'connected' ? ' on' : ''}" aria-hidden="true"></span><span><b>${esc(device.name)}</b> <span class="state${old ? ' told' : ''}">${esc(state)}</span></span>${actions}</div>${ask}${renew}${code}</li>`;
}

function renewPanel(device) {
  const close = button('closeRenew', 'secondary', 'close');
  if (ui.error.renew) return `<div class="panel" style="margin-top:8px">${error('renew')}<div class="row">${close}</div></div>`;
  if (!ui.renew.done) return `<div class="panel" style="margin-top:8px"><p><span class="spin"></span></p></div>`;
  if (device.kind === 'file') return `<div class="panel" style="margin-top:8px" role="status"><p class="ok">${h('renewFile', { name: device.name })}</p>${close}</div>`;
  return `<div class="panel" style="margin-top:8px"><p class="text">${h('renewText', { name: device.name })}</p>${codeField('made', ui.renew.done.code)}<p class="text">${h('codeOnce')}</p>${error('copy')}<div class="row">${copyButton('primary')}${close}</div></div>`;
}

/** After Save: the devices that don't know the new address or port, by name. */
function told() {
  const names = listedDevices().filter((device) => device.state === 'old').map((device) => device.name);
  if (!names.length || view.problem === 'addressChanged') return '';
  return `<p class="told" role="status">${h(names.length > 1 ? 'toldMany' : 'toldOne', { names: listed(names) })}</p>`;
}

function computerPanel() {
  if (ui.panel !== 'computer') return '';
  const close = button('closePanel', 'secondary', 'close');
  if (ui.joined) return `<div class="panel" role="status"><p class="ok">✓ ${h('joined', { name: ui.joined })}</p>${close}</div>`;
  if (ui.file) {
    if (ui.saved) return `<div class="panel" role="status"><p class="ok">${h('fileSaved')}</p>${close}</div>`;
    return `<div class="panel"><p class="text">${h('fileText')}</p><label for="fileName">${h('fileName')}</label><input id="fileName" autocomplete="off">${error('file')}<div class="row">${button('saveFile', 'primary', 'saveFile')}${button('closePanel', 'secondary', 'cancel')}</div></div>`;
  }
  if (ui.error.add) return `<div class="panel">${error('add')}<div class="row">${button('addComputer', 'primary', 'newCode')}${close}</div></div>`;
  if (!ui.code) return `<div class="panel"><p><span class="spin"></span></p></div>`;
  const over = Date.now() >= Date.parse(ui.code.expiresAt);
  const body = over ? `<p class="error" role="alert">${h('codeOver')}</p><div class="row">${button('addComputer', 'primary', 'newCode')}${close}</div>`
    : `${codeField('made', ui.code.code)}<p class="text">${h('codeOnce')}</p>${error('copy')}<div class="row">${copyButton('primary')}${close}</div>`;
  return `<div class="panel"><p class="text">${h('addText', { product: PRODUCT })}</p>${body}
    <button type="button" class="link" id="fileLink">${h('fileLink')}</button></div>`;
}

const isDomain = (value) => /[a-z]/i.test(value) && value.includes('.');
/** `first`: the address was not found, so this form stands alone, without a port and without Cancel. */
function addressForm(first) {
  const saved = view.domainUpdate;
  const name = view.addressKind === 'name' ? view.address : '';
  const typed = document.getElementById('address')?.value ?? (ui.from === 'domain' ? name : view.address ?? '');
  const keep = ui.keep ?? saved !== null;
  const provider = ui.provider || saved?.provider || PROVIDERS[0][0];
  const field = (id, label, value = '', type = 'text') => `<div><label for="${id}">${h(label)}</label><input id="${id}" type="${type}" autocomplete="off" value="${esc(value)}"></div>`;
  const options = [...PROVIDERS, ['other', t('other')]].map(([value, label]) => `<option value="${value}"${value === provider ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const domain = !isDomain(typed) ? '' : `<label class="check"><input type="checkbox" id="keep"${keep ? ' checked' : ''}>${h('keep')}</label>${keep
    ? `<div class="fields${provider === 'other' ? ' four' : ''}"><div><label for="provider">${h('provider')}</label><select id="provider">${options}</select></div>${provider === 'other' ? field('updateAddress', 'updateAddress', saved?.updateAddress ?? '') : ''}${field('user', 'user', saved?.user ?? '')}${field('password', 'password', '', 'password')}</div>`
    : `<p class="text">${h('keepHint')}</p>`}`;
  return `<div class="${first ? 'stack' : 'panel'}" style="gap:10px">${first ? '' : `<label for="address">${h('addressField')}</label>`}<input id="address" class="wide" autocomplete="off" spellcheck="false" aria-label="${h('addressField')}" placeholder="${ui.from === 'domain' ? 'vpn.example.net' : '203.0.113.24'}" value="${esc(typed)}">
    ${first || isDomain(typed) ? '' : `<p class="text">${h('found')}</p>`}${domain}
    ${first ? '' : `<label for="port">${h('port')}</label>${portInput()}`}
    ${error('address')}<div class="row">${button('saveAddress', 'primary', 'save', 'saving')}${first ? '' : button('closePanel', 'secondary', 'cancel')}</div></div>`;
}

/** The VPN's server: what needs doing, its devices and its address. */
function server() {
  // While something must be fixed first, that is the one main action.
  const main = view.problem ? 'secondary' : 'primary';
  const unfound = view.problem === 'noAddress';
  // A new device could not connect to a server whose port is taken, or which is on another network. A panel takes
  // the place of the two buttons.
  const add = !NO_NEW_DEVICE.includes(view.problem) && ui.panel !== 'computer' && !ui.phone
    ? `<div class="row">${button('addComputer', main, 'addComputer')}${button('addPhone', main, 'addPhone')}</div>` : '';
  const rows = listedDevices();
  const hint = told() || (view.addressKind === 'ip' && view.placement !== 'cloud' && !view.problem && rows.length ? `<p class="text">${h('addressHint')}</p>` : '');
  const list = rows.length ? `<ul class="devices">${rows.map(deviceRow).join('')}</ul>` : ui.panel === 'computer' || ui.phone ? '' : `<p class="text">${h('none')}</p>`;
  const adding = ui.phone && !ui.phone.renew ? phonePanel() : '';
  const devices = `<div class="part"><h3>${h('devices')}</h3>${list}${add}${computerPanel()}${adding}</div>`;
  const line = `<div class="row"><span>${h('addressPort', { address: view.address, port: view.port })}</span><button type="button" class="link" id="changeAddress">${h('change')}</button></div>${hint}`;
  // Without an address (its port taken before one was found) there is nothing to show until the form opens.
  const address = view.address === null && ui.panel !== 'address' ? ''
    : `<hr><div class="part"><h3>${h('address')}</h3>${ui.panel === 'address' ? addressForm(false) : line}</div>`;
  return `${notice()}${unfound ? '' : devices + address}`;
}

/** A computer that joined: on the VPN, or waiting for its server. */
function joined() {
  const values = { server: view.server };
  const leave = ui.ask === 'leave' ? `<div class="part"><p>${h('leaveAsk', values)}</p>${error('leave')}<div class="row">${button('cancelAsk', 'secondary', 'cancel')}${button('leaveYes', 'danger', 'leaveYes')}</div></div>`
    : `<div><button type="button" class="quiet" id="leave">${h('leave')}</button></div>`;
  const body = view.answers ? `<div>${button('openNodes', 'primary', 'openNodes')}</div>`
    : `<div class="part"><p class="text" role="status">${h('silentText', values)}</p><p class="text">${h('againText')}</p>${joinField()}</div>`;
  return `${body}<hr>${leave}`;
}

let drawn = '';
function draw() {
  if (!language) return;
  let html;
  if (ui.off) html = `<p class="text">${h('off')}</p>`;
  else if (!view) html = ui.unanswered ? `<p class="error" role="alert">${h('FAILED')}</p>` : '<p class="text"><span class="spin"></span></p>';
  else if (view.state === 'starting') html = `<p class="text" role="status"><span class="spin"></span> ${h('starting')}</p>`;
  else html = view.state === 'new' ? notSetUp() : view.state === 'server' ? server() : joined();
  html += `<p class="foot" lang="en">${esc(TRADEMARK)}</p>`;
  if (html === drawn) return;
  // Typed values, focus and the cursor stay where they are.
  const kept = [...root.querySelectorAll('input:not([readonly]):not([type=checkbox]),select')].map((field) => [field.id, field.value]);
  const active = document.activeElement?.id;
  const at = document.activeElement?.selectionStart ?? null;
  root.innerHTML = drawn = html;
  tellHeight();
  for (const [id, value] of kept) {
    const field = document.getElementById(id);
    if (field) field.value = value;
  }
  if (!active) return;
  const field = document.getElementById(active);
  field?.focus({ preventScroll: true });
  if (at !== null) { try { field?.setSelectionRange(at, at); } catch { /* not a text field */ } }
}

// ---------------------------------------------------------------- keeping up
let asking = false;
let askAgain = false;
let cardSaid = '';
/** The number of the last `page` question, and of the one that `view` answers. */
let question = 0;
let answered = 0;

async function refresh() {
  // An answer already under way may be from before what was just done: it is asked again.
  if (asking) { askAgain = true; return; }
  asking = true;
  do {
    askAgain = false;
    const number = ++question;
    try {
      view = await call('page');
      answered = number;
      ui.off = false;
      ui.unanswered = false;
    } catch (failure) {
      // Turned off is its own screen; any other failure keeps what is shown and the next turn asks again.
      if (failure.code === 'EXTENSION_OFF') ui.off = true;
      else ui.unanswered = true;
    }
  } while (askAgain);
  asking = false;
  const code = view?.lastCode;
  if (ui.panel === 'computer' && ui.code && code?.id === ui.code.id && code.joined) ui.joined = code.joined;
  const next = view ? followPhone() : false;
  // The card reads the list now when what it says may have changed.
  const now = JSON.stringify([ui.off, view?.state, view?.answers, view?.problem, view?.devices?.map((device) => [device.name, device.lastSeenAt !== null])]);
  if (cardSaid && now !== cardSaid) post({ statusChanged: true });
  cardSaid = now;
  draw();
  if (next && document.activeElement === document.body) document.getElementById('phoneNext')?.focus({ preventScroll: true });
  openAsked();
}
setInterval(() => { if (language) refresh(); }, 2000);

// ---------------------------------------------------------------- what the owner does
const value = (id) => document.getElementById(id)?.value.trim() ?? '';
/** A port as typed; anything that is not a number from 1024 to 65535 is refused here. */
function portTyped() {
  const port = Number(value('port'));
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Object.assign(new Error('PORT_INVALID'), { answer: { refused: 'PORT_INVALID' } });
  return port;
}
async function run(id, key, work) {
  if (ui.busy) return;
  ui.busy = id;
  delete ui.error[key];
  draw();
  try { await work(); } catch (failure) { ui.error[key] = sentenceOf(failure); }
  ui.busy = '';
  draw();
  await refresh();
}
const closePanel = () => {
  Object.assign(ui, { panel: '', from: '', code: null, joined: '', copied: false, file: false, saved: false, renew: null, keep: null, provider: '', phone: null, portHow: false, portEdit: false, trouble: false });
  ui.error = {};
};

const newCode = () => run('addComputer', 'add', async () => {
  closePanel();
  ui.panel = 'computer';
  ui.ask = '';
  draw();
  ui.code = await act('addComputer');
}).then(() => document.getElementById('copy')?.focus({ preventScroll: true }));

async function copy(field) {
  const element = document.getElementById(field);
  delete ui.error.copy;
  let done = false;
  try { await navigator.clipboard.writeText(element.value); done = true; } catch {
    element.select();
    done = document.execCommand('copy');
  }
  if (!done) { ui.error.copy = t('notCopied'); draw(); document.getElementById(field)?.select(); return; }
  ui.copied = true;
  draw();
  setTimeout(() => { ui.copied = false; draw(); }, 1600);
}

/** "New code" on a device's row. */
function renew(id) {
  closePanel();
  ui.ask = '';
  const device = view.devices.find((each) => each.id === id);
  if (device.kind === 'phone') { opener = `renew-${id}`; newPhone(id); return; }
  run('renew', 'renew', async () => {
    ui.renew = { id, done: null };
    draw();
    const done = await act(device.kind === 'file' ? 'makeFile' : 'addComputer', { device: id });
    if (device.kind === 'file') post({ saveFile: { fileName: done.fileName, content: done.content } });
    if (ui.renew?.id === id) ui.renew.done = done;
  });
}

let opener = '';
/** Cancel, Close and Escape: the focus goes back to the button that opened the form. */
function leaveForm() {
  const phone = ui.phone;
  closePanel();
  draw();
  // The row's link may be gone with what was done there.
  (document.getElementById(opener) ?? (phone && document.getElementById('addPhone')))?.focus({ preventScroll: true });
}
function openForm(from, focus, panel = 'address') {
  opener = document.activeElement?.id ?? '';
  closePanel();
  ui.panel = panel;
  ui.from = from;
  draw();
  const field = document.getElementById(focus);
  field?.focus();
  field?.select();
}

function saveAddress() {
  const keep = document.getElementById('keep')?.checked === true;
  run('saveAddress', 'address', async () => {
    const provider = value('provider');
    const domainUpdate = keep
      ? { provider, ...(provider === 'other' ? { updateAddress: value('updateAddress') } : {}), user: value('user'), password: document.getElementById('password').value }
      : null;
    await act('setAddress', { address: value('address'), port: document.getElementById('port') ? portTyped() : view.port, domainUpdate });
    closePanel();
  });
}

const ON = {
  start: () => run('start', 'start', () => act('start')),
  join: () => {
    if (!value('code')) { ui.error.join = t('CODE_EMPTY'); draw(); document.getElementById('code').focus(); return; }
    run('join', 'join', () => act('join', { code: value('code') }));
  },
  cloud: () => { ui.cloud = !ui.cloud; },
  copyCommand: () => copy('command'),
  copy: () => copy('made'),
  help: () => { ui.help = !ui.help; },
  addComputer: () => { opener = 'addComputer'; newCode(); },
  addPhone: () => { opener = 'addPhone'; newPhone(null); },
  newPhoneCode: () => newPhone(ui.phone.renew ? ui.phone.id : null),
  phoneNext: () => post({ openPage: 'phoneSetup' }),
  closePhone: leaveForm,
  portHow: () => { ui.portHow = !ui.portHow; ui.portEdit = false; },
  // A phone's panel: the port form opens in it, whatever the page reports, so that the phone's code stays.
  changePhonePort: () => { ui.portEdit = true; draw(); document.getElementById('port')?.select(); },
  cancelPort: () => { ui.portEdit = false; delete ui.error.address; draw(); document.getElementById('changePhonePort')?.focus({ preventScroll: true }); },
  trouble: () => { ui.trouble = !ui.trouble; },
  openNodes: () => post({ openPage: 'manageNodes' }),
  closeRenew: () => { ui.renew = null; delete ui.error.renew; },
  fileLink: () => { ui.file = true; },
  saveFile: () => {
    if (!value('fileName')) { ui.error.file = t('nameFirst'); draw(); return; }
    run('saveFile', 'file', async () => {
      const file = await act('makeFile', { name: value('fileName') });
      post({ saveFile: { fileName: file.fileName, content: file.content } });
      ui.saved = true;
    });
  },
  closePanel: leaveForm,
  cancelAsk: () => { ui.ask = ''; delete ui.error.remove; delete ui.error.leave; },
  removeYes: () => run('removeYes', 'remove', async () => { await act('remove', { device: ui.ask }); ui.ask = ''; }),
  leave: () => { ui.ask = 'leave'; },
  leaveYes: () => run('leaveYes', 'leave', async () => { await act('leave'); ui.ask = ''; }),
  changeAddress: () => openForm('', view.problem === 'domainRefused' ? 'password' : 'address'),
  useDomain: () => openForm('domain', 'address'),
  // Without an address there is no port to save on its own: the form with both opens.
  changePort: () => (view.address === null ? openForm('', 'address') : openForm('', 'port', 'port')),
  // The port alone: the address and its domain update stay, with the saved password.
  savePort: () => run('savePort', 'address', async () => {
    const saved = await act('setAddress', { address: view.address, port: portTyped(), domainUpdate: view.domainUpdate });
    const phone = ui.phone;
    // The code holds the port: a phone being added gets a new one, unless no phone could connect now.
    if (!phone || NO_NEW_DEVICE.includes(saved.problem)) closePanel();
    else await newPhone(phone.renew ? phone.id : null, { portHow: true });
  }),
  keep: () => { ui.keep = document.getElementById('keep').checked; },
  saveAddress,
  tryAgain: () => run('tryAgain', 'tryAgain', () => act('retry')),
};

root.addEventListener('click', (event) => {
  if (event.target.matches('[readonly]')) { event.target.select(); return; }
  const pressed = event.target.closest('button,input[type=checkbox]');
  if (!pressed) return;
  if (pressed.dataset.remove) {
    if (ui.phone?.renew) closePanel();
    ui.ask = pressed.dataset.remove; ui.renew = null; delete ui.error.remove;
  } else if (pressed.dataset.connect) post({ openPage: 'phoneSetup' });
  else if (pressed.dataset.renew) renew(pressed.dataset.renew);
  else ON[pressed.id]?.();
  draw();
});
root.addEventListener('input', (event) => { if (event.target.id === 'address') draw(); });
root.addEventListener('change', (event) => { if (event.target.id === 'provider') { ui.provider = event.target.value; draw(); } });
root.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (ui.ask) { ui.ask = ''; draw(); } else if (ui.portEdit) ON.cancelPort(); else if (ui.panel || ui.phone) leaveForm();
    return;
  }
  if (event.key !== 'Enter') return;
  const go = {
    port: ui.panel === 'port' || ui.portEdit ? 'savePort' : 'saveAddress', code: 'join', address: 'saveAddress', password: 'saveAddress',
    updateAddress: 'saveAddress', user: 'saveAddress', fileName: 'saveFile',
  }[event.target.id];
  if (go) ON[go]();
});
