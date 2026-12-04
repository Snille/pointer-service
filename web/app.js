// Teach UI: pick a target, move the dot with the sliders, save the aim.
const $ = selector => document.querySelector(selector);
const state = { targets: [], pointers: [], selected: null, onlyUntaught: false, info: {}, teachRevision: null };

// ---------- API ----------
async function api(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  const key = localStorage.getItem('apiKey');
  if (key) headers['x-api-key'] = key;
  const response = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (response.status === 401) {
    const entered = prompt('This Pointer Service needs an API key:');
    if (entered) { localStorage.setItem('apiKey', entered.trim()); return api(method, path, body); }
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

let toastTimer;
function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `alert show${error ? ' danger' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = `alert${error ? ' danger' : ''}`; }, error ? 6000 : 2500);
}
const run = work => async (...args) => { try { await work(...args); } catch (e) { toast(e.message, true); } };

// ---------- Live movement ----------
// One request at a time: while a move is under way, only the newest position waits.
let inFlight = false, pending = null;
function queueMove() {
  if (!$('#live').checked || !$('#pointer').value) return;
  pending = { pointer: $('#pointer').value, pan: Number($('#pan').value), tilt: Number($('#tilt').value) };
  if (!inFlight) sendMove();
}
async function sendMove() {
  if (!pending) return;
  const move = pending; pending = null; inFlight = true;
  try { await api('POST', '/point-raw', move); }
  catch (e) { toast(e.message, true); pending = null; }
  finally { inFlight = false; if (pending) sendMove(); }
}

function setAxis(axis, value, move = true) {
  const v = Math.min(180, Math.max(0, Math.round(Number(value) * 10) / 10));
  if (!Number.isFinite(v)) return;
  $(`#${axis}`).value = v;
  $(`#${axis}-n`).value = v;
  if (move) queueMove();
}
for (const axis of ['pan', 'tilt']) {
  $(`#${axis}`).addEventListener('input', e => setAxis(axis, e.target.value));
  $(`#${axis}-n`).addEventListener('change', e => setAxis(axis, e.target.value));
}
// A reversed axis flips the slider, the nudge buttons and the arrow keys. The angle itself is unchanged.
const sign = axis => ($(`#${axis}-reverse`).checked ? -1 : 1);
const nudge = (axis, delta) => setAxis(axis, Number($(`#${axis}`).value) + sign(axis) * delta);
document.querySelectorAll('.nudge').forEach(b => b.addEventListener('click', () => nudge(b.dataset.axis, Number(b.dataset.step))));

function showReverse() {
  const p = state.pointers.find(x => x.id === $('#pointer').value);
  for (const axis of ['pan', 'tilt']) {
    const on = !!p?.[axis === 'pan' ? 'reversePan' : 'reverseTilt'];
    $(`#${axis}-reverse`).checked = on;
    $(`#${axis}-reverse`).disabled = !p;
    $(`#${axis}`).classList.toggle('reversed', on);
  }
}
for (const axis of ['pan', 'tilt']) {
  $(`#${axis}-reverse`).addEventListener('change', run(async e => {
    const p = state.pointers.find(x => x.id === $('#pointer').value);
    if (!p) return;
    const field = axis === 'pan' ? 'reversePan' : 'reverseTilt';
    try { await api('POST', '/pointers', { id: p.id, name: p.name, driver: p.driver, haDevice: p.haDevice || undefined,
      haEntity: p.haEntity || undefined, enabled: p.enabled, [field]: e.target.checked }); }
    finally { await loadPointers(); }
  }));
}
document.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) && document.activeElement.type !== 'range') return;
  const step = e.shiftKey ? 1 : 0.1;
  const map = { ArrowLeft: ['pan', -step], ArrowRight: ['pan', step], ArrowDown: ['tilt', -step], ArrowUp: ['tilt', step] };
  if (!map[e.key]) return;
  e.preventDefault();
  const [axis, delta] = map[e.key];
  nudge(axis, delta);
});

// ---------- Targets ----------
async function loadTargets() {
  state.targets = (await api('GET', '/targets')).targets;
  renderTargets();
  if (state.selected) selectTarget(state.selected, false);
}

function renderTargets() {
  const q = $('#filter').value.trim().toLowerCase();
  const list = $('#targets');
  list.replaceChildren();
  const shown = state.targets.filter(t =>
    (!q || t.name.toLowerCase().includes(q) || t.title?.toLowerCase().includes(q)) && (!state.onlyUntaught || !t.aims.length));
  for (const t of shown) {
    const li = document.createElement('li');
    if (t.name === state.selected) li.className = 'selected';
    const left = document.createElement('div');
    const name = document.createElement('div'); name.className = 'name'; name.textContent = t.name;
    left.append(name);
    if (t.title) { const title = document.createElement('div'); title.className = 'title'; title.textContent = t.title; left.append(title); }
    const badge = document.createElement('span');
    badge.className = `tag${t.aims.length ? ' ok' : ''}`;
    badge.textContent = t.aims.length ? `${t.aims.length} aim${t.aims.length > 1 ? 's' : ''}` : 'untaught';
    li.append(left, badge);
    li.addEventListener('click', () => selectTarget(t.name));
    list.append(li);
  }
  if (!shown.length) {
    const li = document.createElement('li'); li.className = 'muted';
    li.textContent = state.targets.length ? 'No target matches.' : 'No targets yet. Add one or import from Storage System.';
    list.append(li);
  }
}

function selectTarget(name, loadAim = true) {
  const target = state.targets.find(t => t.name === name);
  const previous = state.selected;
  state.selected = target ? target.name : null;
  // The service remembers the chosen target, so a hardware controller can save aims for it.
  if (state.selected !== previous) api('PUT', '/teach', { target: state.selected }).catch(e => toast(e.message, true));
  $('#target-title').textContent = target ? target.name : 'Pick a target';
  $('#target-sub').textContent = target ? [target.title, target.source === 'storagesystem' ? 'from Storage System' : ''].filter(Boolean).join(' · ') : '';
  for (const id of ['#save', '#point-at', '#delete-target']) $(id).disabled = !target;
  renderAims(target);
  renderTargets();
  // Start from the saved aim of the chosen pointer, so a small correction is quick.
  if (target && loadAim) {
    const aim = target.aims.find(a => a.pointer === $('#pointer').value) || target.aims[0];
    if (aim) {
      $('#pointer').value = aim.pointer; showReverse();
      setAxis('pan', aim.pan, false); setAxis('tilt', aim.tilt, false);
      queueMove();
    }
  }
}

function renderAims(target) {
  const body = $('#aims tbody');
  body.replaceChildren();
  if (!target?.aims.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 5; td.className = 'muted'; td.textContent = target ? 'No aims yet. Move the dot onto the place and press Save aim.' : '';
    tr.append(td); body.append(tr); return;
  }
  target.aims.forEach((aim, index) => {
    const tr = document.createElement('tr');
    const cells = [String(index + 1), aim.pointer, aim.pan.toFixed(1), aim.tilt.toFixed(1)];
    cells.forEach((c, i) => { const td = document.createElement('td'); td.textContent = c; if (i > 1) td.className = 'num'; tr.append(td); });
    const td = document.createElement('td'); td.className = 'actions';
    td.append(
      button('Show', run(async () => {
        $('#pointer').value = aim.pointer; showReverse(); setAxis('pan', aim.pan, false); setAxis('tilt', aim.tilt, false);
        await api('POST', '/point-raw', { pointer: aim.pointer, pan: aim.pan, tilt: aim.tilt });
      }), false, 'eye'),
      button('', run(() => reorder(target, index, -1)), index === 0, 'arrow-up', 'Move up'),
      button('', run(() => reorder(target, index, 1)), index === target.aims.length - 1, 'arrow-down', 'Move down'),
      button('Delete', run(async () => {
        if (!confirm(`Delete the aim of ${aim.pointer} for ${target.name}?`)) return;
        await api('DELETE', `/targets/${encodeURIComponent(target.name)}/aims/${encodeURIComponent(aim.pointer)}`);
        await loadTargets();
      }), false, 'trash-2')
    );
    tr.append(td); body.append(tr);
  });
}

// Moves one aim up or down in the preferred order, then writes the new order 0, 1, 2...
async function reorder(target, index, delta) {
  const aims = [...target.aims];
  const [moved] = aims.splice(index, 1);
  aims.splice(index + delta, 0, moved);
  for (const [priority, a] of aims.entries()) {
    await api('PUT', `/targets/${encodeURIComponent(target.name)}/aims/${encodeURIComponent(a.pointer)}`, { pan: a.pan, tilt: a.tilt, priority });
  }
  await loadTargets();
}

// A small ghost button from the kit, with an optional Lucide icon in front of the label.
function button(label, onClick, disabled = false, icon = '', title = '') {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'small ghost'; b.disabled = disabled;
  if (title) { b.title = title; b.setAttribute('aria-label', title); }
  if (icon) b.append(lucide(icon));
  if (label) b.append(label);
  b.addEventListener('click', onClick);
  return b;
}
function lucide(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'lucide inline'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#lucide-${name}`);
  svg.append(use);
  return svg;
}

$('#filter').addEventListener('input', renderTargets);
$('#show-untaught').addEventListener('click', () => {
  state.onlyUntaught = !state.onlyUntaught;
  $('#show-untaught').setAttribute('aria-pressed', String(state.onlyUntaught));
  $('#show-untaught').classList.toggle('on', state.onlyUntaught);
  renderTargets();
});
$('#new-target').addEventListener('submit', run(async e => {
  e.preventDefault();
  const name = e.target.elements.name.value.trim();
  await api('POST', '/targets', { name });
  e.target.reset();
  await loadTargets();
  selectTarget(name, false);
}));
$('#import').addEventListener('click', run(async () => {
  $('#import').disabled = true;
  try {
    const r = await api('POST', '/import/storagesystem');
    toast(`Storage System: ${r.found} locations, ${r.added} new.`);
    await loadTargets();
  } finally { $('#import').disabled = false; }
}));
$('#save').addEventListener('click', run(async () => {
  if (!state.selected || !$('#pointer').value) throw new Error('Pick a target and a pointer first.');
  await api('PUT', `/targets/${encodeURIComponent(state.selected)}/aims/${encodeURIComponent($('#pointer').value)}`,
    { pan: Number($('#pan').value), tilt: Number($('#tilt').value) });
  toast(`Saved ${$('#pointer').value} → ${state.selected}.`);
  await loadTargets();
}));
$('#point-at').addEventListener('click', run(async () => {
  const r = await api('POST', '/point-at', { target: state.selected });
  toast(`Pointing with ${r.pointed.map(p => p.pointer).join(', ')}.`);
}));
$('#park').addEventListener('click', () => { setAxis('pan', 90, false); setAxis('tilt', 90); });
$('#off').addEventListener('click', run(async () => {
  if (!$('#pointer').value) return;
  await api('POST', '/laser-off', { pointer: $('#pointer').value });
}));
$('#all-off').addEventListener('click', run(async () => {
  const r = await api('POST', '/laser-off', {});
  toast(r.failed.length ? `Off: ${r.off.join(', ') || 'none'}. Failed: ${r.failed.map(f => f.pointer).join(', ')}.` : 'All lasers off.', !!r.failed.length);
}));
$('#delete-target').addEventListener('click', run(async () => {
  if (!state.selected || !confirm(`Delete target ${state.selected} and its aims?`)) return;
  await api('DELETE', `/targets/${encodeURIComponent(state.selected)}`);
  state.selected = null;
  await loadTargets();
  selectTarget(null);
}));
$('#pointer').addEventListener('change', () => { localStorage.setItem('pointer', $('#pointer').value); showReverse(); selectTarget(state.selected); });

// ---------- Pointers ----------
async function loadPointers() {
  state.pointers = (await api('GET', '/pointers')).pointers;
  const select = $('#pointer');
  const previous = select.value || localStorage.getItem('pointer');
  select.replaceChildren(...state.pointers.filter(p => p.enabled).map(p => new Option(`${p.name} (${p.id})`, p.id)));
  if (state.pointers.some(p => p.id === previous)) select.value = previous;
  showReverse();

  const body = $('#pointers tbody');
  body.replaceChildren();
  for (const p of state.pointers) {
    const tr = document.createElement('tr');
    for (const c of [p.id, p.name, p.driver, [p.haDevice, p.haEntity, p.host].filter(Boolean).join(' / ') || '—']) {
      const td = document.createElement('td'); td.textContent = c; tr.append(td);
    }
    const status = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `tag ${p.enabled ? (p.status?.online ? 'ok' : 'danger') : ''}`;
    badge.textContent = p.enabled ? (p.status?.online ? 'online' : 'offline') : 'disabled';
    badge.title = p.status?.detail || '';
    status.append(badge); tr.append(status);
    const actions = document.createElement('td'); actions.className = 'actions';
    actions.append(
      button('Edit', () => fillPointerForm(p), false, 'pencil'),
      button('Delete', run(async () => {
        if (!confirm(`Delete pointer ${p.id} and all its aims?`)) return;
        await api('DELETE', `/pointers/${encodeURIComponent(p.id)}`);
        await Promise.all([loadPointers(), loadTargets()]);
      }), false, 'trash-2')
    );
    tr.append(actions); body.append(tr);
  }
  if (!state.pointers.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 6; td.className = 'muted'; td.textContent = 'No pointers yet. Add one below.';
    tr.append(td); body.append(tr);
  }
}

function fillPointerForm(p) {
  const f = $('#pointer-form');
  for (const k of ['id', 'name', 'driver', 'haDevice', 'haEntity', 'host']) f.elements[k].value = p[k] || '';
  f.elements.enabled.checked = p.enabled;
}
$('#pointer-form').addEventListener('submit', run(async e => {
  e.preventDefault();
  const f = e.target.elements;
  await api('POST', '/pointers', {
    id: f.id.value.trim(), name: f.name.value.trim() || undefined, driver: f.driver.value,
    haDevice: f.haDevice.value.trim() || undefined, haEntity: f.haEntity.value.trim() || undefined,
    host: f.host.value.trim(), enabled: f.enabled.checked
  });
  toast(`Saved pointer ${f.id.value.trim()}.`);
  e.target.reset(); f.driver.value = state.info.defaultDriver;
  await loadPointers();
}));

// ---------- Tour ----------
function showTour(tour) {
  const f = $('#tour-form');
  f.seconds.value = tour.seconds; f.rounds.value = tour.rounds;
}
$('#tour-form').addEventListener('submit', run(async e => {
  e.preventDefault();
  const f = e.target;
  showTour(await api('PUT', '/settings/tour', { seconds: Number(f.seconds.value), rounds: Number(f.rounds.value) }));
  toast('Tour saved.');
}));

// ---------- Hardware controller ----------
// A controller saves aims for the chosen target through the service. Poll for its saves and
// reload, so the table shows the new aim.
async function watchTeach() {
  try {
    const teach = await api('GET', '/teach');
    if (state.teachRevision !== null && teach.revision !== state.teachRevision) {
      await loadTargets();
      if (teach.target) toast(`Saved from the controller → ${teach.target}.`);
    }
    state.teachRevision = teach.revision;
  } catch { /* The next poll tries again. */ }
}
setInterval(watchTeach, 2000);

// ---------- Start ----------
run(async () => {
  state.info = await api('GET', '/info');
  $('#version').textContent = `v${state.info.version}`;
  $('#import').hidden = !state.info.importer;
  const driver = $('#pointer-form').elements.driver;
  driver.replaceChildren(...state.info.drivers.map(d => new Option(d, d)));
  driver.value = state.info.defaultDriver;
  showTour(await api('GET', '/settings/tour'));
  await loadPointers();
  await loadTargets();
  // Pick up the target chosen last time (also in another browser).
  const teach = await api('GET', '/teach');
  state.teachRevision = teach.revision;
  if (teach.target && !state.selected) selectTarget(teach.target);
})();
