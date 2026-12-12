/* MicKeeper design mock. All data below is sample data; nothing touches real audio. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const pad = n => String(n).padStart(2, '0');
  const hm = t => `${pad(Math.floor((((t % 1440) + 1440) % 1440) / 60))}:${pad(((t % 1440) + 1440) % 60)}`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const NS = 'http://www.w3.org/2000/svg';
  const RAMP = 20; // minutes each side of a change, drawn as the swell or fade

  const state = {
    now: 19 * 60 + 24,
    auto: true,
    hold: null,        // held volume, or null
    override: null,    // manual volume until the next block, or null
    manual: 42,        // volume when nothing is steering it
    capKeys: true,
    prefs: { login: true, background: true, menubar: true },
    connected: 'airpods',
    target: 'sound',
    mic: { name: 'MacBook Pro Microphone', manual: 70 },
    apps: [
      { name: 'Telegram', running: true, onMic: true, mic: true, micLevel: 100, sound: false, soundLevel: 60 },
      { name: 'Zoom', running: false, mic: true, micLevel: 85, sound: true, soundLevel: 55 },
      { name: 'Discord', running: false, mic: false, micLevel: 100, sound: false, soundLevel: 50 },
    ],
    spareApps: ['FaceTime', 'Slack', 'Google Meet', 'OBS'],
    view: 'today',
    selected: 1,
    devices: [
      { id: 'airpods', icon: 'buds', name: 'AirPods Pro', kind: 'Bluetooth headphones', mode: 'schedule', fixed: 40, limit: 80 },
      { id: 'speakers', icon: 'laptop', name: 'MacBook Pro Speakers', kind: 'Built-in', mode: 'fixed', fixed: 35, limit: 60 },
      { id: 'display', icon: 'display', name: 'Studio Display', kind: 'Display speakers', mode: 'schedule', fixed: 50, limit: 70 },
      { id: 'dac', icon: 'usb', name: 'USB Audio DAC', kind: 'USB', mode: 'off', fixed: 30, limit: 100 },
    ],
    blocks: [
      { name: 'Work', start: 8 * 60, vol: 50 },
      { name: 'Evening', start: 18 * 60, vol: 42 },
      { name: 'Night', start: 22 * 60, vol: 20 },
    ],
    history: [
      { t: 18 * 60, dev: 'AirPods Pro', from: 50, to: 42, why: 'Evening started' },
      { t: 17 * 60 + 12, dev: 'AirPods Pro', from: 35, to: 50, why: 'Connected, following the schedule' },
      { t: 13 * 60 + 40, dev: 'MacBook Pro Speakers', from: 64, to: 60, why: 'Volume keys stopped at the limit' },
      { t: 9 * 60 + 5, dev: 'MacBook Pro Speakers', from: 50, to: 35, why: 'Connected, set to its fixed volume' },
      { t: 8 * 60, dev: 'Studio Display', from: 20, to: 50, why: 'Work started' },
    ],
  };
  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    buds: ic('<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="7" rx="2"/><rect x="17" y="14" width="4" height="7" rx="2"/>'),
    laptop: ic('<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 19h19"/>'),
    display: ic('<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 16v4"/>'),
    usb: ic('<rect x="7" y="9" width="10" height="12" rx="2"/><path d="M9 9V3h6v6"/>'),
  };
  const MODES = { schedule: 'Follow the schedule', fixed: 'Set to a fixed volume', off: 'Leave unchanged' };
  const dev = () => state.devices.find(d => d.id === state.connected);
  const sorted = () => [...state.blocks].sort((a, b) => a.start - b.start);

  /* ---- schedule maths ---- */
  function blockAt(t) {
    const bs = sorted();
    let i = bs.length - 1;
    bs.forEach((b, k) => { if (b.start <= t) i = k; });
    if (t < bs[0].start) i = bs.length - 1;
    return { block: bs[i], next: bs[(i + 1) % bs.length], prev: bs[(i - 1 + bs.length) % bs.length] };
  }
  function scheduleAt(t) {           // smoothed, unclamped
    const bs = sorted();
    if (bs.length === 1) return bs[0].vol;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i], p = bs[(i - 1 + bs.length) % bs.length];
      let d = t - b.start;
      if (d > 720) d -= 1440; if (d < -720) d += 1440;
      if (Math.abs(d) < RAMP) {
        const x = (d + RAMP) / (2 * RAMP), s = x * x * (3 - 2 * x);
        return p.vol + (b.vol - p.vol) * s;
      }
    }
    return blockAt(t).block.vol;
  }
  function valueAt(t, d) {
    if (d.mode === 'off') return null;
    const v = d.mode === 'fixed' ? d.fixed : scheduleAt(t);
    return Math.min(v, d.limit);
  }
  function current() {
    const d = dev(), { block, next } = blockAt(state.now);
    let vol, st, text;
    if (!state.auto) { vol = state.manual; st = 'paused'; text = 'Automation is paused. The volume stays where you set it.'; }
    else if (state.hold !== null) { vol = state.hold; st = 'held'; text = 'Held by you until you release it'; }
    else if (state.override !== null) { vol = state.override; st = 'override'; text = `Changed by you. ${d.mode === 'schedule' ? next.name + ' takes over at ' + hm(next.start) : 'Resets when this device reconnects'}`; }
    else if (state.apps.some(a => a.running && a.sound)) { const a = state.apps.find(a => a.running && a.sound); vol = a.soundLevel; st = 'active'; text = `Mac volume set by ${a.name} while it is running`; }
    else if (d.mode === 'off') { vol = state.manual; st = 'off'; text = 'MicKeeper leaves this device unchanged'; }
    else if (d.mode === 'fixed') { vol = d.fixed; st = 'fixed'; text = 'Fixed volume for this device'; }
    else { vol = block.vol; st = 'active'; text = `Set by ${block.name}, ${hm(block.start)} to ${hm(next.start)}`; }
    const capped = vol > d.limit;
    vol = Math.min(vol, d.limit);
    if (capped) text += `. Capped by the ${d.limit}% limit`;
    return { vol: Math.round(vol), st, text, block, next };
  }
  function currentMic() {
    const a = state.auto ? state.apps.find(a => a.running && a.onMic && a.mic) : null;
    if (a) return { vol: a.micLevel, st: 'active', text: `Kept at ${a.micLevel}% while ${a.name} is using the microphone`, app: a };
    const idle = state.apps.find(a => a.running && a.mic);
    return { vol: state.mic.manual, st: state.auto ? 'off' : 'paused', app: null,
      text: !state.auto ? 'Automation is paused. The level stays where you set it.'
        : idle ? `Not touched. ${idle.name} is open but not using the microphone` : 'No app with a microphone rule is using the microphone' };
  }
  function appRows(host, compact) {
    const list = state.apps;
    if (host.contains(document.activeElement) && document.activeElement.matches('input') && host.children.length === list.length) {   // keep the drag alive
      [...host.children].forEach((li, k) => { const a = list[k]; $$('output', li).forEach(o => { o.textContent = a[o.dataset.on] ? a[o.dataset.f] + '%' : 'Off'; }); });
      return;
    }
    host.innerHTML = list.map((a, i) => {
      const n = esc(a.name);
      const ctl = (act, f, on, label) => `<div class="ctl${on ? ' on' : ''}">
          <button type="button" role="switch" class="sw" aria-checked="${on}" data-app="${i}" data-act="${act}" aria-label="${label} for ${n}"></button>
          <span class="ctl-name">${label}</span>
          <input type="range" min="0" max="100" value="${a[f]}" data-app="${i}" data-f="${f}" aria-label="${label} level for ${n}"${on ? '' : ' disabled'}>
          <output data-f="${f}" data-on="${act}">${on ? a[f] + '%' : 'Off'}</output></div>`;
      return `<li class="${a.running ? 'running' : ''}">
        <span class="ico letter" aria-hidden="true">${n[0]}</span>
        <span class="who"><strong>${n}</strong><button type="button" class="st ${!a.running ? 'waiting' : a.onMic ? 'active' : ''} stbtn" data-app="${i}" data-act="run">${!a.running ? 'Not running' : a.onMic ? 'Using microphone' : 'Open, microphone idle'}</button></span>
        ${ctl('mic', 'micLevel', a.mic, 'Microphone')}${ctl('sound', 'soundLevel', a.sound, 'Sound')}
        ${compact ? '' : `<button type="button" class="btn small quiet" data-app="${i}" data-act="remove" aria-label="Remove ${n}">Remove</button>`}
      </li>`;
    }).join('');
  }
  function log(from, to, why) {
    if (from === to) return;
    state.history.unshift({ t: state.now, dev: dev().name, from, to, why });
  }

  /* ---- the tide plot ---- */
  function el(name, attrs = {}, text) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }
  function plot(host, { editable = false, showNow = true } = {}) {
    const W = host.clientWidth, H = host.clientHeight;
    if (!W || !H) return;
    const d = dev(), m = { l: 4, r: 4, t: 34, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const x = t => m.l + (t / 1440) * pw, y = v => m.t + (1 - v / 100) * ph;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
    svg.append(el('title', {}, d.mode === 'off'
      ? `${d.name} is left unchanged.`
      : `Volume across the day on ${d.name}. Limit ${d.limit}%. ` + sorted().map(b => `${b.name} from ${hm(b.start)} at ${Math.min(b.vol, d.limit)}%`).join(', ') + '.'));
    const step = W < 520 ? 6 : W < 760 ? 4 : 2;
    for (let h = 0; h <= 24; h += step)
      svg.append(el('text', { x: x(h * 60), y: H - 6, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' }, pad(h)));
    svg.append(el('path', { d: `M${m.l} ${y(0) + .5}H${W - m.r}`, class: 'base' }));
    if (d.mode === 'off') {
      svg.append(el('text', { x: W / 2, y: m.t + ph / 2, 'text-anchor': 'middle', class: 'blk-label' }, 'MicKeeper leaves this device unchanged.'));
      host.replaceChildren(svg); return;
    }
    const SLOT = 30, cw = pw / 48, gap = Math.min(4, cw * .28);
    const sel = editable ? state.blocks[state.selected] : null;
    for (let t = 0; t < 1440; t += SLOT) {
      const blk = blockAt(t).block;
      const v = Math.min(d.mode === 'fixed' ? d.fixed : blk.vol, d.limit);
      const isNow = showNow && state.now >= t && state.now < t + SLOT;
      const h = Math.max(3, (v / 100) * ph);
      svg.append(el('rect', { x: x(t) + gap / 2, y: m.t + ph - h, width: cw - gap, height: h, rx: Math.min(4, (cw - gap) / 2),
        class: 'col' + (isNow ? ' now' : '') + (sel && blk === sel ? ' sel' : '') + (showNow && t + SLOT <= state.now ? ' past' : '') }));
    }
    if (d.limit < 100) {
      svg.append(el('path', { d: `M${m.l} ${y(d.limit)}H${W - m.r}`, class: 'limit' }));
    }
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
          hit.addEventListener('pointerdown', e => startDrag(e, idx, host, m, ph));
          svg.append(hit);
        }
      });
    });
    if (d.mode === 'fixed') svg.append(el('text', { x: m.l, y: y(Math.min(d.fixed, d.limit)) - 10, class: 'blk-label' }, `Fixed at ${Math.min(d.fixed, d.limit)}%`));
    host.replaceChildren(svg);
  }
  function startDrag(e, idx, host, m, ph) {
    state.selected = idx;
    const y0 = e.clientY, v0 = state.blocks[idx].vol;
    let moved = false;
    const move = ev => {
      if (Math.abs(ev.clientY - y0) < 3 && !moved) return;
      moved = true;
      state.blocks[idx].vol = clamp(Math.round(v0 - ((ev.clientY - y0) / ph) * 100), 0, 100);
      render();
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
    render();
  }

  /* ---- rendering ---- */
  function stateChip(d) {
    if (d.id !== state.connected) return '<span class="st waiting">Waiting</span>';
    const c = current();
    if (c.st === 'paused') return '<span class="st paused">Paused</span>';
    if (c.st === 'held') return '<span class="st override">Held</span>';
    if (c.st === 'override') return `<span class="st override">Overridden${d.mode === 'schedule' ? ' until ' + hm(c.next.start) : ''}</span>`;
    if (c.st === 'off') return '<span class="st paused">Unchanged</span>';
    return '<span class="st active">Active</span>';
  }
  function render() {
    const d = dev(), cs = current(), c = cs;
    // rail
    $('[data-count="devices"]').textContent = state.devices.length;
    $('[data-count="blocks"]').textContent = state.blocks.length;
    $('[data-count="apps"]').textContent = state.apps.length;
    $('[data-count="limit"]').textContent = d.limit + '%';
    $('#autoLine').innerHTML = !state.auto ? '<strong>Automation is paused.</strong>'
      : d.mode === 'schedule' ? `Automation is on.<br>Next change at <strong class="num">${hm(cs.next.start)}</strong>`
      : 'Automation is on.';
    // overview
    const m = currentMic();
    const live = state.apps.filter(a => a.running && ((a.mic && a.onMic) || a.sound)).length;
    $('#autoHead').textContent = !state.auto ? 'Automation is paused. Levels stay where you set them.'
      : `Automation is on. ${live} app ${live === 1 ? 'rule is' : 'rules are'} active now.`;
    $('#micName').textContent = state.mic.name; $('#micVol').textContent = m.vol;
    if (document.activeElement !== $('#micRange')) $('#micRange').value = m.vol;
    const mw = $('#micWhy'); mw.dataset.state = m.st; mw.lastElementChild.textContent = m.text;
    $('#nowVol').textContent = cs.vol; $('#nowDevice').textContent = d.name;
    const why = $('#nowWhy'); why.dataset.state = cs.st; why.lastElementChild.textContent = cs.text;
    const range = $('#nowRange'); if (document.activeElement !== range) range.value = cs.vol;
    const tick = $('#limitTick'); tick.hidden = d.limit >= 100; tick.style.left = d.limit + '%'; tick.textContent = `Limit ${d.limit}%`;
    const pb = $('#pauseBtn'); pb.textContent = state.auto ? 'Pause automation' : 'Resume automation'; pb.setAttribute('aria-pressed', !state.auto);
    const hb = $('#holdBtn'); hb.textContent = state.hold !== null ? 'Release' : 'Hold'; hb.setAttribute('aria-pressed', state.hold !== null); hb.disabled = !state.auto;
    $('#todayChartTitle').textContent = `Today on ${d.name}`;
    $('#legendNow').textContent = `Now, ${hm(state.now)}`;
    $('#legendLimit').textContent = d.limit < 100 ? `Limit ${d.limit}%` : 'No limit set';
    appRows($('#micRows'), true); appRows($('#appRows'), false);
    $('#appsEmpty').hidden = state.apps.length > 0;
    if (document.activeElement !== $('#addAppSel')) $('#addAppSel').innerHTML = state.spareApps.map(n => `<option>${esc(n)}</option>`).join('');
    $('#addApp').disabled = $('#addAppSel').disabled = !state.spareApps.length;
    // devices
    if (!$('#deviceRows').contains(document.activeElement)) $('#deviceRows').innerHTML = state.devices.map((x, i) => `
      <tr class="${x.id === state.connected ? 'current' : ''}"><td><strong>${esc(x.name)}</strong><small>${esc(x.kind)}</small></td>
      <td><select data-i="${i}" data-f="mode" aria-label="When ${esc(x.name)} connects">${Object.entries(MODES).map(([k, l]) => `<option value="${k}"${k === x.mode ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
      <td><div class="slider"><input type="range" min="0" max="100" value="${x.fixed}" data-i="${i}" data-f="fixed" aria-label="Fixed volume for ${esc(x.name)}"${x.mode === 'fixed' ? '' : ' disabled'}><output>${x.mode === 'fixed' ? x.fixed + '%' : ''}</output></div></td>
      <td>${stateChip(x)}</td></tr>`).join('');
    else $$('#deviceRows tr').forEach((tr, i) => { const x = state.devices[i]; $('output', tr).textContent = x.mode === 'fixed' ? x.fixed + '%' : ''; $('input', tr).disabled = x.mode !== 'fixed'; tr.lastElementChild.innerHTML = stateChip(x); });
    // schedule
    const bs = sorted();
    $('#blockRows').innerHTML = bs.map((b, k) => {
      const i = state.blocks.indexOf(b), nxt = bs[(k + 1) % bs.length];
      return `<tr class="pick${i === state.selected ? ' sel' : ''}" data-i="${i}"><td><button type="button" class="rowbtn" data-i="${i}" aria-pressed="${i === state.selected}">${esc(b.name)}</button></td>
        <td class="num">${hm(b.start)}</td><td class="num">${bs.length > 1 ? hm(nxt.start) : 'All day'}</td><td class="r">${b.vol}%</td></tr>`;
    }).join('');
    const sb = state.blocks[state.selected], k = bs.indexOf(sb), form = $('#blockForm');
    $('#blockFormTitle').textContent = `Edit ${sb.name || 'block'}`;
    if (document.activeElement !== $('#bName')) $('#bName').value = sb.name;
    if (document.activeElement !== $('#bStart')) $('#bStart').value = hm(sb.start);
    $('#bVol').value = sb.vol; $('#bVolOut').textContent = sb.vol + '%';
    $('#bEnd').textContent = bs.length > 1 ? hm(bs[(k + 1) % bs.length].start) : 'the same time tomorrow';
    $('#bRemove').disabled = bs.length === 1;
    $('#addBlock').disabled = bs.length >= 6;
    form.dataset.i = state.selected;
    // limit
    if (!$('#limitRows').contains(document.activeElement)) $('#limitRows').innerHTML = state.devices.map((x, i) => `
      <tr class="${x.id === state.connected ? 'current' : ''}"><td><strong>${esc(x.name)}</strong><small>${esc(x.kind)}</small></td>
      <td><div class="slider"><input type="range" min="20" max="100" step="5" value="${x.limit}" data-i="${i}" data-f="limit" aria-label="Maximum volume for ${esc(x.name)}"></div></td>
      <td class="r"></td><td></td></tr>`).join('');
    $$('#limitRows tr').forEach((tr, i) => {
      const x = state.devices[i], cells = tr.children;
      cells[2].textContent = x.limit < 100 ? x.limit + '%' : 'None';
      const cut = x.mode === 'schedule' ? state.blocks.filter(b => b.vol > x.limit).map(b => b.name) : x.mode === 'fixed' && x.fixed > x.limit ? ['its fixed volume'] : [];
      cells[3].textContent = x.limit === 100 ? 'No ceiling' : cut.length ? `Caps ${cut.join(' and ')}` : 'Nothing is capped';
    });
    $('#capKeys').checked = state.capKeys;
    // menu bar and settings
    $('#mbBtn').hidden = !state.prefs.menubar; if (!state.prefs.menubar) $('#mbPop').hidden = true;
    $('#mbBtn').classList.toggle('live', state.auto && m.st === 'active');
    $('#mbLevel').textContent = m.vol + '%';
    const ms = $('#mbState'); ms.className = 'st ' + (state.auto ? 'active' : 'paused'); ms.textContent = state.auto ? 'Automation on' : 'Paused';
    $('#mbMic').textContent = m.vol + '%'; $('#mbSnd').textContent = cs.vol + '%';
    if (document.activeElement !== $('#mbMicRange')) $('#mbMicRange').value = m.vol;
    if (document.activeElement !== $('#mbSndRange')) $('#mbSndRange').value = cs.vol;
    const w1 = $('#mbMicWhy'); w1.dataset.state = m.st; w1.lastElementChild.textContent = m.text;
    const w2 = $('#mbSndWhy'); w2.dataset.state = cs.st; w2.lastElementChild.textContent = cs.text;
    $('#mbPause').textContent = state.auto ? 'Pause automation' : 'Resume automation';
    $$('#prefRows .sw').forEach(b => b.setAttribute('aria-checked', state.prefs[b.dataset.pref]));
    $('#prefNote').textContent = !state.prefs.background ? 'With this off, closing the window quits MicKeeper and your rules stop until you open it again.'
      : !state.prefs.menubar ? 'Without the menu bar icon, open MicKeeper again from Launchpad or Spotlight.' : '';
    // history
    $('#historyRows').innerHTML = state.history.map(h => `<tr><td class="num">${hm(h.t)}</td><td>${esc(h.dev)}</td><td class="r">${h.from}% to ${h.to}%</td><td>${esc(h.why)}</td></tr>`).join('');
    $('#historyEmpty').hidden = state.history.length > 0;
    $('#historyRows').closest('table').hidden = state.history.length === 0;
    $('#clearHistory').disabled = state.history.length === 0;
    // plots
    if (state.view === 'today') plot($('#todayPlot'));
    $$('input[type="range"]').forEach(r => r.style.setProperty('--v', ((r.value - r.min) / (r.max - r.min)) * 100 + '%'));
    if (state.view === 'schedule') plot($('#schedPlot'), { editable: true, showNow: false });
  }

  /* ---- events ---- */
  function show(view) {
    state.view = view;
    $$('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.view === view));
    $$('.view').forEach(v => v.hidden = v.id !== 'view-' + view);
    render();
  }
  $$('.tabs button').forEach((b, i, all) => {
    b.addEventListener('click', () => { history.replaceState(null, '', '#' + b.dataset.view); show(b.dataset.view); });
    b.addEventListener('keydown', e => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); const n = all[(i + d + all.length) % all.length]; n.focus(); show(n.dataset.view); }
    });
  });
  $('#demoDevice').innerHTML = state.devices.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  $('#demoDevice').addEventListener('change', e => {
    const before = current().vol;
    state.connected = e.target.value; state.hold = state.override = null;
    const d = dev(); state.manual = Math.min(state.manual, d.limit);
    log(before, current().vol, d.mode === 'off' ? 'Connected, left unchanged' : d.mode === 'fixed' ? 'Connected, set to its fixed volume' : 'Connected, following the schedule');
    render();
  });
  $('#nowRange').addEventListener('input', e => {
    const v = state.capKeys ? Math.min(+e.target.value, dev().limit) : +e.target.value, c = current();
    if (!state.auto || c.st === 'off') state.manual = v;
    else if (state.hold !== null) state.hold = v;
    else state.override = v;
    render();
  });
  $('#nowRange').addEventListener('change', e => { if (state._before != null) log(state._before, +e.target.value, 'Changed by you'); state._before = null; render(); });
  for (const ev of ['pointerdown', 'keydown']) $('#nowRange').addEventListener(ev, () => { state._before ??= current().vol; });
  $('#editApps').addEventListener('click', () => { history.replaceState(null, '', '#apps'); show('apps'); $('#main').focus(); });
  $('#micRange').addEventListener('input', e => { const m = currentMic(); if (m.app) m.app.micLevel = +e.target.value; else state.mic.manual = +e.target.value; render(); });
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-app]'); if (!b) return;
    const i = +b.dataset.app, a = state.apps[i], act = b.dataset.act, listId = b.closest('ul').id;
    if (act === 'run') { if (!a.running) { a.running = true; a.onMic = false; } else if (!a.onMic) a.onMic = true; else { a.running = false; a.onMic = false; } }
    else if (act === 'mic') a.mic = !a.mic;
    else if (act === 'sound') a.sound = !a.sound;
    else if (act === 'remove') { state.apps.splice(i, 1); state.spareApps.push(a.name); }
    render();
    const again = $(`#${listId} button[data-app="${i}"][data-act="${act}"]`); if (again) again.focus({ preventScroll: true });
  });
  document.addEventListener('input', e => {
    const t = e.target; if (!t.matches('input[data-app]')) return;
    state.apps[t.dataset.app][t.dataset.f] = +t.value; render();
  });
  $('#addApp').addEventListener('click', () => {
    const n = $('#addAppSel').value; if (!n) return;
    state.spareApps = state.spareApps.filter(x => x !== n);
    state.apps.push({ name: n, running: false, mic: true, micLevel: 100, sound: false, soundLevel: 50 }); render();
  });
  $('#pauseBtn').addEventListener('click', () => {
    const before = current().vol;
    if (state.auto) { state.manual = before; state.hold = state.override = null; state.auto = false; }
    else { state.auto = true; log(before, current().vol, 'Automation resumed'); }
    render();
  });
  $('#holdBtn').addEventListener('click', () => {
    const before = current().vol;
    if (state.hold === null) { state.hold = before; state.override = null; }
    else { state.hold = null; log(before, current().vol, 'Hold released'); }
    render();
  });
  $('#deviceRows').addEventListener('input', e => {
    const t = e.target, d = state.devices[t.dataset.i]; if (!d) return;
    d[t.dataset.f] = t.dataset.f === 'mode' ? t.value : +t.value;
    if (d.id === state.connected) state.override = null;
    render();
  });
  $('#limitRows').addEventListener('input', e => {
    const t = e.target, d = state.devices[t.dataset.i]; if (!d) return;
    d.limit = +t.value; if (d.id === state.connected) state.manual = Math.min(state.manual, d.limit);
    render();
  });
  $('#capKeys').addEventListener('change', e => { state.capKeys = e.target.checked; render(); });
  $('#blockRows').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) { state.selected = +tr.dataset.i; render(); } });
  $('#bName').addEventListener('input', e => { state.blocks[state.selected].name = e.target.value.trim() || 'Untitled'; render(); });
  $('#bVol').addEventListener('input', e => { state.blocks[state.selected].vol = +e.target.value; render(); });
  $('#bStart').addEventListener('change', e => {
    const err = $('#bError'), [h, mi] = e.target.value.split(':').map(Number), t = h * 60 + mi, b = state.blocks[state.selected];
    const clash = Number.isNaN(t) ? null : state.blocks.find(o => o !== b && Math.min(Math.abs(o.start - t), 1440 - Math.abs(o.start - t)) < 60);
    if (Number.isNaN(t)) { err.textContent = 'Enter a start time, for example 18:00.'; err.hidden = false; return; }
    if (clash) { err.textContent = `That is less than an hour from ${clash.name} at ${hm(clash.start)}. Pick a time at least an hour away.`; err.hidden = false; e.target.value = hm(b.start); return; }
    err.hidden = true; b.start = t; render();
  });
  $('#blockForm').addEventListener('submit', e => e.preventDefault());
  $('#bRemove').addEventListener('click', () => { state.blocks.splice(state.selected, 1); state.selected = 0; $('#bError').hidden = true; render(); });
  $('#addBlock').addEventListener('click', () => {
    const bs = sorted(); let best = 0, at = 0;
    bs.forEach((b, k) => { const n = bs[(k + 1) % bs.length]; const len = bs.length === 1 ? 1440 : (n.start - b.start + 1440) % 1440; if (len > best) { best = len; at = b.start + Math.round(len / 2 / 15) * 15; } });
    state.blocks.push({ name: 'New block', start: at % 1440, vol: 30 });
    state.selected = state.blocks.length - 1; render(); $('#bName').focus(); $('#bName').select();
  });
  $('#clearHistory').addEventListener('click', () => { state.history = []; render(); });
  new ResizeObserver(() => render()).observe($('main'));
  const look = new URLSearchParams(location.search).get('look');
  if (['graphite', 'midnight', 'light'].includes(look)) { document.documentElement.dataset.theme = look; $$('#themeSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.theme === look)); }
  const pop = open => { $('#mbPop').hidden = !open; $('#mbBtn').setAttribute('aria-expanded', open); };
  $('#mbBtn').addEventListener('click', e => { e.stopPropagation(); pop($('#mbPop').hidden); });
  $('#mbPop').addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', () => pop(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#mbPop').hidden) { pop(false); $('#mbBtn').focus(); } });
  const relay = (from, to) => { for (const ev of ['input', 'change']) $(from).addEventListener(ev, e => { $(to).value = e.target.value; $(to).dispatchEvent(new Event(ev, { bubbles: true })); }); };
  relay('#mbMicRange', '#micRange'); relay('#mbSndRange', '#nowRange');
  $('#mbPause').addEventListener('click', () => $('#pauseBtn').click());
  $('#mbOpen').addEventListener('click', () => { pop(false); history.replaceState(null, '', '#today'); show('today'); $('#main').focus(); });
  $('#prefRows').addEventListener('click', e => { const b = e.target.closest('[data-pref]'); if (!b) return; state.prefs[b.dataset.pref] = !state.prefs[b.dataset.pref]; render(); });
  if (new URLSearchParams(location.search).has('panel')) pop(true);   // open the menu bar panel from the address, for screenshots
  const fromHash = () => show(['today', 'devices', 'apps', 'schedule', 'limit', 'history', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today');
  addEventListener('hashchange', fromHash);
  fromHash();
})();
