/* StreamPulse metrics engine.
   Turns raw getStats() snapshots into readable numbers: per-second rates, codec and
   decoder descriptions, a latency budget, a health grade and network diagnoses.
   Pure logic with no DOM access, loaded into the content script world. */
(function (root) {
  'use strict';

  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const avg = (a) => { const b = a.filter(isNum); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : null; };
  function percentile(arr, p) {
    const a = arr.filter(isNum).sort((x, y) => x - y);
    if (!a.length) return null;
    return a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))];
  }
  const uniq = (a) => Array.from(new Set(a));

  // ------------------------------------------------------------------ codecs
  const H264_PROFILES = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4', 44: 'CAVLC 4:4:4' };
  const PROFILE_ABBR = {
    'Constrained Baseline': 'CBP', Baseline: 'BP', 'Constrained High': 'CHP', 'High 10': 'Hi10',
    'Main 10': 'Main10', 'Profile 0, 8-bit': 'P0', 'Profile 2, 10-bit': 'P2', 'Profile 1, 8-bit 4:4:4': 'P1', 'Profile 3, 10-bit 4:4:4': 'P3',
  };

  function parseFmtp(line) {
    const o = {};
    if (!line) return o;
    String(line).split(';').forEach((kv) => {
      const i = kv.indexOf('=');
      if (i > 0) o[kv.slice(0, i).trim().toLowerCase()] = kv.slice(i + 1).trim();
      else if (kv.trim()) o[kv.trim().toLowerCase()] = '1';
    });
    return o;
  }

  function describeCodec(c) {
    if (!c || !c.mimeType) return null;
    const parts = String(c.mimeType).split('/');
    const raw = parts[1] || '?';
    const name = raw.toUpperCase();
    const f = parseFmtp(c.sdpFmtpLine);
    const d = {
      kind: parts[0], mime: c.mimeType, short: raw, family: '', profile: '', level: '', tier: '',
      pt: isNum(c.payloadType) ? c.payloadType : null, clockRate: c.clockRate || null,
      channels: c.channels || null, fmtp: c.sdpFmtpLine || '', details: [],
    };
    switch (name) {
      case 'H264': {
        d.short = 'H.264';
        d.family = 'AVC';
        const pli = f['profile-level-id'];
        if (pli && /^[0-9a-f]{6}$/i.test(pli)) {
          const idc = parseInt(pli.slice(0, 2), 16);
          const iop = parseInt(pli.slice(2, 4), 16);
          const lvl = parseInt(pli.slice(4, 6), 16);
          d.profile = H264_PROFILES[idc] || 'Profile ' + idc;
          if (idc === 66 && (iop & 0x40)) d.profile = 'Constrained Baseline';
          else if (idc === 100 && (iop & 0x0c) === 0x0c) d.profile = 'Constrained High';
          d.level = lvl === 9 || (lvl === 11 && (iop & 0x10)) ? '1b' : (lvl / 10).toFixed(1);
        }
        if (f['packetization-mode'] != null) d.details.push('packetization mode ' + f['packetization-mode']);
        break;
      }
      case 'H265':
      case 'HEVC': {
        d.short = 'HEVC';
        d.family = 'H.265';
        const pid = Number(f['profile-id'] || 1);
        d.profile = { 1: 'Main', 2: 'Main 10', 3: 'Main Still Picture', 4: 'Range Extensions' }[pid] || 'Profile ' + pid;
        if (f['level-id']) d.level = (Number(f['level-id']) / 30).toFixed(1);
        if (f['tier-flag'] != null) d.tier = Number(f['tier-flag']) ? 'High tier' : 'Main tier';
        break;
      }
      case 'AV1': {
        d.short = 'AV1';
        const p = Number(f.profile || 0);
        d.profile = ['Main', 'High', 'Professional'][p] || 'Profile ' + p;
        if (f['level-idx'] != null) {
          const li = Number(f['level-idx']);
          d.level = (2 + (li >> 2)) + '.' + (li & 3);
        }
        if (f.tier != null) d.tier = Number(f.tier) ? 'High tier' : 'Main tier';
        break;
      }
      case 'VP9': {
        d.short = 'VP9';
        const p = Number(f['profile-id'] || 0);
        d.profile = ['Profile 0, 8-bit', 'Profile 1, 8-bit 4:4:4', 'Profile 2, 10-bit', 'Profile 3, 10-bit 4:4:4'][p] || 'Profile ' + p;
        break;
      }
      case 'VP8':
        d.short = 'VP8';
        break;
      case 'OPUS':
        d.short = 'Opus';
        if (f.stereo === '1' || f['sprop-stereo'] === '1') d.profile = 'Stereo';
        if (f.useinbandfec === '1') d.details.push('in-band FEC');
        if (f.usedtx === '1') d.details.push('DTX');
        if (f.maxaveragebitrate) d.details.push('up to ' + Math.round(Number(f.maxaveragebitrate) / 1000) + ' kb/s');
        break;
      default:
        d.short = raw;
    }
    return d;
  }

  // "H.264 High 4.2" for tight spaces.
  function codecShortLabel(d) {
    if (!d) return '–';
    const prof = d.profile ? (PROFILE_ABBR[d.profile] || d.profile) : '';
    return [d.short, prof, d.level].filter(Boolean).join(' ');
  }
  // "H.264 (AVC), High profile, level 4.2"
  function codecLongLabel(d) {
    if (!d) return '–';
    const head = d.family ? d.short + ' (' + d.family + ')' : d.short;
    const bits = [head];
    if (d.profile && d.kind === 'video') bits.push(d.profile + (/profile/i.test(d.profile) ? '' : ' profile'));
    if (d.level) bits.push('level ' + d.level);
    if (d.tier) bits.push(d.tier.toLowerCase());
    return bits.join(', ');
  }

  // ------------------------------------------------------------------ decoder and GPU
  function parseGpu(vendor, renderer) {
    const r = String(renderer || '');
    const v = String(vendor || '');
    let model = r;
    let backend = '';
    const m = /^ANGLE \((.*)\)$/.exec(r);
    if (m) {
      const parts = m[1].split(', ');
      if (parts.length >= 3) { backend = parts[parts.length - 1]; model = parts.slice(1, -1).join(', '); }
      else if (parts.length === 2) model = parts[1];
      model = model.replace(/\s*\(0x[0-9a-f]+\)/gi, '').replace(/\s+Direct3D\d*.*$/i, '').replace(/\s+vs_\d_\d.*$/i, '').trim();
    }
    const all = (v + ' ' + r).toLowerCase();
    let id = '';
    if (/nvidia|geforce|quadro|\brtx\b/.test(all)) id = 'nvidia';
    else if (/\bamd\b|radeon|\bati\b/.test(all)) id = 'amd';
    else if (/intel/.test(all)) id = 'intel';
    else if (/qualcomm|adreno/.test(all)) id = 'qualcomm';
    else if (/apple/.test(all)) id = 'apple';
    else if (/mali|\barm\b/.test(all)) id = 'arm';
    const software = /swiftshader|basic render|llvmpipe|software/.test(all);
    return { vendor: id, model: model || r || 'Unknown GPU', backend, software, raw: r };
  }

  const ENGINES = {
    nvidia: 'NVIDIA NVDEC', amd: 'AMD VCN', intel: 'Intel Quick Sync', qualcomm: 'Qualcomm Adreno video',
    apple: 'Apple media engine', arm: 'Arm Mali video',
  };

  function classifyDecoder(impl, powerEfficient, gpu, mediaCapsEfficient) {
    const s = String(impl || '');
    const l = s.toLowerCase();
    let hw = null;
    let source = '';
    if (powerEfficient === true || powerEfficient === false) { hw = powerEfficient; source = 'stats'; }
    let api = '';
    if (/d3d11/.test(l)) api = 'Direct3D 11 video (DXVA)';
    else if (/dxva/.test(l)) api = 'DXVA';
    else if (/mediafoundation/.test(l)) api = 'Media Foundation';
    else if (/vaapi/.test(l)) api = 'VA-API';
    else if (/v4l2/.test(l)) api = 'V4L2';
    else if (/videotoolbox/.test(l)) api = 'VideoToolbox';
    else if (/mediacodec/.test(l)) api = 'MediaCodec';
    else if (/vdavideodecoder|gpu|mojo/.test(l)) api = 'GPU process decoder';
    const sw = [['dav1d', 'dav1d'], ['libaom', 'libaom'], ['libgav1', 'libgav1'], ['libvpx', 'libvpx'], ['ffmpeg', 'FFmpeg'], ['openh264', 'OpenH264']]
      .find((p) => l.indexOf(p[0]) >= 0);
    const fellBack = l.indexOf('fallback') >= 0;
    if (hw === null && s) {
      source = 'name';
      if (fellBack || (sw && !api)) hw = false;
      else if (api || l.indexOf('externaldecoder') >= 0) hw = true;
    }
    if (hw === null && (mediaCapsEfficient === true || mediaCapsEfficient === false)) { hw = mediaCapsEfficient; source = 'capabilities'; }
    if (gpu && gpu.software) hw = false;
    const engine = hw && gpu && gpu.vendor ? ENGINES[gpu.vendor] || '' : '';
    return { hw, source, api, engine, software: sw ? sw[1] : '', fellBack, impl: s };
  }

  // ------------------------------------------------------------------ SDP
  const EXT_NAMES = [
    [/transport-wide-cc/i, 'Transport-wide congestion control'],
    [/abs-send-time/i, 'Absolute send time'],
    [/playout-delay/i, 'Playout delay control'],
    [/abs-capture-time/i, 'Capture timestamps'],
    [/video-timing/i, 'Video timing'],
    [/color-space/i, 'Color space'],
    [/video-content-type/i, 'Content type'],
    [/dependency-descriptor/i, 'AV1 dependency descriptor'],
    [/video-layers-allocation/i, 'Layer allocation'],
    [/toffset/i, 'Transmission offset'],
    [/video-orientation/i, 'Orientation'],
    [/ssrc-audio-level/i, 'Audio level'],
    [/sdes:mid/i, 'Media ID'],
    [/rtp-stream-id/i, 'Stream ID'],
  ];
  function friendlyExt(uri) {
    for (const [re, name] of EXT_NAMES) if (re.test(uri)) return name;
    return '';
  }
  const PRETTY_CODEC = { h264: 'H.264', h265: 'H.265', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', opus: 'Opus' };
  // 'video/H265', 'H.265', 'HEVC', 'h265' -> 'H265', the ids the settings use.
  const codecId = (x) => String(x || '').toUpperCase().replace(/^VIDEO\//, '').replace(/[^A-Z0-9]/g, '').replace(/^HEVC$/, 'H265');
  const CODEC_NAME = { H264: 'H.264', H265: 'H.265', AV1: 'AV1', VP9: 'VP9', VP8: 'VP8' };
  const codecName = (id) => CODEC_NAME[codecId(id)] || String(id);

  // Video codecs this browser accepts in WebRTC, in its own order. H.265 appears only when
  // Edge was started with --enable-features=WebRtcAllowH265Receive.
  function receiveCodecs() {
    try {
      const caps = RTCRtpReceiver.getCapabilities('video');
      const ids = caps.codecs.map((c) => codecId(c.mimeType)).filter((id) => CODEC_NAME[id]);
      return ids.filter((id, i) => ids.indexOf(id) === i);
    } catch (e) { return null; }
  }
  const NON_MEDIA = /^(rtx|red|ulpfec|flexfec-03|flexfec|cn|telephone-event)$/i;

  function parseSdp(sdp) {
    if (!sdp || typeof sdp !== 'string') return null;
    const sections = sdp.split(/\r?\nm=/).slice(1).map((s) => 'm=' + s);
    const out = { video: null, audio: null, application: false };
    for (const sec of sections) {
      const kind = sec.slice(2, sec.indexOf(' '));
      if (kind === 'application') { out.application = true; continue; }
      if ((kind !== 'video' && kind !== 'audio') || out[kind]) continue;
      if (/^m=\w+ 0 /.test(sec)) continue; // rejected section
      const codecs = [];
      const rtpmap = /a=rtpmap:(\d+) ([^/\r\n]+)\/(\d+)/g;
      let m;
      while ((m = rtpmap.exec(sec))) codecs.push({ pt: Number(m[1]), name: m[2] });
      const ext = [];
      const extre = /a=extmap:\d+(?:\/\w+)? (\S+)/g;
      while ((m = extre.exec(sec))) ext.push(m[1]);
      const fb = [];
      const fbre = /a=rtcp-fb:(?:\d+|\*) ([^\r\n]+)/g;
      while ((m = fbre.exec(sec))) fb.push(m[1].trim());
      const bw = /\r?\nb=AS:(\d+)/.exec(sec);
      out[kind] = { codecs, ext, fb: uniq(fb), bandwidthKbps: bw ? Number(bw[1]) : null };
    }
    return out;
  }

  function summarizeSection(sec) {
    const media = sec.codecs.filter((c) => !NON_MEDIA.test(c.name));
    const has = (n) => sec.codecs.some((c) => c.name.toLowerCase() === n);
    const fbHas = (re) => sec.fb.some((f) => re.test(f));
    const protection = [];
    if (fbHas(/^nack$/i)) protection.push('NACK');
    if (has('rtx')) protection.push('RTX');
    if (has('red')) protection.push('RED');
    if (has('ulpfec')) protection.push('ULPFEC');
    if (has('flexfec-03') || has('flexfec')) protection.push('FlexFEC');
    if (fbHas(/^nack pli$/i)) protection.push('PLI');
    return {
      codecs: uniq(media.map((c) => PRETTY_CODEC[c.name.toLowerCase()] || c.name)),
      protection,
      congestion: fbHas(/transport-cc/i) ? 'Transport-wide CC' : (fbHas(/goog-remb/i) ? 'REMB' : ''),
      ext: uniq(sec.ext.map(friendlyExt).filter(Boolean)),
      playoutDelay: sec.ext.some((u) => /playout-delay/i.test(u)),
      bandwidthKbps: sec.bandwidthKbps,
    };
  }

  function parseSdpPair(s) {
    if (!s) return null;
    const localIsAnswer = /answer/.test(s.localType || '');
    const answer = localIsAnswer ? s.local : (/answer/.test(s.remoteType || '') ? s.remote : (s.remote || s.local));
    const offer = answer === s.local ? s.remote : s.local;
    const neg = parseSdp(answer);
    const off = parseSdp(offer);
    const loc = parseSdp(s.local);
    const rem = parseSdp(s.remote);
    return {
      role: localIsAnswer ? 'answerer' : 'offerer',
      // What the game server put in its own description: everything it can send when it made
      // the offer, or what it accepted from Edge's list when it answered.
      serverRole: /offer/.test(s.remoteType || '') ? 'offer' : /answer/.test(s.remoteType || '') ? 'answer' : '',
      serverVideo: rem && rem.video ? summarizeSection(rem.video).codecs : [],
      video: neg && neg.video ? summarizeSection(neg.video) : null,
      audio: neg && neg.audio ? summarizeSection(neg.audio) : null,
      offeredVideo: off && off.video ? summarizeSection(off.video).codecs : [],
      requestedKbps: loc && loc.video ? loc.video.bandwidthKbps : null,
      dataChannel: !!(neg && neg.application),
    };
  }

  // ------------------------------------------------------------------ per connection
  function processPc(st, e) {
    const reports = e.reports;
    const byId = new Map();
    for (const r of reports) if (r && typeof r.id === 'string') byId.set(r.id, r);
    const prev = st.prev;
    const delta = (r, k) => {
      const p = prev.get(r.id);
      if (!p || !isNum(r[k]) || !isNum(p[k])) return null;
      return r[k] - p[k];
    };
    const secs = (r) => {
      const p = prev.get(r.id);
      return p && isNum(r.timestamp) && isNum(p.timestamp) ? (r.timestamp - p.timestamp) / 1000 : 0;
    };
    const rate = (r, k) => {
      const t = secs(r);
      const d = delta(r, k);
      return t > 0 && d != null ? d / t : null;
    };
    const kindOf = (r) => r.kind || r.mediaType;
    const pick = (arr) => arr.reduce((best, r) => (!best || (r.bytesReceived || 0) > (best.bytesReceived || 0) ? r : best), null);
    const inbound = reports.filter((r) => r.type === 'inbound-rtp');
    const v = pick(inbound.filter((r) => kindOf(r) === 'video'));
    const a = pick(inbound.filter((r) => kindOf(r) === 'audio'));

    const out = { id: e.id, state: e.state, ice: e.ice, t0: e.t0, video: null, audio: null, net: {}, bw: {}, up: {}, jb: {}, transport: null, sdp: st.sdp };

    if (v) {
      const t = secs(v);
      const dBytes = delta(v, 'bytesReceived');
      const dHdr = delta(v, 'headerBytesReceived');
      const dDec = delta(v, 'framesDecoded');
      const dEmit = delta(v, 'jitterBufferEmittedCount');
      const dLost = delta(v, 'packetsLost');
      const dRecv = delta(v, 'packetsReceived');
      const per = (k, n) => { const d = delta(v, k); return n > 0 && d != null ? (d / n) * 1000 : null; };
      const lost = Math.max(0, v.packetsLost || 0);
      const vm = {
        bps: t > 0 && dBytes != null ? ((dBytes + (dHdr || 0)) * 8) / t : null,
        fps: isNum(v.framesPerSecond) ? v.framesPerSecond : (t > 0 && dDec != null ? dDec / t : null),
        fpsReceived: rate(v, 'framesReceived'),
        fpsDecoded: t > 0 && dDec != null ? dDec / t : null,
        width: v.frameWidth || null,
        height: v.frameHeight || null,
        decodeMs: per('totalDecodeTime', dDec),
        processingMs: per('totalProcessingDelay', dDec),
        assemblyMs: per('totalAssemblyTime', delta(v, 'framesAssembledFromMultiplePackets')),
        bufferMs: per('jitterBufferDelay', dEmit),
        bufferTargetMs: per('jitterBufferTargetDelay', dEmit),
        bufferMinMs: per('jitterBufferMinimumDelay', dEmit),
        qp: dDec > 0 && delta(v, 'qpSum') != null ? delta(v, 'qpSum') / dDec : null,
        jitterMs: isNum(v.jitter) ? v.jitter * 1000 : null,
        lossPct: dLost != null && dRecv != null && Math.max(0, dLost) + dRecv > 0 ? (Math.max(0, dLost) / (Math.max(0, dLost) + dRecv)) * 100 : null,
        lossTotalPct: (v.packetsReceived || 0) + lost > 0 ? (lost / ((v.packetsReceived || 0) + lost)) * 100 : null,
        dropped: isNum(v.framesDropped) ? v.framesDropped : null,
        droppedDelta: delta(v, 'framesDropped'),
        freezes: isNum(v.freezeCount) ? v.freezeCount : null,
        freezeDelta: delta(v, 'freezeCount'),
        freezeSec: isNum(v.totalFreezesDuration) ? v.totalFreezesDuration : null,
        pauses: isNum(v.pauseCount) ? v.pauseCount : null,
        keyframes: isNum(v.keyFramesDecoded) ? v.keyFramesDecoded : null,
        nackRate: rate(v, 'nackCount'),
        pliRate: rate(v, 'pliCount'),
        firRate: rate(v, 'firCount'),
        nack: v.nackCount, pli: v.pliCount,
        retransRate: rate(v, 'retransmittedPacketsReceived'),
        fecRate: rate(v, 'fecPacketsReceived'),
        decoderImpl: v.decoderImplementation || null,
        powerEfficient: typeof v.powerEfficientDecoder === 'boolean' ? v.powerEfficientDecoder : null,
        stalledMs: isNum(v.lastPacketReceivedTimestamp) && isNum(v.timestamp) ? Math.max(0, v.timestamp - v.lastPacketReceivedTimestamp) : null,
        codec: v.codecId ? describeCodec(byId.get(v.codecId)) : null,
        framesDecoded: v.framesDecoded,
        frameIntervalMs: null,
        frameJitterMs: null,
      };
      const s1 = delta(v, 'totalInterFrameDelay');
      const s2 = delta(v, 'totalSquaredInterFrameDelay');
      if (dDec > 1 && s1 != null && s2 != null) {
        const mean = s1 / dDec;
        vm.frameIntervalMs = mean * 1000;
        vm.frameJitterMs = Math.sqrt(Math.max(0, s2 / dDec - mean * mean)) * 1000;
      }
      out.video = vm;
    }

    if (a) {
      const t = secs(a);
      const dBytes = delta(a, 'bytesReceived');
      const dHdr = delta(a, 'headerBytesReceived');
      const dEmit = delta(a, 'jitterBufferEmittedCount');
      const dSamples = delta(a, 'totalSamplesReceived');
      const dConc = delta(a, 'concealedSamples');
      const dSilent = delta(a, 'silentConcealedSamples');
      const dIns = delta(a, 'insertedSamplesForDeceleration');
      const dRem = delta(a, 'removedSamplesForAcceleration');
      const dLost = delta(a, 'packetsLost');
      const dRecv = delta(a, 'packetsReceived');
      const dJb = delta(a, 'jitterBufferDelay');
      out.audio = {
        bps: t > 0 && dBytes != null ? ((dBytes + (dHdr || 0)) * 8) / t : null,
        jitterMs: isNum(a.jitter) ? a.jitter * 1000 : null,
        lossPct: dLost != null && dRecv != null && Math.max(0, dLost) + dRecv > 0 ? (Math.max(0, dLost) / (Math.max(0, dLost) + dRecv)) * 100 : null,
        concealPct: dSamples > 0 && dConc != null ? (Math.max(0, dConc - (dSilent || 0)) / dSamples) * 100 : null,
        stretchPct: dSamples > 0 && dIns != null && dRem != null ? ((dIns + dRem) / dSamples) * 100 : null,
        bufferMs: dEmit > 0 && dJb != null ? (dJb / dEmit) * 1000 : null,
        level: isNum(a.audioLevel) ? a.audioLevel : null,
        codec: a.codecId ? describeCodec(byId.get(a.codecId)) : null,
      };
    }

    const transports = reports.filter((r) => r.type === 'transport');
    let down = 0;
    let up = 0;
    let haveRate = false;
    let totalDown = 0;
    let totalUp = 0;
    for (const tr of transports) {
      const rd = rate(tr, 'bytesReceived');
      const ru = rate(tr, 'bytesSent');
      if (rd != null) { down += rd * 8; haveRate = true; }
      if (ru != null) up += ru * 8;
      totalDown += tr.bytesReceived || 0;
      totalUp += tr.bytesSent || 0;
    }
    out.bw = { downBps: haveRate ? down : null, upBps: haveRate ? up : null, totalDown, totalUp };
    const tr = transports.find((r) => r.selectedCandidatePairId) || transports[0];
    if (tr) {
      out.transport = {
        dtls: tr.dtlsState || '', cipher: tr.dtlsCipher || '', srtp: tr.srtpCipher || '', tls: tr.tlsVersion || '',
        role: tr.iceRole || '', pathChanges: isNum(tr.selectedCandidatePairChanges) ? tr.selectedCandidatePairChanges : null,
      };
    }

    const pair = reports.find((r) => r.type === 'candidate-pair');
    if (pair) {
      const lc = byId.get(pair.localCandidateId) || {};
      const rc = byId.get(pair.remoteCandidateId) || {};
      const addr = rc.address || rc.ip || '';
      out.net = {
        rttMs: isNum(pair.currentRoundTripTime) ? pair.currentRoundTripTime * 1000 : null,
        rttAvgMs: pair.responsesReceived > 0 && isNum(pair.totalRoundTripTime) ? (pair.totalRoundTripTime / pair.responsesReceived) * 1000 : null,
        availInBps: isNum(pair.availableIncomingBitrate) ? pair.availableIncomingBitrate : null,
        availOutBps: isNum(pair.availableOutgoingBitrate) ? pair.availableOutgoingBitrate : null,
        localType: lc.candidateType || '',
        remoteType: rc.candidateType || '',
        protocol: lc.protocol || rc.protocol || '',
        relayProtocol: lc.relayProtocol || '',
        networkType: lc.networkType || lc.networkAdapterType || '',
        vpn: lc.vpn === true,
        remoteAddr: addr ? addr + (rc.port ? ':' + rc.port : '') : '',
      };
    }
    if (!isNum(out.net.rttMs)) {
      const rir = reports.find((r) => r.type === 'remote-inbound-rtp' && isNum(r.roundTripTime));
      if (rir) out.net.rttMs = rir.roundTripTime * 1000;
    }
    if (out.video) out.net.lossPct = out.video.lossPct;

    let rtpUp = 0;
    let haveUp = false;
    for (const r of reports) {
      if (r.type !== 'outbound-rtp') continue;
      const d = rate(r, 'bytesSent');
      const h = rate(r, 'headerBytesSent');
      if (d != null) { rtpUp += (d + (h || 0)) * 8; haveUp = true; }
    }
    let dcOut = 0;
    let dcIn = 0;
    let msgs = 0;
    let haveDc = false;
    const labels = [];
    for (const r of reports) {
      if (r.type !== 'data-channel') continue;
      const o = rate(r, 'bytesSent');
      const i = rate(r, 'bytesReceived');
      const mm = rate(r, 'messagesSent');
      if (o != null) { dcOut += o * 8; haveDc = true; }
      if (i != null) dcIn += i * 8;
      if (mm != null) msgs += mm;
      if (r.label && r.state === 'open' && labels.length < 4) labels.push(String(r.label).slice(0, 24));
    }
    out.up = { rtpBps: haveUp ? rtpUp : null, dataOutBps: haveDc ? dcOut : null, dataInBps: haveDc ? dcIn : null, inputRate: haveDc ? msgs : null, channels: labels };

    const jb = Array.isArray(e.jb) ? e.jb : [];
    const jbOf = (k) => { const x = jb.find((j) => j && j.kind === k); return x && isNum(x.target) ? x.target : null; };
    out.jb = { video: jbOf('video'), audio: jbOf('audio') };

    st.prev = byId;
    return out;
  }

  class FrameStats {
    constructor() { this.pcs = new Map(); }

    ingest(payload) {
      const seen = new Set();
      const list = [];
      for (const e of (payload && payload.pcs) || []) {
        if (!e || typeof e.id !== 'string' || !Array.isArray(e.reports)) continue;
        seen.add(e.id);
        let st = this.pcs.get(e.id);
        if (!st) { st = { prev: new Map(), sdp: null }; this.pcs.set(e.id, st); }
        if (e.sdp) { try { st.sdp = parseSdpPair(e.sdp); } catch (err) { st.sdp = null; } }
        list.push(processPc(st, e));
      }
      for (const id of Array.from(this.pcs.keys())) if (!seen.has(id)) this.pcs.delete(id);
      return merge(list, payload || {});
    }
  }

  function merge(list, payload) {
    const score = (m) => (m && m.video ? (m.video.bps || 0) + 1 : 0);
    const primary = list.reduce((best, m) => (!best || score(m) > score(best) ? m : best), null);
    let down = 0;
    let up = 0;
    let have = false;
    let totalDown = 0;
    let totalUp = 0;
    for (const m of list) {
      if (m.bw.downBps != null) { down += m.bw.downBps; have = true; }
      if (m.bw.upBps != null) up += m.bw.upBps;
      totalDown += m.bw.totalDown || 0;
      totalUp += m.bw.totalUp || 0;
    }
    const live = list.some((m) => m.video && m.state === 'connected' && ((m.video.bps || 0) > 0 || (m.video.fps || 0) > 0));
    const audio = (primary && primary.audio) || (list.find((m) => m.audio) || {}).audio || null;
    return {
      at: payload.at || Date.now(),
      pcCount: list.length,
      live,
      state: primary ? primary.state : 'none',
      t0: primary ? primary.t0 : null,
      video: primary ? primary.video : null,
      audio,
      net: primary ? primary.net : {},
      transport: primary ? primary.transport : null,
      up: primary ? primary.up : {},
      jb: primary ? primary.jb : {},
      sdp: primary ? primary.sdp : null,
      bw: {
        downBps: have ? down : null,
        upBps: have ? up : null,
        totalDown,
        totalUp,
        videoBps: primary && primary.video ? primary.video.bps : null,
        audioBps: audio ? audio.bps : null,
      },
      caps: payload.caps || {},
      jbApplied: isNum(payload.jbMs) ? payload.jbMs : null,
    };
  }

  // ------------------------------------------------------------------ smoothing controller
  // Grows the jitter buffer quickly when jitter, loss or freezes appear and lets it
  // shrink by 5 ms a second once the link has been clean for a few seconds.
  class AdaptiveBuffer {
    constructor() { this.cur = 0; this.window = []; this.lastRaise = 0; this.lastDrop = 0; }
    reset() { this.cur = 0; this.window = []; }
    update(m, maxMs, now) {
      const v = m && m.video;
      if (!v) return this.cur;
      const j = isNum(v.jitterMs) ? v.jitterMs : 0;
      const fj = isNum(v.frameJitterMs) ? v.frameJitterMs : 0;
      this.window.push(Math.max(j, fj * 0.8));
      if (this.window.length > 10) this.window.shift();
      let want = (percentile(this.window, 0.9) || 0) * 2.5;
      if (isNum(v.lossPct) && v.lossPct > 1) want += 20;
      if (v.freezeDelta > 0) want += 40;
      want = Math.min(maxMs, Math.max(0, Math.round(want / 5) * 5));
      if (want > this.cur) { this.cur = want; this.lastRaise = now; }
      else if (want < this.cur && now - this.lastRaise > 4000 && now - this.lastDrop >= 900) {
        this.cur = Math.max(want, this.cur - 5);
        this.lastDrop = now;
      }
      return this.cur;
    }
  }

  // ------------------------------------------------------------------ health
  const LEVELS = ['good', 'warn', 'serious', 'critical'];
  const TH = {
    rtt: [40, 70, 110],
    loss: [0.5, 2, 5],
    jitter: [8, 20, 40],
    buffer: [60, 100, 170],
    frameJitter: [4, 8, 16],
    conceal: [1, 3, 8],
  };
  function levelOf(key, v) {
    const th = TH[key];
    if (!th || !isNum(v)) return null;
    return v < th[0] ? 'good' : v < th[1] ? 'warn' : v < th[2] ? 'serious' : 'critical';
  }
  function fpsLevel(fps, target) {
    if (!isNum(fps) || !isNum(target) || target <= 0) return null;
    const r = fps / target;
    return r >= 0.95 ? 'good' : r >= 0.85 ? 'warn' : r >= 0.6 ? 'serious' : 'critical';
  }
  function decodeLevel(ms, fps) {
    if (!isNum(ms) || !isNum(fps) || fps <= 0) return null;
    const r = ms / (1000 / fps);
    return r < 0.5 ? 'good' : r < 0.8 ? 'warn' : r < 1 ? 'serious' : 'critical';
  }
  // Snap the peak frame rate to the usual stream rates so "target" means something.
  function nominalFps(peak) {
    if (!isNum(peak) || peak <= 0) return null;
    const rates = [24, 30, 48, 50, 60, 72, 90, 100, 120, 144, 165, 240];
    return rates.reduce((best, r) => (Math.abs(r - peak) < Math.abs(best - peak) ? r : best), rates[0]);
  }

  function healthScore(m, targetFps) {
    const v = m && m.video;
    if (!v) return null;
    let s = 100;
    const loss = isNum(v.lossPct) ? v.lossPct : 0;
    s -= Math.min(35, loss * 12);
    if (isNum(v.jitterMs) && v.jitterMs > 4) s -= Math.min(15, (v.jitterMs - 4) * 1.2);
    const rtt = m.net && m.net.rttMs;
    if (isNum(rtt) && rtt > 30) s -= Math.min(20, (rtt - 30) * 0.25);
    if (isNum(v.fps) && isNum(targetFps) && targetFps > 0) {
      const r = v.fps / targetFps;
      if (r < 0.97) s -= Math.min(25, (0.97 - r) * 100);
    }
    if (v.freezeDelta > 0) s -= 15;
    if (isNum(v.decodeMs) && isNum(v.fps) && v.fps > 0 && v.decodeMs > (1000 / v.fps) * 0.8) s -= 10;
    if (isNum(v.frameJitterMs) && v.frameJitterMs > 8) s -= Math.min(10, v.frameJitterMs - 8);
    if (isNum(v.stalledMs) && v.stalledMs > 1000) s -= 40;
    return Math.max(0, Math.min(100, s));
  }
  function gradeOf(score) {
    if (!isNum(score)) return null;
    if (score >= 90) return { letter: 'A', level: 'good' };
    if (score >= 78) return { letter: 'B', level: 'good' };
    if (score >= 62) return { letter: 'C', level: 'warn' };
    if (score >= 45) return { letter: 'D', level: 'serious' };
    return { letter: 'F', level: 'critical' };
  }

  // Where the client-side milliseconds go, from packet arrival to the screen.
  function latencyBudget(m) {
    const v = m && m.video;
    if (!v) return null;
    const net = m.net && isNum(m.net.rttMs) ? m.net.rttMs / 2 : null;
    const buf = isNum(v.bufferMs) ? v.bufferMs : null;
    const dec = isNum(v.decodeMs) ? v.decodeMs : null;
    let disp = null;
    let measured = false;
    const pipeline = m.display && isNum(m.display.pipelineMs) ? m.display.pipelineMs : null;
    if (pipeline != null && buf != null && dec != null) { disp = Math.max(0, pipeline - buf - dec); measured = true; }
    else if (isNum(v.fps) && v.fps > 0) disp = 1000 / v.fps;
    const parts = [
      { id: 'net', name: 'Network', ms: net },
      { id: 'buffer', name: 'Buffer', ms: buf },
      { id: 'decode', name: 'Decode', ms: dec },
      { id: 'display', name: 'Display', ms: disp },
    ];
    const total = parts.reduce((s, p) => s + (isNum(p.ms) ? p.ms : 0), 0);
    return { parts, total, measuredDisplay: measured };
  }

  // ------------------------------------------------------------------ diagnosis
  // history: [{ t, rtt, jitter, loss, down, fps, freezes, pathChanges }] at about 1 Hz.
  function analyze(history, m, ctx) {
    const out = [];
    if (!m || !m.video) return out;
    const n = m.net || {};
    const v = m.video;
    const recent = history.slice(-10);
    const add = (level, id, title, body) => out.push({ level, id, title, body });

    if (n.protocol === 'tcp' || n.relayProtocol === 'tcp' || n.relayProtocol === 'tls') {
      add('serious', 'tcp', 'The stream runs over TCP', 'Every lost packet becomes a stall on TCP. Allow UDP for Edge in your firewall, antivirus or VPN.');
    }
    if (n.localType === 'relay' || n.remoteType === 'relay') {
      add('warn', 'relay', 'Traffic goes through a relay server', 'A TURN relay adds an extra hop. Turning on UPnP on the router or switching networks usually gives a direct path.');
    }
    if (n.vpn || /vpn/i.test(n.networkType || '')) {
      add('warn', 'vpn', 'A VPN is in the path', 'VPN tunnels add latency and jitter. Pause the VPN while you play.');
    }

    const rtts = history.map((h) => h.rtt).filter(isNum);
    if (rtts.length >= 30) {
      const base = percentile(rtts, 0.2);
      const spikeAt = history.filter((h) => isNum(h.rtt) && h.rtt > base + Math.max(25, base)).map((h) => h.t);
      const starts = spikeAt.filter((t, i) => i === 0 || t - spikeAt[i - 1] > 2500);
      if (starts.length >= 3) {
        const gaps = starts.slice(1).map((t, i) => t - starts[i]);
        const mean = avg(gaps);
        const sd = Math.sqrt(avg(gaps.map((g) => (g - mean) * (g - mean))));
        if (mean > 5000 && sd / mean < 0.25) {
          add('warn', 'periodic', 'Lag spike about every ' + Math.round(mean / 1000) + ' s', 'Regular spikes usually come from Wi-Fi background scans by location services, Wi-Fi analyzers or game launchers. A cable, or turning off location services, removes them.');
        } else if (starts.length >= 4) {
          add('warn', 'spikes', 'Ping spikes', 'Ping jumps well above its normal ' + Math.round(base) + ' ms now and then. Other devices on the network or a weak Wi-Fi signal are the usual cause.');
        }
      }
      const withBw = history.filter((h) => isNum(h.rtt) && isNum(h.down)).slice(-60);
      if (withBw.length >= 30) {
        const sorted = withBw.slice().sort((x, y) => x.down - y.down);
        const third = Math.floor(sorted.length / 3);
        const low = percentile(sorted.slice(0, third).map((h) => h.rtt), 0.5);
        const high = percentile(sorted.slice(-third).map((h) => h.rtt), 0.5);
        if (isNum(low) && isNum(high) && high > low * 1.5 && high - low > 15) {
          add('warn', 'bloat', 'Ping rises with bitrate', 'Your router queues packets when the stream runs at full speed (bufferbloat). Turn on SQM or Smart Queue on the router, or set a bitrate request in StreamPulse.');
        }
      }
    }

    const loss = avg(recent.map((h) => h.loss));
    if (isNum(loss) && loss > 1) {
      add(loss > 3 ? 'serious' : 'warn', 'loss', loss.toFixed(1) + ' % packet loss', 'Loss on Wi-Fi usually means interference or a weak signal. Move closer to the router, use 5 GHz or 6 GHz, or switch smoothing to Wi-Fi.');
    }
    const jit = avg(recent.map((h) => h.jitter));
    if (isNum(jit) && jit > 12 && ctx && ctx.smoothing === 'off') {
      add('warn', 'jitter', 'Packets arrive unevenly', 'Jitter is about ' + Math.round(jit) + ' ms. Wi-Fi smoothing trades a few milliseconds for steadier frames.');
    }
    if (ctx && ctx.decoder && ctx.decoder.hw === false) {
      add('warn', 'swdec', 'Software decoding', 'Your graphics card is not decoding this stream. Turn on "Use graphics acceleration when available" in edge://settings/system, or prefer a codec your GPU supports.');
    }
    if (isNum(v.decodeMs) && isNum(v.fps) && v.fps > 0 && v.decodeMs > 1000 / v.fps) {
      add('serious', 'slowdec', 'Decoding is slower than the frame rate', 'Each frame takes ' + v.decodeMs.toFixed(1) + ' ms to decode but arrives every ' + (1000 / v.fps).toFixed(1) + ' ms. Lower the stream resolution or prefer H.264.');
    }
    const last60 = history.slice(-60);
    if (last60.length > 2) {
      const fr = (last60[last60.length - 1].freezes || 0) - (last60[0].freezes || 0);
      if (fr > 0) add('serious', 'freeze', fr === 1 ? 'The picture froze once in the last minute' : 'The picture froze ' + fr + ' times in the last minute', 'Freezes follow bursts of loss or late frames. Smoothing helps with short bursts; a cable fixes most of them.');
      const pc = (last60[last60.length - 1].pathChanges || 0) - (last60[0].pathChanges || 0);
      if (pc > 0) add('warn', 'path', 'The network path changed', 'The connection switched routes mid-stream, usually Wi-Fi roaming between access points or a network change. Each switch can cause a hitch.');
    }
    if (isNum(v.stalledMs) && v.stalledMs > 1500) {
      add('critical', 'stall', 'No video packets for ' + (v.stalledMs / 1000).toFixed(1) + ' s', 'The stream has stalled. Check your connection; the service will usually reconnect on its own.');
    }
    codecFindings(m, ctx).forEach((f) => out.push(f));
    const order = { critical: 0, serious: 1, warn: 2, good: 3 };
    return out.sort((x, y) => order[x.level] - order[y.level]);
  }

  // Why the stream is not using the codec the user asked for, or could be using H.265.
  // ctx.codecPref is the preferred codec id ('auto' off game sites); ctx.edgeCodecs is receiveCodecs().
  function codecFindings(m, ctx) {
    const out = [];
    const v = m && m.video;
    const sdp = (m && m.sdp) || {};
    if (!v || !v.codec || !ctx) return out;
    const inUse = codecId(v.codec.mime);
    const pref = ctx.codecPref && ctx.codecPref !== 'auto' ? codecId(ctx.codecPref) : '';
    const edge = Array.isArray(ctx.edgeCodecs) ? ctx.edgeCodecs : null;
    const server = (sdp.serverVideo || []).map(codecId).filter((id) => CODEC_NAME[id]);
    const serverOffered = sdp.serverRole === 'offer';
    const list = (ids) => ids.map(codecName).join(', ').replace(/, ([^,]*)$/, ' and $1');
    const add = (id, title, body) => out.push({ level: 'warn', id, title, body });
    const h265Off = edge && edge.indexOf('H265') < 0 && inUse !== 'H265';
    if (h265Off && (pref === 'H265' || (!pref && serverOffered && server.indexOf('H265') >= 0))) {
      add('h265off', serverOffered && server.indexOf('H265') >= 0 ? 'The server can send H.265, but Edge has it turned off' : 'H.265 is turned off in Edge',
        'Edge only accepts H.265 in game streams when it starts with --enable-features=WebRtcAllowH265Receive. StreamPulse settings, Network, shows how.');
    } else if (pref && pref !== inUse) {
      if (serverOffered && server.length && server.indexOf(pref) < 0) {
        add('codecmissing', 'The server does not offer ' + codecName(pref), 'It offers ' + list(server) + ', so the stream uses ' + codecName(inUse) + '.');
      } else if (sdp.serverRole === 'answer') {
        add('codecpicked', 'The server picked ' + codecName(inUse), 'Edge asked for ' + codecName(pref) + ' first, but the server chose ' + codecName(inUse) + '. It may not send ' + codecName(pref) + ' to browsers.');
      } else {
        add('codecpending', codecName(pref) + ' is not in use yet', 'A new preferred codec applies when the next stream starts. Start the game again to use it.');
      }
    }
    return out;
  }

  root.SPMetrics = {
    isNum, avg, percentile,
    describeCodec, codecShortLabel, codecLongLabel, parseFmtp,
    parseGpu, classifyDecoder,
    parseSdp, parseSdpPair, codecId, codecName, receiveCodecs, codecFindings,
    FrameStats, AdaptiveBuffer,
    LEVELS, levelOf, fpsLevel, decodeLevel, nominalFps, healthScore, gradeOf, latencyBudget, analyze,
  };
})(typeof self !== 'undefined' ? self : this);
