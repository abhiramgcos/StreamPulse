/* StreamPulse service worker.
   - Relays stats from embedded game frames to the tab's top frame, where the overlay lives.
   - Runs the keyboard commands (also reachable from inside the page when it holds keyboard lock).
   - Keeps the display awake while a stream is live.
   - Paints the toolbar badge with the reading the user picked. */
importScripts('../shared/defaults.js');

const liveTabs = new Map(); // tabId -> { keepAwake, at }
let awake = false;

// A restarted worker cannot know whether an older instance left a request behind, so start clean.
try { chrome.power.releaseKeepAwake(); } catch (e) { /* ignore */ }

function updateKeepAwake() {
  const now = Date.now();
  for (const [tabId, t] of liveTabs) if (now - t.at > 15000) liveTabs.delete(tabId);
  const want = [...liveTabs.values()].some((t) => t.keepAwake);
  if (want && !awake) { chrome.power.requestKeepAwake('display'); awake = true; }
  else if (!want && awake) { chrome.power.releaseKeepAwake(); awake = false; }
}

const BADGE = {
  good: { bg: '#0aac23', fg: '#ffffff' },
  warn: { bg: '#fbb315', fg: '#0b0b0b' },
  serious: { bg: '#f18a59', fg: '#0b0b0b' },
  critical: { bg: '#dc3c3d', fg: '#ffffff' },
  neutral: { bg: '#338ced', fg: '#ffffff' },
};

function onTick(tabId, msg) {
  if (msg.live) liveTabs.set(tabId, { keepAwake: !!msg.keepAwake, at: Date.now() });
  else liveTabs.delete(tabId);
  updateKeepAwake();
  const text = typeof msg.badge === 'string' ? msg.badge.slice(0, 4) : '';
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  if (text) {
    const c = BADGE[msg.level] || BADGE.neutral;
    chrome.action.setBadgeBackgroundColor({ tabId, color: c.bg }).catch(() => {});
    if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ tabId, color: c.fg }).catch(() => {});
  }
}

// The same key press can arrive twice: once from chrome.commands and once from the page
// (the content script listens too, so shortcuts still work while the page holds keyboard lock).
const lastCommand = { name: '', at: 0 };
async function runCommand(name) {
  const now = Date.now();
  if (lastCommand.name === name && now - lastCommand.at < 450) return;
  lastCommand.name = name;
  lastCommand.at = now;
  await SP.updateSettings((s) => {
    switch (name) {
      case 'toggle-overlay':
        s.hud.enabled = !s.hud.enabled;
        break;
      case 'cycle-overlay': {
        if (!s.hud.enabled) { s.hud.enabled = true; break; }
        const i = SP.HUD_MODES.indexOf(s.hud.mode);
        s.hud.mode = SP.HUD_MODES[(i + 1) % SP.HUD_MODES.length];
        break;
      }
      case 'toggle-controller':
        s.remap.enabled = !s.remap.enabled;
        break;
      case 'cycle-smoothing': {
        const order = ['off', 'light', 'wifi', 'max', 'adaptive'];
        const i = order.indexOf(s.net.smoothing);
        s.net.smoothing = order[(i + 1) % order.length];
        break;
      }
      default:
        return s;
    }
    return s;
  });
}

chrome.commands.onCommand.addListener((cmd) => { runCommand(cmd); });

// Content scripts cannot read chrome.commands, so the current shortcuts are mirrored
// into storage; the page-level listener then follows whatever the user set in
// edge://extensions/shortcuts.
async function storeShortcuts() {
  try {
    const cmds = await chrome.commands.getAll();
    const map = {};
    for (const c of cmds) if (c.name && c.name.charAt(0) !== '_') map[c.name] = c.shortcut || '';
    await chrome.storage.local.set({ shortcuts: map });
  } catch (e) { /* ignore */ }
}
storeShortcuts();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return undefined;
  const tabId = sender.tab ? sender.tab.id : null;
  switch (msg.type) {
    case 'sp:frame':
      // Stats from an embedded frame go to the top frame of the same tab, nowhere else.
      if (tabId != null && sender.frameId) {
        chrome.tabs.sendMessage(tabId, { type: 'sp:frame', frameId: sender.frameId, metrics: msg.metrics }, { frameId: 0 }).catch(() => {});
      }
      return undefined;
    case 'sp:toast':
      if (tabId != null && sender.frameId) {
        chrome.tabs.sendMessage(tabId, { type: 'sp:toast', text: String(msg.text || '').slice(0, 200) }, { frameId: 0 }).catch(() => {});
      }
      return undefined;
    case 'sp:tick':
      if (tabId != null) onTick(tabId, msg);
      return undefined;
    case 'sp:refresh-shortcuts':
      storeShortcuts();
      return undefined;
    case 'sp:command':
      runCommand(String(msg.cmd));
      return undefined;
    case 'sp:open-internal':
      // edge:// pages cannot be linked from web content; extension pages ask us to open them.
      if (/^(edge|chrome):\/\/[a-z-]+\/?[a-z-]*$/i.test(String(msg.url))) chrome.tabs.create({ url: msg.url });
      return undefined;
    default:
      return undefined;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => { liveTabs.delete(tabId); updateKeepAwake(); });

chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'sweep') updateKeepAwake(); });
function ensureAlarm() { chrome.alarms.create('sweep', { periodInMinutes: 0.5 }); }
chrome.runtime.onStartup.addListener(ensureAlarm);

// Settings need no seeding: every reader merges stored values over SP.DEFAULTS, and all
// writes go through SP.updateSettings so they can never overwrite each other.
chrome.runtime.onInstalled.addListener((details) => {
  ensureAlarm();
  storeShortcuts();
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#welcome') });
});
