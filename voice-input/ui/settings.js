// Voice Input's page (AutoByteus extension contract §5): it talks to Voice Input's own actions only through the
// message bridge (data contract C-5); it has no network. AutoByteus sends the app's language once when the page loads.

let seq = 0; const pending = new Map();
function call(name, input) {
  return new Promise((resolve, reject) => {
    const id = String(++seq); pending.set(id, { resolve, reject });
    parent.postMessage({ id, call: name, input: input ?? null }, '*');
  });
}

// ---------------------------------------------------------------- the page's texts
const TEXT = {
  en: {
    loading: 'Loading…', off: 'Turn Voice Input on to change its settings.',
    ready: 'Ready', gettingReady: 'Getting ready', notReadyYet: 'Not ready yet', notReady: 'Not ready', downloading: 'Downloading',
    tryAgain: 'Try again', checkAgain: 'Check again',
    portHint: 'If the port stays taken, turn “Let other computers use it” off and on. Other computers then need the new address and key.',
    provider: 'Transcription provider', choose: 'Choose…', builtIn: 'Built-in', builtInNone: 'Built-in (not available)', otherServer: 'Other server',
    noBuild: 'Built-in needs macOS, Linux x86-64 or Windows x64.',
    aboutNew: 'AutoByteus Transcription Server. Downloads up to 1.8 GB once.',
    downloaded: 'Downloaded: AutoByteus Transcription Server {version}, {model} model.',
    download: 'Download', useBuiltIn: 'Use built-in', forgets: 'The server’s address and key are not kept.',
    share: 'Let other computers use it',
    offTitle: 'Stop allowing other computers?', offText: 'They can no longer transcribe here. Turning this on again makes a new address and key.',
    turnOff: 'Turn off', cancel: 'Cancel', addresses: 'Addresses', restarting: 'Restarting the server…',
    noAddress: 'No network address right now.',
    key: 'Key', show: 'Show', hide: 'Hide', copy: 'Copy', copied: 'Copied', pressCopy: 'Press {keys} to copy',
    copyAddress: 'Copy {address}', showKey: 'Show the key', hideKey: 'Hide the key', copyKey: 'Copy the key',
    newKey: 'New key', newKeyTitle: 'Make a new key?', newKeyText: 'The current key stops working. Every other computer must enter the new one.', makeKey: 'Make new key',
    otherHelp: 'Other computers choose “Other server” and enter an address and the key. Anyone with both can use it while Voice Input is on.',
    address: 'Server address', badAddress: 'Enter an address that starts with https:// or http://.',
    keyIfNeeded: 'Key (if needed)', newKeyPlaceholder: 'Enter the key', change: 'Change', remove: 'Remove', keep: 'Keep the saved key',
    removed: 'The saved key is removed when you save.', undo: 'Undo', otherKey: 'The saved key belongs to {host}, so it is not sent to the new address.',
    modelLabel: 'Model (if needed)', modelPlaceholder: 'e.g. gpt-4o-mini-transcribe',
    sharedWarning: 'Other computers will lose access. Sharing again makes a new address and key.',
    save: 'Save', saving: 'Saving…', saved: 'Saved',
    language: 'Language', auto: 'Auto (detects the language)', english: 'English', chinese: 'Chinese',
  },
  'zh-CN': {
    loading: '正在加载…', off: '请先开启语音输入，再更改设置。',
    ready: '就绪', gettingReady: '准备中', notReadyYet: '尚未就绪', notReady: '未就绪', downloading: '正在下载',
    tryAgain: '重试', checkAgain: '重新检查',
    portHint: '如果端口一直被占用，请先关闭再开启“允许其他电脑使用”。之后其他电脑需要使用新的地址和密钥。',
    provider: '转写提供商', choose: '请选择…', builtIn: '内置', builtInNone: '内置（不可用）', otherServer: '其他服务器',
    noBuild: '内置需要 macOS、Linux x86-64 或 Windows x64。',
    aboutNew: 'AutoByteus 转写服务器。需一次性下载，最多约 1.8 GB。',
    downloaded: '已下载：AutoByteus 转写服务器 {version}，{model} 模型。',
    download: '下载', useBuiltIn: '使用内置', forgets: '服务器的地址和密钥不会保留。',
    share: '允许其他电脑使用',
    offTitle: '停止允许其他电脑使用？', offText: '它们将无法再在这里转写。重新开启后会生成新的地址和密钥。',
    turnOff: '关闭', cancel: '取消', addresses: '地址', restarting: '正在重启服务器…',
    noAddress: '目前没有网络地址。',
    key: '密钥', show: '显示', hide: '隐藏', copy: '复制', copied: '已复制', pressCopy: '按 {keys} 复制',
    copyAddress: '复制 {address}', showKey: '显示密钥', hideKey: '隐藏密钥', copyKey: '复制密钥',
    newKey: '新密钥', newKeyTitle: '生成新密钥？', newKeyText: '当前密钥将失效。其他每台电脑都必须输入新密钥。', makeKey: '生成新密钥',
    otherHelp: '其他电脑选择“其他服务器”，输入一个地址和密钥。知道地址和密钥的人，在语音输入开启时都可以使用。',
    address: '服务器地址', badAddress: '请输入以 https:// 或 http:// 开头的地址。',
    keyIfNeeded: '密钥（需要时填写）', newKeyPlaceholder: '输入密钥', change: '更改', remove: '移除', keep: '保留已保存的密钥',
    removed: '保存时将移除已保存的密钥。', undo: '撤销', otherKey: '已保存的密钥属于 {host}，因此不会发送到新地址。',
    modelLabel: '模型（需要时填写）', modelPlaceholder: '例如 gpt-4o-mini-transcribe',
    sharedWarning: '其他电脑将无法再使用。以后重新允许时，会生成新的地址和密钥。',
    save: '保存', saving: '正在保存…', saved: '已保存',
    language: '语言', auto: '自动（识别语言）', english: '英文', chinese: '中文',
  },
};
// Voice Input's status, for a Chinese app: by `status.reason.code` and its fields, not by its English message. A code
// this page does not know is shown as sent.
const STATUS_ZH = {
  'none-chosen': '请选择转写提供商。',
  'enter-server': '请输入转写服务器的地址。',
  'preparing': '正在下载转写服务器和语音模型，最多约 1.8 GB。仅需一次，需要几分钟。',
  'loading': '正在加载语音模型。',
  'ready-here': '录音在此节点上转写。',
  'port-in-use': '转写服务器无法启动：端口 {port} 被其他程序占用。',
  'checking': '正在检查 {host}…',
  'ready-server': '录音将发送到 {host}。',
  'unreachable': '无法连接到 {host} 的转写服务器。',
  'key-refused': '转写服务器拒绝了密钥。',
  'server-answered': '转写服务器返回了 HTTP {httpStatus}。',
};
// A failure that ends in Voice Input's own words: "<what happened>: <detail>". The page says what happened, by the code,
// and shows the detail as sent. The one detail it words itself is a lost connection.
const FAILED_ZH = { 'prepare-failed': '下载未完成：', 'start-failed': '转写服务器无法启动：', 'server-stopped': '转写服务器已停止：' };
const DETAIL_ZH = { 'the connection was lost.': '连接已断开。' };
// What carries no code: Voice Input's refusals. Anything else (a server's own message) is shown as it was sent.
const SENT_ZH = {
  'Plain http is only for private network addresses: use https.': '明文 http 只能用于私有网络地址：请使用 https。',
  'This node has no build of the transcription server.': '这个节点没有可用的转写服务器版本。',
};
const MODEL_NAMES = { 'whisper-small-mlx': 'whisper-small', 'faster-whisper-small': 'whisper-small' };

const DOTS = '••••••••';
let LOCALE = 'en';
const t = (key, values) => TEXT[LOCALE][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
const serverText = (message) => (LOCALE === 'zh-CN' && Object.hasOwn(SENT_ZH, message)
  ? { text: SENT_ZH[message], lang: 'zh-CN' }
  : { text: message, lang: 'en' });
const statusText = ({ reason, message }) => {
  if (LOCALE === 'zh-CN' && Object.hasOwn(STATUS_ZH, reason.code)) return { text: STATUS_ZH[reason.code].replace(/\{(\w+)\}/g, (_, name) => reason[name]), lang: 'zh-CN' };
  if (LOCALE === 'zh-CN' && Object.hasOwn(FAILED_ZH, reason.code) && message.includes(': ')) {
    const detail = message.slice(message.indexOf(': ') + 2);
    return { text: FAILED_ZH[reason.code] + (DETAIL_ZH[detail] || detail), lang: 'zh-CN' };
  }
  return serverText(message);
};
const say = (element, message) => { const s = serverText(message); element.textContent = s.text; element.lang = s.lang; };

// ---------------------------------------------------------------- what the page knows
const $ = (id) => document.getElementById(id);
let view = null;            // the last getSettings answer
let choice = null;          // the provider shown in the select; choosing one saves nothing
let busy = null;            // the action in flight
let actions = 0;            // a poll started before an action is ignored
let confirming = null;      // 'off' | 'newKey'
let keyMode = 'saved';      // the saved key: 'saved' | 'enter' | 'removed'
let formDirty = false;
let serverShown = null;     // the saved key, only after Show
let shareShown = null;
let shareCopy = 'copy';     // 'copy' | 'copied' | 'press'
const errors = { builtIn: null, server: null, url: false, share: null, retry: null };

const savedServer = () => (view && view.provider && view.provider.kind === 'endpoint' ? view.provider : null);
const sharedNow = () => (view && view.provider && view.provider.kind === 'built-in' ? view.provider.sharing : null);
const parsed = (url) => { try { return new URL(url.trim()); } catch { return null; } };
const otherAddressForKey = () => {
  const saved = savedServer(); const next = parsed($('url').value);
  return Boolean(saved && saved.hasApiKey && next && next.host && next.origin !== parsed(saved.url).origin);
};
const isDirty = () => {
  const saved = savedServer();
  if (!saved) return Boolean($('url').value.trim() || $('key').value || $('model').value.trim());
  return $('url').value.trim() !== saved.url || $('model').value.trim() !== (saved.model || '')
    || keyMode === 'removed' || $('key').value !== '';
};
const resetForm = () => {
  const saved = savedServer();
  $('url').value = saved ? saved.url : '';
  $('model').value = saved && saved.model ? saved.model : '';
  $('key').value = ''; keyMode = 'saved'; formDirty = false;
  errors.server = null; errors.url = false;
};

function take(next) {
  const before = view;
  view = next;
  const kind = next.provider ? next.provider.kind : null;
  if (!before || (!formDirty && before.provider?.kind !== kind)) {
    choice = kind || (next.builtIn.available ? null : 'endpoint');
    confirming = null;
  }
  const serverChanged = !before || JSON.stringify(before.provider) !== JSON.stringify(next.provider);
  if (serverChanged) { serverShown = null; if (!formDirty) resetForm(); }
  const share = sharedNow();
  if (!share || serverChanged) { shareShown = null; shareCopy = 'copy'; }
  render();
}

// ---------------------------------------------------------------- drawing
const show = (element, visible) => { element.hidden = !visible; };
const text = (element, value) => { if (element.textContent !== value) element.textContent = value; };

function renderStatus() {
  const { status, provider } = view;
  const kind = status.state === 'ready' ? 'ready' : status.state === 'gettingReady' ? 'busy' : 'bad';
  $('status').className = 'status ' + kind;
  // The word agrees with the card's pill: while it cannot take a recording, it is "Not ready", yet or not.
  text($('status-word'), t(status.state === 'gettingReady' && !status.ready ? 'notReadyYet' : status.state));
  const shown = statusText(status);
  // The loading message begins with "Getting ready", which the status word already says.
  text($('status-message'), shown.text.replace(/^Getting ready: (.)/, (_, first) => first.toUpperCase()));
  $('status-message').lang = shown.lang;
  show($('status-bar'), status.state === 'gettingReady' && !status.ready && Boolean(provider) && provider.kind === 'built-in');
  show($('status-hint'), Boolean(sharedNow()) && status.reason.code === 'port-in-use');
  show($('retry'), status.state === 'notReady' && Boolean(provider));
  if (provider) text($('retry'), t(provider.kind === 'built-in' ? 'tryAgain' : 'checkAgain'));
  $('retry').disabled = busy !== null;
  show($('status-error'), Boolean(errors.retry));
  if (errors.retry) say($('status-error'), errors.retry);
}

function renderChoice() {
  const { provider, builtIn } = view;
  $('provider-none').hidden = Boolean(provider) || !builtIn.available;
  const option = $('provider-built-in');
  option.disabled = !builtIn.available;
  text(option, t(builtIn.available ? 'builtIn' : 'builtInNone'));
  $('provider').value = choice || '';
  show($('no-build'), !builtIn.available);
  if (!builtIn.available) $('provider').setAttribute('aria-describedby', 'no-build');
  else $('provider').removeAttribute('aria-describedby');
}

function renderBuiltIn() {
  const { provider, builtIn } = view;
  const current = provider ? provider.kind : null;
  const switching = current !== 'built-in';
  const inUse = !switching && Boolean(builtIn.prepared);
  // While it downloads, or after a failed download, the status line says everything.
  show($('built-in'), choice === 'built-in' && (switching || inUse));
  show($('forgets'), current === 'endpoint');
  show($('built-in-actions'), switching);
  text($('use-built-in'), t(busy === 'builtIn' ? 'saving' : builtIn.prepared ? 'useBuiltIn' : 'download'));
  $('use-built-in').disabled = busy !== null;
  show($('built-in-error'), Boolean(errors.builtIn));
  if (errors.builtIn) say($('built-in-error'), errors.builtIn);
  const { runtimeVersion, modelId } = builtIn.prepared || {};
  text($('about'), builtIn.prepared ? t('downloaded', { version: runtimeVersion, model: MODEL_NAMES[modelId] || modelId }) : t('aboutNew'));
  show($('sharing'), inUse);
  if (!inUse) return;

  const sharing = provider.sharing;
  $('share-switch').setAttribute('aria-checked', String(Boolean(sharing)));
  $('share-switch').disabled = busy !== null;
  show($('off-confirm'), confirming === 'off' && Boolean(sharing));
  show($('share-on'), Boolean(sharing));
  show($('share-error'), Boolean(errors.share));
  if (errors.share) say($('share-error'), errors.share);
  if (!sharing) return;

  const starting = sharing.port === 0;
  show($('restarting'), starting && view.status.state === 'gettingReady');
  show($('address-field'), !starting);
  renderAddresses(sharing.addresses);
  show($('no-address'), sharing.addresses.length === 0);
  text($('share-key'), shareShown || DOTS);
  text($('share-show'), t(shareShown ? 'hide' : 'show'));
  $('share-show').setAttribute('aria-label', t(shareShown ? 'hideKey' : 'showKey'));
  text($('share-copy'), shareCopy === 'press' ? t('pressCopy', { keys: copyKeys() }) : t(shareCopy));
  $('share-copy').setAttribute('aria-label', t('copyKey'));
  $('share-new').disabled = busy !== null;
  show($('key-confirm'), confirming === 'newKey');
}

let drawnAddresses = '';
function renderAddresses(addresses) {
  const signature = LOCALE + addresses.join(' ');
  if (signature === drawnAddresses) return;
  drawnAddresses = signature;
  $('addresses').replaceChildren(...addresses.map((address) => {
    const item = document.createElement('li');
    const value = document.createElement('span'); value.className = 'mono'; value.textContent = address;
    const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'link'; copy.textContent = t('copy');
    copy.setAttribute('aria-label', t('copyAddress', { address }));
    copy.addEventListener('click', () => copyText(address, value, (state) => { copy.textContent = state === 'press' ? t('pressCopy', { keys: copyKeys() }) : t(state); }));
    item.append(value, copy);
    return item;
  }));
}

function renderServer() {
  const saved = savedServer();
  const hasKey = Boolean(saved && saved.hasApiKey);
  const other = otherAddressForKey();
  show($('server'), choice === 'endpoint');
  const enter = !hasKey || other || keyMode === 'enter';
  show($('key-saved'), hasKey && !other && keyMode === 'saved');
  show($('key'), enter);
  show($('key-removed'), hasKey && !other && keyMode === 'removed');
  show($('server-keep'), hasKey && !other && keyMode === 'enter');
  show($('key-other'), other);
  if (other) serverShown = null;
  if (other) text($('key-other'), t('otherKey', { host: parsed(saved.url).host }));
  text($('key-label'), t(hasKey ? 'key' : 'keyIfNeeded'));
  $('key').placeholder = hasKey ? t('newKeyPlaceholder') : '';
  text($('server-key'), serverShown || DOTS);
  text($('server-show'), t(serverShown ? 'hide' : 'show'));
  $('server-show').setAttribute('aria-label', t(serverShown ? 'hideKey' : 'showKey'));

  show($('url-error'), errors.url || Boolean(errors.server));
  if (errors.url) { text($('url-error'), t('badAddress')); $('url-error').lang = LOCALE; }
  else if (errors.server) say($('url-error'), errors.server);
  $('url').setAttribute('aria-invalid', String(errors.url || Boolean(errors.server)));
  show($('shared-warning'), Boolean(sharedNow()));
  const dirty = isDirty();
  show($('server-actions'), dirty || busy === 'server');
  text($('server-save'), t(busy === 'server' ? 'saving' : 'save'));
  $('server-save').disabled = busy !== null;
  show($('server-cancel'), Boolean(saved));
}

function render() {
  if (!view) return;
  show($('note'), false); show($('main'), true);
  renderStatus(); renderChoice(); renderBuiltIn(); renderServer();
  if (busy !== 'language') $('lang').value = view.language;
  $('lang').disabled = busy !== null;
  $('provider').disabled = busy !== null;
  for (const id of ['url', 'key', 'model', 'server-cancel', 'server-show', 'share-show', 'share-copy']) {
    $(id).disabled = busy !== null;
  }
}

// ---------------------------------------------------------------- the owner's actions
const copyKeys = () => (/Mac/.test(navigator.platform) ? '⌘C' : 'Ctrl+C');
async function copyText(value, element, done) {
  try { await navigator.clipboard.writeText(value); done('copied'); }
  catch { getSelection().selectAllChildren(element); done('press'); }
  setTimeout(() => done('copy'), 2000);
}

async function act(name, action, input, onError) {
  if (busy) return false;
  const from = document.activeElement;
  busy = name; actions += 1; render();
  try {
    const next = await call(action, input);
    busy = null; take(next);
    // A button that has done its job can disappear; the keyboard goes to the provider it belonged to.
    if (from && from.tagName === 'BUTTON' && from.offsetParent === null) $('provider').focus();
    schedule(1000);
    return true;
  } catch (error) {
    busy = null; onError(error.message); render();
    return false;
  }
}

async function saveServer() {
  if (busy || !isDirty()) return;
  const url = $('url').value.trim();
  errors.server = null; errors.url = !/^https?:\/\/[^\s/]+/i.test(url);
  const address = parsed(url);
  if (!address || address.username || address.password || address.search || address.hash) errors.url = true;
  if (errors.url) { render(); $('url').focus(); return; }
  const saved = savedServer();
  const input = { kind: 'endpoint', url, model: $('model').value.trim() || null };
  const typed = $('key').value;
  if (typed) input.apiKey = typed;
  else if (keyMode === 'removed') input.apiKey = null;
  // A saved key stays only for the address it was entered for.
  else if (!saved || otherAddressForKey()) input.apiKey = null;
  formDirty = false;
  const ok = await act('server', 'setProvider', input, (message) => { errors.server = message; formDirty = true; });
  if (ok) {
    serverShown = null;
    resetForm(); render();
    if (document.activeElement === document.body || document.activeElement === $('server-save')) $('provider').focus();
  } else $('url').focus();
}

$('provider').addEventListener('change', () => { choice = $('provider').value; serverShown = shareShown = null; confirming = null; errors.builtIn = null; render(); });
$('use-built-in').addEventListener('click', () => {
  errors.builtIn = null;
  void act('builtIn', 'setProvider', { kind: 'built-in' }, (message) => { errors.builtIn = message; })
    .then(ok => { if (ok) { resetForm(); choice = 'built-in'; render(); } });
});
$('retry').addEventListener('click', () => {
  const provider = view.provider;
  const input = provider.kind === 'built-in' ? { kind: 'built-in' } : { kind: 'endpoint', url: provider.url, model: provider.model };
  errors.retry = null;
  void act('retry', 'setProvider', input, (message) => { errors.retry = message; });
});

$('share-switch').addEventListener('click', () => {
  errors.share = null;
  if (sharedNow()) { confirming = 'off'; render(); $('off-no').focus(); return; }
  void act('share', 'setSharing', { on: true }, (message) => { errors.share = message; });
});
$('off-no').addEventListener('click', () => { confirming = null; render(); $('share-switch').focus(); });
$('off-yes').addEventListener('click', async () => {
  confirming = null;
  await act('share', 'setSharing', { on: false }, (message) => { errors.share = message; });
  $('share-switch').focus();
});
$('share-new').addEventListener('click', () => { confirming = 'newKey'; errors.share = null; render(); $('key-no').focus(); });
$('key-no').addEventListener('click', () => { confirming = null; render(); $('share-new').focus(); });
$('key-yes').addEventListener('click', async () => {
  confirming = null; shareShown = null;
  await act('share', 'newApiKey', null, (message) => { errors.share = message; });
  $('share-new').focus();
});
$('share-show').addEventListener('click', async () => {
  if (shareShown) { shareShown = null; render(); return; }
  try { shareShown = (await call('revealApiKey')).apiKey; errors.share = null; } catch (error) { errors.share = error.message; }
  render();
});
$('share-copy').addEventListener('click', async () => {
  let apiKey;
  try { apiKey = (await call('revealApiKey')).apiKey; } catch (error) { errors.share = error.message; render(); return; }
  try { await navigator.clipboard.writeText(apiKey); shareCopy = 'copied'; }
  catch { shareShown = apiKey; render(); getSelection().selectAllChildren($('share-key')); shareCopy = 'press'; }
  render();
  setTimeout(() => { shareCopy = 'copy'; render(); }, 2000);
});

$('server-show').addEventListener('click', async () => {
  if (serverShown) { serverShown = null; render(); return; }
  try { serverShown = (await call('revealApiKey')).apiKey; } catch (error) { errors.server = error.message; }
  render();
});
$('server-change').addEventListener('click', () => { keyMode = 'enter'; serverShown = null; render(); $('key').focus(); });
$('server-keep').addEventListener('click', () => { keyMode = 'saved'; $('key').value = ''; formDirty = isDirty(); render(); $('server-change').focus(); });
$('server-remove').addEventListener('click', () => { keyMode = 'removed'; serverShown = null; $('key').value = ''; formDirty = true; render(); $('server-undo').focus(); });
$('server-undo').addEventListener('click', () => { keyMode = 'saved'; formDirty = isDirty(); render(); $('server-remove').focus(); });
for (const id of ['url', 'key', 'model']) {
  $(id).addEventListener('input', () => { formDirty = isDirty(); errors.server = null; errors.url = false; render(); });
  $(id).addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void saveServer(); } });
}
$('server-save').addEventListener('click', () => void saveServer());
$('server-cancel').addEventListener('click', () => { resetForm(); render(); $('provider').focus(); });

addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !confirming) return;
  const back = confirming === 'off' ? $('share-switch') : $('share-new');
  confirming = null; render(); back.focus();
});

$('lang').addEventListener('change', async () => {
  const value = $('lang').value; const saved = $('saved');
  busy = 'language'; actions += 1; render(); saved.className = 'hint'; saved.textContent = t('saving');
  try { take(await call('setLanguage', { language: value })); saved.className = 'ok'; saved.textContent = t('saved'); }
  catch (error) { saved.className = 'error'; say(saved, error.message); }
  finally { busy = null; $('lang').disabled = false; render(); setTimeout(() => { if (saved.textContent === t('saved')) saved.textContent = ''; }, 2000); }
});

// ---------------------------------------------------------------- reading, again while something is running
let timer = null;
async function read() {
  clearTimeout(timer);
  const started = actions;
  if (!busy) {
    try {
      const next = await call('getSettings');
      if (started === actions && !busy) take(next);
    } catch (error) {
      if (started === actions && !busy) {
        view = null;
        shareShown = serverShown = null;
        text($('share-key'), DOTS); text($('server-key'), DOTS);
        show($('main'), false); show($('note'), true);
        if (/turned off on this node/.test(error.message)) { $('note').dataset.i18n = 'off'; text($('note'), t('off')); }
        else { delete $('note').dataset.i18n; say($('note'), error.message); }
      }
    }
  }
  schedule(view && view.status.state === 'gettingReady' ? 1000 : 4000);
}
function schedule(delay) { clearTimeout(timer); timer = setTimeout(read, delay); }

function translatePage() {
  document.documentElement.lang = LOCALE;
  document.querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((e) => { e.placeholder = t(e.dataset.i18nPlaceholder); });
  document.querySelectorAll('[data-i18n-aria]').forEach((e) => { e.setAttribute('aria-label', t(e.dataset.i18nAria)); });
  render();
}

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const message = event.data || {};
  if (typeof message.locale === 'string') { LOCALE = Object.hasOwn(TEXT, message.locale) ? message.locale : 'en'; translatePage(); return; }
  const waiting = pending.get(message.id); if (!waiting) return; pending.delete(message.id);
  message.ok ? waiting.resolve(message.output) : waiting.reject(new Error(message.error || 'The extension did not answer.'));
});
// The page tells its frame how tall it is (contract §5): no id, no reply.
const tellHeight = () => parent.postMessage({ resize: { height: Math.ceil(document.documentElement.getBoundingClientRect().height) } }, '*');
new ResizeObserver(tellHeight).observe(document.documentElement);
translatePage();
void read();
