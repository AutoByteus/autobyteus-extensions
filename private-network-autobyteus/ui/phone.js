// A phone's panel on AutoByteus VPN's page: "Add a phone" and a phone's new code. It shares the page's state (`ui`,
// `view`) and helpers, which page.js defines; page.js calls it.

/** A plain shield beside "Scan with WireGuard": never WireGuard's logo. */
const shield = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M10 2.8 16 5v4.6c0 3.6-2.5 6.3-6 7.6-3.5-1.3-6-4-6-7.6V5l6-2.2Z" stroke-linejoin="round"/></svg>';

/** The program's rows of dark and light modules as one drawing, with the white margin a camera needs around it. */
function qrSvg(rows) {
  const path = rows.map((row, y) => [...row.matchAll(/1+/g)].map((run) => `M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`).join('')).join('');
  const side = rows.length + 8;
  return `<svg viewBox="-4 -4 ${side} ${side}" shape-rendering="crispEdges" role="img" aria-label="${h('qrAlt')}"><path d="${path}" fill="#111827"/></svg>`;
}

/**
 * "Add a phone", and a phone's new code: one code and the app that scans it. The page notices the phone by itself and
 * its one main button leads on to AutoByteus's own code.
 */
function phonePanel() {
  const phone = ui.phone;
  const close = button('closePhone', 'secondary', 'close');
  const box = (body) => `<div class="panel">${body}</div>`;
  const reached = (sentence, actions) => box(`<p class="ok" role="status">✓ ${sentence}</p><div class="row">${actions}</div>`);
  if (phone.step === 'done') return reached(h('phoneDone', { name: phone.name, node: view.node }), `${button('addPhone', 'secondary', 'addAnother')}${close}`);
  if (phone.step === 'back') return reached(h('phoneBack', { name: phone.name }), close);
  if (phone.step === 'on') return reached(h('phoneOn'), `${button('phoneNext', 'primary', 'phoneNext')}${close}`);
  if (phone.step === 'left') return box(`<p role="status"><span class="spin"></span> ${h('phoneOffAgain')}</p>${close}`);

  const title = `<div class="tight">${phone.renew ? '' : `<small>${h('step1')}</small>`}<h3 id="phoneTitle" tabindex="-1">${h(phone.renew ? 'renewTitle' : 'phoneTitle', { name: phone.name })}</h3></div>`;
  if (phone.step === 'making') return box(`${title}<p><span class="spin"></span></p>`);
  if (phone.step === 'failed') return box(`${title}<p class="error" role="alert">${h('FAILED')}</p><div class="row">${button('newPhoneCode', 'primary', 'tryAgain')}${close}</div>`);
  if (phone.step === 'expired') return box(`${title}<p class="error" role="status">${h('qrOver')}</p><div class="row">${button('newPhoneCode', 'primary', 'newQr')}${close}</div>`);

  const cloud = view.placement === 'cloud';
  const unproven = !view.portProven;
  const port = { port: view.port };
  // macOS asks when the first device connects, often while the owner is at that device: he reads it here before.
  const how = ui.portHow ? `${portSteps(ui.portEdit, 'changePhonePort', 'cancelPort')}${view.onMac ? proofLine() : ''}` : '';
  const warning = unproven ? `<div class="note warn"><p>${h('portMaybe', port)}</p>${fold('portHow', ui.portHow, 'portHow')}${how}</div>` : '';
  const lines = phone.renew ? [h('renew1', { name: phone.name }), h('renew2')] : [h('phone1'), h('phone2')];
  const steps = `${lines.map((line) => `<li>${line}</li>`).join('')}<li>${h('phone3')}<small>${h('phone3b')}</small></li>`;
  const checks = unproven ? `<li>${h('help1')}</li>${cloud ? '' : `<li>${h('help3')}</li>`}` : `<li>${h('trouble3', port)}</li>`;
  const trouble = ui.trouble ? `<ul class="steps"><li>${h('trouble1')}</li><li>${h('trouble2')}</li>${checks}</ul><button type="button" class="link" id="newPhoneCode">${h('newQr')}</button>` : '';
  return box(`${title}${warning}<div class="scan"><figure class="qr">${qrSvg(phone.rows)}<figcaption>${shield}${h('scanWith')}</figcaption></figure>
    <div><ul class="steps">${steps}</ul><p class="text" role="status"><span class="spin"></span> ${h('waiting')}</p>${fold('trouble', ui.trouble, 'phoneTrouble')}${trouble}</div></div>${close}`);
}

/**
 * The phone's panel follows what `page` says about its phone; the first state that fits. An answer asked before its
 * code was made says nothing about it. True when the next step has just appeared.
 */
function followPhone() {
  const phone = ui.phone;
  if (!phone || ['making', 'failed', 'done', 'back'].includes(phone.step) || answered < phone.since || view.state !== 'server') return false;
  const device = view.devices.find((each) => each.id === phone.id);
  // A new code stands in its phone's row: without the row there is no place for it.
  if (!device && phone.renew) { closePanel(); return false; }
  if (device) phone.name = device.name;
  const before = phone.step;
  if (device?.state === 'connected') phone.step = !device.paired ? 'on' : phone.renew && phone.wasPaired ? 'back' : 'done';
  else if (device?.state === 'away') phone.step = 'left';
  else phone.step = !device || Date.now() >= Date.parse(phone.expiresAt) ? 'expired' : 'code';
  return phone.step === 'on' && before !== 'on';
}

/** What another page asked for, once: only where this page's own button would do it. */
function openAsked() {
  if (!toOpen || !view || view.state === 'starting') return;
  const { panel, device } = toOpen;
  toOpen = null;
  if (view.state !== 'server' || [...NO_NEW_DEVICE, 'noAddress'].includes(view.problem)) return;
  const old = view.devices.some((each) => each.id === device && each.kind === 'phone' && each.state === 'old');
  if (panel === 'addPhone' || (panel === 'newCode' && old)) {
    opener = 'addPhone';
    newPhone(panel === 'newCode' ? device : null);
  }
}

/** "Add a phone", or a new code for the phone with this id: the press was the wish, so the code is made at once. */
async function newPhone(id, { portHow = false } = {}) {
  const device = view.devices.find((each) => each.id === id);
  closePanel();
  ui.ask = '';
  ui.portHow = portHow;
  const phone = { renew: Boolean(device), id: id ?? '', name: device?.name ?? '', wasPaired: Boolean(device?.paired), step: 'making', rows: null, expiresAt: '', since: 0 };
  ui.phone = phone;
  draw();
  document.getElementById('phoneTitle')?.focus({ preventScroll: true });
  try {
    const made = await act('addPhone', id ? { device: id } : undefined);
    Object.assign(phone, { id: made.device, rows: made.qr, expiresAt: made.expiresAt, since: question + 1, step: 'code' });
  } catch {
    phone.step = 'failed';
  }
  // Closed, or another code asked for, meanwhile.
  if (ui.phone !== phone) return;
  draw();
  refresh();
  // AutoByteus gives the frame its new height first.
  setTimeout(() => document.getElementById('phoneTitle')?.closest('.panel').scrollIntoView({ block: 'nearest' }), 200);
}
