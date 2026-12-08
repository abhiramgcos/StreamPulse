/* StreamPulse: settings, controller presets and formatting helpers.
   Loaded as a classic script by the content scripts, the popup, the options page
   and the service worker, so it must not use modules or DOM APIs. */
(function (root) {
  'use strict';

  // Standard Gamepad mapping (https://w3c.github.io/gamepad/#remapping) plus
  // stick directions and one modifier. `button` = index in Gamepad.buttons.
  const CONTROLS = [
    { id: 'A', name: 'A', short: 'A', button: 0, group: 'face' },
    { id: 'B', name: 'B', short: 'B', button: 1, group: 'face' },
    { id: 'X', name: 'X', short: 'X', button: 2, group: 'face' },
    { id: 'Y', name: 'Y', short: 'Y', button: 3, group: 'face' },
    { id: 'LB', name: 'Left bumper', short: 'LB', button: 4, group: 'shoulder' },
    { id: 'RB', name: 'Right bumper', short: 'RB', button: 5, group: 'shoulder' },
    { id: 'LT', name: 'Left trigger', short: 'LT', button: 6, group: 'shoulder' },
    { id: 'RT', name: 'Right trigger', short: 'RT', button: 7, group: 'shoulder' },
    { id: 'View', name: 'View', short: 'View', button: 8, group: 'center' },
    { id: 'Menu', name: 'Menu', short: 'Menu', button: 9, group: 'center' },
    { id: 'LS', name: 'Left stick press', short: 'LS', button: 10, group: 'stick' },
    { id: 'RS', name: 'Right stick press', short: 'RS', button: 11, group: 'stick' },
    { id: 'Up', name: 'D-pad up', short: 'D↑', button: 12, group: 'dpad' },
    { id: 'Down', name: 'D-pad down', short: 'D↓', button: 13, group: 'dpad' },
    { id: 'Left', name: 'D-pad left', short: 'D←', button: 14, group: 'dpad' },
    { id: 'Right', name: 'D-pad right', short: 'D→', button: 15, group: 'dpad' },
    { id: 'Guide', name: 'Guide', short: 'Guide', button: 16, group: 'center' },
    { id: 'LUp', name: 'Left stick up', short: 'L↑', stick: 0, dx: 0, dy: -1, group: 'lstick' },
    { id: 'LDown', name: 'Left stick down', short: 'L↓', stick: 0, dx: 0, dy: 1, group: 'lstick' },
    { id: 'LLeft', name: 'Left stick left', short: 'L←', stick: 0, dx: -1, dy: 0, group: 'lstick' },
    { id: 'LRight', name: 'Left stick right', short: 'L→', stick: 0, dx: 1, dy: 0, group: 'lstick' },
    { id: 'RUp', name: 'Right stick up', short: 'R↑', stick: 1, dx: 0, dy: -1, group: 'rstick' },
    { id: 'RDown', name: 'Right stick down', short: 'R↓', stick: 1, dx: 0, dy: 1, group: 'rstick' },
    { id: 'RLeft', name: 'Right stick left', short: 'R←', stick: 1, dx: -1, dy: 0, group: 'rstick' },
    { id: 'RRight', name: 'Right stick right', short: 'R→', stick: 1, dx: 1, dy: 0, group: 'rstick' },
    { id: 'Walk', name: 'Walk (slows the left stick)', short: 'Walk', modifier: 'walk', group: 'mod' },
  ];

  const MOUSE_DEFAULTS = { enabled: false, sensitivity: 1, antiDeadzone: 0.2, curve: 1, smoothing: 0.35, invertY: false };

  const PRESETS = {
    fps: {
      name: 'Shooter and action',
      builtin: true,
      walkScale: 0.5,
      stickRampMs: 0,
      mouse: Object.assign({}, MOUSE_DEFAULTS, { enabled: true }),
      binds: {
        A: ['Space'], B: ['KeyC', 'Backspace'], X: ['KeyR', 'KeyE'], Y: ['KeyF'],
        LB: ['KeyQ'], RB: ['KeyG'], LT: ['Mouse2'], RT: ['Mouse0'],
        View: ['Tab', 'KeyM'], Menu: ['Enter', 'KeyP'], LS: ['ShiftLeft'], RS: ['KeyV'],
        Up: ['ArrowUp', 'Digit1'], Down: ['ArrowDown', 'Digit2'], Left: ['ArrowLeft', 'Digit3'], Right: ['ArrowRight', 'Digit4'],
        Guide: [],
        LUp: ['KeyW'], LDown: ['KeyS'], LLeft: ['KeyA'], LRight: ['KeyD'],
        RUp: ['KeyI'], RDown: ['KeyK'], RLeft: ['KeyJ'], RRight: ['KeyL'],
        Walk: [],
      },
    },
    racing: {
      name: 'Racing',
      builtin: true,
      walkScale: 0.5,
      stickRampMs: 160,
      mouse: Object.assign({}, MOUSE_DEFAULTS),
      binds: {
        A: ['Space'], B: ['KeyB'], X: ['KeyR'], Y: ['KeyC'],
        LB: ['KeyQ'], RB: ['KeyE'], LT: ['KeyS', 'ArrowDown'], RT: ['KeyW', 'ArrowUp'],
        View: ['Tab'], Menu: ['Enter', 'KeyP'], LS: ['KeyH'], RS: ['KeyV'],
        Up: ['Digit1'], Down: ['Digit2'], Left: ['Digit3'], Right: ['Digit4'],
        Guide: [],
        LUp: [], LDown: [], LLeft: ['KeyA', 'ArrowLeft'], LRight: ['KeyD', 'ArrowRight'],
        RUp: ['KeyI'], RDown: ['KeyK'], RLeft: ['KeyJ'], RRight: ['KeyL'],
        Walk: [],
      },
    },
    arcade: {
      name: 'Arcade and fighting',
      builtin: true,
      walkScale: 0.5,
      stickRampMs: 0,
      mouse: Object.assign({}, MOUSE_DEFAULTS),
      binds: {
        A: ['KeyZ'], B: ['KeyX'], X: ['KeyA'], Y: ['KeyS'],
        LB: ['KeyQ'], RB: ['KeyW'], LT: ['KeyE'], RT: ['KeyD'],
        View: ['Tab', 'ShiftRight'], Menu: ['Enter'], LS: ['KeyC'], RS: ['KeyV'],
        Up: ['ArrowUp'], Down: ['ArrowDown'], Left: ['ArrowLeft'], Right: ['ArrowRight'],
        Guide: [],
        LUp: ['ArrowUp'], LDown: ['ArrowDown'], LLeft: ['ArrowLeft'], LRight: ['ArrowRight'],
        RUp: ['KeyI'], RDown: ['KeyK'], RLeft: ['KeyJ'], RRight: ['KeyL'],
        Walk: [],
      },
    },
  };

  // Receive-side jitter buffer profiles. `ms: null` leaves the browser and server in charge.
  const SMOOTHING = {
    off: { name: 'Lowest latency', ms: null, note: 'The browser and the game server decide. Best on a cable or a strong 5 GHz link.' },
    light: { name: 'Light', ms: 30, note: 'Holds about 30 ms of video to absorb small hiccups.' },
    wifi: { name: 'Wi-Fi', ms: 70, note: 'Holds about 70 ms. Evens out typical Wi-Fi jitter and interference.' },
    max: { name: 'Maximum', ms: 150, note: 'Holds about 150 ms. For crowded networks and slow-paced games.' },
    adaptive: { name: 'Adaptive', ms: 'auto', note: 'Grows the buffer when jitter or loss appears and shrinks it again when the link is clean.' },
    custom: { name: 'Custom', ms: 'custom', note: 'A fixed buffer of your choice.' },
  };
  const SMOOTHING_ORDER = ['off', 'light', 'wifi', 'max', 'adaptive', 'custom'];

  const HUD_MODES = ['mini', 'compact', 'full', 'graphs'];
  const HUD_MODE_NAMES = { mini: 'Mini', compact: 'Compact', full: 'Full detail', graphs: 'Graphs' };

  const CODEC_CHOICES = [
    { id: 'auto', name: 'Let the server choose' },
    { id: 'H264', name: 'H.264 (widest hardware support)' },
    { id: 'H265', name: 'H.265 / HEVC' },
    { id: 'AV1', name: 'AV1 (best quality per bit)' },
    { id: 'VP9', name: 'VP9' },
    { id: 'VP8', name: 'VP8' },
  ];

  const DEFAULTS = {
    version: 1,
    hud: {
      enabled: true,
      mode: 'compact',
      position: 'top-left', // top-left | top-right | bottom-left | bottom-right | custom
      x: 16,
      y: 16,
      scale: 1,
      opacity: 0.9,
      graphSeconds: 60,
      pollMs: 1000,
      badge: 'mbps', // off | fps | mbps | ping
      toasts: true,
    },
    net: {
      smoothing: 'off',
      customMs: 60,
      adaptiveMaxMs: 120,
      bitrateCapMbps: 0,
      codec: 'auto',
      stereo: false,
    },
    remap: {
      enabled: false,
      profile: 'fps',
      profiles: PRESETS,
      lockPointer: true,
      suppressMouse: true,
      alwaysOn: false,
      padId: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
    },
    guard: {
      keepAwake: true,
      confirmLeave: true,
      blockReload: true,
    },
    sites: {
      // Hosts where StreamPulse stays completely idle.
      paused: [],
      // Hosts (and their subdomains) where smoothing, codec, bitrate and controller
      // settings apply. Everywhere else the overlay only watches, so video calls are untouched.
      games: ['jiogames.com', 'xbox.com', 'geforcenow.com', 'boosteroid.com', 'luna.amazon.com', 'blacknut.com', 'ubitus.net', 'shadow.tech', 'now.gg'],
    },
  };

  function hostMatches(host, list) {
    host = String(host || '').toLowerCase();
    return (list || []).some((h) => {
      h = String(h || '').toLowerCase().replace(/^\*\./, '');
      return !!h && (host === h || host.endsWith('.' + h));
    });
  }

  // ---------- object helpers ----------
  function isPlain(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
  function clone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }
  function deepMerge(base, over) {
    if (over === undefined) return clone(base);
    if (!isPlain(base) || !isPlain(over)) return clone(over);
    const out = {};
    const keys = new Set(Object.keys(base).concat(Object.keys(over)));
    keys.forEach((k) => { out[k] = Object.prototype.hasOwnProperty.call(over, k) ? deepMerge(base[k], over[k]) : clone(base[k]); });
    return out;
  }
  function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
  function setPath(obj, path, value) {
    const keys = path.split('.');
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (!isPlain(o[keys[i]])) o[keys[i]] = {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = value;
    return obj;
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // ---------- storage ----------
  const SETTINGS_KEY = 'settings';
  const SESSIONS_KEY = 'sessions';

  function hasStorage() { return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local; }

  async function loadSettings() {
    if (!hasStorage()) return clone(DEFAULTS);
    const got = await chrome.storage.local.get(SETTINGS_KEY);
    return deepMerge(DEFAULTS, got[SETTINGS_KEY] || {});
  }

  // Serialised read-modify-write so quick successive edits never overwrite each other.
  let writeChain = Promise.resolve();
  function updateSettings(mutator) {
    writeChain = writeChain.then(async () => {
      const cur = await loadSettings();
      const next = mutator(cur) || cur;
      await chrome.storage.local.set({ [SETTINGS_KEY]: next });
      return next;
    }).catch((e) => { console.warn('StreamPulse: could not save settings', e); return null; });
    return writeChain;
  }
  function setSetting(path, value) { return updateSettings((s) => setPath(s, path, value)); }

  function activeProfile(settings) {
    const r = settings.remap;
    return r.profiles[r.profile] || r.profiles.fps || Object.values(r.profiles)[0];
  }

  // Effective fixed jitter buffer for a settings object (adaptive is decided live).
  function smoothingMs(settings) {
    const n = settings.net;
    const p = SMOOTHING[n.smoothing] || SMOOTHING.off;
    if (p.ms === 'custom') return clamp(Math.round(n.customMs), 0, 1000);
    if (p.ms === 'auto') return null;
    return p.ms;
  }

  // ---------- key names ----------
  const KEY_NAMES = {
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Escape: 'Esc', Delete: 'Del', Insert: 'Ins',
    Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Win', MetaRight: 'Right Win', CapsLock: 'Caps Lock',
    ContextMenu: 'Menu key', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', IntlBackslash: '\\ (ISO)',
    NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /',
    NumpadEnter: 'Num Enter', NumpadDecimal: 'Num .',
    Mouse0: 'Left click', Mouse1: 'Middle click', Mouse2: 'Right click', Mouse3: 'Mouse back', Mouse4: 'Mouse forward',
  };
  function keyLabel(code) {
    if (!code) return '';
    if (KEY_NAMES[code]) return KEY_NAMES[code];
    let m = /^Key([A-Z])$/.exec(code);
    if (m) return m[1];
    m = /^Digit(\d)$/.exec(code);
    if (m) return m[1];
    m = /^Numpad(\d)$/.exec(code);
    if (m) return 'Num ' + m[1];
    return code;
  }
  // Keys that make browser shortcuts when held (Ctrl+W closes the tab and cannot be blocked).
  const RISKY_KEYS = ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'Escape', 'F11'];

  // ---------- number formatting ----------
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function fmtBps(bps) {
    if (!isNum(bps)) return ['–', 'Mb/s'];
    if (bps >= 1e9) return [(bps / 1e9).toFixed(2), 'Gb/s'];
    if (bps >= 1e6) return [(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1), 'Mb/s'];
    if (bps >= 1e3) return [(bps / 1e3).toFixed(0), 'kb/s'];
    return [String(Math.round(bps)), 'b/s'];
  }
  function fmtMbps(bps, digits) { return isNum(bps) ? (bps / 1e6).toFixed(digits == null ? 1 : digits) : '–'; }
  function fmtBytes(n) {
    if (!isNum(n)) return ['–', ''];
    if (n >= 1e9) return [(n / 1e9).toFixed(2), 'GB'];
    if (n >= 1e6) return [(n / 1e6).toFixed(n >= 1e8 ? 0 : 1), 'MB'];
    if (n >= 1e3) return [(n / 1e3).toFixed(0), 'kB'];
    return [String(Math.round(n)), 'B'];
  }
  function fmtNum(v, digits) { return isNum(v) ? v.toFixed(digits || 0) : '–'; }
  function fmtDuration(ms) {
    if (!isNum(ms) || ms < 0) return '–';
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const pad = (x) => String(x).padStart(2, '0');
    return h > 0 ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
  }

  root.SP = {
    CONTROLS, PRESETS, MOUSE_DEFAULTS, SMOOTHING, SMOOTHING_ORDER, HUD_MODES, HUD_MODE_NAMES, CODEC_CHOICES,
    DEFAULTS, SETTINGS_KEY, SESSIONS_KEY, RISKY_KEYS,
    isPlain, clone, deepMerge, getPath, setPath, clamp, isNum, hostMatches,
    loadSettings, updateSettings, setSetting, activeProfile, smoothingMs,
    keyLabel, fmtBps, fmtMbps, fmtBytes, fmtNum, fmtDuration,
  };
})(typeof self !== 'undefined' ? self : this);
