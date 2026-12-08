/* StreamPulse settings page. */
(async function () {
  'use strict';
  const S = self.SP;
  const M = self.SPMetrics;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  let settings = await S.loadSettings();
  const pid = (s) => ((s || settings).remap.profile in (s || settings).remap.profiles ? (s || settings).remap.profile : Object.keys((s || settings).remap.profiles)[0]);
  const profile = () => settings.remap.profiles[pid()];
  chrome.runtime.sendMessage({ type: 'sp:refresh-shortcuts' }).catch(() => {});

  // ---------------------------------------------------------------- generic bindings
  function readPath(node) {
    if (node.dataset.path) return S.getPath(settings, node.dataset.path);
    if (node.dataset.ppath) return S.getPath(profile(), node.dataset.ppath);
    return undefined;
  }
  function writePath(node, value) {
    return S.updateSettings((s) => {
      if (node.dataset.path) S.setPath(s, node.dataset.path, value);
      else if (node.dataset.ppath) S.setPath(s.remap.profiles[pid(s)], node.dataset.ppath, value);
      return s;
    });
  }
  function updateOutput(node) {
    const out = node.id ? $('output[data-for="' + node.id + '"]') : null;
    if (!out) return;
    const v = Number(node.value);
    const f = out.dataset.fmt;
    out.textContent = f === 'pct' ? Math.round(v * 100) + ' %' : f === 'ms' ? v + ' ms' : f === 'x' ? v.toFixed(2) + '×' : f === 'cap' ? (v > 0 ? v + ' Mb/s' : 'Off') : String(v);
  }
  const timers = new WeakMap();
  function bind(node) {
    if (node.dataset.bound) return;
    node.dataset.bound = '1';
    const isRange = node.type === 'range';
    node.addEventListener(isRange ? 'input' : 'change', () => {
      let v;
      if (node.type === 'checkbox') v = node.checked;
      else if (node.type === 'radio') { if (!node.checked) return; v = node.value; }
      else v = node.value;
      if (node.dataset.type === 'number') v = Number(v);
      updateOutput(node);
      clearTimeout(timers.get(node));
      timers.set(node, setTimeout(() => writePath(node, v), isRange ? 150 : 0));
    });
  }
  function reflectBound() {
    for (const node of $$('[data-path],[data-ppath]')) {
      if (node.type === 'range' && document.activeElement === node) continue;
      const v = readPath(node);
      if (node.type === 'checkbox') node.checked = !!v;
      else if (node.type === 'radio') node.checked = String(v) === node.value;
      else if (document.activeElement !== node) node.value = v == null ? '' : String(v);
      updateOutput(node);
    }
  }

  // ---------------------------------------------------------------- smoothing and codec choices
  function choice(name, value, path, title, desc, right) {
    const label = el('label', 'choice');
    const input = el('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    input.dataset.path = path;
    const mid = el('span');
    mid.append(el('span', 't', title), el('span', 'd', desc));
    const r = el('span', 'v');
    if (right) r.append(right);
    label.append(input, mid, r);
    bind(input);
    return { label, right: r };
  }
  const smoothBox = $('#smoothingChoices');
  for (const id of S.SMOOTHING_ORDER) {
    const p = S.SMOOTHING[id];
    const right = p.ms === null ? 'no extra delay' : p.ms === 'auto' ? 'follows the link' : p.ms === 'custom' ? 'your value' : '+' + p.ms + ' ms';
    smoothBox.append(choice('smoothing', id, 'net.smoothing', p.name, p.note, document.createTextNode(right)).label);
  }
  const codecBox = $('#codecChoices');
  const codecRight = {};
  for (const c of S.CODEC_CHOICES) {
    const parts = c.name.split(' (');
    const desc = c.id === 'auto' ? 'Recommended unless you see software decoding below.' : parts[1] ? parts[1].replace(/\)$/, '') : '';
    const ch = choice('codec', c.id, 'net.codec', parts[0], desc, null);
    codecRight[c.id] = ch.right;
    codecBox.append(ch.label);
  }

  // ---------------------------------------------------------------- host lists
  function cleanHost(v) {
    v = String(v || '').trim().toLowerCase();
    try { if (/^[a-z]+:\/\//.test(v)) v = new URL(v).hostname; } catch (e) { return ''; }
    v = v.replace(/\/.*$/, '').replace(/^\*\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) ? v : '';
  }
  function renderHostList(box) {
    const path = box.dataset.list;
    const list = S.getPath(settings, path) || [];
    box.textContent = '';
    for (const h of list) {
      const chip = el('span', 'chip', h);
      const x = el('button', null, '×');
      x.type = 'button';
      x.setAttribute('aria-label', 'Remove ' + h);
      x.addEventListener('click', () => S.updateSettings((s) => { S.setPath(s, path, (S.getPath(s, path) || []).filter((y) => y !== h)); return s; }));
      chip.append(x);
      box.append(chip);
    }
    const form = el('form');
    const input = el('input');
    input.type = 'text';
    input.placeholder = 'example.com';
    input.setAttribute('aria-label', 'Add a site');
    const add = el('button', 'btn', 'Add');
    add.type = 'submit';
    form.append(input, add);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const h = cleanHost(input.value);
      if (!h) { input.setCustomValidity('Enter a site such as cloudplay.jiogames.com'); input.reportValidity(); return; }
      input.setCustomValidity('');
      S.updateSettings((s) => { const l = S.getPath(s, path) || []; if (l.indexOf(h) < 0) l.push(h); S.setPath(s, path, l); return s; });
    });
    box.append(form);
  }

  // ---------------------------------------------------------------- shortcuts
  const COMMAND_TEXT = {
    'toggle-overlay': 'Show or hide the overlay',
    'cycle-overlay': 'Switch the overlay detail level',
    'toggle-controller': 'Turn keyboard to controller on or off',
    'cycle-smoothing': 'Switch the smoothing profile',
  };
  async function renderShortcuts() {
    let cmds = [];
    try { cmds = await chrome.commands.getAll(); } catch (e) { /* ignore */ }
    const dl = $('#shortcuts');
    dl.textContent = '';
    const intro = $('#welcomeKeys');
    intro.textContent = '';
    const order = Object.keys(COMMAND_TEXT);
    cmds.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    for (const c of cmds) {
      if (!COMMAND_TEXT[c.name]) continue;
      const dt = el('dt');
      dt.append(el('kbd', null, c.shortcut || 'Not set'));
      dl.append(dt, el('dd', null, COMMAND_TEXT[c.name]));
      const li = el('li');
      li.append(el('kbd', null, c.shortcut || 'Not set'), document.createTextNode(COMMAND_TEXT[c.name]));
      intro.append(li);
    }
  }

  // ---------------------------------------------------------------- controller map
  const CTL = Object.fromEntries(S.CONTROLS.map((c) => [c.id, c]));
  const GLYPH = { LUp: '↑', LDown: '↓', LLeft: '←', LRight: '→', RUp: '↑', RDown: '↓', RLeft: '←', RRight: '→', Up: '↑', Down: '↓', Left: '←', Right: '→', LS: 'Press', RS: 'Press' };
  const HINT = { LT: 'trigger', RT: 'trigger', LB: 'bumper', RB: 'bumper', Walk: 'half speed', Guide: 'home' };
  const LAYOUT = {
    left: [
      { label: 'Left shoulder', pair: ['LT', 'LB'] },
      { label: 'Left stick', cross: { n: 'LUp', w: 'LLeft', c: 'LS', e: 'LRight', s: 'LDown' } },
      { label: 'D-pad', cross: { n: 'Up', w: 'Left', e: 'Right', s: 'Down' } },
    ],
    center: ['View', 'Menu', 'Guide', 'Walk'],
    right: [
      { label: 'Right shoulder', pair: ['RB', 'RT'] },
      { label: 'Face buttons', cross: { n: 'Y', w: 'X', e: 'B', s: 'A' }, cls: 'face' },
      { label: 'Right stick', cross: { n: 'RUp', w: 'RLeft', c: 'RS', e: 'RRight', s: 'RDown' } },
    ],
  };
  const sockets = {};
  let listening = null;

  function makeSocket(id) {
    const s = el('div', 'socket');
    s.tabIndex = 0;
    s.setAttribute('role', 'button');
    s.dataset.ctl = id;
    const glyph = el('span', 'glyph');
    const g = GLYPH[id] || (CTL[id] ? CTL[id].short : id);
    glyph.append(el('b', null, g));
    const hint = HINT[id];
    if (hint) glyph.append(el('em', null, hint));
    const chips = el('span', 'chips');
    s.append(glyph, chips);
    s.addEventListener('click', (e) => {
      if (e.target.closest('.chip')) return;
      if (listening && listening.id === id) return; // a second click is handled as "left click" in mousedown
      startListening(id);
    });
    s.addEventListener('keydown', (e) => {
      if (listening) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startListening(id); }
    });
    sockets[id] = { el: s, chips };
    return s;
  }
  function buildMap() {
    const map = $('#padmap');
    map.textContent = '';
    const hand = (groups, cls) => {
      const h = el('div', 'hand ' + cls);
      for (const g of groups) {
        const c = el('div', 'cluster' + (g.cls ? ' ' + g.cls : ''));
        c.append(el('div', 'cl', g.label));
        if (g.pair) {
          const p = el('div', 'pair');
          g.pair.forEach((id) => p.append(makeSocket(id)));
          c.append(p);
        } else {
          const x = el('div', 'cross');
          for (const [at, id] of Object.entries(g.cross)) {
            const s = makeSocket(id);
            s.dataset.at = at;
            x.append(s);
          }
          c.append(x);
        }
        h.append(c);
      }
      return h;
    };
    const center = el('div', 'center');
    LAYOUT.center.forEach((id) => center.append(makeSocket(id)));
    map.append(hand(LAYOUT.left, 'left'), center, hand(LAYOUT.right, 'right'));
  }

  function renderMap() {
    const p = profile();
    const risky = [];
    for (const [id, ref] of Object.entries(sockets)) {
      ref.chips.textContent = '';
      const codes = (p.binds && p.binds[id]) || [];
      const isListening = listening && listening.id === id;
      ref.el.classList.toggle('listening', !!isListening);
      if (isListening) {
        ref.chips.append(el('span', 'listen-msg empty', 'Press a key. Click here again for left click.'));
      } else if (!codes.length) {
        ref.chips.append(el('span', 'empty', 'Not set'));
      }
      for (const code of codes) {
        const chip = el('span', 'chip' + (S.RISKY_KEYS.indexOf(code) >= 0 ? ' risky' : ''), S.keyLabel(code));
        if (S.RISKY_KEYS.indexOf(code) >= 0) { chip.title = 'Ctrl, Alt and Win combos can still trigger Edge shortcuts.'; risky.push(S.keyLabel(code)); }
        const x = el('button', null, '×');
        x.type = 'button';
        x.setAttribute('aria-label', 'Remove ' + S.keyLabel(code) + ' from ' + (CTL[id] ? CTL[id].name : id));
        x.addEventListener('click', (e) => { e.stopPropagation(); removeBind(id, code); });
        chip.append(x);
        ref.chips.append(chip);
      }
      ref.el.setAttribute('aria-label', (CTL[id] ? CTL[id].name : id) + ': ' + (codes.length ? codes.map(S.keyLabel).join(', ') : 'not set') + '. Press Enter to add a key.');
    }
    const warn = $('#mapWarn');
    warn.hidden = !risky.length;
    if (risky.length) warn.textContent = Array.from(new Set(risky)).join(', ') + ' is bound. Edge still acts on some combinations, for example Ctrl+W closes the tab.';
    const builtin = !!p.builtin;
    $('#profileName').value = p.name || '';
    $('#profileName').disabled = builtin;
    $('#profileName').title = builtin ? 'Duplicate a preset to rename it' : '';
    $('#profReset').disabled = !builtin;
    $('#profDel').disabled = builtin;
    const sel = $('#profileSel');
    sel.textContent = '';
    for (const [id, pr] of Object.entries(settings.remap.profiles)) {
      const o = el('option', null, pr.name || id);
      o.value = id;
      sel.append(o);
    }
    sel.value = pid();
  }

  function startListening(id) {
    listening = { id };
    renderMap();
    sockets[id].el.focus({ preventScroll: true });
  }
  function stopListening() {
    if (!listening) return;
    listening = null;
    renderMap();
  }
  function addBind(id, code) {
    return S.updateSettings((s) => {
      const p = s.remap.profiles[pid(s)];
      p.binds = p.binds || {};
      const arr = p.binds[id] || (p.binds[id] = []);
      if (arr.indexOf(code) < 0) { arr.push(code); while (arr.length > 3) arr.shift(); }
      return s;
    });
  }
  function removeBind(id, code) {
    return S.updateSettings((s) => {
      const p = s.remap.profiles[pid(s)];
      if (p.binds && p.binds[id]) p.binds[id] = p.binds[id].filter((c) => c !== code);
      return s;
    });
  }

  window.addEventListener('keydown', (e) => {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    const id = listening.id;
    if (e.code === 'Escape') { stopListening(); flash('Esc stays free for leaving fullscreen and mouse lock.'); return; }
    if (!e.code || e.code === 'Unidentified') return;
    listening = null;
    addBind(id, e.code);
  }, true);
  window.addEventListener('mousedown', (e) => {
    if (!listening) return;
    const inSocket = e.target.closest && e.target.closest('.socket');
    const sameSocket = inSocket && inSocket.dataset.ctl === listening.id;
    if (e.button === 0 && !sameSocket) {
      // A left click elsewhere cancels; on another button it starts listening there.
      listening = null;
      if (!inSocket) renderMap();
      return;
    }
    if (e.target.closest && e.target.closest('.chip')) return;
    e.preventDefault();
    const id = listening.id;
    listening = null;
    addBind(id, 'Mouse' + e.button);
  }, true);
  window.addEventListener('contextmenu', (e) => { if (listening || (e.target.closest && e.target.closest('.socket'))) e.preventDefault(); }, true);

  // Live test: bound keys light up their buttons.
  let mapVisible = false;
  new IntersectionObserver((entries) => { mapVisible = entries.some((x) => x.isIntersecting); }).observe($('#padmap'));
  function controlsFor(code) {
    const p = profile();
    return Object.keys(p.binds || {}).filter((id) => (p.binds[id] || []).indexOf(code) >= 0);
  }
  function typing(t) { return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA'); }
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, (e) => {
      if (listening || typing(e.target) || !mapVisible) return;
      const ids = controlsFor(e.code);
      if (!ids.length) return;
      if (e.target === document.body || e.target === document.documentElement || (e.target.classList && e.target.classList.contains('socket'))) e.preventDefault();
      for (const id of ids) if (sockets[id]) sockets[id].el.classList.toggle('pressed', type === 'keydown');
    });
  }
  window.addEventListener('blur', () => $$('.socket.pressed').forEach((s) => s.classList.remove('pressed')));

  let flashTimer = 0;
  function flash(text) {
    const help = $('#mapHelp');
    const orig = help.dataset.orig || help.textContent;
    help.dataset.orig = orig;
    help.textContent = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { help.textContent = orig; }, 3500);
  }

  // profile tools
  $('#profileSel').addEventListener('change', (e) => S.setSetting('remap.profile', e.target.value));
  $('#profileName').addEventListener('change', (e) => {
    const name = e.target.value.trim().slice(0, 40);
    if (name) S.updateSettings((s) => { s.remap.profiles[pid(s)].name = name; return s; });
  });
  $('#profDup').addEventListener('click', () => S.updateSettings((s) => {
    const src = s.remap.profiles[pid(s)];
    const id = 'custom-' + Date.now().toString(36);
    const copy = S.clone(src);
    copy.name = (src.name || 'Profile') + ' copy';
    copy.builtin = false;
    s.remap.profiles[id] = copy;
    s.remap.profile = id;
    return s;
  }));
  $('#profReset').addEventListener('click', () => S.updateSettings((s) => {
    const id = pid(s);
    if (S.PRESETS[id]) s.remap.profiles[id] = S.clone(S.PRESETS[id]);
    return s;
  }));
  let delArmed = 0;
  $('#profDel').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (!delArmed) {
      btn.textContent = 'Click again to delete';
      delArmed = setTimeout(() => { delArmed = 0; btn.textContent = 'Delete'; }, 4000);
      return;
    }
    clearTimeout(delArmed);
    delArmed = 0;
    btn.textContent = 'Delete';
    S.updateSettings((s) => {
      const id = pid(s);
      if (s.remap.profiles[id] && !s.remap.profiles[id].builtin) delete s.remap.profiles[id];
      s.remap.profile = Object.keys(s.remap.profiles)[0];
      return s;
    });
  });
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  $('#profExport').addEventListener('click', () => {
    const p = profile();
    const out = Object.assign({ streampulseProfile: 1 }, S.clone(p));
    delete out.builtin;
    download('streampulse-profile-' + (p.name || 'profile').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', JSON.stringify(out, null, 2), 'application/json');
  });
  $('#profImport').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || typeof data.binds !== 'object') throw new Error('not a profile');
      const binds = {};
      for (const c of S.CONTROLS) {
        const arr = Array.isArray(data.binds[c.id]) ? data.binds[c.id] : [];
        binds[c.id] = arr.filter((x) => typeof x === 'string' && /^[A-Za-z0-9]{1,40}$/.test(x) && x !== 'Escape').slice(0, 3);
      }
      const m = data.mouse || {};
      const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? S.clamp(Number(v), lo, hi) : d);
      const prof = {
        name: String(data.name || 'Imported profile').slice(0, 40),
        builtin: false,
        walkScale: num(data.walkScale, 0.1, 1, 0.5),
        stickRampMs: num(data.stickRampMs, 0, 1000, 0),
        mouse: {
          enabled: !!m.enabled, sensitivity: num(m.sensitivity, 0.05, 10, 1), antiDeadzone: num(m.antiDeadzone, 0, 0.6, 0.2),
          curve: num(m.curve, 0.3, 3, 1), smoothing: num(m.smoothing, 0, 0.95, 0.35), invertY: !!m.invertY,
        },
        binds,
      };
      await S.updateSettings((s) => { const id = 'custom-' + Date.now().toString(36); s.remap.profiles[id] = prof; s.remap.profile = id; return s; });
      flash('Imported "' + prof.name + '".');
    } catch (err) {
      flash('That file is not a StreamPulse profile.');
    }
  });

  // ---------------------------------------------------------------- this PC
  const CAPS_CODECS = [
    { id: 'H264', name: 'H.264', type: 'video/H264;level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c34' },
    { id: 'H265', name: 'H.265', type: 'video/H265' },
    { id: 'AV1', name: 'AV1', type: 'video/AV1' },
    { id: 'VP9', name: 'VP9', type: 'video/VP9' },
    { id: 'VP8', name: 'VP8', type: 'video/VP8' },
  ];
  const CAPS_MODES = [
    { name: '1080p 60', w: 1920, h: 1080, f: 60, b: 20e6 },
    { name: '1080p 120', w: 1920, h: 1080, f: 120, b: 30e6 },
    { name: '1440p 60', w: 2560, h: 1440, f: 60, b: 35e6 },
    { name: '4K 60', w: 3840, h: 2160, f: 60, b: 50e6 },
  ];
  async function decodeInfo(type, mode) {
    try {
      const r = await navigator.mediaCapabilities.decodingInfo({ type: 'webrtc', video: { contentType: type, width: mode.w, height: mode.h, bitrate: mode.b, framerate: mode.f } });
      return !r.supported ? 'no' : r.powerEfficient ? 'hw' : 'sw';
    } catch (e) { return 'no'; }
  }
  // Edge leaves H.265 out of WebRTC unless it starts with a switch, even when the GPU decodes it.
  // A hardware result for ordinary H.265 video means the card is fine and only Edge is in the way.
  async function hevcInMedia(mode) {
    try {
      const r = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType: 'video/mp4; codecs="hvc1.1.6.L153.B0"', width: mode.w, height: mode.h, bitrate: mode.b, framerate: mode.f } });
      return !!(r.supported && r.powerEfficient);
    } catch (e) { return false; }
  }
  const CAP_TEXT = { hw: ['good', 'Hardware'], sw: ['warn', 'Software'], no: ['critical', 'Not supported'], off: ['warn', 'Off in Edge'] };
  function capCell(kind) {
    const span = el('span', 'cell');
    const sh = el('i', 'shape');
    sh.dataset.l = CAP_TEXT[kind][0];
    span.append(sh, document.createTextNode(CAP_TEXT[kind][1]));
    return span;
  }
  async function renderPc() {
    const info = $('#sysinfo');
    const row = (k, v) => { info.append(el('dt', null, k), el('dd', null, v)); };
    let browser = navigator.userAgent;
    let isEdge = /Edg\//.test(navigator.userAgent);
    try {
      const ua = navigator.userAgentData;
      if (ua) {
        const hv = await ua.getHighEntropyValues(['fullVersionList', 'platformVersion']);
        const edge = (hv.fullVersionList || []).find((b) => /Edge/.test(b.brand));
        const other = (hv.fullVersionList || []).find((b) => !/Not.?A.?Brand|Chromium/i.test(b.brand));
        isEdge = !!edge;
        browser = edge ? 'Microsoft Edge ' + edge.version : other ? other.brand + ' ' + other.version : browser;
        if (ua.platform === 'Windows') {
          const major = parseInt(String(hv.platformVersion || '0').split('.')[0], 10);
          row('System', major >= 13 ? 'Windows 11' : major > 0 ? 'Windows 10' : 'Windows');
        } else if (ua.platform) row('System', ua.platform);
      }
    } catch (e) { /* ignore */ }
    row('Browser', browser + (isEdge ? '' : '. StreamPulse is built and tested for Microsoft Edge.'));
    let gpu = null;
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        gpu = M.parseGpu(ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      }
    } catch (e) { /* ignore */ }
    row('Graphics', gpu ? gpu.model + (gpu.backend ? ' (' + gpu.backend + ')' : '') : 'Not available');
    let arch = '';
    try {
      if (navigator.gpu) {
        const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        const ai = ad && (ad.info || (ad.requestAdapterInfo ? await ad.requestAdapterInfo() : null));
        if (ai && ai.architecture) arch = ai.architecture;
      }
    } catch (e) { /* ignore */ }
    if (arch) row('GPU architecture', arch);
    const engines = { nvidia: 'NVIDIA NVDEC', amd: 'AMD VCN', intel: 'Intel Quick Sync', qualcomm: 'Qualcomm Adreno video' };
    row('Video engine', gpu && gpu.software ? 'None: Edge is drawing without the GPU. Turn on graphics acceleration.' : gpu && engines[gpu.vendor] ? engines[gpu.vendor] + ', reached through Direct3D 11 video' : 'Reached through Direct3D 11 video');

    const table = $('#capsTable');
    table.textContent = '';
    const head = el('tr');
    head.append(el('th', null, 'Codec'));
    CAPS_MODES.forEach((m) => head.append(el('th', null, m.name)));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    table.append(thead, tbody);
    const summary = {};
    for (const c of CAPS_CODECS) {
      const tr = el('tr');
      tr.append(el('td', null, c.name));
      tbody.append(tr);
      for (const m of CAPS_MODES) {
        const td = el('td');
        tr.append(td);
        let kind = await decodeInfo(c.type, m);
        if (kind === 'no' && c.id === 'H265' && await hevcInMedia(m)) kind = 'off';
        td.append(capCell(kind));
        if (m === CAPS_MODES[0]) summary[c.id] = kind;
      }
    }
    for (const c of CAPS_CODECS) {
      const right = codecRight[c.id];
      if (!right) continue;
      right.textContent = '';
      right.append(capCell(summary[c.id] || 'no'));
    }
    if (codecRight.auto) codecRight.auto.textContent = '';
    $('#h265Help').hidden = summary.H265 !== 'off';
  }

  $('#h265Copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#h265Cmd').textContent); flash('Command copied.'); } catch (e) { flash('Select the command and copy it with Ctrl+C.'); }
  });

  // ---------------------------------------------------------------- sessions
  async function renderSessions() {
    const got = await chrome.storage.local.get(S.SESSIONS_KEY);
    const list = Array.isArray(got[S.SESSIONS_KEY]) ? got[S.SESSIONS_KEY] : [];
    const table = $('#historyTable');
    table.textContent = '';
    $('#historyEmpty').hidden = list.length > 0;
    $('#historyCsv').disabled = !list.length;
    $('#historyClear').disabled = !list.length;
    if (!list.length) return;
    const cols = ['When', 'Site', 'Length', 'Picture', 'FPS', 'Ping', 'Bitrate', 'Data', 'Loss', 'Grade'];
    const tr = el('tr');
    cols.forEach((c) => tr.append(el('th', null, c)));
    const thead = el('thead');
    thead.append(tr);
    const tbody = el('tbody');
    const n0 = (v, u) => (Number.isFinite(v) ? Math.round(v) + (u || '') : '–');
    for (const s of list) {
      const row = el('tr');
      const d = new Date(s.start);
      const bytes = S.fmtBytes(s.bytes);
      [
        d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
        s.site, S.fmtDuration(s.durationMs), [s.res, s.codec].filter(Boolean).join(', ') || '–',
        n0(s.avgFps), n0(s.avgRtt, ' ms'), Number.isFinite(s.avgMbps) ? s.avgMbps.toFixed(1) + ' Mb/s' : '–',
        bytes[0] + ' ' + bytes[1], Number.isFinite(s.avgLoss) ? s.avgLoss.toFixed(2) + ' %' : '–', s.grade || '–',
      ].forEach((v) => row.append(el('td', null, v)));
      tbody.append(row);
    }
    table.append(thead, tbody);
  }
  $('#historyCsv').addEventListener('click', async () => {
    const got = await chrome.storage.local.get(S.SESSIONS_KEY);
    const list = got[S.SESSIONS_KEY] || [];
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const lines = ['start,site,duration_s,resolution,codec,avg_fps,avg_ping_ms,p95_ping_ms,avg_mbps,peak_mbps,data_mb,avg_loss_pct,freezes,grade'];
    for (const s of list) {
      lines.push([new Date(s.start).toISOString(), s.site, Math.round((s.durationMs || 0) / 1000), s.res, s.codec,
        (s.avgFps || 0).toFixed(1), (s.avgRtt || 0).toFixed(1), (s.p95Rtt || 0).toFixed(1), (s.avgMbps || 0).toFixed(2), (s.peakMbps || 0).toFixed(2),
        ((s.bytes || 0) / 1e6).toFixed(1), (s.avgLoss || 0).toFixed(3), s.freezes || 0, s.grade].map(esc).join(','));
    }
    download('streampulse-sessions.csv', lines.join('\r\n') + '\r\n', 'text/csv');
  });
  let clearArmed = 0;
  $('#historyClear').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!clearArmed) {
      btn.textContent = 'Click again to clear';
      clearArmed = setTimeout(() => { clearArmed = 0; btn.textContent = 'Clear history'; }, 4000);
      return;
    }
    clearTimeout(clearArmed);
    clearArmed = 0;
    btn.textContent = 'Clear history';
    await chrome.storage.local.set({ [S.SESSIONS_KEY]: [] });
  });

  // ---------------------------------------------------------------- page wiring
  $$('[data-internal]').forEach((b) => b.addEventListener('click', () => chrome.tabs.create({ url: b.dataset.internal })));
  $('#version').textContent = 'Version ' + chrome.runtime.getManifest().version;
  if (location.hash === '#welcome') $('#welcome').hidden = false;

  const links = $$('.rail a');
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      links.forEach((a) => a.classList.toggle('on', a.getAttribute('href') === '#' + en.target.id));
    }
  }, { rootMargin: '-30% 0px -60% 0px' });
  $$('.sheet').forEach((s) => io.observe(s));

  function reflectAll() {
    reflectBound();
    $('#customRow').hidden = settings.net.smoothing !== 'custom';
    $('#adaptiveRow').hidden = settings.net.smoothing !== 'adaptive';
    $$('[data-list]').forEach(renderHostList);
    renderMap();
  }

  $$('[data-path],[data-ppath]').forEach(bind);
  buildMap();
  reflectAll();
  renderShortcuts();
  renderSessions();
  renderPc();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[S.SETTINGS_KEY]) {
      settings = S.deepMerge(S.DEFAULTS, changes[S.SETTINGS_KEY].newValue || {});
      reflectAll();
    }
    if (changes[S.SESSIONS_KEY]) renderSessions();
  });
})();
