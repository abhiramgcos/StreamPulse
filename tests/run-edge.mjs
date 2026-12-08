// End-to-end check of StreamPulse in a headless Microsoft Edge driven over CDP.
// Usage: node tests/run-edge.mjs [step ...]
//   No steps runs every test. "docs" (never run by default) refreshes docs/screenshots.
//   SP_EDGE overrides the msedge.exe path, SP_TMP the folder for the throwaway profile.
//   SP_EDGE_FLAGS adds Edge switches, for example --enable-features=WebRtcAllowH265Receive.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(here, '..', 'StreamPulse');
const PAGES = path.join(here, 'pages');
const SHOTS = path.join(here, 'shots');
const PROFILE = path.join(process.env.SP_TMP || os.tmpdir(), 'sp-edge-' + Date.now());
const DOWNLOADS = path.join(PROFILE, 'downloads');
const EDGE = process.env.SP_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const wanted = new Set(process.argv.slice(2));
const run = (name) => (wanted.size ? wanted.has(name) : name !== 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
}

// ------------------------------------------------------------------ static server
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const file = path.join(PAGES, path.normalize(decodeURIComponent(u.pathname)).replace(/^[/\\]+/, ''));
  if (!file.startsWith(PAGES) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const ORIGIN = 'http://127.0.0.1:' + PORT;

// ------------------------------------------------------------------ CDP client
class CDP {
  constructor(url) { this.url = url; this.seq = 0; this.pending = new Map(); this.listeners = new Set(); }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(p.method + ': ' + msg.error.message + ' ' + (msg.error.data || '')));
          else p.resolve(msg.result);
        } else if (msg.method) {
          for (const l of this.listeners) l(msg);
        }
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}

// ------------------------------------------------------------------ launch Edge
fs.mkdirSync(PROFILE, { recursive: true });
const args = [
  '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + PROFILE,
  '--load-extension=' + EXT, '--disable-extensions-except=' + EXT,
  '--no-first-run', '--no-default-browser-check', '--disable-sync', '--mute-audio',
  '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', '--hide-scrollbars',
  ...(process.env.SP_GPU ? ['--enable-gpu', '--ignore-gpu-blocklist'] : []),
  ...(process.env.SP_EDGE_FLAGS ? process.env.SP_EDGE_FLAGS.split(/\s+/).filter(Boolean) : []),
  'about:blank',
];
const proc = spawn(EDGE, args, { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
proc.stderr.on('data', (d) => { stderr += d; });
const portFile = path.join(PROFILE, 'DevToolsActivePort');
for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await sleep(100);
if (!fs.existsSync(portFile)) { console.log(stderr.slice(-2000)); throw new Error('Edge did not start'); }
await sleep(200);
const [dport, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
const cdp = new CDP('ws://127.0.0.1:' + dport + wsPath);
await cdp.open();
const version = await cdp.send('Browser.getVersion');
console.log('Browser:', version.product, '|', version.userAgent);

const swErrors = [];
let sw = null;
await cdp.send('Target.setDiscoverTargets', { discover: true });
for (let i = 0; i < 60 && !sw; i++) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  sw = targetInfos.find((t) => t.type === 'service_worker' && /extension:\/\/[a-z]+\/background\/service-worker\.js$/.test(t.url));
  if (!sw) await sleep(250);
}
if (!sw) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  console.log(targetInfos);
  throw new Error('StreamPulse service worker not found (is --load-extension blocked?)');
}
const extId = new URL(sw.url).host;
console.log('Extension id:', extId, 'scheme:', new URL(sw.url).protocol);
const swSession = (await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
cdp.on((m) => {
  if (m.sessionId !== swSession) return;
  if (m.method === 'Runtime.exceptionThrown') swErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 500));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') swErrors.push(m.params.args.map((a) => a.value || a.description).join(' '));
});
await cdp.send('Runtime.enable', {}, swSession);
async function swEval(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, swSession);
  if (r.exceptionDetails) throw new Error('SW eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const setSettings = (body) => swEval('SP.updateSettings((s) => { ' + body + '; return s; }).then(() => true)');
const swReady = await waitFor(async () => (await swEval('typeof self.SP')) === 'object', 10000, 250);
if (!swReady) {
  console.log('SW globals:', await swEval('Object.keys(self).filter((k) => /SP|liveTabs|chrome/.test(k)).join(",") + " | location " + location.href'));
  console.log('SW errors:', swErrors);
  throw new Error('service worker never defined SP');
}
await setSettings("s.sites.games.push('127.0.0.1'); s.sites.games.push('localhost')");
await sleep(500);
const games = await swEval('SP.loadSettings().then((s) => s.sites.games)');
check('test sites registered as game sites', games.includes('127.0.0.1') && games.includes('localhost'), games);

// ------------------------------------------------------------------ pages
async function openPage(url, opts = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: !!opts.newWindow });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { targetId, sessionId, isolated: new Map(), logs: [] };
  page.off = cdp.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.executionContextCreated') {
      const c = m.params.context;
      if (c.auxData && c.auxData.type === 'isolated' && /StreamPulse/.test(c.name)) page.isolated.set(c.auxData.frameId, c.id);
    }
    if (m.method === 'Runtime.exceptionThrown') page.logs.push('exception ' + JSON.stringify(m.params.exceptionDetails).slice(0, 700));
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) page.logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value || a.description).join(' ').slice(0, 400));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') page.logs.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: opts.width || 1280, height: opts.height || 720, deviceScaleFactor: opts.dpr || 1, mobile: false }, sessionId);
  await cdp.send('Page.bringToFront', {}, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  page.eval = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  page.mainFrame = async () => (await cdp.send('Page.getFrameTree', {}, sessionId)).frameTree.frame.id;
  page.isoEval = async (expression) => {
    const fid = await page.mainFrame();
    const contextId = page.isolated.get(fid);
    if (!contextId) throw new Error('no StreamPulse isolated world in the main frame yet');
    const r = await cdp.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error('isolated eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  page.shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const file = path.join(SHOTS, name + '.png');
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };
  page.key = async (code, key, vk, type) => {
    await cdp.send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, sessionId);
  };
  page.tap = async (code, key, vk, holdMs = 120) => { await page.key(code, key, vk, 'keyDown'); await sleep(holdMs); await page.key(code, key, vk, 'keyUp'); };
  page.close = async () => { page.off(); await cdp.send('Target.closeTarget', { targetId }); };
  return page;
}
async function waitFor(fn, ms = 15000, every = 300) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(every);
  }
  return last instanceof Error ? null : last;
}
const summaryOf = (page) => page.isoEval('JSON.parse(JSON.stringify(self.__streampulse.summary()))');

// ------------------------------------------------------------------ tests
let page;
try {
  if (['hud', 'modes', 'fullscreen', 'keys', 'move', 'smoothing', 'remap', 'export', 'popup'].some(run)) {
    page = await openPage(ORIGIN + '/loopback.html?clean=1');
    const first = await waitFor(async () => { const x = await summaryOf(page); return x.live && x.values ? x : null; }, 20000);
    check('stream goes live', !!first);
    await sleep(6000);
    const s = await waitFor(async () => { const x = await summaryOf(page); return x.live && x.values && x.values.fps.v !== '–' && x.values.down.v !== '–' ? x : null; }, 10000);
    check('stream detected and measured', s && s.live, s && s.values ? { fps: s.values.fps.v, ping: s.values.ping.v, down: s.values.down.v, codec: s.values.codecLong.v, decoder: s.values.decoder.v, loss: s.values.loss.v } : s);
    if (s && s.values) {
      const V = s.values;
      check('codec described', /H\.264|VP8|VP9|AV1|HEVC/.test(V.codecLong.v), V.codecLong.v + ' / ' + V.payload.v + ' / fmtp ' + V.fmtp.v);
      check('negotiated codecs and repair read from SDP', V.negotiated.v !== '–' && V.protection.v !== '–', V.negotiated.v + ' | ' + V.protection.v + ' | ' + V.congestion.v);
      check('server and Edge codec lists shown', V.serverCodecs.v !== '–' && V.serverCodecs.u === 'offered' && V.edgeCodecs.v !== '–', 'server ' + V.serverCodecs.v + ' (' + V.serverCodecs.u + ') | Edge ' + V.edgeCodecs.v + ' ' + V.edgeCodecs.u);
      check('bandwidth numbers present', V.down.v !== '–' && V.up.v !== '–', 'down ' + V.down.v + ' ' + V.down.u + ', up ' + V.up.v + ' ' + V.up.u + ', split ' + V.split.v);
      check('audio stats present', V.audioCodec.v !== '–', V.audioCodec.v + ', ' + V.audioBitrate.v + ' kb/s');
      check('input data channel rate', /msg\/s/.test(V.input.v), V.input.v);
      check('route and encryption', V.route.v !== '–' && V.crypto.v !== '–', V.route.v + ' | ' + V.crypto.v);
      check('decoder classified', V.decType.v !== 'Checking', V.decType.v + ' | ' + V.impl.v + ' | gpu ' + V.gpu.v);
      check('latency budget computed', s.budget && s.budget.total > 0, s.budget && s.budget.parts.map((p) => p.name + ' ' + (p.ms == null ? '-' : p.ms.toFixed(1))).join(', '));
      check('frame timing from requestVideoFrameCallback', V.fpsDisplay.v !== 'Not measurable', V.fpsDisplay.v);
    }
    await sleep(6000);
    if (run('hud') || run('modes')) console.log('shot', await page.shot('hud-compact'));
  }

  if (run('modes')) {
    for (const mode of ['full', 'graphs', 'mini']) {
      await setSettings("s.hud.mode = '" + mode + "'");
      await sleep(2500);
      console.log('shot', await page.shot('hud-' + mode));
    }
    await setSettings("s.hud.mode = 'graphs'; s.hud.position = 'top-right'");
    await sleep(2000);
    console.log('shot', await page.shot('hud-graphs-right'));
    await setSettings("s.hud.mode = 'compact'; s.hud.position = 'top-left'");
  }

  if (run('fullscreen') && page) {
    await setSettings("s.hud.mode = 'compact'");
    const r = await cdp.send('Runtime.evaluate', { expression: 'document.getElementById("v").requestFullscreen().then(() => "ok", (e) => String(e))', awaitPromise: true, userGesture: true, returnByValue: true }, page.sessionId);
    await sleep(2500);
    const fs = await page.eval('document.fullscreenElement ? document.fullscreenElement.tagName : null');
    const onTop = await page.isoEval('(() => { const h = document.querySelector("streampulse-overlay"); return !!h && h.matches(":popover-open"); })()');
    check('video element went fullscreen', fs === 'VIDEO', { request: r.result && r.result.value, fullscreenElement: fs });
    check('overlay stays in the top layer above the fullscreen video', onTop);
    console.log('shot', await page.shot('hud-fullscreen'));
    await page.eval('document.exitFullscreen().then(() => true, () => false)');
    await sleep(800);
  }

  if (run('keys') && page) {
    await setSettings("s.hud.mode = 'compact'");
    await sleep(600);
    const ALT_SHIFT = 1 | 8;
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyM', key: 'M', windowsVirtualKeyCode: 77, modifiers: ALT_SHIFT }, page.sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyM', key: 'M', windowsVirtualKeyCode: 77, modifiers: ALT_SHIFT }, page.sessionId);
    await sleep(900);
    const mode = await swEval('SP.loadSettings().then((s) => s.hud.mode)');
    check('Alt+Shift+M inside the game page moves to the next detail level once', mode === 'full', mode);
    await setSettings("s.hud.mode = 'compact'");
    await sleep(400);
  }

  if (run('move') && page) {
    const tabs = await swEval('[...liveTabs.keys()]');
    await swEval('chrome.tabs.sendMessage(' + tabs[0] + ', { type: "sp:move" }, { frameId: 0 })');
    await sleep(900);
    console.log('shot', await page.shot('hud-move'));
    const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, page.sessionId);
    await mouse('mousePressed', 120, 140);
    for (let i = 1; i <= 10; i++) await mouse('mouseMoved', 120 + i * 50, 140 + i * 25);
    await mouse('mouseReleased', 620, 390);
    await sleep(300);
    await page.tap('Enter', 'Enter', 13);
    await sleep(900);
    const pos = await swEval('SP.loadSettings().then((s) => s.hud)');
    check('Drag to place saves a custom overlay position', pos.position === 'custom' && pos.x > 300 && pos.y > 150, { position: pos.position, x: pos.x, y: pos.y });
    console.log('shot', await page.shot('hud-moved'));
    await setSettings("s.hud.position = 'top-left'");
    await sleep(400);
  }

  if (run('smoothing')) {
    await setSettings("s.net.smoothing = 'wifi'");
    const jb = await waitFor(async () => { const x = await page.eval('window.__test.jb()'); return x.every((r) => r.target === 70) ? x : null; }, 6000);
    check('Wi-Fi smoothing sets jitterBufferTarget = 70 ms on receivers', !!jb, jb || await page.eval('window.__test.jb()'));
    await sleep(3000);
    const s = await summaryOf(page);
    check('smoothing shown in overlay controls', /Wi-Fi, 70 ms/.test(s.values.smoothing.v), s.values.smoothing.v + ' | buffer ' + s.values.buffer.v + ' ms');
    await setSettings("s.net.smoothing = 'adaptive'");
    await sleep(4000);
    const a = await summaryOf(page);
    check('adaptive smoothing reports its live value', /Adaptive/.test(a.values.smoothing.v), a.values.smoothing.v);
    await setSettings("s.net.smoothing = 'off'");
    const off = await waitFor(async () => { const x = await page.eval('window.__test.jb()'); return x.every((r) => r.target === null) ? x : null; }, 6000);
    check('lowest latency resets the target to the browser default (null)', !!off, off || await page.eval('window.__test.jb()'));
  }

  if (run('remap')) {
    await setSettings("s.remap.enabled = true; s.remap.profile = 'fps'");
    const id = await waitFor(() => page.eval('window.__gpConnected || null'), 6000);
    check('virtual controller announced with gamepadconnected', !!id, id);
    const pads0 = await page.eval('window.__test.pads()');
    check('navigator.getGamepads() exposes a standard gamepad', pads0.length === 1 && pads0[0].mapping === 'standard' && pads0[0].isGamepad, pads0[0] && { id: pads0[0].id, index: pads0[0].index, buttons: pads0[0].buttons.length, instanceOfGamepad: pads0[0].isGamepad });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 360 }, page.sessionId);
    const keys0 = await page.eval('window.__test.keysSeen()');
    await page.key('KeyW', 'w', 87, 'keyDown');
    await page.key('KeyD', 'd', 68, 'keyDown');
    await sleep(150);
    const held = await page.eval('window.__test.pads()[0]');
    check('W + D push the left stick up-right (normalised)', Math.abs(held.axes[0] - 0.707) < 0.01 && Math.abs(held.axes[1] + 0.707) < 0.01, held.axes);
    await page.key('KeyW', 'w', 87, 'keyUp');
    await page.key('KeyD', 'd', 68, 'keyUp');
    await page.key('Space', ' ', 32, 'keyDown');
    await sleep(100);
    const jump = await page.eval('window.__test.pads()[0]');
    check('Space presses A (button 0)', jump.buttons[0] === 1, jump.buttons.slice(0, 4));
    await page.key('Space', ' ', 32, 'keyUp');
    await sleep(100);
    const keys1 = await page.eval('window.__test.keysSeen()');
    check('bound keys are hidden from the page', keys1 === keys0, { before: keys0, after: keys1 });
    await page.tap('KeyZ', 'z', 90);
    await sleep(100);
    const keys2 = await page.eval('window.__test.keysSeen()');
    check('unbound keys still reach the page', keys2 === keys1 + 1, { after: keys2 });
    const rel = await page.eval('window.__test.pads()[0]');
    check('releasing keys returns the pad to rest', rel.axes.every((a) => a === 0) && rel.buttons.every((b) => b === 0), rel.axes);
    await setSettings("s.hud.mode = 'full'");
    await page.key('KeyW', 'w', 87, 'keyDown');
    await page.key('ShiftLeft', 'Shift', 16, 'keyDown');
    await sleep(1200);
    console.log('shot', await page.shot('hud-full-controller'));
    await page.key('ShiftLeft', 'Shift', 16, 'keyUp');
    await page.key('KeyW', 'w', 87, 'keyUp');
    await setSettings("s.remap.enabled = false; s.hud.mode = 'compact'");
    const gone = await waitFor(async () => (await page.eval('window.__test.pads()')).length === 0, 4000);
    check('turning it off disconnects the virtual controller', !!gone);
  }

  if (run('export') && page) {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });
    const tabs = await swEval('[...liveTabs.keys()]');
    const res = await swEval('chrome.tabs.sendMessage(' + tabs[0] + ', { type: "sp:export", format: "csv" }, { frameId: 0 })');
    await sleep(1500);
    const files = fs.readdirSync(DOWNLOADS);
    const csv = files.find((f) => f.endsWith('.csv'));
    check('CSV export downloads a file', !!csv, res);
    if (csv) {
      const text = fs.readFileSync(path.join(DOWNLOADS, csv), 'utf8').split(/\r?\n/);
      console.log('   ' + text[0] + '\n   ' + text[2]);
    }
    const badge = await swEval('chrome.action.getBadgeText({ tabId: ' + tabs[0] + ' })');
    check('toolbar badge shows the live bitrate', /^\d/.test(badge), badge);
  }

  if (run('popup') && page) {
    const tabs = await swEval('[...liveTabs.keys()]');
    const pop = await openPage('chrome-extension://' + extId + '/popup/popup.html?tab=' + tabs[0], { width: 348, height: 760 });
    await sleep(2500);
    console.log('shot', await pop.shot('popup'));
    if (pop.logs.length) console.log('popup logs:', pop.logs);
    check('popup has no script errors', !pop.logs.some((l) => /exception|error/i.test(l)), pop.logs);
    await pop.close();
  }

  if (run('netcontrols')) {
    if (page) { await page.close(); page = null; }
    await setSettings("s.net.bitrateCapMbps = 2; s.net.codec = 'VP9'; s.net.stereo = true");
    const p2 = await openPage(ORIGIN + '/loopback.html?clean=1');
    const s = await waitFor(async () => { const x = await summaryOf(p2); return x.live && x.values && x.values.down.v !== '–' ? x : null; }, 20000);
    await sleep(8000);
    const sdp = await p2.eval('window.__test.localSdp()');
    check('bitrate request written into the local SDP (b=AS:2000)', /m=video[\s\S]*?b=AS:2000/.test(sdp));
    check('stereo requested for Opus', /stereo=1/.test(sdp));
    const s2 = await summaryOf(p2);
    check('preferred codec VP9 negotiated', /VP9/.test(s2.values.codecLong.v), s2.values.codecLong.v);
    const target = await p2.eval('(async () => { const st = await window.__pcs[0].getStats(); let tb = null; st.forEach((r) => { if (r.type === "outbound-rtp" && r.kind === "video") tb = r.targetBitrate; }); return tb; })()');
    check('sender encoder target stays within the 2 Mb/s request', target != null && target <= 2000000, { targetBitrate: target, measuredDown: s2.values.down.v + ' Mb/s' });
    console.log('notes:', s2.notes);
    await setSettings("s.net.bitrateCapMbps = 0; s.net.codec = 'auto'; s.net.stereo = false");
    if (p2.logs.length) console.log('page logs:', p2.logs.slice(0, 8));
    await p2.close();
  }

  if (run('codecs')) {
    if (page) { await page.close(); page = null; }
    const stream = async (query, pref) => {
      await setSettings("s.net.codec = '" + pref + "'");
      const p = await openPage(ORIGIN + '/loopback.html?clean=1' + query);
      const s = await waitFor(async () => { const x = await summaryOf(p); return x.live && x.values && x.values.codecLong.v !== '–' && x.values.serverCodecs.v !== '–' ? x : null; }, 20000);
      await sleep(4000);
      const out = (await summaryOf(p)) || s;
      await p.close();
      return out;
    };
    const ids = (s) => (s && s.findings ? s.findings.map((f) => f.id) : []);
    const av1 = await stream('', 'AV1');
    const h265 = !!(av1 && /H.265/.test(av1.values.edgeCodecs.v));
    console.log('   Edge takes these codecs in WebRTC:', av1 && av1.values.edgeCodecs.v);
    check('preferred AV1 is used when the server offers it', av1 && /AV1/.test(av1.values.codecLong.v) && !ids(av1).some((i) => /^codec|h265/.test(i)), av1 && { codec: av1.values.codecLong.v, server: av1.values.serverCodecs.v, findings: ids(av1) });

    const miss = await stream('&codec=H264&only=1', 'AV1');
    const f = miss && miss.findings && miss.findings.find((x) => x.id === 'codecmissing');
    check('tip explains a server that does not offer the preferred codec', !!f && /H.264/.test(miss.values.codecLong.v), f ? f.title + '. ' + f.body : miss && { codec: miss.values.codecLong.v, findings: ids(miss) });

    const hv = await stream('', 'H265');
    if (h265) {
      check('with the H.265 switch, Edge lists H.265 and the stream asks for it', /H.265/.test(hv.values.edgeCodecs.v) && !ids(hv).includes('h265off'), hv && { codec: hv.values.codecLong.v, edge: hv.values.edgeCodecs.v, decoder: hv.values.decType.v + ' ' + hv.values.decType.u, findings: ids(hv) });
      console.log('   H.265 stream:', hv && hv.values.codecLong.v, '|', hv && hv.values.decType.v, hv && hv.values.engine.v);
    } else {
      const t = hv && hv.findings && hv.findings.find((x) => x.id === 'h265off');
      check('without the switch, the tip says H.265 is turned off in Edge', !!t && hv.values.edgeCodecs.u === 'H.265 off', t ? t.title + ' | Edge ' + hv.values.edgeCodecs.v : hv && { findings: ids(hv), notes: hv.notes });
    }

    const opt = await openPage('chrome-extension://' + extId + '/options/options.html#network', { width: 1280, height: 900 });
    await sleep(4000);
    const cell = await opt.eval('(() => { const c = [...document.querySelectorAll("#codecChoices input")].find((i) => i.value === "H265").closest("label").querySelector(".v").textContent.trim(); return { cell: c, help: !document.getElementById("h265Help").hidden }; })()');
    check('settings show the H.265 status for this Edge', h265 ? cell.cell === 'Hardware' && !cell.help : cell.cell === 'Off in Edge' && cell.help, cell);
    await opt.eval('document.getElementById("h265Help").scrollIntoView({ block: "center" }); true');
    await sleep(500);
    console.log('shot', await opt.shot(h265 ? 'options-h265-on' : 'options-h265-off'));
    await opt.close();
    await setSettings("s.net.codec = 'auto'");
  }

  if (run('iframe')) {
    if (page) { await page.close(); page = null; }
    const p3 = await openPage(ORIGIN + '/frame-host.html');
    const s = await waitFor(async () => { const x = await summaryOf(p3); return x.live && x.values && x.values.fps.v !== '–' ? x : null; }, 25000);
    check('stream inside a cross-origin iframe reaches the top-frame overlay', !!s, s && s.values ? { fps: s.values.fps.v, down: s.values.down.v, codec: s.values.codec.v } : s);
    await sleep(3000);
    console.log('shot', await p3.shot('hud-iframe'));
    if (p3.logs.length) console.log('iframe page logs:', p3.logs.slice(0, 8));
    await p3.close();
  }

  if (run('options')) {
    const saved = await swEval('chrome.storage.local.get("sessions").then((g) => g.sessions || [])');
    check('session summaries survive closing the tab mid-stream', saved.length >= 1, saved.slice(0, 2).map((s) => ({ site: s.site, durationS: Math.round(s.durationMs / 1000), avgMbps: s.avgMbps && +s.avgMbps.toFixed(2), grade: s.grade })));
    const opt = await openPage('chrome-extension://' + extId + '/options/options.html', { width: 1280, height: 900 });
    await sleep(3000);
    console.log('shot', await opt.shot('options-top'));
    for (const id of ['network', 'controller', 'pc', 'sessions']) {
      await opt.eval('document.getElementById("' + id + '").scrollIntoView(); true');
      await sleep(id === 'pc' ? 2500 : 700);
      console.log('shot', await opt.shot('options-' + id));
    }
    // bind a key through the map: click "Y", press KeyT
    await opt.eval('document.getElementById("controller").scrollIntoView(); true');
    const rect = await opt.eval('(() => { const r = document.querySelector(".socket[data-ctl=\\"Y\\"]").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 }; })()');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, opt.sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, opt.sessionId);
    await sleep(200);
    await opt.tap('KeyT', 't', 84);
    await sleep(600);
    const bound = await swEval('SP.loadSettings().then((s) => s.remap.profiles.fps.binds.Y)');
    check('binding editor saves a new key', bound.includes('KeyT'), bound);
    await swEval("SP.updateSettings((s) => { s.remap.profiles.fps.binds.Y = ['KeyF']; return s; }).then(() => true)");
    if (opt.logs.length) console.log('options logs:', opt.logs);
    check('options page has no script errors', !opt.logs.some((l) => /exception/i.test(l)), opt.logs);
    await opt.close();
  }

  // README screenshots, written to docs/screenshots. The stream uses H.264 so the decoder section
  // shows the hardware path; the controller is on with W and Left Shift held so its panel shows input.
  if (run('docs')) {
    if (page) { await page.close(); page = null; }
    const DOCS = path.resolve(here, '..', 'docs', 'screenshots');
    fs.mkdirSync(DOCS, { recursive: true });
    const save = (name, data) => { const f = path.join(DOCS, name + '.png'); fs.writeFileSync(f, Buffer.from(data, 'base64')); console.log('doc', f); };
    const capture = (p, clip) => cdp.send('Page.captureScreenshot', clip ? { format: 'png', clip: Object.assign({ scale: 1 }, clip) } : { format: 'png' }, p.sessionId).then((r) => r.data);
    await setSettings("s.hud.toasts = false; s.hud.mode = 'full'; s.hud.position = 'top-left'; s.net.smoothing = 'wifi'; s.remap.enabled = true; s.remap.profile = 'fps'");
    const d = await openPage(ORIGIN + '/loopback.html?clean=1&codec=' + (process.env.SP_DOCS_CODEC || 'H264'), { width: 1600, height: 900 });
    const live = await waitFor(async () => { const x = await summaryOf(d); return x.live && x.values && x.values.down.v !== '–' ? x : null; }, 20000);
    check('docs stream is live', !!live, live && live.values ? live.values.codecLong.v + ' | ' + live.values.decType.v + ' ' + (live.values.decType.u || '') : live);
    await sleep(40000); // let the graphs fill most of their 60 s window
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1100, y: 600 }, d.sessionId);
    await d.key('KeyW', 'w', 87, 'keyDown');
    await d.key('ShiftLeft', 'Shift', 16, 'keyDown');
    await sleep(1500);
    save('hero', await capture(d));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 2, mobile: false }, d.sessionId);
    const overlay = async (name) => {
      await sleep(1500);
      const r = await d.eval('(() => { const b = document.querySelector("streampulse-overlay").getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()');
      const pad = 16;
      save(name, await capture(d, { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: Math.ceil(r.w + pad * 2), height: Math.ceil(r.h + pad * 2) }));
    };
    await overlay('overlay-full');
    await d.key('ShiftLeft', 'Shift', 16, 'keyUp');
    await d.key('KeyW', 'w', 87, 'keyUp');
    for (const mode of ['compact', 'graphs', 'mini']) {
      await setSettings("s.hud.mode = '" + mode + "'");
      await overlay('overlay-' + mode);
    }
    const tabs = await swEval('[...liveTabs.keys()]');
    // A window of its own, so the stream tab stays visible and keeps rendering at full rate.
    const pop = await openPage('chrome-extension://' + extId + '/popup/popup.html?tab=' + tabs[tabs.length - 1], { width: 348, height: 760, dpr: 2, newWindow: true });
    await sleep(3500);
    const ph = await pop.eval('Math.ceil(document.body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(document.body).marginBottom || 0))');
    save('popup', await capture(pop, { x: 0, y: 0, width: 348, height: Math.min(ph, 760) }));
    const during = await summaryOf(d);
    check('popup shot taken while the stream renders normally', during.values && Number(during.values.fps.v) >= 30, during.values && during.values.fps.v + ' fps');
    await pop.close();
    const opt = await openPage('chrome-extension://' + extId + '/options/options.html', { width: 1280, height: 900 });
    await sleep(3000);
    for (const id of ['network', 'controller', 'pc']) {
      await opt.eval('document.getElementById("' + id + '").scrollIntoView(); true');
      await sleep(id === 'pc' ? 2500 : 700);
      save('settings-' + id, await capture(opt));
    }
    await opt.close();
    await setSettings("s.hud.toasts = true; s.hud.mode = 'compact'; s.net.smoothing = 'off'; s.remap.enabled = false");
    check('docs pages have no StreamPulse exceptions', !d.logs.some((l) => /exception/.test(l)) && !opt.logs.some((l) => /exception/.test(l)), d.logs.concat(opt.logs).slice(0, 5));
    await d.close();
  }

  if (page && page.logs.length) console.log('stream page logs:', page.logs.slice(0, 10));
  check('stream page has no StreamPulse exceptions', !page || !page.logs.some((l) => /exception/.test(l)), page ? page.logs.slice(0, 5) : []);
  check('service worker has no errors', swErrors.length === 0, swErrors.slice(0, 5));
} catch (e) {
  console.log('RUN ERROR', e && e.stack || e);
  results.push({ name: 'run', ok: false, detail: String(e) });
} finally {
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed' + (failed.length ? '; failed: ' + failed.map((f) => f.name).join(' | ') : ''));
  try { await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
  setTimeout(() => { try { proc.kill(); } catch (e) { /* ignore */ } server.close(); process.exit(failed.length ? 1 : 0); }, 800);
}
