/* StreamPulse content script (isolated world, every frame).
   Bridges the page hook and the extension. Every frame turns its own raw stats into
   metrics and runs the adaptive smoothing controller for its own connections; the
   top frame also owns the overlay, history, sessions, shortcuts and the leave guard.
   Embedded frames send their metrics to the top frame through the service worker. */
(function () {
  'use strict';
  if (self.__streampulseContent) return;
  self.__streampulseContent = true;

  const M = self.SPMetrics;
  const S = self.SP;
  const isNum = M.isNum;
  const OUT = 'streampulse:out';
  const IN = 'streampulse:in';
  const isTop = window === window.top;
  const siteHost = (() => {
    try {
      if (isTop) return location.hostname;
      const ao = location.ancestorOrigins;
      if (ao && ao.length) return new URL(ao[ao.length - 1]).hostname;
    } catch (e) { /* ignore */ }
    return location.hostname;
  })();

  function alive() { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } }
  function safeSend(msg) {
    if (!alive()) return;
    try { const p = chrome.runtime.sendMessage(msg); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
  }

  let settings = S.clone(S.DEFAULTS);
  let ready = false;
  const paused = () => S.hostMatches(siteHost, settings.sites.paused);
  const gameSite = () => S.hostMatches(siteHost, settings.sites.games);

  // ------------------------------------------------------------------ page hook bridge
  function toPage(type, payload) {
    try { window.dispatchEvent(new CustomEvent(IN, { detail: JSON.stringify({ type, payload }) })); } catch (e) { /* ignore */ }
  }

  const adaptive = new M.AdaptiveBuffer();
  let adaptiveSent;

  function currentJb() {
    if (paused() || !gameSite()) return null;
    if (settings.net.smoothing === 'adaptive') return adaptive.cur > 0 ? adaptive.cur : null;
    return S.smoothingMs(settings);
  }
  function pageConfig() {
    const p = paused();
    const game = gameSite() && !p;
    const r = settings.remap;
    return {
      paused: p,
      pollMs: S.clamp(Number(settings.hud.pollMs) || 1000, 250, 5000),
      jbMs: currentJb(),
      bitrateCapKbps: game && settings.net.bitrateCapMbps > 0 ? Math.round(settings.net.bitrateCapMbps * 1000) : 0,
      codec: game ? settings.net.codec : 'auto',
      stereo: game && !!settings.net.stereo,
      remap: {
        enabled: game && !!r.enabled,
        alwaysOn: !!r.alwaysOn,
        lockPointer: !!r.lockPointer,
        suppressMouse: !!r.suppressMouse,
        padId: r.padId,
        profile: S.activeProfile(settings),
      },
    };
  }
  function sendConfig() {
    adaptiveSent = undefined;
    toPage('config', pageConfig());
  }

  const frameStats = new M.FrameStats();
  let caps = {};
  let hasPc = false;
  let padState = null;
  let lastLocal = null;
  const notes = [];

  window.addEventListener(OUT, (e) => {
    const d = e.detail;
    if (typeof d !== 'string' || d.length > 4000000) return;
    let msg;
    try { msg = JSON.parse(d); } catch (err) { return; }
    if (!msg || typeof msg !== 'object') return;
    const p = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    switch (msg.type) {
      case 'hello':
        caps = p.caps || caps;
        if (ready) sendConfig();
        break;
      case 'pc':
        hasPc = true;
        startTimers();
        break;
      case 'stats':
        onStats(p);
        break;
      case 'pad':
        padState = {
          active: !!p.active, enabled: !!p.enabled, index: Number(p.index) || 0, locked: !!p.locked, mouse: !!p.mouse,
          buttons: Array.isArray(p.buttons) ? p.buttons.slice(0, 17).map(Number) : [],
          axes: Array.isArray(p.axes) ? p.axes.slice(0, 4).map(Number) : [0, 0, 0, 0],
        };
        if (isTop) scheduleRender();
        break;
      case 'note':
        if (typeof p.msg === 'string') {
          const note = { at: Date.now(), level: p.level === 'warn' ? 'warn' : 'info', msg: p.msg.slice(0, 200) };
          notes.push(note);
          if (notes.length > 20) notes.shift();
          if (settings.hud.toasts) showToast(note.msg);
        }
        break;
      default:
        break;
    }
  });
  toPage('hello', {});

  // ------------------------------------------------------------------ on-screen frame timing
  // requestVideoFrameCallback shows what actually reaches the screen: real displayed
  // frame rate, late frames, and the time from packet arrival to display.
  class DisplayProbe {
    constructor() { this.video = null; this.frames = []; this.handle = 0; this.lastScan = 0; }
    ensure() {
      const now = Date.now();
      if (this.video && this.video.isConnected && now - this.lastScan < 5000) return;
      this.lastScan = now;
      const v = findStreamVideo();
      if (v && v !== this.video) this.attach(v);
      else if (!v) this.detach();
    }
    attach(v) {
      this.detach();
      this.video = v;
      if (typeof v.requestVideoFrameCallback !== 'function') return;
      const cb = (now, meta) => {
        if (this.video !== v) return;
        this.frames.push({ now, expected: meta.expectedDisplayTime, recv: meta.receiveTime, cap: meta.captureTime, presented: meta.presentedFrames });
        if (this.frames.length > 300) this.frames.splice(0, this.frames.length - 300);
        this.handle = v.requestVideoFrameCallback(cb);
      };
      this.handle = v.requestVideoFrameCallback(cb);
    }
    detach() {
      if (this.video && this.handle && typeof this.video.cancelVideoFrameCallback === 'function') {
        try { this.video.cancelVideoFrameCallback(this.handle); } catch (e) { /* ignore */ }
      }
      this.video = null;
      this.handle = 0;
      this.frames = [];
    }
    snapshot() {
      const now = performance.now();
      const fr = this.frames.filter((f) => now - f.now < 2000);
      if (fr.length < 5) return null;
      const span = (fr[fr.length - 1].now - fr[0].now) / 1000;
      const presented = fr[fr.length - 1].presented - fr[0].presented;
      const gaps = [];
      for (let i = 1; i < fr.length; i++) gaps.push(fr[i].expected - fr[i - 1].expected);
      const med = M.percentile(gaps, 0.5);
      const pipe = fr.filter((f) => isNum(f.recv) && isNum(f.expected)).map((f) => f.expected - f.recv).filter((x) => x >= 0 && x < 1000);
      const glass = fr.filter((f) => isNum(f.cap) && isNum(f.expected)).map((f) => f.expected - f.cap).filter((x) => x > 0 && x < 2000);
      return {
        fps: span > 0 && presented > 0 ? presented / span : null,
        stutterPct: med ? (gaps.filter((g) => g > med * 1.5).length / gaps.length) * 100 : null,
        frameMs: med,
        pipelineMs: pipe.length ? M.avg(pipe) : null,
        captureToDisplayMs: glass.length ? M.avg(glass) : null,
      };
    }
  }
  function findStreamVideo() {
    let best = null;
    let bestArea = 0;
    const consider = (v) => {
      try {
        const so = v.srcObject;
        if (!so || typeof so.getVideoTracks !== 'function' || !so.getVideoTracks().length) return;
        const r = v.getBoundingClientRect();
        const area = Math.max(1, r.width * r.height);
        if (area > bestArea) { best = v; bestArea = area; }
      } catch (e) { /* ignore */ }
    };
    document.querySelectorAll('video').forEach(consider);
    if (!best) {
      const walk = (node, depth) => {
        if (depth > 3) return;
        node.querySelectorAll('*').forEach((n) => {
          if (n.shadowRoot) { n.shadowRoot.querySelectorAll('video').forEach(consider); walk(n.shadowRoot, depth + 1); }
        });
      };
      try { walk(document, 0); } catch (e) { /* ignore */ }
    }
    return best;
  }
  const display = new DisplayProbe();

  function onStats(payload) {
    if (paused()) return;
    hasPc = true;
    startTimers();
    const m = frameStats.ingest(payload);
    if (m.live) display.ensure();
    m.display = display.snapshot();
    if (settings.net.smoothing === 'adaptive' && gameSite() && m.video) {
      const ms = adaptive.update(m, S.clamp(Number(settings.net.adaptiveMaxMs) || 120, 20, 400), Date.now());
      const send = ms > 0 ? ms : null;
      if (send !== adaptiveSent) { adaptiveSent = send; toPage('jb', { ms: send }); }
    }
    m.adaptiveMs = settings.net.smoothing === 'adaptive' ? adaptive.cur : null;
    m.gameSite = gameSite();
    m.pad = padState;
    lastLocal = m;
    if (isTop) {
      frames.set('top', { m, at: Date.now() });
      onTick();
    } else {
      safeSend({ type: 'sp:frame', metrics: m });
    }
  }

  // ------------------------------------------------------------------ top frame state
  const frames = new Map();
  const history = [];
  const fpsWindow = [];
  let current = null;
  let lastStatsAt = 0;
  let lastLiveAt = 0;
  let lastSampleAt = 0;
  let scoreEma = null;
  let session = null;
  let gpu = null;
  const mcCache = new Map();
  let hud = null;

  function mergedMetrics() {
    const now = Date.now();
    const all = [];
    for (const [k, f] of frames) {
      if (now - f.at > 6000) { frames.delete(k); continue; }
      all.push(f.m);
    }
    if (!all.length) return null;
    const score = (m) => (m.video ? (m.video.bps || 0) + 1 : 0);
    let best = all.reduce((b, m) => (!b || score(m) > score(b) ? m : b), null);
    const pad = all.map((m) => m.pad).find((p) => p && p.active) || all.map((m) => m.pad).find((p) => p && p.enabled) || padState;
    if (all.length > 1) {
      const bw = Object.assign({}, best.bw);
      let d = 0;
      let u = 0;
      let have = false;
      let td = 0;
      let tu = 0;
      for (const m of all) {
        if (isNum(m.bw.downBps)) { d += m.bw.downBps; have = true; }
        if (isNum(m.bw.upBps)) u += m.bw.upBps;
        td += m.bw.totalDown || 0;
        tu += m.bw.totalUp || 0;
      }
      if (have) { bw.downBps = d; bw.upBps = u; }
      bw.totalDown = td;
      bw.totalUp = tu;
      best = Object.assign({}, best, { bw, live: all.some((m) => m.live) });
    }
    return Object.assign({}, best, { pad });
  }

  function targetFps() { return M.nominalFps(M.percentile(fpsWindow, 0.9)); }

  function onTick() {
    const m = mergedMetrics();
    if (!m) return;
    const now = Date.now();
    lastStatsAt = now;
    if (m.live) lastLiveAt = now;
    current = m;
    if (now - lastSampleAt >= Math.max(200, settings.hud.pollMs * 0.8)) {
      lastSampleAt = now;
      sample(m, now);
    }
    updateSession(m, now);
    tickBackground(m);
    updateGuard();
    scheduleRender();
  }

  function sample(m, now) {
    const v = m.video || {};
    const n = m.net || {};
    if (isNum(v.fps) && m.live) { fpsWindow.push(v.fps); if (fpsWindow.length > 60) fpsWindow.shift(); }
    const sc = M.healthScore(m, targetFps());
    scoreEma = sc == null ? null : scoreEma == null ? sc : scoreEma * 0.7 + sc * 0.3;
    const s = {
      t: now, down: m.bw.downBps, up: m.bw.upBps, video: m.bw.videoBps, rtt: n.rttMs, jitter: v.jitterMs,
      loss: v.lossPct, fps: v.fps, decode: v.decodeMs, buffer: v.bufferMs, frameJitter: v.frameJitterMs,
      qp: v.qp, dropped: v.dropped, freezes: v.freezes, pathChanges: m.transport ? m.transport.pathChanges : null,
      w: v.width, h: v.height, codec: v.codec ? M.codecShortLabel(v.codec) : '', score: scoreEma,
    };
    history.push(s);
    const keep = Math.ceil(600000 / Math.max(250, settings.hud.pollMs));
    if (history.length > keep) history.splice(0, history.length - keep);
    if (session) {
      session.samples.push(s);
      if (session.samples.length > 30000) session.samples.splice(0, 1000);
    }
  }

  // ------------------------------------------------------------------ sessions
  function updateSession(m, now) {
    if (!m.live) return;
    if (!session) startSession(m, now);
    session.lastLive = now;
    const total = m.bw.totalDown || 0;
    const d = total - session.lastTotal;
    session.bytes += d >= 0 ? d : total;
    session.lastTotal = total;
    if (isNum(m.bw.downBps)) session.peakBps = Math.max(session.peakBps, m.bw.downBps);
    const secs = (now - session.start) / 1000;
    session.avgBps = secs >= 3 ? (session.bytes * 8) / secs : null;
    // Checkpoint, so closing the tab mid-game still leaves a record.
    if (now - (session.savedAt || session.start) > 15000) {
      session.savedAt = now;
      saveSession(sessionSummary(session));
    }
  }
  function startSession(m, now) {
    session = { id: now, site: siteHost, start: now, lastLive: now, bytes: 0, lastTotal: m.bw.totalDown || 0, peakBps: 0, avgBps: null, samples: [] };
    detectGpu();
    if (settings.hud.toasts) {
      const sc = shortcutLabel('cycle-overlay');
      showToast('StreamPulse is measuring this stream.' + (sc ? ' ' + sc + ' changes the view.' : ''));
    }
  }
  function modeOf(arr) {
    const counts = new Map();
    for (const x of arr) if (x) counts.set(x, (counts.get(x) || 0) + 1);
    let best = '';
    let n = 0;
    for (const [k, c] of counts) if (c > n) { best = k; n = c; }
    return best;
  }
  function sessionSummary(s) {
    if (!s || s.samples.length < 5) return null;
    const sm = s.samples;
    const first = sm[0];
    const last = sm[sm.length - 1];
    const summary = {
      id: s.id, site: s.site, start: s.start, end: s.lastLive, durationMs: s.lastLive - s.start,
      avgFps: M.avg(sm.map((x) => x.fps)), avgRtt: M.avg(sm.map((x) => x.rtt)), p95Rtt: M.percentile(sm.map((x) => x.rtt), 0.95),
      avgMbps: isNum(s.avgBps) ? s.avgBps / 1e6 : null, peakMbps: s.peakBps / 1e6, bytes: s.bytes,
      avgLoss: M.avg(sm.map((x) => x.loss)), avgJitter: M.avg(sm.map((x) => x.jitter)),
      freezes: Math.max(0, (last.freezes || 0) - (first.freezes || 0)),
      codec: modeOf(sm.map((x) => x.codec)), res: modeOf(sm.map((x) => (x.w && x.h ? x.w + '×' + x.h : ''))),
      score: M.avg(sm.map((x) => x.score)),
    };
    const g = M.gradeOf(summary.score);
    summary.grade = g ? g.letter : '';
    return summary;
  }
  // Upsert by session id: checkpoints and the final summary share one entry.
  function saveSession(summary) {
    if (!summary || !alive()) return;
    chrome.storage.local.get(S.SESSIONS_KEY).then((got) => {
      const list = (Array.isArray(got[S.SESSIONS_KEY]) ? got[S.SESSIONS_KEY] : []).filter((x) => x && x.id !== summary.id);
      list.unshift(summary);
      list.sort((a, b) => b.start - a.start);
      return chrome.storage.local.set({ [S.SESSIONS_KEY]: list.slice(0, 30) });
    }).catch(() => {});
  }
  function endSession() {
    const s = session;
    session = null;
    const summary = sessionSummary(s);
    if (!summary) return;
    saveSession(summary);
    if (settings.hud.toasts) {
      const used = S.fmtBytes(summary.bytes);
      showToast('Stream ended after ' + S.fmtDuration(summary.durationMs) + '. ' + (isNum(summary.avgMbps) ? summary.avgMbps.toFixed(1) + ' Mb/s on average, ' : '') + used[0] + ' ' + used[1] + ' used.', 5000);
    }
  }

  // ------------------------------------------------------------------ GPU and decoder
  function detectGpu() {
    if (gpu) return;
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (gl) {
        let vendor = gl.getParameter(gl.VENDOR);
        let renderer = gl.getParameter(gl.RENDERER);
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) {
          vendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || vendor;
          renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || renderer;
        }
        gpu = M.parseGpu(vendor, renderer);
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch (e) { /* ignore */ }
    if (!gpu) gpu = { vendor: '', model: 'Not available', software: false, backend: '' };
  }
  // Hardware decode support barely depends on the exact size, so results are cached per
  // codec and size class, and the last answer for the codec is used while a new one loads.
  const mcLast = new Map();
  function mediaCapsFor(v) {
    if (!v || !v.codec || v.codec.kind !== 'video' || !navigator.mediaCapabilities) return null;
    const big = (v.height || 0) > 1440;
    const fast = (v.fps || 0) > 75;
    const codecKey = v.codec.mime + '|' + v.codec.fmtp;
    const key = codecKey + '|' + (big ? '4k' : 'hd') + (fast ? '|120' : '|60');
    if (mcCache.has(key)) return mcCache.get(key) != null ? mcCache.get(key) : (mcLast.has(codecKey) ? mcLast.get(codecKey) : null);
    mcCache.set(key, null);
    const contentType = v.codec.mime + (v.codec.fmtp ? ';' + v.codec.fmtp : '');
    navigator.mediaCapabilities.decodingInfo({
      type: 'webrtc',
      video: { contentType, width: big ? 3840 : 1920, height: big ? 2160 : 1080, bitrate: Math.round(v.bps || 1e7) || 1e7, framerate: fast ? 120 : 60 },
    }).then((r) => {
      const val = r && r.supported ? !!r.powerEfficient : null;
      mcCache.set(key, val);
      if (val != null) mcLast.set(codecKey, val);
    }).catch(() => {});
    return mcLast.has(codecKey) ? mcLast.get(codecKey) : null;
  }

  // ------------------------------------------------------------------ overlay
  function ensureHud() {
    if (!isTop) return null;
    if (!hud) {
      hud = new self.SPHud.Hud();
      hud.configure(settings.hud);
    }
    return hud;
  }
  function showToast(text, ms) {
    if (!settings.hud.toasts) return;
    if (!isTop) { safeSend({ type: 'sp:toast', text }); return; }
    if (document.visibilityState !== 'visible') return;
    const h = ensureHud();
    if (h) h.toast(text, ms);
  }

  let renderPending = false;
  let lastRender = 0;
  function scheduleRender() {
    if (!isTop || renderPending) return;
    renderPending = true;
    const wait = Math.max(0, 200 - (Date.now() - lastRender));
    setTimeout(() => requestAnimationFrame(() => {
      renderPending = false;
      lastRender = Date.now();
      render();
    }), wait);
  }

  function smoothingView(m) {
    const key = settings.net.smoothing;
    const p = S.SMOOTHING[key] || S.SMOOTHING.off;
    if (!gameSite()) return { name: 'Off on this site', ms: undefined };
    const c = (m && m.caps) || caps;
    const supported = !!(c && (c.jitterBufferTarget || c.playoutDelayHint));
    const ms = key === 'adaptive' ? (m && isNum(m.adaptiveMs) ? m.adaptiveMs : 0) : S.smoothingMs(settings);
    return { name: p.name, ms, unsupported: key !== 'off' && c && c.webrtc && !supported };
  }

  // Fixed for the life of the browser process (H.265 depends on a startup switch).
  let edgeCodecList;
  function edgeCodecs() {
    if (edgeCodecList === undefined) edgeCodecList = M.receiveCodecs();
    return edgeCodecList;
  }

  function buildView(m) {
    const v = m && m.video;
    const decoder = v ? M.classifyDecoder(v.decoderImpl, v.powerEfficient, gpu, mediaCapsFor(v)) : null;
    const per = Math.max(250, settings.hud.pollMs);
    const want = Math.ceil((S.clamp(settings.hud.graphSeconds, 15, 600) * 1000) / per) + 3;
    const codecChoice = S.CODEC_CHOICES.find((c) => c.id === settings.net.codec);
    return {
      now: Date.now(),
      m: m || {},
      history: history.slice(-want),
      targetFps: targetFps(),
      grade: M.gradeOf(scoreEma),
      budget: M.latencyBudget(m),
      decoder,
      gpu,
      findings: M.analyze(history, m, { smoothing: settings.net.smoothing, decoder, codecPref: gameSite() ? settings.net.codec : 'auto', edgeCodecs: edgeCodecs() }),
      edgeCodecs: edgeCodecs(),
      session: session ? { bytes: session.bytes, avgBps: session.avgBps, peakBps: session.peakBps, start: session.start, durationMs: Date.now() - session.start } : null,
      smoothing: smoothingView(m),
      codecPref: !gameSite() ? 'Off on this site' : settings.net.codec === 'auto' ? 'Server choice' : (codecChoice ? codecChoice.name.split(' (')[0] : settings.net.codec) + ' preferred',
      capMbps: gameSite() ? settings.net.bitrateCapMbps : 0,
      pad: m ? m.pad : padState,
      padProfile: (S.activeProfile(settings) || {}).name,
      gameSite: gameSite(),
    };
  }

  function render() {
    const m = current;
    const recent = m && (m.live || Date.now() - lastLiveAt < 10000);
    const show = settings.hud.enabled && !paused() && recent;
    if (!show) {
      if (hud && !hud.moving) hud.hide();
      return;
    }
    const h = ensureHud();
    h.show();
    h.render(buildView(m));
  }

  function startMove() {
    const h = ensureHud();
    if (!h) return;
    h.configure(settings.hud);
    h.startMove((pos) => {
      if (pos) S.updateSettings((s) => { s.hud.position = pos.position; s.hud.x = pos.x; s.hud.y = pos.y; return s; });
      render();
    });
    h.render(buildView(current));
  }

  // ------------------------------------------------------------------ background, guard, timers
  let lastBgTick = 0;
  function tickBackground(m) {
    const now = Date.now();
    if (now - lastBgTick < 900) return;
    lastBgTick = now;
    const b = settings.hud.badge;
    let text = '';
    if (m && m.live && b !== 'off') {
      if (b === 'fps') text = m.video && isNum(m.video.fps) ? String(Math.round(m.video.fps)) : '';
      else if (b === 'ping') text = isNum(m.net.rttMs) ? String(Math.round(m.net.rttMs)) : '';
      else if (isNum(m.bw.downBps)) text = m.bw.downBps >= 1e7 ? String(Math.round(m.bw.downBps / 1e6)) : (m.bw.downBps / 1e6).toFixed(1);
    }
    const g = M.gradeOf(scoreEma);
    safeSend({ type: 'sp:tick', live: !!(m && m.live), keepAwake: !!settings.guard.keepAwake, badge: text, level: g ? g.level : 'neutral' });
  }

  let guardOn = false;
  function onBeforeUnload(e) { e.preventDefault(); e.returnValue = ''; return ''; }
  function updateGuard() {
    const want = isTop && settings.guard.confirmLeave && !paused() && !!(current && current.live);
    if (want && !guardOn) { window.addEventListener('beforeunload', onBeforeUnload); guardOn = true; }
    else if (!want && guardOn) { window.removeEventListener('beforeunload', onBeforeUnload); guardOn = false; }
  }

  let timer = 0;
  function startTimers() {
    if (timer || !isTop) return;
    timer = setInterval(() => {
      const now = Date.now();
      if (session && now - session.lastLive > 10000) endSession();
      if (current && now - lastStatsAt > 15000) {
        current = null;
        frames.clear();
        safeSend({ type: 'sp:tick', live: false, keepAwake: false, badge: '' });
      }
      updateGuard();
      if (hud && hud.visible) scheduleRender();
    }, 2000);
  }
  window.addEventListener('pagehide', () => { if (session) endSession(); });

  // ------------------------------------------------------------------ keyboard
  const SHORTCUT_KEYS = { Comma: 'Comma', Period: 'Period', Space: 'Space', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };
  function parseShortcut(str) {
    if (!str) return null;
    const parts = String(str).split('+').map((x) => x.trim());
    const key = parts.pop();
    const mods = new Set(parts.map((x) => x.toLowerCase()));
    let code = null;
    if (/^[A-Z]$/i.test(key)) code = 'Key' + key.toUpperCase();
    else if (/^\d$/.test(key)) code = 'Digit' + key;
    else if (/^F\d{1,2}$/i.test(key)) code = key.toUpperCase();
    else code = SHORTCUT_KEYS[key] || null;
    if (!code) return null;
    return { str, code, ctrl: mods.has('ctrl') || mods.has('macctrl'), alt: mods.has('alt'), shift: mods.has('shift'), meta: mods.has('command') };
  }
  let shortcuts = {
    'toggle-overlay': parseShortcut('Alt+Shift+H'),
    'cycle-overlay': parseShortcut('Alt+Shift+M'),
    'toggle-controller': parseShortcut('Alt+Shift+K'),
    'cycle-smoothing': parseShortcut('Alt+Shift+N'),
  };
  function loadShortcuts(map) {
    if (!map || typeof map !== 'object') return;
    const next = {};
    for (const k of Object.keys(shortcuts)) next[k] = k in map ? parseShortcut(map[k]) : shortcuts[k];
    shortcuts = next;
  }
  function shortcutLabel(cmd) { return shortcuts[cmd] ? shortcuts[cmd].str : ''; }

  window.addEventListener('keydown', (e) => {
    if (!hasPc && !(hud && hud.visible)) return;
    for (const cmd of Object.keys(shortcuts)) {
      const sc = shortcuts[cmd];
      if (!sc || e.code !== sc.code || e.ctrlKey !== sc.ctrl || e.altKey !== sc.alt || e.shiftKey !== sc.shift || e.metaKey !== sc.meta) continue;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) safeSend({ type: 'sp:command', cmd });
      return;
    }
    if (!settings.guard.blockReload || paused()) return;
    const live = isTop ? !!(current && current.live) : !!(lastLocal && lastLocal.live);
    if (!live) return;
    const reload = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.code === 'KeyR');
    const nav = (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) || e.key === 'BrowserBack' || e.key === 'BrowserForward';
    if (reload || nav) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) showToast((reload ? 'Reload' : 'Back and forward') + ' is blocked while you play. Use the browser toolbar if you meant it.');
    }
  }, true);

  // ------------------------------------------------------------------ settings
  function onSettingsChanged(prev) {
    if (hud) hud.configure(settings.hud);
    if (prev && isTop && current && current.live && document.visibilityState === 'visible') {
      if (prev.hud.enabled !== settings.hud.enabled) {
        const sc = shortcutLabel('toggle-overlay');
        showToast(settings.hud.enabled ? 'Overlay on.' : 'Overlay hidden.' + (sc ? ' ' + sc + ' brings it back.' : ''));
      } else if (prev.hud.mode !== settings.hud.mode) {
        showToast('Overlay: ' + (S.HUD_MODE_NAMES[settings.hud.mode] || settings.hud.mode));
      }
      if (prev.remap.enabled !== settings.remap.enabled || prev.remap.profile !== settings.remap.profile) {
        if (!gameSite()) showToast('Keyboard to controller only works on game sites. Add this site in StreamPulse settings.');
        else showToast(settings.remap.enabled ? 'Keyboard to controller on: ' + (S.activeProfile(settings) || {}).name + '.' : 'Keyboard to controller off.');
      }
      if (prev.net.smoothing !== settings.net.smoothing) {
        const p = S.SMOOTHING[settings.net.smoothing] || S.SMOOTHING.off;
        showToast(gameSite() ? 'Smoothing: ' + p.name + '. ' + p.note : 'Smoothing only applies on game sites.');
      }
    }
    scheduleRender();
  }

  if (alive()) {
    S.loadSettings().then((s) => {
      settings = s;
      ready = true;
      sendConfig();
      onSettingsChanged(null);
    }).catch(() => { ready = true; sendConfig(); });
    chrome.storage.local.get('shortcuts').then((got) => loadShortcuts(got.shortcuts)).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.shortcuts) loadShortcuts(changes.shortcuts.newValue);
      if (!changes[S.SETTINGS_KEY]) return;
      const prev = settings;
      settings = S.deepMerge(S.DEFAULTS, changes[S.SETTINGS_KEY].newValue || {});
      if (settings.net.smoothing !== 'adaptive' || !gameSite()) adaptive.reset();
      sendConfig();
      onSettingsChanged(prev);
    });
  }

  // ------------------------------------------------------------------ messages
  function summary() {
    const m = current;
    const live = !!(m && (m.live || Date.now() - lastLiveAt < 10000));
    const base = { site: siteHost, live, paused: paused(), gameSite: gameSite(), hasPc, notes: notes.slice(-4) };
    if (!m) return base;
    const view = buildView(m);
    const F = self.SPHud.computeValues(view);
    return Object.assign(base, {
      values: F,
      grade: view.grade,
      budget: view.budget,
      findings: view.findings.slice(0, 4),
      session: view.session,
      decoder: view.decoder,
      gpu,
      smoothing: view.smoothing,
      pad: view.pad,
      samples: history.length,
    });
  }

  function csvCell(v) {
    if (v == null || (typeof v === 'number' && !isFinite(v))) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportData(format) {
    const rows = session && session.samples.length ? session.samples : history;
    if (!rows.length) return { ok: false, error: 'No readings yet. Start a stream first.' };
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const base = 'streampulse-' + siteHost.replace(/[^a-z0-9.-]/gi, '_') + '-' + stamp;
    const mb = (x) => (isNum(x) ? (x / 1e6).toFixed(3) : '');
    const fx = (x, d) => (isNum(x) ? x.toFixed(d) : '');
    let text;
    let name;
    let type;
    if (format === 'json') {
      name = base + '.json';
      type = 'application/json';
      text = JSON.stringify({ site: siteHost, exported: new Date().toISOString(), summary: summary(), samples: rows }, null, 1);
    } else {
      name = base + '.csv';
      type = 'text/csv';
      const t0 = rows[0].t;
      const lines = ['time,seconds,down_mbps,up_mbps,video_mbps,ping_ms,jitter_ms,loss_pct,fps,decode_ms,buffer_ms,frame_pacing_ms,qp,frames_dropped,freezes,width,height,codec,health'];
      for (const r of rows) {
        lines.push([
          new Date(r.t).toISOString(), ((r.t - t0) / 1000).toFixed(1), mb(r.down), mb(r.up), mb(r.video),
          fx(r.rtt, 1), fx(r.jitter, 2), fx(r.loss, 3), fx(r.fps, 1), fx(r.decode, 2), fx(r.buffer, 1),
          fx(r.frameJitter, 2), fx(r.qp, 1), csvCell(r.dropped), csvCell(r.freezes), csvCell(r.w), csvCell(r.h),
          csvCell(r.codec), fx(r.score, 0),
        ].join(','));
      }
      text = lines.join('\r\n') + '\r\n';
    }
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { ok: true, name, rows: rows.length };
  }

  if (alive()) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg.type !== 'string' || !isTop) return undefined;
      switch (msg.type) {
        case 'sp:frame':
          if (msg.metrics && typeof msg.metrics === 'object' && !paused()) {
            frames.set('f' + msg.frameId, { m: msg.metrics, at: Date.now() });
            hasPc = true;
            startTimers();
            onTick();
          }
          return undefined;
        case 'sp:toast':
          showToast(String(msg.text || ''));
          return undefined;
        case 'sp:summary':
          sendResponse(summary());
          return undefined;
        case 'sp:export':
          sendResponse(exportData(msg.format));
          return undefined;
        case 'sp:move':
          startMove();
          sendResponse({ ok: true });
          return undefined;
        default:
          return undefined;
      }
    });
  }

  // A read-only handle for debugging from DevTools (content script context only).
  self.__streampulse = { get settings() { return settings; }, get current() { return current; }, history, get session() { return session; }, summary };
})();
