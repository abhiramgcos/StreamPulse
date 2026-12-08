/* StreamPulse toolbar popup: live readings for the current tab and quick controls. */
(async function () {
  'use strict';
  const S = self.SP;
  const $ = (id) => document.getElementById(id);
  const COLORS = { net: '#338ced', buffer: '#e76624', decode: '#00a888', display: '#d28e05' };

  let settings = await S.loadSettings();
  // ?tab=<id> lets the popup be opened in a normal tab for a specific game tab.
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  let tabId = Number.isFinite(forced) && forced > 0 ? forced : null;
  if (!tabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab ? tab.id : null;
  }
  let site = '';
  chrome.runtime.sendMessage({ type: 'sp:refresh-shortcuts' }).catch(() => {});

  // ---------------------------------------------------------------- controls
  for (const id of S.SMOOTHING_ORDER) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = S.SMOOTHING[id].name;
    $('smoothing').append(o);
  }
  function fillProfiles() {
    const sel = $('profile');
    sel.textContent = '';
    for (const [id, p] of Object.entries(settings.remap.profiles)) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = p.name || id;
      sel.append(o);
    }
  }

  function reflect() {
    $('hudOn').checked = !!settings.hud.enabled;
    document.querySelectorAll('input[name="mode"]').forEach((r) => { r.checked = r.value === settings.hud.mode; });
    document.querySelectorAll('#corners button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pos === settings.hud.position)));
    $('smoothing').value = settings.net.smoothing;
    const p = S.SMOOTHING[settings.net.smoothing] || S.SMOOTHING.off;
    $('smoothHint').textContent = p.note;
    $('padOn').checked = !!settings.remap.enabled;
    fillProfiles();
    $('profile').value = settings.remap.profile;
    $('gameSite').checked = !!site && S.hostMatches(site, settings.sites.games);
    $('pauseSite').checked = !!site && S.hostMatches(site, settings.sites.paused);
    $('gameSite').disabled = !site;
    $('pauseSite').disabled = !site;
  }

  const save = (fn) => S.updateSettings((s) => { fn(s); return s; });
  $('hudOn').addEventListener('change', (e) => save((s) => { s.hud.enabled = e.target.checked; }));
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => save((s) => { s.hud.mode = r.value; s.hud.enabled = true; })));
  document.querySelectorAll('#corners button').forEach((b) => b.addEventListener('click', () => save((s) => { s.hud.position = b.dataset.pos; })));
  $('smoothing').addEventListener('change', (e) => save((s) => { s.net.smoothing = e.target.value; }));
  $('padOn').addEventListener('change', (e) => save((s) => { s.remap.enabled = e.target.checked; }));
  $('profile').addEventListener('change', (e) => save((s) => { s.remap.profile = e.target.value; }));

  function withoutHost(list) { return (list || []).filter((h) => !S.hostMatches(site, [h])); }
  $('gameSite').addEventListener('change', (e) => save((s) => {
    s.sites.games = withoutHost(s.sites.games);
    if (e.target.checked) s.sites.games.push(site);
  }));
  $('pauseSite').addEventListener('change', (e) => save((s) => {
    s.sites.paused = withoutHost(s.sites.paused);
    if (e.target.checked) s.sites.paused.push(site);
  }));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[S.SETTINGS_KEY]) {
      settings = S.deepMerge(S.DEFAULTS, changes[S.SETTINGS_KEY].newValue || {});
      reflect();
    }
  });

  async function ask(msg) {
    if (!tabId) return null;
    try { return await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }); } catch (e) { return null; }
  }

  $('move').addEventListener('click', async () => {
    const r = await ask({ type: 'sp:move' });
    if (r && r.ok) window.close();
    else note('Open a page with a stream first, then place the overlay.');
  });
  async function exportAs(format) {
    const r = await ask({ type: 'sp:export', format });
    if (!r) note('Nothing to export on this page.');
    else if (!r.ok) note(r.error);
    else note('Saved ' + r.rows + ' readings as ' + r.name + '.');
  }
  $('csv').addEventListener('click', () => exportAs('csv'));
  $('json').addEventListener('click', () => exportAs('json'));
  $('settings').addEventListener('click', () => { chrome.runtime.openOptionsPage(); window.close(); });

  let noteTimer = 0;
  function note(text) {
    $('note').textContent = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { $('note').textContent = ''; }, 6000);
  }

  // ---------------------------------------------------------------- readings
  function setLevel(el, level) { if (level && level !== 'good') el.dataset.l = level; else delete el.dataset.l; }

  function renderBudget(b) {
    const bar = $('budget');
    const legend = $('budgetLegend');
    bar.textContent = '';
    legend.textContent = '';
    if (!b || !(b.total > 0)) { $('budget').parentElement.hidden = true; return; }
    $('budget').parentElement.hidden = false;
    const total = document.createElement('b');
    total.textContent = '≈ ' + Math.round(b.total) + ' ms';
    legend.append(total, document.createTextNode(' from server to screen. '));
    for (const p of b.parts) {
      const ms = Number.isFinite(p.ms) ? Math.max(0, p.ms) : 0;
      if (!ms) continue;
      const seg = document.createElement('i');
      seg.style.flex = ms + ' 1 0px';
      seg.style.background = COLORS[p.id];
      bar.append(seg);
      const item = document.createElement('span');
      const key = document.createElement('i');
      key.className = 'legend-key';
      key.style.background = COLORS[p.id];
      item.append(key, document.createTextNode(p.name + ' ' + Math.round(ms)));
      legend.append(item);
    }
  }

  function render(s) {
    if (!s) {
      site = '';
      $('site').textContent = 'This page';
      $('statusText').textContent = 'Not available';
      $('status').firstElementChild.dataset.l = 'neutral';
      $('readings').hidden = true;
      $('empty').hidden = false;
      $('emptyText').textContent = 'StreamPulse cannot run on this page. Open your game in a normal Edge tab.';
      reflect();
      return;
    }
    if (site !== s.site) { site = s.site; reflect(); }
    $('site').textContent = s.site + (s.gameSite ? ', game site' : '');
    const shape = $('status').firstElementChild;
    if (s.paused) {
      $('statusText').textContent = 'Paused';
      shape.dataset.l = 'neutral';
    } else if (s.live) {
      $('statusText').textContent = s.grade ? 'Live, grade ' + s.grade.letter : 'Live';
      shape.dataset.l = s.grade ? s.grade.level : 'good';
    } else {
      $('statusText').textContent = s.hasPc ? 'Connecting' : 'No stream';
      shape.dataset.l = 'neutral';
    }
    const show = !!(s.live && s.values && !s.paused);
    $('readings').hidden = !show;
    $('empty').hidden = show;
    if (!show) {
      $('emptyText').textContent = s.paused
        ? 'StreamPulse is paused on this site. Turn off "Pause StreamPulse here" to measure streams again.'
        : 'Start a game stream in this tab. Readings appear here and on the overlay.';
      return;
    }
    const V = s.values;
    $('vFps').textContent = V.fps.v;
    setLevel($('lFps'), V.fps.l);
    $('vPing').textContent = V.ping.v;
    setLevel($('lPing'), V.ping.l);
    $('vRate').textContent = V.down.v;
    $('uRate').textContent = V.down.u + ' down';
    $('vLoss').textContent = V.loss.v;
    setLevel($('lLoss'), V.loss.l);
    $('fCodec').textContent = V.codecLong.v;
    $('fCodec').title = V.codecLong.v;
    $('fDecoder').textContent = V.decoder.v + (s.gpu && s.gpu.model ? ' on ' + s.gpu.model : '');
    $('fDecoder').title = $('fDecoder').textContent;
    $('fData').textContent = V.data.v === '–' ? '–' : V.data.v + ' ' + V.data.u + (V.perHour.v !== '–' ? ', about ' + V.perHour.v + ' ' + V.perHour.u : '');
    renderBudget(s.budget);
    const list = $('findings');
    list.textContent = '';
    for (const f of (s.findings || []).slice(0, 2)) {
      const li = document.createElement('li');
      const sh = document.createElement('i');
      sh.className = 'shape';
      sh.dataset.l = f.level;
      li.append(sh, document.createTextNode(f.title));
      li.title = f.body;
      list.append(li);
    }
  }

  reflect();
  async function refresh() { render(await ask({ type: 'sp:summary' })); }
  refresh();
  setInterval(refresh, 1000);
})();
