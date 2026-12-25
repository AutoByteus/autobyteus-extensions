// Shared File System's page (AutoByteus extension contract §5). It talks to the part's own actions only through the
// message bridge; it has no network. AutoByteus tells it the app's language, whether this window is the own window of
// the computer the page is about, and that computer's name. Every sentence is in words.js.

const ROOT = '/Volumes/autobyteus-files';
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- the bridge
let sent = 0;
const answers = new Map();
function ask(message) {
  return new Promise((resolve, reject) => {
    const id = String(++sent);
    answers.set(id, { resolve, reject });
    parent.postMessage({ id, ...message }, '*');
  });
}
const call = (name, input) => ask({ call: name, input: input ?? null });

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const message = event.data || {};
  if (typeof message.locale === 'string') { greet(message); return; }
  const answer = answers.get(message.id);
  if (!answer) return;
  answers.delete(message.id);
  if (message.ok) answer.resolve(message.output);
  else answer.reject(Object.assign(new Error(message.error || ''), { code: message.code }));
});
new ResizeObserver(() => parent.postMessage({ resize: { height: Math.ceil(document.documentElement.getBoundingClientRect().height) } }, '*'))
  .observe(document.documentElement);

// ---------------------------------------------------------------- what the page knows
let view = null;       // the last `state` answer; null while the extension is off or does not answer
let unanswered = null; // why there is none: the refused call's code
let ownWindow = false;
let computer = '';     // the name of the computer this page is about
let greeted = false;
const form = { nameTouched: false, nameNote: null, folderNote: null, changed: false };
const ui = { question: null, doing: null, connecting: null, failed: null, copied: null, notCopied: null };

const isMac = () => view.platform.startsWith('darwin');
const joinSpace = () => (LANGUAGE === 'zh-CN' ? '' : ' ');
/** "this Mac" in the computer's own window, else its name; `capital` at the start of a sentence. */
function thisMac(capital = false) {
  if (!ownWindow) return LANGUAGE === 'zh-CN' ? ` ${computer} ` : computer;
  if (capital) return TEXT[LANGUAGE][isMac() ? 'ThisMac' : 'ThisComputer'];
  return TEXT[LANGUAGE][isMac() ? 'thisMac' : 'thisComputer'];
}
const macOS = () => (ownWindow ? 'macOS' : { html: t('macosOn', { computer }) });
const where = () => ({ html: t('where') });

function greet({ locale, ownComputer, nodeName }) {
  LANGUAGE = locale === 'zh-CN' ? 'zh-CN' : 'en';
  document.documentElement.lang = LANGUAGE;
  ownWindow = ownComputer === true;
  computer = typeof nodeName === 'string' ? nodeName : '';
  for (const element of document.querySelectorAll('[data-t]')) element.innerHTML = t(element.dataset.t);
  if (view) render();
  else if (unanswered !== null) showOff(unanswered);
  if (!greeted) {
    greeted = true;
    void follow();
  }
}

// ---------------------------------------------------------------- the state, about once a second
let asked = 0;
let applied = 0;
/** What the card above speaks of too. */
const signature = (state) => JSON.stringify([
  state.step && [state.step.for, state.step.state], state.busy?.doing,
  state.share && [state.share.name, state.share.state, state.share.computers], state.shareFailure?.code,
  state.others.map((row) => [row.nodeId, row.name, row.state, row.used]),
]);

async function read() {
  const number = ++asked;
  let next = null;
  let failure = null;
  try { next = await call('state'); } catch (error) { failure = error; }
  if (number <= applied) return; // something newer is shown already
  applied = number;
  if (failure) { showOff(failure.code ?? ''); return; }
  const before = view && signature(view);
  view = next;
  unanswered = null;
  render();
  // The card reads its status at once (bridge `statusChanged`).
  if (before && signature(view) !== before) parent.postMessage({ statusChanged: true }, '*');
}
async function follow() {
  await read();
  setTimeout(follow, 900);
}
/** What was asked before an action ended says nothing about it any more. */
function reread() {
  applied = asked;
  return read();
}

/** Off, or no answer: one plain line, and the page goes on by itself. What was typed stays. */
function showOff(code) {
  view = null;
  unanswered = code;
  ui.question = ui.doing = ui.connecting = null;
  $('main').hidden = true;
  $('off').hidden = false;
  $('off').innerHTML = t(code === 'EXTENSION_OFF' ? 'off' : 'noAnswer');
}

// ---------------------------------------------------------------- drawing
// Drawn only when it changed, so that the keyboard's place and a selected text stay.
const drawn = new WeakMap();
function paint(element, html) {
  if (drawn.get(element) === html) return;
  drawn.set(element, html);
  const held = element.contains(document.activeElement) ? document.activeElement.dataset : null;
  element.innerHTML = html;
  if (held?.act) [...element.querySelectorAll('[data-act]')].find((b) => b.dataset.act === held.act && b.dataset.key === held.key)?.focus();
}

const button = (act, words, style = 'link quiet', { key, off } = {}) =>
  `<button type="button" class="${style}" data-act="${act}"${key === undefined ? '' : ` data-key="${esc(key)}"`}${off ? ' disabled' : ''}>${t(words)}</button>`;
const spinning = (words, style = 'muted') => `<span class="spinning ${style}"><span class="spin"></span>${t(words)}</span>`;
const alertBox = (html) => `<div class="alert"><span>${html}</span></div>`;
const failedLine = () => `<p class="error" role="status">${t('failed')}</p>`;
const notCopied = () => `<span class="error" role="status">${t('notCopied')}</span>`;
const nearlyFull = ({ freeBytes, sizeBytes }) => freeBytes != null && sizeBytes > 0 && freeBytes < sizeBytes * 0.05;
/** A question in the page; it starts on Cancel. */
const question = (title, text, yes) => `<div class="box" role="alertdialog" aria-labelledby="question-title" aria-describedby="question-text">`
  + `<b id="question-title">${title}</b><p id="question-text">${text}</p><div class="row wide">${yes}${button('keep', 'cancel')}</div></div>`;

/** Why Share or Connect failed. */
function failureText(failure, name) {
  if (failure.code === 'nameUsedByOther') return t('nameUsedByOther', { ThisMac: thisMac(true), name, computer: failure.computer });
  if (failure.code === 'nameUsedByOwnShare') return t('nameUsedByOwnShare', { ThisMac: thisMac(true), name });
  if (failure.code === 'notAllowed') return t('notAllowed', { macOS: macOS(), disk: failure.disk, where: where() });
  return t('failed');
}

function render() {
  if (!view) return;
  $('off').hidden = true;
  $('main').hidden = false;
  renderOthers();
  renderMine();
}

// ---------------------------------------------------------------- shared from other computers
const keyOf = (row) => `${row.nodeId}/${row.name}`;
const isAt = (subject, row) => Boolean(subject) && subject.nodeId === row.nodeId && subject.name === row.name;
const stepIsFor = (row) => Boolean(view.step) && view.step.for !== 'share' && isAt(view.step.for, row);
// No longer shared first, then connected, then what can be connected, then what cannot be reached.
const rank = (row) => (row.state === 'ended' ? 0 : row.state === 'available' ? 2 : row.used ? 1 : 3);
const LOST = {
  diskAway: { pill: 'diskNotConnected', short: 'itsDiskAway', text: (row) => t('diskLost', { disk: row.disk, computer: row.computer }) },
  notAllowedHere: {
    pill: 'notAllowedPill', short: 'unreachableShort',
    text: () => (ownWindow ? t('deniedHere', { where: where() }) : t('deniedHereOn', { where: where(), computer })),
  },
  notAllowedThere: { pill: 'notAllowedPill', short: 'notAllowedThereShort', text: (row) => t('deniedThere', { disk: row.disk, computer: row.computer }) },
  off: { pill: 'notReachable', short: 'offShort', text: (row) => t('offThere', { computer: row.computer }) },
  unreachable: { pill: 'notReachable', short: 'unreachableShort', text: (row) => t('away', { computer: row.computer }) },
};

/** One share of another computer. `used`: it is connected here, or was and has not been dismissed. */
function shareRow(row) {
  const key = keyOf(row);
  const lost = LOST[row.state];
  const sub = (html) => `<span class="sub">${html}</span>`;
  const from = sub(row.freeBytes == null ? esc(row.computer) : `${esc(row.computer)} · ${t('free', { free: size(row.freeBytes) })}`);
  const path = `<span class="path mono" data-text="${esc(key)}">${pathOf(row.path).html}</span>`;
  const disconnect = button('askDisconnect', 'disconnect', 'link quiet', { key });
  let pill = null;
  let lines = from;
  let actions = '';
  const ownConnect = ui.connecting === key || isAt(view.busy?.doing === 'connect' && view.busy, row);
  if (ownConnect || row.state === 'connecting') {
    // A connection always has its button. The user's own first Connect ends by itself.
    if (!stepIsFor(row)) actions = spinning('connecting') + (row.used && !ownConnect ? disconnect : '');
  } else if (row.state === 'ended') {
    pill = ['off', 'ended'];
    lines = sub(t('endedLine', { computer: row.computer }));
    actions = button('dismiss', 'dismiss', 'link quiet', { key });
  } else if (row.state === 'connected') {
    pill = ['ok', 'connected'];
    lines = path + (ui.notCopied === key ? notCopied() : '') + from;
    actions = button('copy', ui.copied === key ? 'copied' : 'copyPath', 'link quiet', { key }) + disconnect;
  } else if (lost && row.used) {
    pill = ['warn', lost.pill];
    lines = path + sub(lost.text(row));
    actions = disconnect;
  } else if (lost) {
    lines = sub(`${esc(row.computer)} · ${t(lost.short)}`);
  } else if (!stepIsFor(row)) {
    const failure = ui.failed === key ? { code: 'failed' } : row.failure;
    const off = Boolean(view.step || view.busy || ui.doing || ui.connecting);
    actions = button('connect', failure ? 'tryAgain' : 'connect', 'secondary small', { key, off });
    if (failure) lines += `<span class="error failed" role="status">${failureText(failure, row.name)}</span>`;
  }

  let extra = '';
  if (row.state === 'connected' && nearlyFull(row)) extra += alertBox(t('theirDiskFull', { computer: row.computer, free: size(row.freeBytes), name: row.name }));
  if (stepIsFor(row)) extra += stepBox();
  if (ui.failed === key && row.state !== 'available') extra += failedLine();
  if (ui.question === key && row.used) {
    const leaving = ui.doing === 'disconnect';
    extra += question(t('disconnectQ', { name: row.name }), t('disconnectText', { computer: row.computer }),
      button('disconnect', leaving ? 'disconnecting' : 'disconnect', 'secondary small', { key, off: leaving }));
  }
  const title = `<span><span class="title">${esc(row.name)}</span>${pill ? `<span class="pill ${pill[0]}">${t(pill[1])}</span>` : ''}</span>`;
  return `<li><div class="share"><div class="main">${title}${lines}</div><div class="acts">${actions}</div></div>${extra ? `<div class="extra">${extra}</div>` : ''}</li>`;
}

function renderOthers() {
  const rows = [...view.others].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.computer.localeCompare(b.computer));
  if (ui.question && ui.question !== 'stop' && !rows.some((row) => row.used && keyOf(row) === ui.question)) ui.question = null;
  const list = rows.length
    ? `<ul class="shares">${rows.map(shareRow).join('')}</ul>`
    : `<div class="none"><p class="muted">${t('none')}</p><p class="hint">${t('noneHow')}</p></div>`;
  // The step of a share that is no longer listed still needs its Cancel.
  const unlisted = view.step && view.step.for !== 'share' && !rows.some(stepIsFor) ? `<div class="none">${stepBox()}</div>` : '';
  paint($('others'), `<h3>${t('others')}</h3>${list}${unlisted}`);
}

// ---------------------------------------------------------------- shared from this computer
function renderMine() {
  const { share, busy, step } = view;
  const stepHere = step?.for === 'share';
  const making = !share && (stepHere || busy?.doing === 'share');
  $('mine-title').innerHTML = ownWindow ? t('mine') : t('mineOf', { computer });
  paint($('progress'), stepHere ? stepBox() : making ? spinning('sharing') : '');
  $('form').hidden = Boolean(share) || making;
  paint($('details'), share ? details(share) : '');
  if (!share) {
    if (ui.question === 'stop') ui.question = null;
    renderForm();
  } else if (!busy) clearForm();
}

const joined = (names) => {
  if (LANGUAGE === 'zh-CN') return names.join('、');
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

function details(share) {
  const mac = isMac();
  const trouble = {
    diskAway: () => t(mac ? 'mineDiskAwayMac' : 'mineDiskAwayLinux', { disk: share.disk, mount: share.mount, thisMac: thisMac() }),
    notAllowed: () => failureText({ code: 'notAllowed', disk: share.disk }) + t('mineNotAllowed'),
    folderGone: () => t('mineFolderGone', { folder: pathOf(share.folder) }),
  }[share.state];
  const free = {
    ok: () => t('freeOf', { free: size(share.freeBytes), size: size(share.sizeBytes), disk: share.disk }),
    diskAway: () => `<span class="muted">${t('unknownDisk')}</span>`,
    notAllowed: () => `<span class="muted">${t('unknownAllowed')}</span>`,
    starting: () => spinning('sharing'),
  }[share.state];
  const fact = (label, value, style = '') => `<dt>${t(label)}</dt><dd class="${style}">${value}</dd>`;
  const computers = share.computers.length
    ? esc(share.computers.join(LANGUAGE === 'zh-CN' ? '、' : ', '))
    : `<span class="muted">${t('noComputer')}</span>`;
  const full = share.state === 'ok' && nearlyFull(share)
    ? alertBox(t('myDiskFull', { disk: share.disk, free: size(share.freeBytes), name: share.name }))
    : '';
  return `<div class="details">${trouble ? alertBox(trouble()) : ''}${full}<dl class="facts">`
    + fact('name', esc(share.name), 'strong')
    + fact('folder', pathOf(share.folder).html, 'mono')
    + (free ? fact('freeSpace', free()) : '')
    + fact('path', pathOf(share.path).html, 'mono')
    + fact('connectedComputers', computers)
    + `</dl>${trouble ? '' : `<p class="muted text">${t(mac ? 'keepMac' : 'keepLinux', { thisMac: thisMac() })}</p>`}${stopPart(share)}</div>`;
}

function stopPart(share) {
  if (ui.doing === 'stop' || view.busy?.doing === 'stop') return spinning('stopping');
  if (ui.question !== 'stop') return `${ui.failed === 'stop' ? failedLine() : ''}<div>${button('askStop', 'stop', 'link')}</div>`;
  const others = share.computers.length
    ? t(share.computers.length > 1 ? 'stopMany' : 'stopOne', { computers: joined(share.computers) }) + joinSpace()
    : '';
  return question(t('stopQ', { name: share.name }), others + t('stopFiles', { folder: pathOf(share.folder) }), button('stop', 'stop', 'secondary small'));
}

// ---------------------------------------------------------------- the form
const NAME_REFUSALS = { missing: 'nameMissing', invalid: 'nameInvalid', inUse: 'nameInUse' };
const FOLDER_REFUSALS = {
  missing: 'folderMissing', notFull: 'notFull', sharedLocation: 'sharedLocation', systemDisk: 'systemDisk', wholeDisk: 'wholeDisk',
  networkDrive: 'networkDrive',
  noDisk: 'noDisk', system: 'system', keys: 'keys', containsKeys: 'containsKeys', notWritable: 'notWritable',
};
/** The part answers why, as a code and its values. */
const refusedName = (why, name) => t(NAME_REFUSALS[why.code] ?? 'failed', { computer: why.computer, name });
const refusedFolder = (why) => t(FOLDER_REFUSALS[why.code] ?? 'failed', {
  root: pathOf(ROOT), path: pathOf(why.path), example: pathOf(why.example), mount: pathOf(why.mount), found: pathOf(why.found),
});

/** The line below a field: what is wrong with it, or what it will do. */
function note(input, message, error, hint) {
  message.className = error ? 'error' : 'hint';
  paint(message, error || hint);
  message.hidden = !(error || hint);
  input.classList.toggle('invalid', Boolean(error));
  input.setAttribute('aria-invalid', String(Boolean(error)));
}

function renderForm() {
  const name = $('name');
  const folder = $('folder');
  const { shareFailure } = view;
  // A page opened again after a Share that failed shows what was typed.
  if (shareFailure?.folder && !form.changed && !name.value && !folder.value) {
    name.value = shareFailure.name;
    folder.value = shareFailure.folder;
    form.nameTouched = true;
  }
  folder.placeholder = isMac() ? '/Users/you/folder' : '/mnt/disk/folder';
  $('browse').hidden = !ownWindow;
  paint($('disks'), view.disks.map((disk) => `<button type="button" class="disk" data-act="disk" data-key="${esc(disk.path)}">`
    + `<b>${esc(disk.name)}</b> · ${t('free', { free: size(disk.freeBytes) })}</button>`).join(''));
  note(folder, $('folder-msg'), form.folderNote?.code ? refusedFolder(form.folderNote) : '',
    form.folderNote?.isNew ? t('newFolder', { thisMac: thisMac() }) : '');
  const typed = name.value.trim();
  // Said from the start, so the Folder below doesn't move when the first letter there fills in the name.
  note(name, $('name-msg'), form.nameNote ? refusedName(form.nameNote, typed) : '',
    typed ? t('seeAt', { path: pathOf(`${ROOT}/${typed}`) }) : t('seeUnder', { root: pathOf(ROOT) }));
  let failure = null;
  if (ui.doing !== 'share') failure = ui.failed === 'share' ? { code: 'failed' } : form.changed ? null : shareFailure;
  $('share-failed').hidden = !failure;
  paint($('share-failed'), failure ? failureText(failure) : '');
  paint($('share'), t(failure ? 'tryAgain' : 'share'));
  $('share').disabled = Boolean(view.step || view.busy || ui.doing || ui.connecting);
}

function clearForm() {
  $('name').value = '';
  $('folder').value = '';
  Object.assign(form, { nameTouched: false, nameNote: null, folderNote: null, changed: false });
  if (ui.failed === 'share') ui.failed = null;
}

/** The name follows the folder until the user writes his own; an emptied name follows it again. */
function fillName() {
  if (form.nameTouched) return;
  $('name').value = $('folder').value.replace(/\/+$/, '').split('/').pop()
    .toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 40);
  if ($('name').value) form.nameNote = null;
}
function folderTyped() {
  form.folderNote = null;
  form.changed = true;
  ui.failed = null;
  fillName();
  render();
}
async function checkFolder() {
  const folder = $('folder').value;
  if (!view || !folder.trim()) return;
  let answer;
  try { answer = await call('checkFolder', { folder }); } catch { return; }
  if ($('folder').value !== folder) return;
  form.folderNote = answer.refused ? answer.refused.folder : answer.exists ? null : { isNew: true };
  render();
}
/** A disk's button fills in a folder on it that can be shared, with its name selected to type over. */
function pickDisk(path) {
  const input = $('folder');
  input.value = `${path}/shared`;
  folderTyped();
  input.focus();
  input.setSelectionRange(path.length + 1, input.value.length);
  void checkFolder();
}
/** The system's own folder window, which AutoByteus opens in the computer's own window only. */
async function browse() {
  const answer = await ask({ pickFolder: true }).catch(() => null);
  if (!answer?.path || !view) return;
  $('folder').value = answer.path;
  folderTyped();
  await checkFolder();
}

// ---------------------------------------------------------------- the one administrator step
function stepBox() {
  const { step } = view;
  const title = `<b>${t('stepTitle', { thisMac: thisMac() })}</b>`;
  const intro = t('stepIntro', { root: pathOf(ROOT) });
  const cancel = button('cancelStep', 'cancel');
  const waitingLine = (words) => `<div class="row wide">${spinning(words, '')}${cancel}</div>`;
  if (isMac()) {
    const how = ownWindow ? t('macAsks') : t('macAsksOn', { thisMac: thisMac() });
    const now = step.state === 'closed'
      ? `<p class="error" role="status">${t('closed')}</p><div class="row wide">${button('retryStep', 'tryAgain', 'secondary small')}${cancel}</div>`
      : waitingLine('waitingPassword');
    return `<div class="box">${title}<p>${intro}${joinSpace()}${how}</p>${now}</div>`;
  }
  const command = `<div class="cmd"><code data-text="command">${esc(step.command)}</code>`
    + `${button('copy', ui.copied === 'command' ? 'copied' : 'copy', 'secondary small', { key: 'command' })}</div>`;
  return `<div class="box">${title}<p>${intro}${joinSpace()}${t('runInTerminal', { thisMac: thisMac() })}</p>${command}`
    + `${ui.notCopied === 'command' ? notCopied() : ''}${waitingLine('continues')}</div>`;
}

// ---------------------------------------------------------------- what the user does
const rowAt = (key) => view.others.find((row) => keyOf(row) === key);

/** One action; a call that is refused is said where it was pressed. */
async function act(action, input, failedAs = null) {
  ui.failed = null;
  try {
    await call(action, input);
  } catch (error) {
    if (error.code === 'EXTENSION_OFF') { showOff(error.code); return; }
    ui.failed = failedAs;
  }
  await reread();
}

async function share() {
  if (!view || view.step || view.busy || ui.doing) return;
  ui.doing = 'share';
  ui.failed = null;
  form.changed = false;
  render();
  let answer;
  try {
    answer = await call('share', { name: $('name').value, folder: $('folder').value });
  } catch (error) {
    if (error.code === 'EXTENSION_OFF') { showOff(error.code); return; }
    ui.failed = 'share';
  }
  ui.doing = null;
  if (answer?.refused) {
    // Everything that is wrong is said at once; the first field with a problem gets the focus.
    form.nameNote = answer.refused.name ?? null;
    form.folderNote = answer.refused.folder ?? (form.folderNote?.isNew ? form.folderNote : null);
    form.changed = true;
    render();
    $(form.nameNote ? 'name' : 'folder').focus();
    return;
  }
  await reread();
}

async function connect(key) {
  const row = rowAt(key);
  if (!row) return;
  ui.connecting = key;
  render();
  await act('connect', { nodeId: row.nodeId, name: row.name }, key);
  ui.connecting = null;
  render();
}

/** Disconnect and Dismiss. */
async function leave(action, key) {
  const row = rowAt(key);
  if (!row) return;
  ui.doing = 'disconnect';
  render();
  await act(action, { nodeId: row.nodeId, name: row.name }, key);
  ui.doing = ui.question = null;
  render();
}

async function stopSharing() {
  ui.doing = 'stop';
  ui.question = null;
  render();
  await act('stopSharing', {}, 'stop');
  ui.doing = null;
  render();
}

async function copy(key) {
  const value = key === 'command' ? view.step?.command : rowAt(key)?.path;
  let done = true;
  try { await navigator.clipboard.writeText(value ?? ''); } catch { done = false; }
  ui.copied = done ? key : null;
  ui.notCopied = done ? null : key;
  render();
  if (done) {
    setTimeout(() => { if (ui.copied === key) ui.copied = null; render(); }, 1600);
    return;
  }
  const shown = [...document.querySelectorAll('[data-text]')].find((element) => element.dataset.text === key);
  if (shown) getSelection().selectAllChildren(shown);
}

function openQuestion(about) {
  ui.question = about;
  render();
  document.querySelector('[data-act="keep"]')?.focus();
}
function closeQuestion() {
  const was = ui.question;
  ui.question = null;
  render();
  const opener = was === 'stop' ? 'askStop' : 'askDisconnect';
  [...document.querySelectorAll(`[data-act="${opener}"]`)].find((b) => was === 'stop' || b.dataset.key === was)?.focus();
}

const ACTIONS = {
  share, browse, disk: pickDisk, connect, copy,
  askDisconnect: openQuestion, disconnect: (key) => leave('disconnect', key), dismiss: (key) => leave('dismiss', key),
  askStop: () => openQuestion('stop'), stop: stopSharing, keep: closeQuestion,
  retryStep: () => act('retryStep', {}), cancelStep: () => act('cancelStep', {}),
};

document.addEventListener('click', (event) => {
  const pressed = event.target.closest('button[data-act]');
  if (!pressed || pressed.disabled || !view) return;
  void ACTIONS[pressed.dataset.act](pressed.dataset.key);
});
// A press on Browse… or a disk keeps the focus in the field, so it is not checked before the new folder is there.
document.addEventListener('mousedown', (event) => {
  if (event.target.closest('[data-act="disk"], [data-act="browse"]')) event.preventDefault();
});

$('folder').addEventListener('input', folderTyped);
$('folder').addEventListener('blur', () => void checkFolder());
$('name').addEventListener('input', () => {
  form.nameTouched = $('name').value !== '';
  form.nameNote = null;
  form.changed = true;
  ui.failed = null;
  render();
});
$('name').addEventListener('blur', () => { fillName(); render(); });
// The frame is sandboxed without forms: Enter shares, as a form would; in Name it goes on to a Folder still empty.
for (const field of [$('name'), $('folder')]) {
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (field === $('name') && !$('folder').value.trim()) $('folder').focus();
    else void share();
  });
}
