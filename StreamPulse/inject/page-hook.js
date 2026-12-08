/* StreamPulse page hook.
   Runs in the page's own JavaScript world (MAIN) at document_start, in every frame.
   - Wraps RTCPeerConnection so the extension can read getStats() on a timer.
   - Applies the receive-side network controls: jitter buffer target, codec order,
     a bitrate request in the local SDP and an optional stereo request for Opus.
   - Serves a virtual standard gamepad driven by keyboard and mouse.
   The page can see and change everything in this world, so this file holds nothing
   private, never touches extension APIs and treats every incoming message as untrusted. */
(() => {
  'use strict';

  const FLAG = Symbol.for('streampulse.page-hook');
  if (window[FLAG]) return;
  try { Object.defineProperty(window, FLAG, { value: true }); } catch (e) { return; }

  // Natives captured before any page script can replace them.
  const N = {
    dispatch: EventTarget.prototype.dispatchEvent,
    listen: EventTarget.prototype.addEventListener,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    stringify: JSON.stringify,
    parse: JSON.parse,
    defineProperty: Object.defineProperty,
    defineProperties: Object.defineProperties,
    create: Object.create,
    freeze: Object.freeze,
    now: performance.now.bind(performance),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
    setTimeout: window.setTimeout.bind(window),
    raf: (window.requestAnimationFrame || ((cb) => window.setTimeout(() => cb(performance.now()), 16))).bind(window),
    apply: Reflect.apply,
    construct: Reflect.construct,
  };

  const OUT = 'streampulse:out';
  const IN = 'streampulse:in';

  function emit(type, payload) {
    try { N.dispatch.call(window, new N.CustomEvent(OUT, { detail: N.stringify({ type, payload }) })); } catch (e) { /* ignore */ }
  }
  function num(v, lo, hi, dflt) {
    v = Number(v);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
  }
  function own(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

  const cfg = {
    paused: false,
    pollMs: 1000,
    jbMs: null,
    bitrateCapKbps: 0,
    codec: 'auto',
    stereo: false,
  };

  // ------------------------------------------------------------------ peer connections
  const NativePC = typeof window.RTCPeerConnection === 'function' ? window.RTCPeerConnection : null;
  const pcs = new Map(); // RTCPeerConnection -> meta
  let pcSeq = 0;
  let pollTimer = 0;
  let polling = false;

  const caps = {
    webrtc: !!NativePC,
    jitterBufferTarget: !!(window.RTCRtpReceiver && 'jitterBufferTarget' in window.RTCRtpReceiver.prototype),
    playoutDelayHint: !!(window.RTCRtpReceiver && 'playoutDelayHint' in window.RTCRtpReceiver.prototype),
    codecPreferences: !!(window.RTCRtpTransceiver && 'setCodecPreferences' in window.RTCRtpTransceiver.prototype),
    gamepads: typeof Navigator.prototype.getGamepads === 'function',
  };

  function track(pc) {
    if (!pc || pcs.has(pc)) return;
    const meta = { id: 'pc' + (++pcSeq), t0: Date.now(), sdpDirty: true, failedAt: 0 };
    pcs.set(pc, meta);
    try {
      N.listen.call(pc, 'track', (ev) => { applyJb(ev.receiver); });
      N.listen.call(pc, 'connectionstatechange', () => {
        emit('pc-state', { id: meta.id, state: pc.connectionState });
        updatePadActive();
      });
    } catch (e) { /* ignore */ }
    emit('pc', { id: meta.id });
    startPolling();
  }

  function hookMethod(obj, name, wrap) {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    const proxy = new Proxy(orig, { apply: (target, thisArg, args) => wrap(target, thisArg, args) });
    try { N.defineProperty(obj, name, { value: proxy, writable: true, configurable: true, enumerable: true }); } catch (e) { /* ignore */ }
  }
  function thenIfPromise(p, fn) { return p && typeof p.then === 'function' ? p.then(fn) : p; }

  if (NativePC) {
    const Wrapped = new Proxy(NativePC, {
      construct(target, args, newTarget) {
        const pc = N.construct(target, args, newTarget);
        try { track(pc); } catch (e) { /* ignore */ }
        return pc;
      },
    });
    try { NativePC.prototype.constructor = Wrapped; } catch (e) { /* ignore */ }
    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
      if (window[name] === NativePC) {
        try { window[name] = Wrapped; } catch (e) { /* ignore */ }
      }
    }

    const P = NativePC.prototype;
    const isPc = (x) => x instanceof NativePC;
    const markSdp = (pc) => { const m = pcs.get(pc); if (m) m.sdpDirty = true; };
    const NativeSD = typeof window.RTCSessionDescription === 'function' ? window.RTCSessionDescription : null;
    // munged SDP -> the browser's original, so a refused change can always be undone.
    const originals = new Map();
    const remember = (munged, original) => {
      originals.set(munged, original);
      if (originals.size > 24) originals.delete(originals.keys().next().value);
    };
    const noteMunge = (pc) => {
      const meta = pcs.get(pc);
      if (!meta || meta.mungeNoted) return;
      meta.mungeNoted = true;
      const asks = [];
      if (cfg.bitrateCapKbps > 0) asks.push('at most ' + (cfg.bitrateCapKbps / 1000).toFixed(cfg.bitrateCapKbps % 1000 ? 1 : 0) + ' Mb/s');
      if (cfg.stereo) asks.push('stereo audio');
      if (asks.length) emit('note', { level: 'info', msg: 'Asked the game server for ' + asks.join(' and ') + '.' });
    };

    // The request has to be in the description the page sends to the server, which is
    // usually the object createOffer/createAnswer returned, so the change is made there.
    for (const name of ['createOffer', 'createAnswer']) {
      hookMethod(P, name, (orig, pc, args) => {
        if (!isPc(pc)) return N.apply(orig, pc, args);
        track(pc);
        applyCodecPrefs(pc);
        const p = N.apply(orig, pc, args);
        if (typeof args[0] === 'function') return p; // legacy callback form: leave untouched
        return thenIfPromise(p, (desc) => {
          if (cfg.paused || !desc || typeof desc.sdp !== 'string' || !desc.sdp) return desc;
          let sdp;
          try { sdp = mungeLocal(desc.sdp); } catch (e) { return desc; }
          if (sdp === desc.sdp) return desc;
          remember(sdp, desc.sdp);
          const init = { type: desc.type, sdp };
          try { return NativeSD ? new NativeSD(init) : init; } catch (e) { return init; }
        });
      });
    }

    hookMethod(P, 'setLocalDescription', (orig, pc, args) => {
      if (!isPc(pc)) return N.apply(orig, pc, args);
      track(pc);
      if (!args.length) applyCodecPrefs(pc); // implicit offer/answer: codec order is all we can steer
      const desc = args[0];
      const done = (r) => { markSdp(pc); return r; };
      if (args.length !== 1 || !desc || typeof desc.sdp !== 'string' || !desc.sdp || cfg.paused) {
        return thenIfPromise(N.apply(orig, pc, args), done);
      }
      let sdp = desc.sdp;
      try { sdp = mungeLocal(desc.sdp); } catch (e) { sdp = desc.sdp; }
      const original = originals.get(desc.sdp) || (sdp !== desc.sdp ? desc.sdp : null);
      if (!original) return thenIfPromise(N.apply(orig, pc, args), done);
      return N.apply(orig, pc, [{ type: desc.type, sdp }]).then(
        (r) => { noteMunge(pc); return done(r); },
        (err) => {
          // Never break the session: fall back to the browser's own description.
          emit('note', { level: 'warn', msg: 'Edge refused the bitrate or stereo request, so the stream keeps its defaults (' + (err && err.message) + ')' });
          return thenIfPromise(N.apply(orig, pc, [{ type: desc.type, sdp: original }]), done);
        });
    });

    hookMethod(P, 'setRemoteDescription', (orig, pc, args) => {
      if (!isPc(pc)) return N.apply(orig, pc, args);
      track(pc);
      return thenIfPromise(N.apply(orig, pc, args), (r) => { markSdp(pc); return r; });
    });
  }

  // ------------------------------------------------------------------ receive-side network controls
  function applyJb(receiver) {
    if (!receiver) return;
    const ms = cfg.paused ? null : cfg.jbMs;
    try {
      if (caps.jitterBufferTarget) {
        if (receiver.jitterBufferTarget !== ms) receiver.jitterBufferTarget = ms;
      } else if (caps.playoutDelayHint) {
        receiver.playoutDelayHint = ms == null ? null : ms / 1000;
      }
    } catch (e) {
      emit('note', { level: 'warn', msg: 'Could not set the jitter buffer: ' + (e && e.message) });
    }
  }
  function applyJbAll() {
    for (const pc of pcs.keys()) {
      try { for (const r of pc.getReceivers()) applyJb(r); } catch (e) { /* ignore */ }
    }
  }
  function setJitterTarget(ms) {
    const v = ms == null ? null : num(ms, 0, 4000, null);
    if (v === cfg.jbMs) return;
    cfg.jbMs = v;
    applyJbAll();
  }
  function readJb(pc) {
    const out = [];
    try {
      for (const r of pc.getReceivers()) {
        let target = null;
        if (caps.jitterBufferTarget) target = r.jitterBufferTarget;
        else if (caps.playoutDelayHint && r.playoutDelayHint != null) target = r.playoutDelayHint * 1000;
        out.push({ kind: r.track ? r.track.kind : '', target });
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function applyCodecPrefs(pc) {
    const want = cfg.paused ? 'auto' : String(cfg.codec || 'auto').toLowerCase();
    if (want === 'auto' || !caps.codecPreferences || !window.RTCRtpReceiver || !RTCRtpReceiver.getCapabilities) return;
    let all;
    try { all = RTCRtpReceiver.getCapabilities('video'); } catch (e) { return; }
    if (!all || !all.codecs) return;
    const isWanted = (c) => String(c.mimeType).toLowerCase() === 'video/' + want;
    if (!all.codecs.some(isWanted)) {
      emit('note', { level: 'warn', msg: want === 'h265'
        ? 'H.265 is turned off in Edge, so the stream uses its usual codec. StreamPulse settings, Network, shows how to turn it on.'
        : 'Edge cannot take ' + want.toUpperCase() + ' in game streams, so the stream uses its usual codec.' });
      return;
    }
    const ordered = all.codecs.filter(isWanted).concat(all.codecs.filter((c) => !isWanted(c)));
    let applied = false;
    try {
      for (const t of pc.getTransceivers()) {
        const kind = t.receiver && t.receiver.track ? t.receiver.track.kind : '';
        if (kind !== 'video' || t.stopped || t.currentDirection === 'stopped' || t.direction === 'sendonly' || t.direction === 'inactive') continue;
        try { t.setCodecPreferences(ordered); applied = true; } catch (e) { /* this transceiver refused; leave it */ }
      }
    } catch (e) { /* ignore */ }
    const meta = pcs.get(pc);
    if (applied && meta && !meta.codecNoted) {
      meta.codecNoted = true;
      emit('note', { level: 'info', msg: 'Asked the game server for ' + (want === 'h265' ? 'H.265' : want.toUpperCase()) + ' first.' });
    }
  }

  function mungeLocal(sdp) {
    let out = sdp;
    if (cfg.bitrateCapKbps > 0) out = setVideoBandwidth(out, Math.round(cfg.bitrateCapKbps));
    if (cfg.stereo) out = setOpusStereo(out);
    return out;
  }

  // Adds b=AS to every video section: the receiver telling the sender how much it wants.
  function setVideoBandwidth(sdp, kbps) {
    const eol = sdp.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
    const lines = sdp.split(eol);
    const out = [];
    let inVideo = false;
    let placed = true;
    for (const line of lines) {
      if (line.startsWith('m=')) {
        inVideo = line.startsWith('m=video');
        placed = !inVideo;
        out.push(line);
        continue;
      }
      if (inVideo) {
        if (line.startsWith('b=AS:') || line.startsWith('b=TIAS:')) continue;
        if (!placed && !line.startsWith('i=') && !line.startsWith('c=')) {
          out.push('b=AS:' + kbps);
          placed = true;
        }
      }
      out.push(line);
    }
    return out.join(eol);
  }

  function setOpusStereo(sdp) {
    const m = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp);
    if (!m) return sdp;
    const pt = m[1];
    const fmtp = new RegExp('(a=fmtp:' + pt + ' )([^\\r\\n]*)', 'g');
    if (fmtp.test(sdp)) {
      fmtp.lastIndex = 0;
      return sdp.replace(fmtp, (all, head, params) => {
        const kept = params.split(';').map((s) => s.trim()).filter((s) => s && !/^(stereo|sprop-stereo)=/i.test(s));
        kept.push('stereo=1', 'sprop-stereo=1');
        return head + kept.join(';');
      });
    }
    return sdp.replace(new RegExp('(a=rtpmap:' + pt + ' opus\\/48000\\/2[^\\r\\n]*)(\\r?\\n)', 'gi'), '$1$2a=fmtp:' + pt + ' stereo=1;sprop-stereo=1$2');
  }

  // ------------------------------------------------------------------ stats polling
  const KEEP = new Set(['inbound-rtp', 'outbound-rtp', 'remote-inbound-rtp', 'remote-outbound-rtp', 'codec', 'transport', 'data-channel', 'media-playout', 'peer-connection']);

  function startPolling() {
    if (pollTimer || cfg.paused || !pcs.size) return;
    pollTimer = N.setInterval(poll, cfg.pollMs);
  }
  function stopPolling() {
    if (pollTimer) N.clearInterval(pollTimer);
    pollTimer = 0;
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const out = [];
      for (const [pc, meta] of Array.from(pcs.entries())) {
        const state = pc.connectionState;
        if (state === 'closed') { pcs.delete(pc); emit('pc-closed', { id: meta.id }); continue; }
        if (state === 'failed') {
          if (!meta.failedAt) meta.failedAt = Date.now();
          else if (Date.now() - meta.failedAt > 30000) { pcs.delete(pc); emit('pc-closed', { id: meta.id }); continue; }
        } else meta.failedAt = 0;
        let report;
        try { report = await pc.getStats(); } catch (e) { continue; }
        const all = [];
        report.forEach((r) => all.push(r));
        let pair = null;
        const transport = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId);
        if (transport) pair = all.find((r) => r.id === transport.selectedCandidatePairId) || null;
        if (!pair) pair = all.find((r) => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') || null;
        const keep = all.filter((r) => KEEP.has(r.type));
        if (pair) {
          keep.push(pair);
          for (const r of all) if (r.id === pair.localCandidateId || r.id === pair.remoteCandidateId) keep.push(r);
        }
        const entry = {
          id: meta.id, t0: meta.t0, state, ice: pc.iceConnectionState, signaling: pc.signalingState,
          jb: readJb(pc), reports: keep,
        };
        if (meta.sdpDirty) {
          meta.sdpDirty = false;
          entry.sdp = {
            local: pc.localDescription ? pc.localDescription.sdp : '',
            localType: pc.localDescription ? pc.localDescription.type : '',
            remote: pc.remoteDescription ? pc.remoteDescription.sdp : '',
            remoteType: pc.remoteDescription ? pc.remoteDescription.type : '',
          };
        }
        out.push(entry);
      }
      if (!pcs.size) stopPolling();
      emit('stats', { at: Date.now(), pcs: out, caps, jbMs: cfg.jbMs });
      updatePadActive();
    } finally {
      polling = false;
    }
  }

  // ------------------------------------------------------------------ virtual controller
  const BTN = Object.assign(Object.create(null), {
    A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, View: 8, Menu: 9, LS: 10, RS: 11,
    Up: 12, Down: 13, Left: 14, Right: 15, Guide: 16,
  });
  const STICK = Object.assign(Object.create(null), {
    LUp: [0, 0, -1], LDown: [0, 0, 1], LLeft: [0, -1, 0], LRight: [0, 1, 0],
    RUp: [1, 0, -1], RDown: [1, 0, 1], RLeft: [1, -1, 0], RRight: [1, 1, 0],
  });

  const pad = {
    enabled: false,
    alwaysOn: false,
    lockPointer: true,
    suppressMouse: true,
    id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
    walkScale: 0.5,
    rampMs: 0,
    mouse: { enabled: false, sensitivity: 1, antiDeadzone: 0.2, curve: 1, smoothing: 0.35, invertY: false },
    keymap: new Map(),
    active: false,
    index: -1,
    held: new Set(),
    buttons: new Array(17).fill(0),
    axes: [0, 0, 0, 0],
    keyAxes: [0, 0, 0, 0],
    rampAxes: [0, 0, 0, 0],
    mouseAxes: [0, 0],
    mouseAcc: [0, 0],
    mouseVel: [0, 0],
    ts: 0,
    snap: null,
    loop: false,
    lastFrame: 0,
    lastEmit: 0,
    emitTimer: 0,
  };

  const clamp1 = (v) => Math.max(-1, Math.min(1, v));
  const pointerLocked = () => !!document.pointerLockElement;

  function setRemap(r) {
    const prof = r && r.profile && typeof r.profile === 'object' ? r.profile : null;
    pad.enabled = !!(r && r.enabled && prof);
    pad.alwaysOn = !!(r && r.alwaysOn);
    pad.lockPointer = !(r && r.lockPointer === false);
    pad.suppressMouse = !(r && r.suppressMouse === false);
    if (r && typeof r.padId === 'string' && r.padId.length > 0 && r.padId.length < 120) pad.id = r.padId;
    const keymap = new Map();
    if (prof) {
      pad.walkScale = num(prof.walkScale, 0.1, 1, 0.5);
      pad.rampMs = num(prof.stickRampMs, 0, 1000, 0);
      const m = prof.mouse && typeof prof.mouse === 'object' ? prof.mouse : {};
      pad.mouse = {
        enabled: !!m.enabled,
        sensitivity: num(m.sensitivity, 0.05, 10, 1),
        antiDeadzone: num(m.antiDeadzone, 0, 0.6, 0.2),
        curve: num(m.curve, 0.3, 3, 1),
        smoothing: num(m.smoothing, 0, 0.95, 0.35),
        invertY: !!m.invertY,
      };
      const binds = prof.binds && typeof prof.binds === 'object' ? prof.binds : {};
      for (const ctl of Object.keys(binds)) {
        const codes = binds[ctl];
        if (!Array.isArray(codes)) continue;
        let act = null;
        if (ctl in BTN) act = { b: BTN[ctl] };
        else if (ctl in STICK) act = { s: STICK[ctl][0], dx: STICK[ctl][1], dy: STICK[ctl][2] };
        else if (ctl === 'Walk') act = { walk: true };
        if (!act) continue;
        for (const code of codes) {
          if (typeof code !== 'string' || !code || code.length > 40) continue;
          if (!keymap.has(code)) keymap.set(code, []);
          keymap.get(code).push(act);
        }
      }
    }
    pad.keymap = keymap;
    for (const code of Array.from(pad.held)) if (!keymap.has(code)) pad.held.delete(code);
    updatePadActive();
    recompute();
  }

  function streamLive() {
    for (const pc of pcs.keys()) {
      try {
        if (pc.connectionState !== 'connected') continue;
        for (const r of pc.getReceivers()) {
          if (r.track && r.track.kind === 'video' && r.track.readyState === 'live') return true;
        }
      } catch (e) { /* ignore */ }
    }
    return false;
  }

  function updatePadActive() {
    const want = pad.enabled && !cfg.paused && (pad.alwaysOn || streamLive());
    if (want === pad.active) return;
    pad.active = want;
    if (want) {
      pad.index = -1;
      pad.ts = N.now();
      pad.snap = null;
      fireGamepadEvent('gamepadconnected', snapshot(pickIndex()));
    } else {
      const idx = pad.index;
      pad.held.clear();
      pad.buttons.fill(0);
      pad.axes = [0, 0, 0, 0];
      pad.keyAxes = [0, 0, 0, 0];
      pad.rampAxes = [0, 0, 0, 0];
      pad.mouseAxes = [0, 0];
      pad.mouseVel = [0, 0];
      pad.mouseAcc = [0, 0];
      if (idx >= 0) fireGamepadEvent('gamepaddisconnected', makeSnapshot(idx, false));
      pad.index = -1;
      pad.snap = null;
    }
    emitPad(true);
  }

  const nativeGetGamepads = Navigator.prototype.getGamepads;
  function realPads() {
    try { return nativeGetGamepads ? Array.from(N.apply(nativeGetGamepads, navigator, [])) : []; } catch (e) { return []; }
  }
  function pickIndex(real) {
    real = real || realPads();
    if (pad.index >= 0 && !real[pad.index]) return pad.index;
    let idx = 0;
    while (idx < real.length && real[idx]) idx++;
    if (idx !== pad.index) { pad.index = idx; pad.snap = null; }
    return idx;
  }

  const GP_PROTO = window.Gamepad ? window.Gamepad.prototype : Object.prototype;
  const GB_PROTO = window.GamepadButton ? window.GamepadButton.prototype : Object.prototype;
  const actuator = (() => {
    const a = N.create(window.GamepadHapticActuator ? window.GamepadHapticActuator.prototype : Object.prototype);
    const done = () => Promise.resolve('complete');
    N.defineProperties(a, {
      type: { value: 'dual-rumble', enumerable: true },
      effects: { value: N.freeze(['dual-rumble', 'trigger-rumble']), enumerable: true },
      canPlayEffectType: { value: (t) => t === 'dual-rumble' || t === 'trigger-rumble' },
      playEffect: { value: done },
      pulse: { value: () => Promise.resolve(true) },
      reset: { value: done },
    });
    return a;
  })();

  function makeButton(v) {
    const b = N.create(GB_PROTO);
    N.defineProperties(b, {
      pressed: { value: v > 0.5, enumerable: true },
      touched: { value: v > 0, enumerable: true },
      value: { value: v, enumerable: true },
    });
    return b;
  }
  function makeSnapshot(idx, connected) {
    const g = N.create(GP_PROTO);
    N.defineProperties(g, {
      id: { value: pad.id, enumerable: true },
      index: { value: idx, enumerable: true },
      connected: { value: connected, enumerable: true },
      mapping: { value: 'standard', enumerable: true },
      timestamp: { value: pad.ts, enumerable: true },
      axes: { value: N.freeze(pad.axes.slice()), enumerable: true },
      buttons: { value: N.freeze(pad.buttons.map(makeButton)), enumerable: true },
      vibrationActuator: { value: actuator, enumerable: true },
      hapticActuators: { value: N.freeze([]), enumerable: true },
    });
    return g;
  }
  function snapshot(idx) {
    if (!pad.snap || pad.snap.index !== idx) pad.snap = makeSnapshot(idx, true);
    return pad.snap;
  }
  function fireGamepadEvent(type, g) {
    try {
      const ev = new N.Event(type);
      N.defineProperty(ev, 'gamepad', { value: g, enumerable: true });
      N.dispatch.call(window, ev);
    } catch (e) { /* ignore */ }
  }

  if (typeof nativeGetGamepads === 'function') {
    const wrapped = new Proxy(nativeGetGamepads, {
      apply(target, thisArg, args) {
        const real = N.apply(target, thisArg, args);
        if (!pad.active) return real;
        const out = Array.from(real);
        const idx = pickIndex(out);
        while (out.length < 4 || out.length <= idx) out.push(null);
        out[idx] = snapshot(idx);
        return out;
      },
    });
    try { N.defineProperty(Navigator.prototype, 'getGamepads', { value: wrapped, writable: true, configurable: true, enumerable: true }); } catch (e) { /* ignore */ }
  }

  function recompute() {
    const b = new Array(17).fill(0);
    const k = [0, 0, 0, 0];
    let walk = false;
    for (const code of pad.held) {
      const acts = pad.keymap.get(code);
      if (!acts) continue;
      for (const a of acts) {
        if (a.b !== undefined) b[a.b] = 1;
        else if (a.s !== undefined) { k[a.s * 2] += a.dx; k[a.s * 2 + 1] += a.dy; }
        else if (a.walk) walk = true;
      }
    }
    for (let s = 0; s < 2; s++) {
      let x = clamp1(k[s * 2]);
      let y = clamp1(k[s * 2 + 1]);
      const m = Math.hypot(x, y);
      if (m > 1) { x /= m; y /= m; }
      if (s === 0 && walk) { x *= pad.walkScale; y *= pad.walkScale; }
      k[s * 2] = x;
      k[s * 2 + 1] = y;
    }
    pad.keyAxes = k;
    let changed = false;
    for (let i = 0; i < 17; i++) if (pad.buttons[i] !== b[i]) { pad.buttons[i] = b[i]; changed = true; }
    if (pad.rampMs > 0) {
      if (k.some((v, i) => v !== pad.rampAxes[i])) startLoop();
    } else {
      pad.rampAxes = k.slice();
    }
    if (composeAxes()) changed = true;
    if (changed) touch();
  }

  function composeAxes() {
    const a = [
      pad.rampAxes[0], pad.rampAxes[1],
      clamp1(pad.rampAxes[2] + pad.mouseAxes[0]), clamp1(pad.rampAxes[3] + pad.mouseAxes[1]),
    ];
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const v = Math.round(a[i] * 1000) / 1000;
      if (v !== pad.axes[i]) { pad.axes[i] = v; changed = true; }
    }
    return changed;
  }

  function touch() {
    pad.ts = N.now();
    pad.snap = null;
    emitPad(false);
  }

  function startLoop() {
    if (pad.loop || !pad.active) return;
    pad.loop = true;
    pad.lastFrame = N.now();
    N.raf(frame);
  }

  function frame(now) {
    if (!pad.active) { pad.loop = false; return; }
    const dt = Math.max(1, Math.min(100, now - pad.lastFrame));
    pad.lastFrame = now;
    let busy = false;
    if (pad.rampMs > 0) {
      const step = dt / pad.rampMs;
      for (let i = 0; i < 4; i++) {
        const t = pad.keyAxes[i];
        const c = pad.rampAxes[i];
        if (c !== t) {
          pad.rampAxes[i] = Math.abs(t - c) <= step ? t : c + Math.sign(t - c) * step;
          busy = true;
        }
      }
    }
    if (pad.mouse.enabled) {
      const m = pad.mouse;
      const vx = pad.mouseAcc[0] / dt;
      const vy = pad.mouseAcc[1] / dt;
      pad.mouseAcc[0] = 0;
      pad.mouseAcc[1] = 0;
      // About 2.5 px/ms of mouse travel gives full deflection at sensitivity 1.
      const tx = vx * 0.4 * m.sensitivity;
      const ty = vy * 0.4 * m.sensitivity * (m.invertY ? -1 : 1);
      const keep = Math.pow(m.smoothing, dt / 16.67);
      pad.mouseVel[0] = pad.mouseVel[0] * keep + tx * (1 - keep);
      pad.mouseVel[1] = pad.mouseVel[1] * keep + ty * (1 - keep);
      const mag = Math.hypot(pad.mouseVel[0], pad.mouseVel[1]);
      if (mag > 0.01) {
        const shaped = m.antiDeadzone + (1 - m.antiDeadzone) * Math.pow(Math.min(1, mag), m.curve);
        pad.mouseAxes = [pad.mouseVel[0] / mag * shaped, pad.mouseVel[1] / mag * shaped];
        busy = true;
      } else {
        pad.mouseVel = [0, 0];
        pad.mouseAxes = [0, 0];
      }
    }
    if (composeAxes()) touch();
    if (busy) N.raf(frame);
    else pad.loop = false;
  }

  function emitPad(force) {
    const now = N.now();
    if (!force && now - pad.lastEmit < 100) {
      if (!pad.emitTimer) pad.emitTimer = N.setTimeout(() => { pad.emitTimer = 0; emitPad(true); }, 110);
      return;
    }
    pad.lastEmit = now;
    emit('pad', {
      active: pad.active, enabled: pad.enabled, index: pad.index,
      buttons: pad.buttons.slice(), axes: pad.axes.slice(),
      locked: pointerLocked(), mouse: pad.mouse.enabled,
    });
  }

  function isTypingTarget(t) {
    if (!t || t.nodeType !== 1) return false;
    const tag = t.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = String(t.type || '').toLowerCase();
      return ['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file', 'image'].indexOf(type) < 0;
    }
    return !!t.isContentEditable;
  }
  function eventOrigin(e) {
    try { const p = e.composedPath(); if (p && p.length) return p[0]; } catch (err) { /* ignore */ }
    return e.target;
  }

  function onKey(e, down) {
    if (!pad.active || e.isComposing) return;
    const acts = pad.keymap.get(e.code);
    if (!acts) return;
    // Leave Ctrl/Alt/Win shortcuts alone unless that modifier is itself bound.
    if ((e.ctrlKey && !pad.keymap.has('ControlLeft') && !pad.keymap.has('ControlRight'))
      || (e.altKey && !pad.keymap.has('AltLeft') && !pad.keymap.has('AltRight'))
      || (e.metaKey && !pad.keymap.has('MetaLeft') && !pad.keymap.has('MetaRight'))) return;
    if (isTypingTarget(eventOrigin(e))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (down) {
      if (pad.held.has(e.code)) return;
      pad.held.add(e.code);
    } else if (!pad.held.delete(e.code)) {
      return;
    }
    recompute();
  }
  N.listen.call(window, 'keydown', (e) => onKey(e, true), true);
  N.listen.call(window, 'keyup', (e) => onKey(e, false), true);

  const mouseClaimed = (button) => pad.keymap.has('Mouse' + button) || (pad.suppressMouse && pad.mouse.enabled);

  function onMouseButton(e, down) {
    if (!pad.active || !pointerLocked()) return;
    const code = 'Mouse' + e.button;
    if (!mouseClaimed(e.button)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!pad.keymap.has(code)) return;
    if (down) pad.held.add(code); else pad.held.delete(code);
    recompute();
  }
  N.listen.call(window, 'mousedown', (e) => onMouseButton(e, true), true);
  N.listen.call(window, 'mouseup', (e) => onMouseButton(e, false), true);
  // Pointer events carry the same presses; stop them without preventDefault so the
  // compatibility mouse events above still fire for every button.
  for (const type of ['pointerdown', 'pointerup']) {
    N.listen.call(window, type, (e) => {
      if (pad.active && pointerLocked() && e.pointerType === 'mouse' && mouseClaimed(e.button)) e.stopImmediatePropagation();
    }, true);
  }
  for (const type of ['click', 'auxclick', 'dblclick', 'contextmenu']) {
    N.listen.call(window, type, (e) => {
      if (pad.active && pointerLocked() && mouseClaimed(e.button)) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }
  N.listen.call(window, 'mousemove', (e) => {
    if (!pad.active || !pad.mouse.enabled || !pointerLocked()) return;
    pad.mouseAcc[0] += e.movementX || 0;
    pad.mouseAcc[1] += e.movementY || 0;
    if (pad.suppressMouse) e.stopImmediatePropagation();
    startLoop();
  }, true);
  for (const type of ['pointermove', 'pointerrawupdate']) {
    N.listen.call(window, type, (e) => {
      if (pad.active && pad.mouse.enabled && pad.suppressMouse && pointerLocked() && e.pointerType === 'mouse') e.stopImmediatePropagation();
    }, true);
  }

  function isStreamSurface(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'VIDEO' || el.tagName === 'CANVAS') return true;
    try {
      const r = el.getBoundingClientRect();
      return r.width * r.height >= 0.5 * window.innerWidth * window.innerHeight;
    } catch (e) { return false; }
  }
  // Bubble phase, so the page's own click handlers run first.
  N.listen.call(window, 'click', (e) => {
    if (!pad.active || !pad.mouse.enabled || !pad.lockPointer || pointerLocked()) return;
    const el = eventOrigin(e);
    if (isTypingTarget(el) || !isStreamSurface(el)) return;
    const fallback = () => { try { el.requestPointerLock(); } catch (err) { /* ignore */ } };
    try {
      const p = el.requestPointerLock({ unadjustedMovement: true });
      if (p && typeof p.catch === 'function') p.catch(fallback);
    } catch (err) { fallback(); }
  }, false);

  function releaseAll() {
    if (!pad.held.size && !pad.mouseAxes[0] && !pad.mouseAxes[1]) return;
    pad.held.clear();
    pad.mouseAcc = [0, 0];
    pad.mouseVel = [0, 0];
    pad.mouseAxes = [0, 0];
    recompute();
  }
  N.listen.call(window, 'blur', releaseAll);
  N.listen.call(document, 'visibilitychange', () => { if (document.hidden) releaseAll(); });
  N.listen.call(document, 'pointerlockchange', () => {
    if (pointerLocked()) return;
    let any = false;
    for (const code of Array.from(pad.held)) if (code.startsWith('Mouse')) { pad.held.delete(code); any = true; }
    pad.mouseVel = [0, 0];
    pad.mouseAxes = [0, 0];
    if (any || composeAxes()) recompute();
    emitPad(true);
  });

  // ------------------------------------------------------------------ messages from the extension
  function applyConfig(c) {
    cfg.paused = !!c.paused;
    const poll = num(c.pollMs, 250, 5000, 1000);
    const pollChanged = poll !== cfg.pollMs;
    cfg.pollMs = poll;
    cfg.bitrateCapKbps = num(c.bitrateCapKbps, 0, 1000000, 0);
    cfg.codec = typeof c.codec === 'string' ? c.codec.slice(0, 12) : 'auto';
    cfg.stereo = !!c.stereo;
    if (own(c, 'jbMs')) setJitterTarget(c.jbMs);
    setRemap(c.remap && typeof c.remap === 'object' && !cfg.paused ? c.remap : null);
    if (cfg.paused) stopPolling();
    else {
      if (pollChanged) stopPolling();
      startPolling();
    }
    applyJbAll();
  }

  N.listen.call(window, IN, (e) => {
    const d = e && e.detail;
    if (typeof d !== 'string' || d.length > 500000) return;
    let msg;
    try { msg = N.parse(d); } catch (err) { return; }
    if (!msg || typeof msg !== 'object') return;
    const p = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    if (msg.type === 'config') applyConfig(p);
    else if (msg.type === 'jb') setJitterTarget(p.ms);
    else if (msg.type === 'hello') emit('hello', { caps, pcs: pcs.size });
  });

  emit('hello', { caps, pcs: 0 });
})();
