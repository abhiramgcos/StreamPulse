/* StreamPulse overlay: the in-game HUD, drawn inside a closed shadow root.
   It ignores the pointer except while it is being moved, and re-enters the browser's
   top layer whenever the page changes fullscreen state so it stays above the game. */
(function (root) {
  'use strict';
  const M = root.SPMetrics;
  const S = root.SP;
  const isNum = M.isNum;

  const C = {
    s1: '#338ced', s2: '#e76624', s3: '#00a888', s4: '#d28e05',
    grid: 'rgba(150,180,225,0.10)', axis: 'rgba(150,180,225,0.24)', ink3: '#7a879d', surface: 'rgb(14,22,36)',
  };

  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.wrap.right { align-items: flex-end; }
.wrap.bottom { flex-direction: column-reverse; }
.panel {
  --ink: #eef2f8; --ink2: #9aa7bb; --ink3: #7a879d; --hair: rgba(150,180,225,.16);
  --good: #0aac23; --warn: #fbb315; --serious: #f18a59; --critical: #dc3c3d;
  font: 400 12px/1.28 Bahnschrift, "DIN Alternate", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  font-stretch: semi-condensed;
  color: var(--ink);
  background: rgba(14,22,36,var(--op,.9));
  border: 1px solid var(--hair);
  border-radius: 10px;
  padding: 9px 11px 10px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.05), 0 10px 28px rgba(3,6,12,.45);
  font-variant-numeric: tabular-nums;
  zoom: calc(var(--scale,1) * var(--fit,1));
  -webkit-font-smoothing: antialiased;
  user-select: none;
}
[hidden] { display: none !important; }
b, strong { font-weight: 600; }
.u { color: var(--ink2); font-size: 10px; margin-left: 2px; font-weight: 400; }
.muted { color: var(--ink2); }

/* status: color always travels with a shape */
.st { display: inline-block; width: 8px; height: 8px; margin-left: 5px; vertical-align: 1px; flex: none; }
.st:not([data-l]), .st[data-l="good"] { display: none; }
.st[data-l="warn"] { background: var(--warn); clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.st[data-l="serious"] { background: var(--serious); transform: rotate(45deg) scale(.82); }
.st[data-l="critical"] { background: var(--critical); border-radius: 1px; }

.grade { display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px 1px 6px; border: 1px solid var(--hair); border-radius: 6px; font-weight: 600; font-size: 12px; }
.grade i { width: 8px; height: 8px; display: inline-block; }
.grade[data-l="good"] i { background: var(--good); border-radius: 50%; }
.grade[data-l="warn"] i { background: var(--warn); clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.grade[data-l="serious"] i { background: var(--serious); transform: rotate(45deg) scale(.82); }
.grade[data-l="critical"] i { background: var(--critical); border-radius: 1px; }
.grade:not([data-l]) { display: none; }

/* mini */
.panel.mini { display: flex; align-items: center; padding: 4px 3px; border-radius: 8px; }
.mini .cell { display: flex; align-items: baseline; padding: 0 9px; white-space: nowrap; }
.mini .cell + .cell { border-left: 1px solid var(--hair); }
.mini .cell b { font-size: 14px; }

/* compact */
.panel.compact { width: 236px; }
.head { display: flex; align-items: baseline; gap: 8px; }
.head .big { font-size: 27px; font-weight: 600; line-height: 1; letter-spacing: -.01em; font-variant-numeric: proportional-nums; }
.head .bigu { color: var(--ink2); font-size: 12px; }
.head .res { color: var(--ink2); font-size: 11.5px; margin-left: auto; }
.head .grade { align-self: center; }
.ribbon { margin: 7px 0 6px; display: block; }
dl { margin: 0; display: grid; grid-template-columns: auto 1fr; column-gap: 10px; row-gap: 2px; }
dt { color: var(--ink2); white-space: nowrap; }
dd { margin: 0; display: flex; align-items: baseline; justify-content: flex-end; white-space: nowrap; min-width: 0; }
dd .t { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.compact dd b { font-size: 12.5px; }

/* full */
.panel.full { width: 588px; padding: 10px 13px 11px; }
.full .head .big { font-size: 24px; }
.full .head .codec { color: var(--ink2); font-size: 11.5px; }
.cols { display: grid; grid-template-columns: 1fr 1fr; column-gap: 20px; }
h3 { margin: 7px 0 2px; padding-top: 5px; border-top: 1px solid var(--hair); font-size: 11.5px; font-weight: 600; color: var(--ink2); letter-spacing: .01em; }
.full dl { grid-template-columns: 96px 1fr; row-gap: 0; }
.full dd { justify-content: flex-start; white-space: normal; }
.full dd .t { white-space: nowrap; }
.full dd.wrapv .t { white-space: normal; overflow: visible; }
.tips { display: grid; gap: 4px; margin-top: 2px; }
.tip { display: grid; grid-template-columns: 12px 1fr; column-gap: 4px; font-size: 11.5px; line-height: 1.3; }
.tip .st { display: inline-block; margin: 3px 0 0; }
.tip .st[data-l="good"] { display: none; }
.tip p { margin: 0; color: var(--ink2); }
.tip p b { color: var(--ink); font-weight: 600; }
.pad { display: flex; align-items: center; gap: 6px; margin-top: 3px; min-height: 18px; }
.stick { width: 18px; height: 18px; border-radius: 50%; border: 1px solid var(--hair); position: relative; flex: none; }
.stick i { position: absolute; width: 6px; height: 6px; border-radius: 50%; background: var(--ink); left: 5px; top: 5px; }
.keys { display: flex; flex-wrap: wrap; gap: 3px; }
.keys span { padding: 0 5px; border-radius: 4px; background: rgba(150,180,225,.18); font-size: 10.5px; line-height: 16px; }

/* charts and the latency budget */
.chart-title { display: flex; align-items: baseline; gap: 10px; margin-top: 6px; font-size: 11.5px; }
.chart-title .name { color: var(--ink2); margin-right: auto; }
.key { display: inline-flex; align-items: baseline; gap: 4px; white-space: nowrap; }
.key i { width: 10px; height: 2px; border-radius: 1px; display: inline-block; align-self: center; }
canvas { display: block; }
.statrow { display: flex; gap: 12px; color: var(--ink2); font-size: 11px; margin-top: 3px; }
.statrow b { color: var(--ink); font-weight: 500; }
.budget { display: flex; gap: 2px; height: 18px; margin-top: 5px; }
.budget > div { border-radius: 4px; min-width: 3px; display: flex; align-items: center; padding-left: 5px; font-size: 10.5px; font-weight: 600; color: #fff; white-space: nowrap; }
.budget > div[data-p="display"] { color: #0b0b0b; }
.budget-legend { display: flex; flex-wrap: wrap; column-gap: 10px; row-gap: 1px; margin-top: 4px; font-size: 11px; color: var(--ink2); }
.budget-legend i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; margin-right: 4px; vertical-align: -0.5px; }
.budget-total { margin-top: 3px; font-size: 11px; color: var(--ink2); }
.budget-total b { color: var(--ink); font-weight: 600; }
.panel.graphs { width: 322px; }

/* move mode */
.panel.moving { outline: 2px solid #338ced; outline-offset: 2px; cursor: move; }
.movebar { display: flex; align-items: center; gap: 8px; margin: -2px 0 6px; font-size: 11.5px; color: var(--ink2); }
.movebar button { margin-left: auto; font: inherit; font-weight: 600; color: #fff; background: #2370cd; border: 0; border-radius: 6px; padding: 3px 10px; cursor: pointer; }
.movebar button:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }

/* toasts */
.toasts { display: flex; flex-direction: column; gap: 4px; }
.toast {
  font: 500 12px/1.3 Bahnschrift, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  color: #eef2f8; background: rgba(14,22,36,.94); border: 1px solid rgba(150,180,225,.2);
  border-radius: 8px; padding: 6px 10px; max-width: 320px;
  transition: opacity .25s ease; opacity: 1;
}
.toast.out { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .toast { transition: none; } }
`;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  const NICE = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  function niceCeil(x) {
    if (!(x > 0)) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(x)));
    const f = x / e;
    return NICE.find((n) => f <= n + 1e-9) * e;
  }

  // ------------------------------------------------------------------ value formatting
  const f0 = (v) => (isNum(v) ? String(Math.round(v)) : '–');
  const f1 = (v) => (isNum(v) ? v.toFixed(1) : '–');
  const fPct = (v) => (isNum(v) ? (v < 1 ? v.toFixed(2) : v.toFixed(1)) : '–');
  const fMb = (bps) => (isNum(bps) ? (bps >= 1e8 ? (bps / 1e6).toFixed(0) : (bps / 1e6).toFixed(1)) : '–');
  const NET_TYPES = { wifi: 'Wi-Fi', ethernet: 'Ethernet', cellular: 'Mobile data', vpn: 'VPN', bluetooth: 'Bluetooth', wimax: 'WiMAX', loopback: 'Loopback' };
  const TLS = { FEFD: 'DTLS 1.2', FEFC: 'DTLS 1.3', FEFF: 'DTLS 1.0' };
  const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D↑', 'D↓', 'D←', 'D→', 'Guide'];

  function routeLabel(n) {
    if (!n || !n.localType) return '–';
    const relay = n.localType === 'relay' || n.remoteType === 'relay';
    const proto = String((relay && n.relayProtocol) || n.protocol || '').toUpperCase();
    if (relay) return 'Relay server, ' + proto;
    return 'Direct ' + proto + ({ host: ', same network', srflx: ', through NAT', prflx: ', through NAT' }[n.localType] || '');
  }
  function srtpLabel(s) {
    if (!s) return '';
    const m = /AES_?(128|256)_?(CM|GCM)/i.exec(s);
    return m ? 'AES-' + m[1] + ' ' + m[2].toUpperCase() : s;
  }
  function decoderLabel(d) {
    if (!d) return 'Checking';
    if (d.hw === true) return 'Hardware' + (d.engine ? ', ' + d.engine.replace(/^(NVIDIA|AMD|Intel|Qualcomm|Apple|Arm) /, '') : '');
    if (d.hw === false) return 'Software' + (d.software ? ', ' + d.software : '');
    return 'Not reported';
  }

  function computeValues(view) {
    const m = view.m || {};
    const v = m.video || {};
    const a = m.audio || {};
    const n = m.net || {};
    const bw = m.bw || {};
    const t = m.transport || {};
    const sdp = m.sdp || {};
    const disp = m.display || {};
    const dec = view.decoder;
    const F = {};
    const put = (k, val, unit, level) => { F[k] = { v: val == null || val === '' ? '–' : String(val), u: unit || '', l: level || null }; };

    put('fps', f0(v.fps), 'fps', M.fpsLevel(v.fps, view.targetFps));
    put('res', v.width && v.height ? v.width + ' × ' + v.height : '–');
    put('bitrate', fMb(isNum(bw.videoBps) ? bw.videoBps : bw.downBps), 'Mb/s');
    put('down', fMb(bw.downBps), 'Mb/s');
    put('up', isNum(bw.upBps) && bw.upBps < 1e6 ? f0(bw.upBps / 1e3) : fMb(bw.upBps), isNum(bw.upBps) && bw.upBps < 1e6 ? 'kb/s' : 'Mb/s');
    put('ping', f0(n.rttMs), 'ms', M.levelOf('rtt', n.rttMs));
    put('jitter', f1(v.jitterMs), 'ms', M.levelOf('jitter', v.jitterMs));
    put('loss', fPct(v.lossPct), '%', M.levelOf('loss', v.lossPct));
    put('buffer', f0(v.bufferMs), 'ms', M.levelOf('buffer', v.bufferMs));
    put('decode', f1(v.decodeMs), 'ms', M.decodeLevel(v.decodeMs, v.fps));
    put('codec', M.codecShortLabel(v.codec));
    put('decoder', decoderLabel(dec), '', dec && dec.hw === false ? 'warn' : null);

    // full detail
    put('fpsDetail', isNum(v.fpsReceived) ? f0(v.fpsDecoded) + ' decoded, ' + f0(v.fpsReceived) + ' received' : f0(v.fps) + ' decoded');
    put('fpsDisplay', isNum(disp.fps) ? f1(disp.fps) + ' shown' + (isNum(disp.stutterPct) ? ', ' + fPct(disp.stutterPct) + ' % late' : '') : '–');
    put('pacing', isNum(v.frameJitterMs) ? f1(v.frameJitterMs) : '–', 'ms spread', M.levelOf('frameJitter', v.frameJitterMs));
    const freezeText = isNum(v.freezes) ? f0(v.freezes) + (v.freezes === 1 ? ' freeze' : ' freezes') + (isNum(v.freezeSec) && v.freezeSec > 0 ? ' (' + v.freezeSec.toFixed(1) + ' s)' : '') : '';
    put('drops', isNum(v.dropped) ? f0(v.dropped) + ' dropped' + (freezeText ? ', ' + freezeText : '') : '–', '', v.freezeDelta > 0 ? 'serious' : v.droppedDelta > 2 ? 'warn' : null);
    put('keyframes', isNum(v.keyframes) ? f0(v.keyframes) + (isNum(v.pli) ? ', ' + f0(v.pli) + ' requested' : '') : '–');
    put('qp', isNum(v.qp) ? f1(v.qp) : '–', v.codec && /264|HEVC/.test(v.codec.short) ? 'of 51' : (v.codec && v.codec.short === 'AV1' ? 'of 255' : 'of 127'));

    put('codecLong', M.codecLongLabel(v.codec));
    put('payload', v.codec ? 'PT ' + v.codec.pt + (v.codec.clockRate ? ', ' + Math.round(v.codec.clockRate / 1000) + ' kHz clock' : '') : '–');
    put('negotiated', sdp.video && sdp.video.codecs.length ? sdp.video.codecs.join(', ') : '–');
    put('serverCodecs', sdp.serverVideo && sdp.serverVideo.length ? sdp.serverVideo.join(', ') : '–', sdp.serverRole === 'answer' ? 'accepted from Edge' : sdp.serverRole === 'offer' ? 'offered' : '');
    put('edgeCodecs', Array.isArray(view.edgeCodecs) && view.edgeCodecs.length ? view.edgeCodecs.map(M.codecName).join(', ') : '–', view.edgeCodecs && view.edgeCodecs.indexOf('H265') < 0 ? 'H.265 off' : '');
    put('protection', sdp.video && sdp.video.protection.length ? sdp.video.protection.join(', ') : '–');
    put('congestion', sdp.video && sdp.video.congestion ? sdp.video.congestion + (sdp.video.playoutDelay ? ', playout delay' : '') : '–');
    put('fmtp', v.codec && v.codec.fmtp ? v.codec.fmtp : '–');

    const decUnit = dec && dec.source === 'capabilities' ? 'by capability test' : '';
    put('decType', dec ? (dec.hw === true ? 'Hardware' : dec.hw === false ? 'Software' + (dec.fellBack ? ' (fell back)' : '') : 'Not reported by Edge') : 'Checking', decUnit, dec && dec.hw === false ? 'warn' : null);
    put('engine', dec && dec.hw ? [dec.engine, dec.api].filter(Boolean).join(' via ') : dec && dec.software ? dec.software : '–');
    put('gpu', view.gpu ? view.gpu.model : 'Checking');
    put('impl', dec && dec.impl ? dec.impl : '–');
    put('processing', f1(v.processingMs), 'ms');

    put('audioCodec', a.codec ? [a.codec.short + (a.codec.clockRate ? ' ' + Math.round(a.codec.clockRate / 1000) + ' kHz' : ''), a.codec.profile.toLowerCase()].concat(a.codec.details).filter(Boolean).join(', ') : '–');
    put('audioBitrate', isNum(a.bps) ? f0(a.bps / 1000) : '–', 'kb/s');
    put('audioJitter', f1(a.jitterMs), 'ms');
    put('conceal', fPct(a.concealPct), '%', M.levelOf('conceal', a.concealPct));
    put('audioBuffer', f0(a.bufferMs), 'ms');

    const sess = view.session || {};
    put('downStats', isNum(sess.avgBps) ? fMb(sess.avgBps) + ' avg, ' + fMb(sess.peakBps) + ' peak' : '–', 'Mb/s');
    put('split', isNum(bw.videoBps) ? fMb(bw.videoBps) + ' video, ' + (isNum(bw.audioBps) ? f0(bw.audioBps / 1000) + ' kb/s audio' : 'no audio') : '–');
    const used = S.fmtBytes(sess.bytes);
    put('data', used[0], used[1]);
    const hour = S.fmtBytes(isNum(sess.avgBps) ? (sess.avgBps / 8) * 3600 : null);
    put('perHour', isNum(sess.avgBps) ? hour[0] : '–', hour[1] + ' an hour');
    put('avail', isNum(n.availInBps) ? fMb(n.availInBps) + ' down' : (isNum(n.availOutBps) ? fMb(n.availOutBps) + ' up' : '–'), 'Mb/s estimated');
    const up = m.up || {};
    put('input', isNum(up.inputRate) ? f0(up.inputRate) + ' msg/s' + (up.channels && up.channels.length ? ' on ' + up.channels.join(', ') : '') : 'No data channel');

    put('pingDetail', isNum(n.rttMs) ? f0(n.rttMs) + ' now, ' + f0(n.rttAvgMs) + ' avg' : '–', 'ms', M.levelOf('rtt', n.rttMs));
    put('lossDetail', isNum(v.lossPct) ? fPct(v.lossPct) + ' now, ' + fPct(v.lossTotalPct) + ' total' : '–', '%', M.levelOf('loss', v.lossPct));
    put('recovery', isNum(v.nackRate) ? f1(v.nackRate) + ' NACK, ' + f1(v.retransRate) + ' resent' + (isNum(v.fecRate) && v.fecRate > 0 ? ', ' + f1(v.fecRate) + ' FEC' : '') : '–', 'per s');
    put('route', routeLabel(n), '', n.localType === 'relay' || n.protocol === 'tcp' ? 'warn' : null);
    put('server', n.remoteAddr || '–');
    put('link', n.networkType && n.networkType !== 'unknown' ? (NET_TYPES[n.networkType] || n.networkType) : '–');
    put('crypto', [TLS[String(t.tls || '').toUpperCase()] || (t.tls ? 'DTLS' : ''), srtpLabel(t.srtp)].filter(Boolean).join(', ') || '–');

    const sm = view.smoothing || {};
    put('smoothing', sm.name ? sm.name + (isNum(sm.ms) ? ', ' + f0(sm.ms) + ' ms' : (sm.ms === null ? ', browser default' : '')) : '–', '', sm.unsupported ? 'warn' : null);
    put('codecPref', view.codecPref || 'Server choice');
    put('cap', view.capMbps > 0 ? view.capMbps + ' Mb/s requested' : 'Off');
    const pad = view.pad || {};
    put('pad', !pad.enabled ? 'Off' : pad.active ? 'On, ' + (view.padProfile || 'profile') + ', slot ' + (pad.index + 1) + (pad.mouse && !pad.locked ? ', click the game to aim' : '') : 'Waiting for a stream');
    return F;
  }

  // ------------------------------------------------------------------ charts
  function drawChart(canvas, cfg) {
    const dpr = (window.devicePixelRatio || 1) * (cfg.scale || 1);
    const W = cfg.w;
    const H = cfg.h;
    const pw = Math.round(W * dpr);
    const ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    let max = cfg.minMax || 1;
    for (const s of cfg.series) for (const p of s.points) if (isNum(p[1]) && p[1] > max) max = p[1];
    max = niceCeil(max * 1.05);
    const top = cfg.axis ? 11 : 6;
    const bottom = cfg.axis ? 1.5 : 6;
    const plotH = H - top - bottom;
    const right = 7;
    const y = (val) => top + plotH * (1 - Math.min(1, Math.max(0, val / max)));
    const x = (t) => (W - right) * (1 - (cfg.now - t) / cfg.windowMs);

    if (cfg.axis) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = C.grid;
      for (const frac of [0.5, 1]) {
        const yy = Math.round(y(max * frac)) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
      }
      ctx.strokeStyle = C.axis;
      const y0 = Math.round(y(0)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(W, y0); ctx.stroke();
      ctx.fillStyle = C.ink3;
      ctx.font = '9.5px Bahnschrift, "Segoe UI", sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(cfg.label(max), 1, y(max) - 1);
    }

    const ends = [];
    for (const s of cfg.series) {
      const pts = s.points.filter((p) => isNum(p[1]) && p[0] >= cfg.now - cfg.windowMs - 1500);
      if (!pts.length) continue;
      const runs = [];
      let run = [];
      for (let i = 0; i < pts.length; i++) {
        if (i > 0 && pts[i][0] - pts[i - 1][0] > cfg.gapMs) { runs.push(run); run = []; }
        run.push(pts[i]);
      }
      runs.push(run);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const r of runs) {
        if (r.length < 2) continue;
        if (s.fill) {
          ctx.beginPath();
          ctx.moveTo(x(r[0][0]), y(0));
          for (const p of r) ctx.lineTo(x(p[0]), y(p[1]));
          ctx.lineTo(x(r[r.length - 1][0]), y(0));
          ctx.closePath();
          ctx.fillStyle = hexA(s.color, 0.12);
          ctx.fill();
        }
        ctx.beginPath();
        r.forEach((p, i) => (i ? ctx.lineTo(x(p[0]), y(p[1])) : ctx.moveTo(x(p[0]), y(p[1]))));
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const last = pts[pts.length - 1];
      ends.push([x(last[0]), y(last[1]), s.color]);
    }
    for (const [ex, ey, color] of ends) {
      ctx.fillStyle = C.surface;
      ctx.beginPath(); ctx.arc(ex, ey, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(ex, ey, 4, 0, Math.PI * 2); ctx.fill();
    }
  }

  // ------------------------------------------------------------------ the overlay
  class Hud {
    constructor() {
      this.host = null;
      this.shadow = null;
      this.wrap = null;
      this.panel = null;
      this.toasts = null;
      this.mode = '';
      this.refs = {};
      this.settings = S.clone(S.DEFAULTS.hud);
      this.visible = false;
      this.moving = false;
      this.lastView = null;
      this.onFullscreen = () => this.raise();
    }

    ensureHost() {
      if (this.host && this.host.isConnected) return;
      if (!this.host) {
        const host = document.createElement('streampulse-overlay');
        host.setAttribute('role', 'region');
        host.setAttribute('aria-label', 'StreamPulse stream statistics');
        const imp = (k, v) => host.style.setProperty(k, v, 'important');
        imp('position', 'fixed'); imp('inset', 'auto'); imp('margin', '0'); imp('padding', '0'); imp('border', '0');
        imp('background', 'transparent'); imp('overflow', 'visible'); imp('z-index', '2147483647');
        imp('pointer-events', 'none'); imp('width', 'auto'); imp('height', 'auto'); imp('max-width', 'none');
        imp('max-height', 'none'); imp('display', 'block'); imp('color-scheme', 'dark'); imp('transform', 'none');
        if (typeof host.showPopover === 'function') host.setAttribute('popover', 'manual');
        this.shadow = host.attachShadow({ mode: 'closed' });
        const style = el('style');
        style.textContent = CSS;
        this.wrap = el('div', 'wrap');
        this.panel = el('div', 'panel');
        this.panel.hidden = true;
        this.toasts = el('div', 'toasts');
        this.wrap.append(this.panel, this.toasts);
        this.shadow.append(style, this.wrap);
        this.host = host;
        document.addEventListener('fullscreenchange', this.onFullscreen, true);
      }
      (document.documentElement || document.body || document).appendChild(this.host);
      this.applyPosition();
      this.raise();
    }

    // Re-enter the top layer so the overlay sits above a fullscreen game.
    raise() {
      const h = this.host;
      if (!h || !h.isConnected) return;
      if (typeof h.showPopover === 'function') {
        try {
          if (h.matches(':popover-open')) h.hidePopover();
          h.showPopover();
          return;
        } catch (e) { /* fall through */ }
      }
      const fs = document.fullscreenElement;
      const target = fs && !/^(VIDEO|CANVAS|IFRAME|IMG|EMBED|OBJECT)$/.test(fs.tagName) ? fs : document.documentElement;
      if (target && h.parentNode !== target) target.appendChild(h);
    }

    configure(hudSettings) {
      const prev = this.settings;
      this.settings = Object.assign({}, S.DEFAULTS.hud, hudSettings || {});
      if (!this.panel) return;
      this.panel.style.setProperty('--op', String(S.clamp(this.settings.opacity, 0.4, 1)));
      this.panel.style.setProperty('--scale', String(S.clamp(this.settings.scale, 0.6, 1.8)));
      if (!prev || prev.mode !== this.settings.mode) this.build(this.settings.mode);
      this.applyPosition();
      if (this.lastView && this.visible) this.render(this.lastView);
    }

    applyPosition() {
      if (!this.host) return;
      const s = this.settings;
      const st = this.host.style;
      const imp = (k, v) => st.setProperty(k, v, 'important');
      const pos = s.position || 'top-left';
      ['top', 'left', 'right', 'bottom'].forEach((k) => imp(k, 'auto'));
      if (pos === 'custom') {
        imp('left', Math.max(0, Math.round(s.x)) + 'px');
        imp('top', Math.max(0, Math.round(s.y)) + 'px');
      } else {
        imp(pos.indexOf('bottom') === 0 ? 'bottom' : 'top', '16px');
        imp(pos.indexOf('right') > 0 ? 'right' : 'left', '16px');
      }
      if (this.wrap) {
        this.wrap.classList.toggle('right', pos.indexOf('right') > 0);
        this.wrap.classList.toggle('bottom', pos.indexOf('bottom') === 0);
      }
    }

    show() {
      this.ensureHost();
      if (this.mode !== this.settings.mode) this.build(this.settings.mode);
      this.panel.hidden = false;
      this.visible = true;
    }
    hide() {
      if (this.panel) this.panel.hidden = true;
      this.visible = false;
      if (this.moving) this.endMove(false);
    }
    destroy() {
      document.removeEventListener('fullscreenchange', this.onFullscreen, true);
      if (this.host) this.host.remove();
      this.host = null;
      this.visible = false;
    }

    // ---------------------------------------------------------------- builders
    build(mode) {
      this.ensureHost();
      this.mode = S.HUD_MODES.indexOf(mode) >= 0 ? mode : 'compact';
      this.refs = {};
      const p = this.panel;
      p.textContent = '';
      p.className = 'panel ' + this.mode;
      if (this.mode === 'mini') this.buildMini(p);
      else if (this.mode === 'compact') this.buildCompact(p);
      else if (this.mode === 'full') this.buildFull(p);
      else this.buildGraphs(p);
      if (this.moving) this.addMoveBar();
    }

    val(key, cls) {
      const b = el('b', cls || 't', '–');
      const u = el('span', 'u');
      const s = el('i', 'st');
      this.refs[key] = { b, u, s };
      return [b, u, s];
    }
    row(dl, key, label, wrap) {
      const dt = el('dt', null, label);
      const dd = el('dd', wrap ? 'wrapv' : null);
      dd.append(...this.val(key));
      this.refs[key].row = [dt, dd];
      dl.append(dt, dd);
    }
    head(p, withCodec) {
      const h = el('div', 'head');
      const big = el('span', 'big', '–');
      const bu = el('span', 'bigu', 'fps');
      this.refs.fps = { b: big, u: null, s: null };
      const res = el('span', 'res', '');
      this.refs.res = { b: res, u: null, s: null };
      h.append(big, bu);
      if (withCodec) {
        const codec = el('span', 'codec', '');
        this.refs.codecHead = { b: codec, u: null, s: null };
        h.append(codec);
      }
      h.append(res);
      const grade = el('span', 'grade');
      grade.append(el('i'), el('span', null, ''));
      this.refs.grade = grade;
      h.append(grade);
      p.append(h);
    }
    chartBlock(p, key, name, series, w, h) {
      const title = el('div', 'chart-title');
      title.append(el('span', 'name', name));
      const keys = {};
      if (series.length > 1) {
        for (const s of series) {
          const k = el('span', 'key');
          const sw = el('i');
          sw.style.background = s.color;
          const v = el('b', null, '–');
          k.append(sw, el('span', 'muted', s.label), v);
          title.append(k);
          keys[s.id] = v;
        }
      } else {
        const v = el('b', null, '–');
        title.append(v);
        keys[series[0].id] = v;
      }
      const canvas = el('canvas');
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      p.append(title, canvas);
      this.refs['chart:' + key] = { canvas, keys, w, h, series };
    }
    budgetBlock(p) {
      const title = el('div', 'chart-title');
      title.append(el('span', 'name', 'Where the milliseconds go'));
      const bar = el('div', 'budget');
      const legend = el('div', 'budget-legend');
      const total = el('div', 'budget-total');
      const colors = { net: C.s1, buffer: C.s2, decode: C.s3, display: C.s4 };
      const parts = {};
      for (const [id, name] of [['net', 'Network'], ['buffer', 'Buffer'], ['decode', 'Decode'], ['display', 'Display']]) {
        const block = el('div');
        block.dataset.p = id;
        block.style.background = colors[id];
        const label = el('span');
        block.append(label);
        const item = el('span');
        const sw = el('i');
        sw.style.background = colors[id];
        const extra = el('span');
        item.append(sw, document.createTextNode(name), extra);
        bar.append(block);
        legend.append(item);
        parts[id] = { block, label, item, extra };
      }
      p.append(title, bar, legend, total);
      this.refs.budget = { bar, legend, total, parts };
    }

    buildMini(p) {
      const cell = (key, unitFirst) => {
        const c = el('span', 'cell');
        c.append(...this.val(key));
        if (unitFirst) c.prepend(el('span', 'u', unitFirst));
        p.append(c);
      };
      const g = el('span', 'cell');
      const grade = el('span', 'grade');
      grade.append(el('i'), el('span', null, ''));
      this.refs.grade = grade;
      g.append(grade);
      p.append(g);
      cell('fps');
      cell('ping');
      cell('bitrate');
      cell('loss');
      cell('codec');
    }

    buildCompact(p) {
      this.head(p, false);
      const canvas = el('canvas', 'ribbon');
      p.append(canvas);
      this.refs.ribbon = { canvas, w: 212, h: 30 };
      const dl = el('dl');
      this.row(dl, 'bitrate', 'Bitrate');
      this.row(dl, 'ping', 'Ping');
      this.row(dl, 'loss', 'Packet loss');
      this.row(dl, 'jitter', 'Jitter');
      this.row(dl, 'buffer', 'Buffer');
      this.row(dl, 'decode', 'Decode');
      this.row(dl, 'codec', 'Codec');
      this.row(dl, 'decoder', 'Decoder');
      p.append(dl);
    }

    buildFull(p) {
      this.head(p, true);
      const cols = el('div', 'cols');
      const left = el('div');
      const right = el('div');
      const section = (parent, title, rows) => {
        parent.append(el('h3', null, title));
        const dl = el('dl');
        for (const r of rows) this.row(dl, r[0], r[1], r[2]);
        parent.append(dl);
        return dl;
      };
      section(left, 'Video', [['res', 'Resolution'], ['fpsDetail', 'Frame rate'], ['fpsDisplay', 'On screen'], ['pacing', 'Frame pacing'], ['drops', 'Drops'], ['keyframes', 'Key frames'], ['qp', 'Quantizer']]);
      section(left, 'Codec', [['codecLong', 'Format', true], ['payload', 'Payload'], ['serverCodecs', 'Server', true], ['edgeCodecs', 'Edge', true],['protection', 'Loss repair', true], ['congestion', 'Rate control', true], ['fmtp', 'Parameters', true]]);
      section(left, 'Decoder', [['decType', 'Decoding'], ['engine', 'Engine', true], ['gpu', 'GPU', true], ['impl', 'Reported as', true], ['decode', 'Decode time'], ['processing', 'Arrival to decoded']]);
      section(left, 'Audio', [['audioCodec', 'Codec', true], ['audioBitrate', 'Bitrate'], ['audioJitter', 'Jitter'], ['conceal', 'Concealed'], ['audioBuffer', 'Buffer']]);

      right.append(el('h3', null, 'Bandwidth'));
      this.chartBlock(right, 'bw', 'Last ' + this.settings.graphSeconds + ' s', [{ id: 'down', label: 'Down', color: C.s1 }, { id: 'up', label: 'Up', color: C.s2 }], 272, 56);
      const bdl = el('dl');
      [['downStats', 'Session'], ['split', 'Split', true], ['data', 'Data used'], ['perHour', 'At this rate'], ['avail', 'Capacity'], ['input', 'Input', true]].forEach((r) => this.row(bdl, r[0], r[1], r[2]));
      right.append(bdl);
      section(right, 'Network', [['pingDetail', 'Ping'], ['jitter', 'Jitter'], ['lossDetail', 'Packet loss'], ['recovery', 'Recovery', true], ['route', 'Route', true], ['server', 'Server'], ['link', 'Link'], ['crypto', 'Encryption', true]]);
      right.append(el('h3', null, 'Latency'));
      this.budgetBlock(right);
      section(right, 'Controls', [['smoothing', 'Smoothing', true], ['codecPref', 'Codec'], ['cap', 'Bitrate'], ['pad', 'Controller', true]]);
      const pad = el('div', 'pad');
      const ls = el('span', 'stick');
      const lsd = el('i');
      ls.append(lsd);
      const rs = el('span', 'stick');
      const rsd = el('i');
      rs.append(rsd);
      const keys = el('span', 'keys');
      pad.append(ls, rs, keys);
      right.append(pad);
      this.refs.padviz = { pad, lsd, rsd, keys };
      right.append(el('h3', null, 'Tips'));
      const tips = el('div', 'tips');
      right.append(tips);
      this.refs.tips = tips;
      cols.append(left, right);
      p.append(cols);
    }

    buildGraphs(p) {
      this.head(p, false);
      this.chartBlock(p, 'bw', 'Bandwidth', [{ id: 'down', label: 'Down', color: C.s1 }, { id: 'up', label: 'Up', color: C.s2 }], 298, 84);
      const sr = el('div', 'statrow');
      const stat = (label) => {
        const s = el('span', null, label + ' ');
        const b = el('b', null, '–');
        s.append(b);
        sr.append(s);
        return b;
      };
      const avgB = stat('Average');
      const peakB = stat('Peak');
      const usedB = stat('Used');
      p.append(sr);
      this.refs.statrow = { avgB, peakB, usedB };
      this.chartBlock(p, 'net', 'Ping and jitter', [{ id: 'rtt', label: 'Ping', color: C.s1 }, { id: 'jit', label: 'Jitter', color: C.s2 }], 298, 58);
      this.chartBlock(p, 'fps', 'Frame rate', [{ id: 'fps', label: 'Frame rate', color: C.s1 }], 298, 46);
      this.budgetBlock(p);
    }

    // ---------------------------------------------------------------- updates
    setVal(key, f) {
      const r = this.refs[key];
      if (!r || !f) return;
      if (r.b && r.b.textContent !== f.v) r.b.textContent = f.v;
      if (r.u) { const u = f.v === '–' ? '' : f.u; if (r.u.textContent !== u) r.u.textContent = u; }
      if (r.s) { if (f.l) r.s.dataset.l = f.l; else delete r.s.dataset.l; }
      // Full detail drops rows the browser has nothing for, to keep the panel short.
      if (r.row && this.mode === 'full') {
        const hide = f.v === '–';
        r.row[0].hidden = hide;
        r.row[1].hidden = hide;
      }
    }

    // Shrink the panel when it would not fit the window (a 720p game, or a large size setting).
    fit() {
      if (!this.panel || !this.visible || this.panel.hidden) return;
      const rect = this.panel.getBoundingClientRect();
      if (!rect.height || !rect.width) return;
      const cur = this.fitScale || 1;
      const natH = rect.height / cur;
      const natW = rect.width / cur;
      let next = Math.min(1, (window.innerHeight - 28) / natH, (window.innerWidth - 28) / natW);
      next = Math.max(0.5, next);
      if (Math.abs(next - cur) > 0.015) {
        this.fitScale = next;
        this.panel.style.setProperty('--fit', next.toFixed(3));
      }
    }

    render(view) {
      this.lastView = view;
      if (!this.visible || !this.panel) return;
      const F = computeValues(view);
      for (const key of Object.keys(this.refs)) if (F[key]) this.setVal(key, F[key]);
      if (this.refs.codecHead) this.refs.codecHead.b.textContent = F.codec.v === '–' ? '' : F.codec.v;
      if (this.refs.res && this.mode !== 'full') this.refs.res.b.textContent = F.res.v === '–' ? '' : F.res.v;
      const g = this.refs.grade;
      if (g) {
        if (view.grade) { g.dataset.l = view.grade.level; g.lastChild.textContent = view.grade.letter; }
        else delete g.dataset.l;
      }
      const scale = S.clamp(this.settings.scale, 0.6, 1.8);
      const now = view.now || Date.now();
      const windowMs = S.clamp(this.settings.graphSeconds, 15, 600) * 1000;
      const hist = view.history || [];
      const gapMs = Math.max(2500, (this.settings.pollMs || 1000) * 2.5);
      const pts = (k, mul) => hist.map((h) => [h.t, isNum(h[k]) ? h[k] * (mul || 1) : null]);

      if (this.refs.ribbon) {
        const r = this.refs.ribbon;
        drawChart(r.canvas, { w: r.w, h: r.h, scale, now, windowMs, gapMs, axis: false, minMax: 2, label: () => '', series: [{ points: pts('down', 1e-6), color: C.s1, fill: true }] });
      }
      const bw = this.refs['chart:bw'];
      if (bw) {
        drawChart(bw.canvas, { w: bw.w, h: bw.h, scale, now, windowMs, gapMs, axis: true, minMax: 2, label: (v) => v + ' Mb/s', series: [{ points: pts('down', 1e-6), color: C.s1, fill: true }, { points: pts('up', 1e-6), color: C.s2, fill: false }] });
        bw.keys.down.textContent = F.down.v + ' Mb/s';
        bw.keys.up.textContent = F.up.v + ' ' + F.up.u;
      }
      const net = this.refs['chart:net'];
      if (net) {
        drawChart(net.canvas, { w: net.w, h: net.h, scale, now, windowMs, gapMs, axis: true, minMax: 20, label: (v) => v + ' ms', series: [{ points: pts('rtt'), color: C.s1 }, { points: pts('jitter'), color: C.s2 }] });
        net.keys.rtt.textContent = F.ping.v + ' ms';
        net.keys.jit.textContent = F.jitter.v + ' ms';
      }
      const fps = this.refs['chart:fps'];
      if (fps) {
        drawChart(fps.canvas, { w: fps.w, h: fps.h, scale, now, windowMs, gapMs, axis: true, minMax: 30, label: (v) => v + ' fps', series: [{ points: pts('fps'), color: C.s1 }] });
        fps.keys.fps.textContent = F.fps.v + ' fps';
      }
      if (this.refs.statrow) {
        const sess = view.session || {};
        this.refs.statrow.avgB.textContent = isNum(sess.avgBps) ? fMb(sess.avgBps) + ' Mb/s' : '–';
        this.refs.statrow.peakB.textContent = isNum(sess.peakBps) ? fMb(sess.peakBps) + ' Mb/s' : '–';
        this.refs.statrow.usedB.textContent = F.data.v + ' ' + F.data.u;
      }
      if (this.refs.budget) this.renderBudget(view.budget);
      if (this.refs.tips) this.renderTips(view.findings || []);
      if (this.refs.padviz) this.renderPad(view.pad);
      this.fit();
    }

    renderBudget(b) {
      const r = this.refs.budget;
      if (!b || !(b.total > 0)) {
        r.bar.style.display = 'none';
        r.legend.style.display = 'none';
        r.total.textContent = 'Waiting for timing data';
        return;
      }
      r.bar.style.display = '';
      r.legend.style.display = '';
      for (const part of b.parts) {
        const ref = r.parts[part.id];
        const ms = isNum(part.ms) ? Math.max(0, part.ms) : 0;
        ref.block.style.display = ms > 0 ? '' : 'none';
        ref.block.style.flex = ms + ' 1 0px';
        ref.item.style.display = ms > 0 ? '' : 'none';
        ref.label.textContent = String(Math.round(ms));
        ref.label.style.visibility = 'visible';
      }
      // A block too narrow for its number hands the number to the legend instead.
      for (const part of b.parts) {
        const ref = r.parts[part.id];
        const ms = isNum(part.ms) ? Math.round(Math.max(0, part.ms)) : 0;
        const fits = ref.label.offsetWidth + 8 <= ref.block.offsetWidth;
        ref.label.style.visibility = fits ? 'visible' : 'hidden';
        ref.extra.textContent = fits || !ms ? '' : ' ' + ms + ' ms';
      }
      r.total.textContent = '';
      r.total.append(el('b', null, '≈ ' + Math.round(b.total) + ' ms'), document.createTextNode(' from server to screen, before game encoding'));
    }

    renderTips(findings) {
      const t = this.refs.tips;
      t.textContent = '';
      const list = findings.slice(0, 2);
      if (!list.length) {
        const row = el('div', 'tip');
        const s = el('i', 'st');
        const p = el('p', null, 'Nothing to fix right now.');
        row.append(s, p);
        t.append(row);
        return;
      }
      for (const f of list) {
        const row = el('div', 'tip');
        const s = el('i', 'st');
        s.dataset.l = f.level;
        const p = el('p');
        p.append(el('b', null, f.title + '. '), document.createTextNode(f.body));
        row.append(s, p);
        t.append(row);
      }
    }

    renderPad(pad) {
      const r = this.refs.padviz;
      if (!pad || !pad.active) { r.pad.style.display = 'none'; return; }
      r.pad.style.display = '';
      const ax = pad.axes || [0, 0, 0, 0];
      r.lsd.style.transform = 'translate(' + (ax[0] * 6).toFixed(1) + 'px,' + (ax[1] * 6).toFixed(1) + 'px)';
      r.rsd.style.transform = 'translate(' + (ax[2] * 6).toFixed(1) + 'px,' + (ax[3] * 6).toFixed(1) + 'px)';
      const pressed = (pad.buttons || []).map((v, i) => (v > 0.5 ? PAD_NAMES[i] : null)).filter(Boolean);
      const text = pressed.join(' ');
      if (r.keys.dataset.t !== text) {
        r.keys.dataset.t = text;
        r.keys.textContent = '';
        for (const n of pressed) r.keys.append(el('span', null, n));
      }
    }

    // ---------------------------------------------------------------- toasts
    toast(text, ms) {
      this.ensureHost();
      const t = el('div', 'toast', text);
      this.toasts.append(t);
      while (this.toasts.children.length > 3) this.toasts.firstChild.remove();
      setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms || 2600);
      this.raise();
    }

    // ---------------------------------------------------------------- move mode
    startMove(onDone) {
      this.show();
      this.moving = true;
      this.onMoveDone = onDone;
      this.host.style.setProperty('pointer-events', 'auto', 'important');
      this.panel.classList.add('moving');
      this.addMoveBar();
      if (this.lastView) this.render(this.lastView);
      let drag = null;
      this.dragHandlers = {
        down: (e) => {
          if (e.button !== 0 || (e.target && e.target.tagName === 'BUTTON')) return;
          const rect = this.host.getBoundingClientRect();
          drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, id: e.pointerId };
          this.panel.setPointerCapture(e.pointerId);
          e.preventDefault();
        },
        move: (e) => {
          if (!drag) return;
          const rect = this.host.getBoundingClientRect();
          const x = S.clamp(e.clientX - drag.dx, 0, Math.max(0, window.innerWidth - rect.width));
          const y = S.clamp(e.clientY - drag.dy, 0, Math.max(0, window.innerHeight - rect.height));
          this.settings.position = 'custom';
          this.settings.x = Math.round(x);
          this.settings.y = Math.round(y);
          this.applyPosition();
        },
        up: () => { drag = null; },
        key: (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); this.endMove(true); } },
      };
      this.panel.addEventListener('pointerdown', this.dragHandlers.down);
      this.panel.addEventListener('pointermove', this.dragHandlers.move);
      this.panel.addEventListener('pointerup', this.dragHandlers.up);
      window.addEventListener('keydown', this.dragHandlers.key, true);
    }
    addMoveBar() {
      const bar = el('div', 'movebar');
      bar.append(el('span', null, 'Drag the overlay where you want it.'));
      const done = el('button', null, 'Done');
      done.type = 'button';
      done.addEventListener('click', () => this.endMove(true));
      bar.append(done);
      this.panel.prepend(bar);
      this.panel.classList.add('moving');
      setTimeout(() => { try { done.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 0);
    }
    endMove(save) {
      if (!this.moving) return;
      this.moving = false;
      this.host.style.setProperty('pointer-events', 'none', 'important');
      const h = this.dragHandlers;
      if (h) {
        this.panel.removeEventListener('pointerdown', h.down);
        this.panel.removeEventListener('pointermove', h.move);
        this.panel.removeEventListener('pointerup', h.up);
        window.removeEventListener('keydown', h.key, true);
      }
      this.build(this.mode);
      if (this.lastView) this.render(this.lastView);
      const cb = this.onMoveDone;
      this.onMoveDone = null;
      if (cb) cb(save ? { position: this.settings.position, x: this.settings.x, y: this.settings.y } : null);
    }
  }

  root.SPHud = { Hud, computeValues, drawChart };
})(typeof self !== 'undefined' ? self : this);
