/* MicKeeper window. The rules and the audio live in the Rust backend; this file shows its state and sends edits back. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const pad = n => String(n).padStart(2, '0');
  const hm = t => `${pad(Math.floor((((t % 1440) + 1440) % 1440) / 60))}:${pad(((t % 1440) + 1440) % 60)}`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const NS = 'http://www.w3.org/2000/svg';
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  const blank = (name, text) => ({ name, vol: 0, st: 'off', text, available: false });
  const state = {
    view: 'today', selected: 0, rev: 0, ready: false,
    auto: true, capKeys: true, prefs: { login: false, background: true, menubar: true },
    hearing: { enabled: true, threshold: 70, minutes: 60, lowerTo: 50, headphonesOnly: true },
    apps: [], devices: [], blocks: [{ name: 'All day', start: 0, vol: 40 }],
    status: { now: 0, connected: '', mic: blank('', 'Starting…'), sound: blank('', 'Starting…'), apps: [], hold: false, history: [] },
    installed: [],
  };
  const CONFIG_KEYS = ['auto', 'capKeys', 'prefs', 'hearing', 'apps', 'devices', 'blocks'];
  const config = () => Object.fromEntries([['rev', state.rev], ...CONFIG_KEYS.map(k => [k, state[k]])]);

  /* A slider being dragged, or a menu that is open, must not be redrawn under the pointer.
     The Mac web view does not focus these on a click, so focus alone cannot tell us. */
  let held = null;
  const using = el => el === document.activeElement || el === held;
  const inside = host => host.contains(document.activeElement) || (held !== null && host.contains(held));
  addEventListener('pointerdown', e => { held = e.target.closest?.('input[type="range"], select') || null; }, true);
  for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, () => { if (held && held.matches('input')) { held = null; render(); } }, true);
  addEventListener('change', () => { if (held) { held = null; queueMicrotask(render); } }, true);

  /* ---- talking to the backend ---- */
  function adopt(snap) {
    if (!snap) return;
    if (snap.config.rev >= state.rev) { for (const k of CONFIG_KEYS) state[k] = snap.config[k]; state.rev = snap.config.rev; }
    state.status = snap.status; state.ready = true;
    state.selected = clamp(state.selected, 0, state.blocks.length - 1);
    render();
  }
  const call = (cmd, args) => invoke(cmd, args).then(adopt).catch(e => console.error(cmd, e));
  function push() { state.rev++; render(); return call('set_config', { config: config() }); }

  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const MODES = { schedule: 'Follow the schedule', fixed: 'Set to a fixed volume', off: 'Leave unchanged' };
  const NO_DEVICE = { id: '', name: 'No output device', kind: '', mode: 'off', fixed: 0, limit: 100 };
  const dev = () => state.devices.find(d => d.id === state.status.connected) || NO_DEVICE;
  const sorted = () => [...state.blocks].sort((a, b) => a.start - b.start);
  const liveOf = i => state.status.apps[i] || { running: false, onMic: false };

  function blockAt(t) {
    const bs = sorted();
    let i = bs.length - 1;
    bs.forEach((b, k) => { if (b.start <= t) i = k; });
    return { block: bs[i], next: bs[(i + 1) % bs.length] };
  }
  const current = () => ({ ...state.status.sound, ...blockAt(state.status.now) });
  function currentMic() {
    const i = state.auto ? state.apps.findIndex((a, k) => a.mic && liveOf(k).onMic) : -1;
    return { ...state.status.mic, app: i < 0 ? null : state.apps[i] };
  }

  function appRows(host, compact) {
    const list = state.apps;
    const label = l => !l.running ? 'Not running' : l.onMic ? 'Using microphone' : 'Open, microphone idle';
    const cls = l => 'st ' + (!l.running ? 'waiting' : l.onMic ? 'active' : '');
    if (inside(host) && (held || document.activeElement.matches('input')) && host.children.length === list.length) {   // keep the drag alive
      [...host.children].forEach((li, k) => {
        const a = list[k], l = liveOf(k);
        $$('output', li).forEach(o => { o.textContent = a[o.dataset.on] ? a[o.dataset.f] + '%' : 'Off'; });
        const s = $('.who .st', li); s.className = cls(l); s.textContent = label(l);
      });
      return;
    }
    host.innerHTML = list.map((a, i) => {
      const n = esc(a.name), l = liveOf(i);
      const ctl = (act, f, on, lab) => `<div class="ctl${on ? ' on' : ''}">
          <button type="button" role="switch" class="sw" aria-checked="${on}" data-app="${i}" data-act="${act}" aria-label="${lab} for ${n}"></button>
          <span class="ctl-name">${lab}</span>
          <input type="range" min="0" max="100" value="${a[f]}" data-app="${i}" data-f="${f}" aria-label="${lab} level for ${n}"${on ? '' : ' disabled'}>
          <output data-f="${f}" data-on="${act}">${on ? a[f] + '%' : 'Off'}</output></div>`;
      return `<li class="${l.onMic ? 'running' : ''}">
        <span class="ico letter" aria-hidden="true">${n[0] || '?'}</span>
        <span class="who"><strong>${n}</strong><span class="${cls(l)}">${label(l)}</span></span>
        ${ctl('mic', 'micLevel', a.mic, 'Microphone')}${ctl('sound', 'soundLevel', a.sound, 'Sound')}
        ${compact ? '' : `<button type="button" class="btn small quiet" data-app="${i}" data-act="remove" aria-label="Remove ${n}">Remove</button>`}
      </li>`;
    }).join('');
  }

  /* ---- the day plot ---- */
  function el(name, attrs = {}, text) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }
  function plot(host, { editable = false, showNow = true } = {}) {
    const W = host.clientWidth, H = host.clientHeight;
    if (!W || !H) return;
    const real = dev(), now = state.status.now;
    const d = editable ? { ...real, mode: 'schedule', limit: 100 } : real;   // the editor always shows the schedule itself
    const m = { l: 4, r: 4, t: 34, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const x = t => m.l + (t / 1440) * pw, y = v => m.t + (1 - v / 100) * ph;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
    svg.append(el('title', {}, d.mode === 'off'
      ? `${d.name} is left unchanged.`
      : `Volume across the day. ` + sorted().map(b => `${b.name} from ${hm(b.start)} at ${Math.min(b.vol, d.limit)}%`).join(', ') + '.'));
    const step = W < 520 ? 6 : W < 760 ? 4 : 2;
    for (let h = 0; h <= 24; h += step)
      svg.append(el('text', { x: x(h * 60), y: H - 6, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' }, pad(h)));
    svg.append(el('path', { d: `M${m.l} ${y(0) + .5}H${W - m.r}`, class: 'base' }));
    if (d.mode === 'off') {
      svg.append(el('text', { x: W / 2, y: m.t + ph / 2, 'text-anchor': 'middle', class: 'blk-label' },
        d.id ? 'MicKeeper leaves this device unchanged. Choose a rule for it in Devices.' : 'No output device is connected.'));
      host.replaceChildren(svg); return;
    }
    const SLOT = 30, cw = pw / 48, gap = Math.min(4, cw * .28);
    const sel = editable ? state.blocks[state.selected] : null;
    for (let t = 0; t < 1440; t += SLOT) {
      const blk = blockAt(t).block;
      const v = Math.min(d.mode === 'fixed' ? d.fixed : blk.vol, d.limit);
      const isNow = showNow && now >= t && now < t + SLOT;
      const h = Math.max(3, (v / 100) * ph);
      svg.append(el('rect', { x: x(t) + gap / 2, y: m.t + ph - h, width: cw - gap, height: h, rx: Math.min(4, (cw - gap) / 2),
        class: 'col' + (isNow ? ' now' : '') + (sel && blk === sel ? ' sel' : '') + (showNow && t + SLOT <= now ? ' past' : '') }));
    }
    if (d.limit < 100) svg.append(el('path', { d: `M${m.l} ${y(d.limit)}H${W - m.r}`, class: 'limit' }));
    const bs = d.mode === 'schedule' ? sorted() : [];
    bs.forEach((b, i) => {
      const nxt = bs[(i + 1) % bs.length];
      const spans = bs.length === 1 ? [[0, 1440]] : nxt.start > b.start ? [[b.start, nxt.start]] : [[b.start, 1440], [0, nxt.start]].filter(s => s[1] > s[0]);
      const idx = state.blocks.indexOf(b), v = Math.min(b.vol, d.limit);
      spans.forEach(([a, z]) => {
        const w = x(z) - x(a), label = `${b.name} ${v}%`;
        if (w > label.length * 8 + 8) svg.append(el('text', { x: x(a) + gap / 2, y: clamp(y(v) - 10, 14, H), class: 'blk-label' + (idx === state.selected && editable ? ' sel' : '') }, label));
        if (editable) {
          const hit = el('rect', { x: x(a), y: 0, width: w, height: m.t + ph, class: 'hit' });
          hit.addEventListener('pointerdown', e => startDrag(e, idx, ph));
          svg.append(hit);
        }
      });
    });
    if (d.mode === 'fixed') svg.append(el('text', { x: m.l, y: y(Math.min(d.fixed, d.limit)) - 10, class: 'blk-label' }, `Fixed at ${Math.min(d.fixed, d.limit)}%`));
    host.replaceChildren(svg);
  }
  function startDrag(e, idx, ph) {
    state.selected = idx;
    const y0 = e.clientY, v0 = state.blocks[idx].vol;
    let moved = false;
    const move = ev => {
      if (Math.abs(ev.clientY - y0) < 3 && !moved) return;
      moved = true;
      state.blocks[idx].vol = clamp(Math.round(v0 - ((ev.clientY - y0) / ph) * 100), 0, 100);
      render();
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (moved) push(); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
    render();
  }

  /* ---- rendering ---- */
  function stateChip(d) {
    if (d.id !== state.status.connected) return '<span class="st waiting">Not connected</span>';
    const c = current();
    if (c.st === 'paused') return '<span class="st paused">Paused</span>';
    if (c.st === 'held') return '<span class="st override">Held</span>';
    if (c.st === 'override') return '<span class="st override">Changed by you</span>';
    if (c.st === 'off') return '<span class="st paused">Unchanged</span>';
    return '<span class="st active">Active</span>';
  }
  function render() {
    const d = dev(), cs = current(), m = currentMic(), now = state.status.now;
    // rail
    $('[data-count="devices"]').textContent = state.devices.length;
    $('[data-count="blocks"]').textContent = state.blocks.length;
    $('[data-count="apps"]').textContent = state.apps.length;
    $('[data-count="limit"]').textContent = d.limit < 100 ? d.limit + '%' : '';
    $('#autoLine').innerHTML = !state.auto ? '<strong>Automation is paused.</strong>'
      : d.mode === 'schedule' ? `Automation is on.<br>Next change at <strong class="num">${hm(cs.next.start)}</strong>`
      : 'Automation is on.';
    $('#connLine').innerHTML = `Output now<strong>${esc(d.name)}</strong>`;
    // overview
    const live = state.apps.filter((a, i) => (a.mic && liveOf(i).onMic) || (a.sound && liveOf(i).running)).length;
    $('#autoHead').textContent = !state.auto ? 'Automation is paused. Levels stay where you set them.'
      : `Automation is on. ${live} app ${live === 1 ? 'rule is' : 'rules are'} active now.`;
    $('#micName').textContent = m.name; $('#micVol').textContent = m.available ? m.vol : '–';
    const mr = $('#micRange'); mr.disabled = !m.available; if (!using(mr)) mr.value = m.vol;
    const mw = $('#micWhy'); mw.dataset.state = m.st; mw.lastElementChild.textContent = m.text;
    $('#nowVol').textContent = cs.available ? cs.vol : '–'; $('#nowDevice').textContent = cs.name;
    const why = $('#nowWhy'); why.dataset.state = cs.st; why.lastElementChild.textContent = cs.text;
    const range = $('#nowRange'); range.disabled = !cs.available; if (!using(range)) range.value = cs.vol;
    const tick = $('#limitTick'); tick.hidden = d.limit >= 100; tick.style.left = d.limit + '%'; tick.textContent = `Limit ${d.limit}%`;
    const pb = $('#pauseBtn'); pb.textContent = state.auto ? 'Pause automation' : 'Resume automation'; pb.setAttribute('aria-pressed', !state.auto);
    const hb = $('#holdBtn'); hb.textContent = state.status.hold ? 'Release' : 'Hold'; hb.setAttribute('aria-pressed', state.status.hold); hb.disabled = !state.auto || !cs.available;
    $('#todayChartTitle').textContent = `Today on ${d.name}`;
    $('#legendNow').textContent = `Now, ${hm(now)}`;
    $('#legendLimit').textContent = d.limit < 100 ? `Limit ${d.limit}%` : 'No limit set';
    appRows($('#micRows'), true); appRows($('#appRows'), false);
    $('#appsEmpty').hidden = state.apps.length > 0;
    if (!$('#micRows').children.length) $('#micRows').innerHTML = '<li class="none">No apps yet. Choose “Manage apps” to add the first one.</li>';
    const spare = state.installed.filter(a => !state.apps.some(x => x.bundleId === a.bundleId));
    const sel = $('#addAppSel');
    if (!using(sel) && sel.dataset.n !== String(spare.length)) {
      sel.innerHTML = '<option value="">Choose an app…</option>' + spare.map(a => `<option value="${esc(a.bundleId)}">${esc(a.name)}</option>`).join('');
      sel.dataset.n = spare.length;
    }
    $('#addApp').disabled = !sel.value;
    // devices
    const none = '<tr><td colspan="4" class="empty">No output device has connected yet.</td></tr>';
    if (!inside($('#deviceRows'))) $('#deviceRows').innerHTML = state.devices.map((x, i) => `
      <tr class="${x.id === state.status.connected ? 'current' : ''}"><td><strong>${esc(x.name)}</strong><small>${esc(x.kind)}</small></td>
      <td><select data-i="${i}" data-f="mode" aria-label="When ${esc(x.name)} connects">${Object.entries(MODES).map(([k, l]) => `<option value="${k}"${k === x.mode ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
      <td><div class="slider"><input type="range" min="0" max="100" value="${x.fixed}" data-i="${i}" data-f="fixed" aria-label="Fixed volume for ${esc(x.name)}"${x.mode === 'fixed' ? '' : ' disabled'}><output>${x.mode === 'fixed' ? x.fixed + '%' : ''}</output></div></td>
      <td>${stateChip(x)}</td></tr>`).join('') || none;
    else $$('#deviceRows tr').forEach((tr, i) => { const x = state.devices[i]; if (!x) return; $('output', tr).textContent = x.mode === 'fixed' ? x.fixed + '%' : ''; $('input', tr).disabled = x.mode !== 'fixed'; tr.lastElementChild.innerHTML = stateChip(x); });
    // schedule
    const bs = sorted();
    $('#blockRows').innerHTML = bs.map((b, k) => {
      const i = state.blocks.indexOf(b), nxt = bs[(k + 1) % bs.length];
      return `<tr class="pick${i === state.selected ? ' sel' : ''}" data-i="${i}"><td><button type="button" class="rowbtn" data-i="${i}" aria-pressed="${i === state.selected}">${esc(b.name)}</button></td>
        <td class="num">${hm(b.start)}</td><td class="num">${bs.length > 1 ? hm(nxt.start) : 'All day'}</td><td class="r">${b.vol}%</td></tr>`;
    }).join('');
    const sb = state.blocks[state.selected], k = bs.indexOf(sb);
    $('#blockFormTitle').textContent = `Edit ${sb.name || 'block'}`;
    if (document.activeElement !== $('#bName')) $('#bName').value = sb.name;
    if (document.activeElement !== $('#bStart')) $('#bStart').value = hm(sb.start);
    if (!using($('#bVol'))) $('#bVol').value = sb.vol;
    $('#bVolOut').textContent = sb.vol + '%';
    $('#bEnd').textContent = bs.length > 1 ? hm(bs[(k + 1) % bs.length].start) : 'the same time tomorrow';
    $('#bRemove').disabled = bs.length === 1;
    $('#addBlock').disabled = bs.length >= 6;
    // limit
    if (!inside($('#limitRows'))) $('#limitRows').innerHTML = state.devices.map((x, i) => `
      <tr class="${x.id === state.status.connected ? 'current' : ''}"><td><strong>${esc(x.name)}</strong><small>${esc(x.kind)}</small></td>
      <td><div class="slider"><input type="range" min="20" max="100" step="5" value="${x.limit}" data-i="${i}" data-f="limit" aria-label="Maximum volume for ${esc(x.name)}"></div></td>
      <td class="r"></td><td></td></tr>`).join('') || none;
    $$('#limitRows tr').forEach((tr, i) => {
      const x = state.devices[i], cells = tr.children; if (!x) return;
      cells[2].textContent = x.limit < 100 ? x.limit + '%' : 'None';
      const cut = x.mode === 'schedule' ? state.blocks.filter(b => b.vol > x.limit).map(b => b.name) : x.mode === 'fixed' && x.fixed > x.limit ? ['its fixed volume'] : [];
      cells[3].textContent = x.limit === 100 ? 'No ceiling' : cut.length ? `Caps ${cut.join(' and ')}` : 'Nothing is capped';
    });
    $('#capKeys').checked = state.capKeys;
    // hearing care
    const h = state.hearing, hl = state.status.hearing || { loudMinutes: 0, counting: false, active: false, applies: false };
    $('#hearOn').setAttribute('aria-checked', h.enabled); $('#hearOnMain').setAttribute('aria-checked', h.enabled);
    $('.hearing').classList.toggle('off', !h.enabled);
    for (const [id, k, unit] of [['#hThr', 'threshold', '%'], ['#hMin', 'minutes', ' min'], ['#hLow', 'lowerTo', '%']]) {
      const r = $(id); r.disabled = !h.enabled; if (!using(r)) r.value = h[k];
      $(id + 'Out').textContent = h[k] + unit;
    }
    $('#hHead').checked = h.headphonesOnly; $('#hHead').disabled = !h.enabled;
    const used = Math.min(hl.loudMinutes, h.minutes);
    $('#hearBar').style.width = $('#hearBarMain').style.width = (h.enabled ? (used / h.minutes) * 100 : 0) + '%';
    $('.care').classList.toggle('off', !h.enabled); $('.care').classList.toggle('hit', h.enabled && hl.active);
    $('#hearBarWrap').setAttribute('aria-label', `${used} of ${h.minutes} minutes of loud listening used today`);
    const ht = $('#hearText'); ht.dataset.state = !h.enabled ? 'off' : hl.active ? 'override' : hl.counting ? 'active' : 'off';
    ht.lastElementChild.textContent = !h.enabled ? 'Hearing care is off.'
      : hl.active ? `Today's ${h.minutes} minutes are used. Volume is held at ${h.lowerTo}% until tomorrow.`
      : `${used} of ${h.minutes} min of loud listening today` + (hl.counting ? '. Counting now.' : !hl.applies ? `. ${d.name} is not counted.` : '.');
    $('#hearLine').textContent = !h.enabled ? 'Off. Headphone volume is not restricted.'
      : hl.active ? `Today's ${h.minutes} loud minutes are used. Volume is held at ${h.lowerTo}% until tomorrow.`
      : !hl.applies ? 'On. This output is not counted, only headphones are.'
      : `On. ${used} of ${h.minutes} min above ${h.threshold}% used today.`;
    // settings
    $$('#prefRows .sw').forEach(b => b.setAttribute('aria-checked', !!state.prefs[b.dataset.pref]));
    $('#prefNote').textContent = !state.prefs.background ? 'With this off, closing the window quits MicKeeper and your rules stop until you open it again.'
      : !state.prefs.menubar ? 'Without the menu bar icon, open MicKeeper again from the Dock, Launchpad or Spotlight.' : '';
    // history
    const hist = state.status.history;
    $('#historyRows').innerHTML = hist.map(h => `<tr><td class="num">${hm(h.t)}</td><td>${esc(h.dev)}</td><td class="r">${h.from}% to ${h.to}%</td><td>${esc(h.why)}</td></tr>`).join('');
    $('#historyEmpty').hidden = hist.length > 0;
    $('#historyRows').closest('table').hidden = hist.length === 0;
    $('#clearHistory').disabled = hist.length === 0;
    // plots and slider fills
    if (state.view === 'today') plot($('#todayPlot'));
    if (state.view === 'schedule') plot($('#schedPlot'), { editable: true, showNow: false });
    $$('input[type="range"]').forEach(r => r.style.setProperty('--v', ((r.value - r.min) / (r.max - r.min)) * 100 + '%'));
  }

  /* ---- events ---- */
  function show(view) {
    state.view = view;
    $$('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.view === view));
    $$('.view').forEach(v => v.hidden = v.id !== 'view-' + view);
    render();
  }
  $$('.tabs button').forEach((b, i, all) => {
    b.addEventListener('click', () => show(b.dataset.view));
    b.addEventListener('keydown', e => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); const n = all[(i + d + all.length) % all.length]; n.focus(); show(n.dataset.view); }
    });
  });
  $('#nowRange').addEventListener('input', e => { state.status.sound.vol = +e.target.value; render(); call('set_volume', { target: 'sound', value: +e.target.value }); });
  $('#micRange').addEventListener('input', e => {
    const m = currentMic(), v = +e.target.value;
    state.status.mic.vol = v;
    if (m.app) { m.app.micLevel = v; push(); } else { render(); call('set_volume', { target: 'mic', value: v }); }
  });
  for (const id of ['#nowRange', '#micRange']) $(id).addEventListener('change', e => e.target.blur());
  $('#careMore').addEventListener('click', () => { show('limit'); $('.hearing').scrollIntoView({ block: 'center' }); });
  $('#editApps').addEventListener('click', () => { show('apps'); $('#main').focus(); });
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-app]'); if (!b) return;
    const i = +b.dataset.app, a = state.apps[i], act = b.dataset.act, listId = b.closest('ul').id;
    if (act === 'mic') a.mic = !a.mic;
    else if (act === 'sound') a.sound = !a.sound;
    else if (act === 'remove') state.apps.splice(i, 1);
    push();
    const again = $(`#${listId} button[data-app="${i}"][data-act="${act}"]`); if (again) again.focus({ preventScroll: true });
  });
  document.addEventListener('input', e => {
    const t = e.target; if (!t.matches('input[data-app]')) return;
    state.apps[t.dataset.app][t.dataset.f] = +t.value; push();
  });
  document.addEventListener('change', e => { if (e.target.matches('.applist input[type="range"], #deviceRows input, #limitRows input, #bVol')) e.target.blur(); });
  $('#addAppSel').addEventListener('change', () => render());
  $('#addApp').addEventListener('click', () => {
    const a = state.installed.find(x => x.bundleId === $('#addAppSel').value); if (!a) return;
    state.apps.push({ name: a.name, bundleId: a.bundleId, path: a.path, mic: true, micLevel: 100, sound: false, soundLevel: 50 });
    $('#addAppSel').value = ''; push();
  });
  $('#pauseBtn').addEventListener('click', () => { state.auto = !state.auto; push(); });
  $('#holdBtn').addEventListener('click', () => call('set_hold', { on: !state.status.hold }));
  $('#deviceRows').addEventListener('input', e => {
    const t = e.target, d = state.devices[t.dataset.i]; if (!d) return;
    d[t.dataset.f] = t.dataset.f === 'mode' ? t.value : +t.value; push();
  });
  $('#limitRows').addEventListener('input', e => {
    const t = e.target, d = state.devices[t.dataset.i]; if (!d) return;
    d.limit = +t.value; push();
  });
  $('#capKeys').addEventListener('change', e => { state.capKeys = e.target.checked; push(); });
  for (const id of ['#hearOn', '#hearOnMain']) $(id).addEventListener('click', () => { state.hearing.enabled = !state.hearing.enabled; push(); });
  $('#hHead').addEventListener('change', e => { state.hearing.headphonesOnly = e.target.checked; push(); });
  $$('.hear-grid input').forEach(r => {
    r.addEventListener('input', () => { const h = state.hearing; h[r.dataset.h] = +r.value; h.lowerTo = Math.min(h.lowerTo, h.threshold); push(); });
    r.addEventListener('change', () => r.blur());
  });
  $('#blockRows').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) { state.selected = +tr.dataset.i; render(); } });
  $('#bName').addEventListener('input', e => { state.blocks[state.selected].name = e.target.value.trim() || 'Untitled'; push(); });
  $('#bVol').addEventListener('input', e => { state.blocks[state.selected].vol = +e.target.value; push(); });
  $('#bStart').addEventListener('change', e => {
    const err = $('#bError'), [h, mi] = e.target.value.split(':').map(Number), t = h * 60 + mi, b = state.blocks[state.selected];
    const clash = Number.isNaN(t) ? null : state.blocks.find(o => o !== b && Math.min(Math.abs(o.start - t), 1440 - Math.abs(o.start - t)) < 60);
    if (Number.isNaN(t)) { err.textContent = 'Enter a start time, for example 18:00.'; err.hidden = false; return; }
    if (clash) { err.textContent = `That is less than an hour from ${clash.name} at ${hm(clash.start)}. Pick a time at least an hour away.`; err.hidden = false; e.target.value = hm(b.start); return; }
    err.hidden = true; b.start = t; push();
  });
  $('#blockForm').addEventListener('submit', e => e.preventDefault());
  $('#bRemove').addEventListener('click', () => { state.blocks.splice(state.selected, 1); state.selected = 0; $('#bError').hidden = true; push(); });
  $('#addBlock').addEventListener('click', () => {
    const bs = sorted(); let best = 0, at = 0;
    bs.forEach((b, k) => { const n = bs[(k + 1) % bs.length]; const len = bs.length === 1 ? 1440 : (n.start - b.start + 1440) % 1440; if (len > best) { best = len; at = b.start + Math.round(len / 2 / 15) * 15; } });
    state.blocks.push({ name: 'New block', start: at % 1440, vol: 30 });
    state.selected = state.blocks.length - 1; push(); $('#bName').focus(); $('#bName').select();
  });
  $('#clearHistory').addEventListener('click', () => call('clear_history'));
  $('#prefRows').addEventListener('click', e => { const b = e.target.closest('[data-pref]'); if (!b) return; state.prefs[b.dataset.pref] = !state.prefs[b.dataset.pref]; push(); });
  new ResizeObserver(() => render()).observe($('main'));

  listen('snapshot', e => adopt(e.payload));
  invoke('get_snapshot').then(adopt);
  invoke('installed_apps').then(list => { state.installed = list; render(); });
  show('today');
})();
