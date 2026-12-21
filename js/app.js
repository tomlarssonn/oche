/* Oche app: screens, game flow, camera hookup, history and stats. */
(function () {
  'use strict';
  const O = window.Oche, V = window.OcheVision;
  const VERSION = '0.10.55';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n) => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const nf1 = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
  const df = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const colOf = (p, k) => COLORS[(p && p.c != null ? p.c : k) % 8];
  const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)', 'var(--c7)', 'var(--c8)'];
  const GAMES = {
    x01: { name: 'X01', desc: '501 or 301, legs and sets', type: 'x01' },
    atc: { name: 'Around the Clock', desc: '1 to 20, then the bull', type: 'atc' },
    killer: { name: 'Killer', desc: 'Win your number, then take lives', type: 'killer' },
    prec: { name: 'Precision', desc: 'Closest to a random target', type: 'prec' }
  };

  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('oche.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('oche.' + k, JSON.stringify(v)); return true; } catch (e) { toast('Could not save on this phone (storage full?)'); return false; } },
    del(k) { try { localStorage.removeItem('oche.' + k); } catch (e) { } }
  };
  let settings = Object.assign({ cal: null, lenSamples: [], pointSamples: [], thr: 14, minSize: 12, voice: true, awake: true, game: 'x01',
    opts: { doubleOut: true, doubleIn: false, legs: 1, sets: 0, bull: true, skip: false, lives: 3, trebles: false, ownHurts: true, start: 'double', hit: 'd', numbers: 'throw', x01start: 501, precT: true, precD: true, precB: true, precRounds: 10 },
    bull: true, useCam: false }, store.get('settings', {}));
  if (settings.opts && !settings.opts.hit) { settings.opts.hit = settings.opts.trebles ? 'dt' : 'd'; settings.opts.start = settings.opts.start || 'double'; settings.opts.numbers = settings.opts.numbers || 'throw'; }
  // 501 and 301 became one X01 game with a start-score setting; Precision added later
  if (settings.game === 'x501' || settings.game === 'x301') { settings.opts.x01start = settings.game === 'x301' ? 301 : 501; settings.game = 'x01'; }
  ['precT', 'precD', 'precB'].forEach(k => { if (settings.opts[k] == null) settings.opts[k] = true; });
  if (!settings.opts.x01start) settings.opts.x01start = 501; if (!settings.opts.precRounds) settings.opts.precRounds = 10;
  if (settings.thr === 26) settings.thr = 14;   // old default, before stabilisation
  let roster = store.get('roster', []);
  let history = store.get('history', []);
  const saveSettings = () => store.set('settings', settings);

  /* ---------- theme switch (from the Ink wash starter) ---------- */
  (function () {
    const root = document.documentElement, btns = $$('.seg.mode button');
    root.classList.add('js', 'no-anim');
    function apply(m) {
      root.setAttribute('data-mode', m);
      btns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
      $('.seg.mode').dataset.on = m === 'light' ? '1' : '0';
      $('meta[name=theme-color]').setAttribute('content', m === 'light' ? '#F2F5F9' : '#1B1B1B');
    }
    apply('dark');
    btns.forEach(b => b.addEventListener('click', () => apply(b.dataset.mode)));
    (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('no-anim'))));
  })();

  /* ---------- if something breaks, say so on screen (helps when testing on the phone) ---------- */
  window.addEventListener('error', e => { try { toast('Something went wrong: ' + (e.message || 'unknown error')); } catch (x) { } });

  /* ---------- small UI helpers ---------- */
  let ddSeq = 0;
  function dropdown(options, value, onChange) {
    const id = 'dd' + (++ddSeq), el = document.createElement('div');
    el.className = 'dd';
    const cur = options.find(o => String(o.v) === String(value)) || options[0];
    el.innerHTML = `<button type="button" class="input dd-btn" id="${id}" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-l"><span class="dd-val">${esc(cur.t)}</span><svg class="i dd-caret"><use href="#i-chevron-down"/></svg></button>
      <ul class="dd-list" id="${id}-l" role="listbox" aria-labelledby="${id}">${options.map((o, i) => `<li role="option" id="${id}-${i}" data-i="${i}" aria-selected="${o === cur}"><span>${esc(o.t)}</span></li>`).join('')}</ul>`;
    const btn = el.querySelector('.dd-btn'), val = el.querySelector('.dd-val'), opts = $$('[role=option]', el);
    let act = -1;
    const setActive = (i) => { opts.forEach((o, j) => o.classList.toggle('active', j === i)); act = i;
      if (i >= 0) btn.setAttribute('aria-activedescendant', opts[i].id); else btn.removeAttribute('aria-activedescendant'); };
    const isOpen = () => el.classList.contains('open');
    const open = () => { el.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); setActive(opts.findIndex(o => o.getAttribute('aria-selected') === 'true')); };
    const close = () => { el.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); setActive(-1); };
    const choose = (i) => { opts.forEach((o, j) => o.setAttribute('aria-selected', String(j === i))); val.textContent = options[i].t; close(); btn.focus(); onChange(options[i].v); };
    btn.addEventListener('click', () => isOpen() ? close() : open());
    opts.forEach((o, i) => { o.addEventListener('click', e => { e.stopPropagation(); choose(i); }); o.addEventListener('mousemove', () => { if (act !== i) setActive(i); }); });
    btn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!isOpen()) { open(); return; } setActive((act + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length); }
      else if ((e.key === 'Enter' || e.key === ' ') && isOpen()) { e.preventDefault(); if (act >= 0) choose(act); }
      else if (e.key === 'Escape' && isOpen()) { e.preventDefault(); close(); }
      else if (e.key === 'Tab' && isOpen()) close();
    });
    document.addEventListener('click', e => { if (!el.contains(e.target)) close(); });
    return el;
  }

  const toastEl = $('#toast');
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg;
    const b = toastEl.querySelector('button'); b.hidden = !undo; b.onclick = () => { toastEl.classList.remove('show'); undo && undo(); };
    toastEl.classList.add('show'); clearTimeout(toastEl._h);
    toastEl._h = setTimeout(() => toastEl.classList.remove('show'), undo ? 5000 : 2200);
  }
  const bannerEl = $('#banner');
  function banner(title, sub, kind) {
    bannerEl.querySelector('b').textContent = title; bannerEl.querySelector('small').textContent = sub || '';
    bannerEl.className = 'banner on' + (kind ? ' ' + kind : ''); clearTimeout(bannerEl._h);
    bannerEl._h = setTimeout(() => bannerEl.classList.remove('on'), 2600);
  }
  const scrim = $('#scrim'), sheet = $('#sheet');
  let sheetReturn = null;
  function openSheet(html, bind) {
    sheetReturn = document.activeElement; sheet.innerHTML = html; sheet.scrollTop = 0; scrim.classList.add('on'); scrim.dataset.opened = Date.now();
    bind && bind(sheet); const f = sheet.querySelector('button'); f && f.focus({ preventScroll: true });
    // the sheet starts at its top every time (it is reused: an earlier, longer sheet may have been scrolled), and if its
    // buttons still end up below the screen's edge (iOS toolbars), scroll them into view
    requestAnimationFrame(() => { sheet.scrollTop = 0; const btns = sheet.querySelectorAll('.row .btn'), last = btns[btns.length - 1];
      if (last && last.getBoundingClientRect().bottom > (window.visualViewport ? visualViewport.height : innerHeight) && sheet.scrollHeight <= sheet.clientHeight + 4) sheet.style.maxHeight = (window.visualViewport ? visualViewport.height : innerHeight) * 0.85 + 'px'; });
  }
  function closeSheet() { scrim.classList.remove('on'); if (sheetReturn && sheetReturn.focus) sheetReturn.focus({ preventScroll: true }); }
  // ignore the tail of the tap that opened the sheet (it would otherwise land on the backdrop and close it)
  scrim.addEventListener('click', e => { if (e.target === scrim && !scrim.dataset.lock && Date.now() - (+scrim.dataset.opened || 0) > 450) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && scrim.classList.contains('on') && !scrim.dataset.lock) closeSheet(); });

  /* Caller: a British male voice, a little slower and deeper, like a darts MC.
     iPhone voices: "Arthur" (best, a free download in Settings) or "Daniel" (built in). */
  const MALE = /arthur|daniel|oliver|malcolm|gordon|george|harry|james|thomas|rocko|reed|fred|aaron|alex\b|male/i;
  function englishVoices() {
    if (!('speechSynthesis' in window)) return [];
    return speechSynthesis.getVoices().filter(v => /^en[-_]/i.test(v.lang));
  }
  function pickVoice() {
    const vs = englishVoices(); if (!vs.length) return null;
    if (settings.voiceName) { const v = vs.find(x => x.name === settings.voiceName); if (v) return v; }
    const gb = vs.filter(v => /GB/i.test(v.lang));
    const rank = (v) => (/enhanced|premium/i.test(v.name) || v.localService === false ? 0 : 1) + (/arthur/i.test(v.name) ? -2 : 0);
    const male = (list) => list.filter(v => MALE.test(v.name)).sort((a, b) => rank(a) - rank(b))[0];
    return male(gb) || male(vs) || gb[0] || vs[0];
  }
  function speak(text, o) {
    if (!settings.voice || !('speechSynthesis' in window)) return;
    o = o || {};
    try {
      const u = new SpeechSynthesisUtterance(text), v = pickVoice();
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB';
      u.rate = o.rate || 0.92; u.pitch = o.pitch || 0.88;
      if (!o.queue) speechSynthesis.cancel(); speechSynthesis.speak(u);
    } catch (e) { }
  }
  // Scores the way a caller says them
  function callScore(t) {
    if (t === 180) speak('One hundred... and eighty!', { rate: 0.78, pitch: 0.85 });
    else if (t === 0) speak('No score');
    else if (t >= 100) speak(String(t), { rate: 0.86 });
    else speak(String(t));
  }
  if ('speechSynthesis' in window) speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', () => { if (view === 'camera') renderVoicePick(); });
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && settings.awake && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (play.phase !== 'setup' || (settings.role || 'solo') === 'camera')) keepAwake(true); });

  /* ---------- board drawing ---------- */
  function wedge(r0, r1, a0, a1) {
    const p = (r, a) => `${(r * Math.cos(a)).toFixed(2)} ${(-r * Math.sin(a)).toFixed(2)}`;
    return `M${p(r0, a0)}L${p(r1, a0)}A${r1} ${r1} 0 0 0 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 0 1 ${p(r0, a0)}Z`;
  }
  let boardBase = null;
  function boardSVG() {
    if (boardBase) return boardBase;
    const R = O.R; let s = `<circle r="226" fill="var(--seg-a)" stroke="var(--line)"/>`;
    O.ORDER.forEach((n, i) => {
      const c = (90 - i * 18) * Math.PI / 180, a0 = c - Math.PI / 20, a1 = c + Math.PI / 20, odd = i % 2;
      s += `<path d="${wedge(R.outer, R.tripleIn, a0, a1)}" fill="var(--seg-${odd ? 'b' : 'a'})"/>`;
      s += `<path d="${wedge(R.tripleIn, R.tripleOut, a0, a1)}" fill="var(--ring-${odd ? 'b' : 'a'})"/>`;
      s += `<path d="${wedge(R.tripleOut, R.doubleIn, a0, a1)}" fill="var(--seg-${odd ? 'b' : 'a'})"/>`;
      s += `<path d="${wedge(R.doubleIn, R.doubleOut, a0, a1)}" fill="var(--ring-${odd ? 'b' : 'a'})"/>`;
      s += `<text class="num" x="${(197 * Math.cos(c)).toFixed(1)}" y="${(-197 * Math.sin(c)).toFixed(1)}">${n}</text>`;
    });
    let w = '';
    for (let i = 0; i < 20; i++) { const a = (90 - 9 - i * 18) * Math.PI / 180; w += `M${(R.outer * Math.cos(a)).toFixed(2)} ${(-R.outer * Math.sin(a)).toFixed(2)}L${(R.doubleOut * Math.cos(a)).toFixed(2)} ${(-R.doubleOut * Math.sin(a)).toFixed(2)}`; }
    s += `<path d="${w}" stroke="var(--wire)" stroke-width=".8" fill="none"/>`;
    [R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut].forEach(r => { s += `<circle r="${r}" fill="none" stroke="var(--wire)" stroke-width=".8"/>`; });
    s += `<circle r="${R.outer}" fill="var(--ring-b)" stroke="var(--wire)" stroke-width=".8"/><circle r="${R.bull}" fill="var(--bull-in)" stroke="var(--wire)" stroke-width=".8"/>`;
    return (boardBase = s);
  }
  // marks: [{x,y,color,label,old,fresh,dist}]
  function drawBoard(host, marks, opts) {
    opts = opts || {};
    const vb = opts.zoom ? `-${opts.zoom} -${opts.zoom} ${opts.zoom * 2} ${opts.zoom * 2}` : '-230 -230 460 460';
    const k = opts.zoom ? opts.zoom / 230 : 1, r = 10 * k;
    const mk = marks.map(m => `<g class="mk${m.old ? ' old' : ''}${m.fresh ? ' fresh' : ''}"><circle cx="${m.x.toFixed(1)}" cy="${(-m.y).toFixed(1)}" r="${r.toFixed(2)}" fill="${m.color}" style="stroke-width:${1.6 * k}"/>${m.label ? `<text x="${m.x.toFixed(1)}" y="${(-m.y).toFixed(1)}" style="font-size:${11 * k}px">${m.label}</text>` : ''}${m.dist != null ? `<text class="dist" x="${m.x.toFixed(1)}" y="${(-m.y - r * 1.9).toFixed(1)}" style="font-size:${14 * k}px">${esc(m.dist)}</text>` : ''}</g>`).join('');
    host.innerHTML = `<svg class="board" viewBox="${vb}" role="img" aria-label="Dartboard. Tap where the dart landed."><g>${boardSVG()}</g>${opts.target ? targetPath(opts.target) : ''}${mk}</svg>`;
    const svg = host.firstChild;
    svg.addEventListener('click', e => {
      if (!opts.onTap) return;
      const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      opts.onTap(p.x, -p.y);
    });
  }
  const dartPos = (d) => (d.x != null ? { x: d.x, y: d.y } : O.pointFor(d));

  /* ---------- camera ---------- */
  // Device role: 'solo' (scores and films), 'board' (scoreboard, camera on another device), 'camera' (camera only)
  const LINK = window.OcheLink, ROLE = settings.role || 'solo', peerOpts = settings.peer || {};
  // Cameras: this device's own camera (unless it is only a scoreboard) plus cameras on other devices, by code.
  // With more than one, a Fusion combines their darts; otherwise it simply passes one camera through.
  const sources = [];
  if (ROLE === 'board') { sources.push(new LINK.RemoteVision(settings.linkCode, peerOpts)); if (settings.linkCode2) sources.push(new LINK.RemoteVision(settings.linkCode2, peerOpts)); }
  else { sources.push(new V.Vision()); if (ROLE === 'solo' && settings.linkCode2) sources.push(new LINK.RemoteVision(settings.linkCode2, peerOpts)); }
  const vision = ROLE === 'camera' ? sources[0] : new LINK.Fusion(sources);
  // this phone's own camera (for the picture size setting and readout)
  const localCam = sources.find(s => s instanceof V.Vision) || null;
  if (localCam) localCam.hiRes = settings.camRes === '4k';   // default HD (1920×1080): already 1.5× the detection picture
  function renderCamRes() {
    const el = $('#camRes'); if (!el) return;
    const v = localCam && localCam.video, w = v && v.videoWidth, h = v && v.videoHeight;
    const c = localCam && localCam.running && w && localCam.crop ? localCam.crop() : null, z = localCam && localCam.cal && localCam.cal.zoom;
    const zt = !z ? '' : z.native ? ` · camera zoom ${z.native.toFixed(1)}×` : ` · using ${Math.round(c ? c.w : 0)}×${Math.round(c ? c.h : 0)} around the board (${(1 / Math.max(z.w, z.h)).toFixed(1)}× zoom)`;
    el.textContent = !localCam ? 'Set on the camera phone' : localCam.running && w ? `${w}×${h} from the camera, detection at ${localCam.W}×${localCam.H}` + zt + (Math.max(c.w, c.h) <= Math.max(localCam.W, localCam.H) * 1.05 ? '' : `. ${(Math.max(c.w, c.h) / Math.max(localCam.W, localCam.H)).toFixed(1)}× more detail for close calls`) : 'Shown when the camera is on';
  }
  if (localCam) localCam.on('status', renderCamRes);
  // Zoom to the board: Find board zooms so the board just fits (the camera's own zoom where the phone offers it to
  // the browser, else only the board's part of the picture is used, at the camera's full size)
  { const box = $('#zoomDD'); if (box) box.appendChild(dropdown([{ v: 'on', t: 'On' }, { v: 'off', t: 'Off' }], settings.autoZoom === false ? 'off' : 'on', async v => {
      settings.autoZoom = v === 'on'; saveSettings();
      if (v === 'off') { cam.zoom = null; if (localCam && localCam.nativeZoom && localCam.nativeZoom()) await localCam.setNativeZoom(1); drawOverlay(); }
      toast(v === 'on' ? 'Zoom on — press Find board, then save' : 'Zoom off — press Find board again, then save'); })); }
  { const box = $('#camResDD'); if (box) box.appendChild(dropdown([{ v: 'hd', t: 'HD' }, { v: '4k', t: '4K' }], settings.camRes === '4k' ? '4k' : 'hd', async v => {
      settings.camRes = v; saveSettings(); if (!localCam) return; localCam.hiRes = v !== 'hd';
      if (localCam.running) { localCam.stop(); await localCam.start(); }
      renderCamRes(); toast(v === 'hd' ? 'Camera set to HD' : 'Camera set to 4K'); })); }
  const camConfigured = () => ROLE === 'board' ? !!settings.linkCode : !!settings.cal || !!settings.linkCode2;
  vision.thr = settings.thr; vision.minFrac = settings.minSize / 10000; vision.lenSamples = (settings.lenSamples || []).slice(); vision.pointSamples = (settings.pointSamples || []).slice();
  if (settings.cal) vision.setCalibration(settings.cal);
  let host = null;
  if (ROLE === 'camera') {
    if (!settings.camCode) { settings.camCode = LINK.newCode(); saveSettings(); }
    host = new LINK.CameraHost(vision, settings.camCode, peerOpts);
    host.on('cal', cal => { settings.cal = cal; saveSettings(); if (view === 'camera' && vision.running && !cam.edited) { cam.pts = cal.pts.map(p => p.slice()); cam.bullR = cal.bullR || null; drawOverlay(); renderStageMsg(); } });
    host.on('settings', m => { if (typeof m.thr === 'number') settings.thr = m.thr; if (typeof m.minFrac === 'number') settings.minSize = Math.round(m.minFrac * 10000); saveSettings(); });
    host.on('taken', () => { settings.camCode = LINK.newCode(); saveSettings(); location.reload(); });
    host.on('state', () => { renderRoleCard(); renderDim(); });
  }
  if (ROLE !== 'camera') {
    vision.on('cal', cal => { if (view === 'camera' && vision.remote && vision.video.videoWidth && cam.drag < 0 && !cam.edited) { cam.pts = cal.pts.map(p => p.slice()); drawOverlay(); renderStageMsg(); } });
    vision.on('link', () => { setPill(vision.status); renderRoleCard(); renderSetupCam(); if (view === 'camera' && vision.remote && vision.running) vision.setVideo(true); });
    sources.forEach((v, i) => { if (v.remote) v.video.addEventListener('loadedmetadata', () => { if (vision.ai !== i) return; if (view === 'camera') camReady(); else if (miniOn) drawOverlay($('#miniOv'), false); }); });
    sources.forEach(v => $('#camHolder').appendChild(v.video));
  } else $('#camHolder').appendChild(vision.video);
  const pill = $('#camPill');
  const PILL = { off: 'Camera off', ready: 'Camera ready', watching: 'Watching', moving: 'Movement', pull: 'Pull darts', blocked: 'View blocked',
    uncalibrated: 'Not calibrated', offline: 'Camera offline', nocamera: 'Camera not found', linking: 'Connecting…', nocode: 'No camera code', orientation: 'Rotate phone', moved: 'Camera moved', frozen: 'Picture frozen', denied: 'No camera access', unavailable: 'No camera', unsupported: 'No camera', hit: 'Dart found' };
  function setPill(s) { pill.dataset.s = s; pill.textContent = (PILL[s] || s) + (vision.count > 1 ? ` · ${vision.runningCount}/${vision.count}` : ''); }
  vision.on('status', s => { if (pill.dataset.s !== 'hit') setPill(s); renderStageMsg(); renderRoleCard(); renderDim(); if (play.phase === 'match') renderMatchState(); });
  pill.addEventListener('click', () => {
    if (play.phase === 'match') { toggleMiniCam(); return; }
    if (play.phase === 'setup') showView('camera');
  });
  vision.on('darts', darts => {
    setPill('hit'); clearTimeout(pill._h); pill._h = setTimeout(() => setPill(vision.status), 900);
    if (view === 'camera' && cam.testing) { cam.tips = cam.tips.concat(darts); renderReadout(); drawOverlay(); return; }
    if (!play.useCam) return;
    if (play.phase === 'bulloff') { boAdd(darts[0]); return; }
    if (play.phase === 'numthrow') { ntAdd(darts[0]); return; }
    if (play.phase === 'match') darts.forEach(d => matchAdd(d));
    const hid = darts.find(d => d.how === 'hidden' || d.how === 'behind');
    if (hid && play.phase === 'match') toast(`${O.label(hid)}? That dart was mostly hidden — check the score`);
  });
  // the camera's second look at a dart (a sharper, still picture about a second later) gave a different score
  vision.on('corrected', ({ vid, dart, revealed }) => {
    if (!dart || vid == null) return;
    if (view === 'camera' && cam.testing) { const k = cam.tips.findIndex(t => t.vid === vid); if (k >= 0) { cam.tips[k] = dart; renderReadout(); drawOverlay(); } return; }
    if (!play.useCam || play.phase !== 'match') return;
    const g = play.game; if (!g || g.finished) return;
    const i = g.darts.findIndex(d => d.vid === vid && d.src === 'cam'); if (i < 0) return;   // changed by hand since: leave it
    if (O.replay(g).over) return;
    const old = g.darts[i];
    g.darts[i] = Object.assign({}, dart, { src: 'cam', vid, firstLabel: old.firstLabel || O.label(old) });
    const S = O.replay(g);
    toast(revealed ? `Hidden dart seen: ${O.label(old)} → ${O.label(dart)}` : `Second look: ${O.label(old)} → ${O.label(dart)}`);
    if (revealed) speak('Score corrected');
    if (S.over) finishMatch(S);
    persist(); renderMatch();
  });
  vision.on('cleared', () => {
    if (view === 'camera' && cam.testing) { cam.tips = []; renderReadout(); drawOverlay(); }
    if (!play.useCam) return;
    if (play.phase === 'bulloff') { play.boWait = false; renderBullOff(); return; }
    if (play.phase === 'numthrow') { play.boWait = false; renderNumThrow(); return; }
    if (play.phase === 'match') onCleared();
  });

  // Moves the one <video> element between the hidden holder, the camera tab and the in-game preview.
  function mountVideo(host) {
    if (vision.video.parentNode !== host) { host.insertBefore(vision.video, host.firstChild); vision.video.play().catch(() => { }); }
  }

  /* ---------- views ---------- */
  let view = 'play';
  function showView(v) {
    view = v;
    $$('.tabbar button').forEach(b => { if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    ['play', 'history', 'stats', 'camera'].forEach(n => { $('#v-' + n).hidden = n !== v; });
    if (v === 'camera') enterCamera(); else leaveCamera();
    if (v === 'history') renderHistory();
    if (v === 'stats') renderStats();
    if (v === 'play') renderSetup();
    window.scrollTo(0, 0);
  }
  $$('.tabbar button').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));

  /* ======================= SETUP ======================= */
  const play = { phase: 'setup', game: null, bo: null, useCam: false, waiting: false, sel: -1, fresh: -1, boWait: false };
  let picked = [];   // roster ids chosen for the next game, in order
  let rosterEdit = false;

  function renderSetup() {
    // resume
    let cur = store.get('current', null); const rb = $('#resumeBox');
    // a game that was already won (left behind by older versions) is in history: nothing to resume
    if (cur && cur.game && cur.phase === 'match') { let over = !!cur.game.finished; try { over = over || O.replay(cur.game).over; } catch (e) { } if (over) { store.del('current'); cur = null; } }
    if (cur && cur.game && play.phase === 'setup') {
      rb.hidden = false;
      rb.innerHTML = `<div class="notice ok" style="margin:0"><svg class="i"><use href="#i-circle-info"/></svg><div style="flex:1;min-width:0"><b>Game in progress</b><span>${esc(gameTitle(cur.game))} · ${esc(cur.game.players.map(p => p.name).join(', '))}</span></div></div>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="resume" type="button">Resume</button><button class="btn ghost" id="discard" type="button">Discard</button></div>`;
      $('#resume').onclick = () => resume(cur);
      $('#discard').onclick = () => { store.del('current'); renderSetup(); toast('Game discarded', () => { store.set('current', cur); renderSetup(); }); };
    } else rb.hidden = true;

    $('#gameTiles').innerHTML = Object.entries(GAMES).map(([k, g]) => `<button class="tile" type="button" data-g="${k}" aria-pressed="${settings.game === k}"><b>${g.name}</b><small>${g.desc}</small></button>`).join('');
    $$('#gameTiles .tile').forEach(t => t.onclick = () => { settings.game = t.dataset.g; saveSettings(); renderSetup(); });
    renderRules(); renderPlayers();
    $('#optBull').checked = settings.bull;
    $('#optBull').closest('.opt').hidden = GAMES[settings.game].type === 'killer';   // Killer decides numbers by throwing instead
    renderSetupCam();
    $('#startErr').hidden = true;
    $('#setupVer').textContent = `Oche ${VERSION}`;
  }
  function renderSetupCam() {
    const camOk = camConfigured();
    $('#optCam').disabled = !camOk; $('#optCam').checked = camOk && settings.useCam;
    $('#camHint').textContent = ROLE === 'board' ? (settings.linkCode ? `Uses the camera device (code ${settings.linkCode})` : 'Connect a camera device in the Camera tab first')
      : camOk ? 'Darts are found and scored automatically' : 'Calibrate it in the Camera tab first';
  }
  function renderRules() {
    if (!GAMES[settings.game]) settings.game = 'x01';
    const g = GAMES[settings.game], o = settings.opts, box = $('#ruleOpts'); box.innerHTML = '';
    const tgl = (key, label, help) => { const r = document.createElement('div'); r.className = 'opt';
      r.innerHTML = `<div>${label}<small>${help}</small></div><input type="checkbox" class="tgl" aria-label="${esc(label)}"${o[key] ? ' checked' : ''}>`;
      r.querySelector('input').onchange = e => { o[key] = e.target.checked; saveSettings(); }; box.appendChild(r); };
    const dd = (key, label, help, options, wide, after) => { const r = document.createElement('div'); r.className = 'opt';
      r.innerHTML = `<div>${label}<small>${help}</small></div>`; const el = dropdown(options, o[key], v => { o[key] = v; saveSettings(); if (after) after(); });
      if (wide) el.classList.add('wide'); r.appendChild(el); box.appendChild(r); };
    if (g.type === 'x01') {
      dd('x01start', 'Start score', 'Each player counts down from this', [{ v: 501, t: '501' }, { v: 301, t: '301' }]);
      tgl('doubleOut', 'Double out', 'Finish on a double or the bull');
      tgl('doubleIn', 'Double in', 'Scoring starts with a double');
      dd('legs', 'Legs', 'Legs needed to win' + (o.sets ? ' a set' : ''), [1, 2, 3, 4, 5, 6, 7].map(n => ({ v: n, t: n === 1 ? '1 leg' : `First to ${n}` })));
      dd('sets', 'Sets', 'Play sets of legs', [0, 2, 3, 4, 5].map(n => ({ v: n, t: n ? `First to ${n}` : 'No sets' })));
    } else if (g.type === 'prec') {
      const kinds = () => { if (!o.precT && !o.precD && !o.precB) { o.precT = true; saveSettings(); renderRules(); toast('At least one kind of target is needed'); } };
      [['precT', 'Trebles', 'T1 to T20'], ['precD', 'Doubles', 'D1 to D20'], ['precB', 'Bull', 'The bullseye']].forEach(([k, l, h]) => {
        tgl(k, l, h); box.lastChild.querySelector('input').addEventListener('change', kinds); });
      dd('precRounds', 'Rounds', 'Hit = 0 mm, off the board = 100 mm', [5, 10, 15].map(n => ({ v: n, t: `${n} rounds` })), true);
    } else if (g.type === 'atc') {
      tgl('bull', 'Finish on the bull', 'After 20, hit the bull to win');
      tgl('skip', 'Doubles and trebles skip ahead', 'A double moves you on 2 numbers, a treble 3');
    } else {
      dd('numbers', 'Numbers', 'One dart each with your other hand. Miss, bull or a taken number: throw again', [{ v: 'throw', t: 'Other hand' }, { v: 'random', t: 'Random' }], true);
      dd('start', 'Start', o.start === 'count' ? 'Hit your own number to count up to your lives (single 1, double 2, treble 3), then you are a killer' : 'Hit your own double once to become a killer',
        [{ v: 'double', t: 'Own double' }, { v: 'count', t: 'Count up' }], true, renderRules);
      dd('lives', 'Lives', o.start === 'count' ? 'Each player has this many — and counts up to it' : 'Each player starts with', [3, 4, 5].map(n => ({ v: n, t: `${n} lives` })), true);
      dd('hit', 'Take lives with', o.hit === 'any' ? 'Any hit on their number: single 1, double 2, treble 3 lives' : 'A hit on their number takes one life', [{ v: 'd', t: 'Doubles' }, { v: 'dt', t: 'Doubles, trebles' }, { v: 'any', t: 'Any hit' }], true, renderRules);
      tgl('ownHurts', 'Hitting your own number costs a life', 'Once you are a killer, by the same rule');
    }
  }
  function renderPlayers() {
    picked = picked.filter(id => roster.some(p => p.id === id));
    const r = $('#roster');
    r.innerHTML = roster.length ? roster.map(p => `<button class="chip" type="button" data-id="${p.id}" aria-pressed="${picked.includes(p.id)}" title="${esc(p.name)}"><span>${esc(p.name)}</span>${rosterEdit ? `<svg class="i x" aria-label="Delete"><use href="#i-close"/></svg>` : ''}</button>`).join('')
      : '<p class="empty" style="padding:4px 0;margin:0;text-align:left">No players yet — add the first one below</p>';
    r.classList.toggle('editing', rosterEdit);
    $('#editNote').hidden = !rosterEdit;
    const eb = $('#editRoster'); eb.hidden = !roster.length; eb.textContent = rosterEdit ? 'Done' : 'Edit list'; eb.setAttribute('aria-pressed', String(rosterEdit));
    $('#addForm').hidden = rosterEdit;
    $$('#roster .chip[data-id]').forEach(c => c.onclick = () => {
      const id = c.dataset.id;
      if (rosterEdit) { const p = roster.find(x => x.id === id), i = roster.indexOf(p); roster.splice(i, 1); store.set('roster', roster); renderPlayers();
        toast(`${p.name} removed`, () => { roster.splice(i, 0, p); store.set('roster', roster); renderPlayers(); }); return; }
      if (picked.includes(id)) picked = picked.filter(x => x !== id);
      else if (picked.length < 8) picked.push(id); else toast('8 players at most');
      renderPlayers();
    });

    const ol = $('#order');
    ol.innerHTML = picked.map((id, i) => { const p = roster.find(x => x.id === id);
      return `<li><i class="dot" style="background:${COLORS[i]}"></i><span title="${esc(p.name)}">${esc(p.name)}</span>${i ? `<button class="btn ghost icon" type="button" data-up="${i}" aria-label="Move ${esc(p.name)} up"><svg class="i" style="transform:rotate(90deg)"><use href="#i-chevron-left"/></svg></button>` : ''}<button class="btn ghost icon" type="button" data-rm="${id}" aria-label="Take ${esc(p.name)} out"><svg class="i"><use href="#i-close"/></svg></button></li>`; }).join('');
    $$('[data-rm]', ol).forEach(b => b.onclick = () => { picked = picked.filter(x => x !== b.dataset.rm); renderPlayers(); });
    $$('[data-up]', ol).forEach(b => b.onclick = () => { const i = +b.dataset.up; [picked[i - 1], picked[i]] = [picked[i], picked[i - 1]]; renderPlayers(); });
    $('#pcount').textContent = picked.length ? `${picked.length} playing` : '';
  }
  $('#editRoster').addEventListener('click', () => { rosterEdit = !rosterEdit; renderPlayers(); });

  $('#addForm').addEventListener('submit', e => {
    e.preventDefault();
    const inp = $('#newName'), name = inp.value.trim().replace(/\s+/g, ' ');
    if (!name) { inp.focus(); return; }
    let p = roster.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!p) { p = { id: uid(), name }; roster.push(p); store.set('roster', roster); }
    if (!picked.includes(p.id) && picked.length < 8) picked.push(p.id);
    inp.value = ''; renderPlayers();
  });
  $('#optBull').onchange = e => { settings.bull = e.target.checked; saveSettings(); };
  $('#optCam').onchange = e => { settings.useCam = e.target.checked; saveSettings(); };

  function gameTitle(g) {
    if (g.type === 'prec') return `Precision · ${(g.opts.targets || []).length || g.opts.rounds} rounds`;
    if (g.type === 'x01') return `${g.opts.start}` + (g.opts.sets ? ` · first to ${g.opts.sets} sets` : g.opts.legs > 1 ? ` · first to ${g.opts.legs} legs` : '');
    return g.type === 'atc' ? 'Around the Clock' : 'Killer' + (g.opts && g.opts.start === 'count' ? ' · count up' : '');
  }

  function setupError(msg) { const n = $('#startErr'); n.hidden = !msg; if (msg) n.querySelector('span').textContent = msg; }
  $('#startBtn').addEventListener('click', async () => {
    const g = GAMES[settings.game];
    if (!picked.length) return setupError('Add or pick at least one player.');
    if (g.type === 'killer' && picked.length < 2) return setupError('Killer needs at least two players.');
    const players = picked.map((id, i) => ({ id, name: roster.find(p => p.id === id).name, c: i }));
    const so = settings.opts;
    const opts = g.type === 'prec' ? { kinds: { t: !!so.precT, d: !!so.precD, b: !!so.precB }, rounds: so.precRounds || 10 }
      : g.type === 'x01' ? { start: so.x01start || 501, doubleOut: settings.opts.doubleOut, doubleIn: settings.opts.doubleIn, legs: settings.opts.legs, sets: settings.opts.sets }
      : g.type === 'atc' ? { bull: settings.opts.bull, skip: settings.opts.skip } : { lives: settings.opts.lives, start: settings.opts.start, hit: settings.opts.hit, ownHurts: settings.opts.ownHurts, numbers: settings.opts.numbers };
    await beginGame({ type: g.type, opts, players }, g.type !== 'killer' && settings.bull && players.length > 1, camConfigured() && settings.useCam);
  });

  async function beginGame(spec, withBull, withCam) {
    speak(''); // unlocks speech on iOS (must start from a tap)
    play.useCam = !!withCam;
    if (play.useCam) {
      const ok = await vision.start();
      if (!ok) { play.useCam = false; toast(ROLE === 'board' ? 'Camera device not reachable — check that it is in camera mode. Scoring by tapping for now' : 'Camera unavailable — scoring by tapping instead'); }
    }
    const base = { id: uid(), type: spec.type, opts: spec.opts, created: Date.now(), darts: [] };
    if (spec.type === 'killer' && spec.opts.numbers === 'throw') {
      play.nt = { players: spec.players, throws: [], spec: base };
      play.phase = 'numthrow'; play.boWait = false;
      if (play.useCam) { vision.rebase(); vision.setMode('watch'); }
      persist(); enterPlay(); renderNumThrow();
      speak(`${spec.players[0].name}, throw for your number, with your other hand`);
      return;
    }
    if (withBull) {
      play.bo = { players: spec.players, throws: [], spec: base };
      play.phase = 'bulloff'; play.boWait = false;
      if (play.useCam) { vision.rebase(); vision.setMode('watch'); }
      persist(); enterPlay(); renderBullOff();
      speak(`${spec.players[0].name}, throw for the bull`);
    } else startMatch(Object.assign(base, { players: spec.players }));
  }

  /* ======================= BULL-OFF ======================= */
  function boState() { return O.bullOff(play.bo.players.map((_, i) => i), play.bo.throws); }
  function boAdd(d) {
    if (play.phase !== 'bulloff' || play.boWait) return;
    const st = boState(); if (st.done) return;
    const pos = dartPos(d) || { x: 0, y: -200 };
    const dist = d.mult === 0 && d.x == null ? 999 : Math.hypot(pos.x, pos.y);
    play.bo.throws.push({ player: st.thrower, dist, x: pos.x, y: pos.y });
    const p = play.bo.players[st.thrower];
    speak(dist < 999 ? `${nf1.format(dist)} millimetres` : 'Missed');
    if (play.useCam) { play.boWait = true; vision.setMode('removal'); }
    persist(); renderBullOff();
    const after = boState();
    if (after.done) speak(`${play.bo.players[after.winner].name} to throw first`);
    else if (!play.useCam) speak(`${play.bo.players[after.thrower].name}`);
    void p;
  }
  function renderBullOff() {
    const st = boState(), P = play.bo.players;
    const last = {}; play.bo.throws.forEach((t, i) => { last[t.player] = Object.assign({ i }, t); });
    const roundIdx = new Set((st.done ? st.rounds[st.rounds.length - 1] : (st.pending || [])).map(t => t.player));
    const marks = Object.values(last).map(t => ({ x: t.x, y: t.y, color: colOf(play.bo.players[t.player], t.player), old: !roundIdx.has(t.player) && !st.done, dist: t.dist < 999 ? nf1.format(t.dist) : null, fresh: t.i === play.bo.throws.length - 1 }));
    const zoom = Math.min(230, Math.max(70, ...Object.values(last).map(t => Math.hypot(t.x, t.y) + 14)));
    drawBoard($('#boBoard'), marks, { zoom, onTap: (x, y) => { if (!play.boWait || !play.useCam) boAdd(Object.assign(O.scoreAt(x, y), { x, y, src: 'tap' })); } });
    const s = $('#boState');
    if (st.done) {
      const w = P[st.winner], wd = last[st.winner].dist;
      s.className = 'state win'; s.textContent = `${w.name} starts — ${nf1.format(wd)} mm from the centre`;
      $('#boTitle').firstChild.textContent = 'Bull-off done';
    } else {
      $('#boTitle').firstChild.textContent = st.tie ? 'Tie — throw again' : 'Throw for the bull';
      $('#boSub').textContent = 'Closest to the centre starts'; $('#boSkip').textContent = 'Skip bull-off';
      const name = P[st.thrower].name;
      if (play.boWait) { s.className = 'state pull'; s.textContent = 'Pull the dart out'; }
      else { s.className = 'state go'; s.textContent = play.useCam ? `${name} to throw` : `${name} to throw — tap where it landed`; }
    }
    $('#boList').innerHTML = P.map((p, i) => { const t = last[i];
      return `<li><i class="dot" style="background:${colOf(p, i)}"></i><span>${esc(p.name)}</span><b style="font-weight:400;padding-right:10px">${t ? (t.dist < 999 ? nf1.format(t.dist) + ' mm' : 'Miss') : '—'}</b></li>`; }).join('');
    $('#boStart').hidden = !st.done; $('#boUndo').disabled = !play.bo.throws.length;
  }
  $('#boUndo').onclick = () => {
    const nt = play.phase === 'numthrow'; (nt ? play.nt : play.bo).throws.pop(); play.boWait = false;
    if (play.useCam) vision.setMode('watch'); persist(); nt ? renderNumThrow() : renderBullOff(); };
  $('#boSkip').onclick = () => { if (play.phase === 'numthrow') finishNumThrow(null); else finishBullOff(play.bo.players.map((_, i) => i)); };
  $('#boStart').onclick = () => {
    if (play.phase === 'numthrow') { const st = ntState(); if (st.done) finishNumThrow(st.numbers); return; }
    const st = boState(); if (st.done) finishBullOff(st.order); };

  /* ======================= KILLER NUMBERS (thrown with the other hand) ======================= */
  function ntState() { return O.numberThrow(play.nt.players.length, play.nt.throws); }
  function ntAdd(d) {
    if (play.phase !== 'numthrow' || play.boWait) return;
    const before = ntState(); if (before.done) return;
    const pos = dartPos(d);
    play.nt.throws.push({ seg: d.mult > 0 ? d.seg : 0, x: pos ? pos.x : null, y: pos ? pos.y : null });
    const st = ntState(), P = play.nt.players, l = st.last, nm = P[l.player].name;
    if (l.ok) speak(st.done ? `${nm}, number ${l.seg}. Everyone has a number` : `${nm}, number ${l.seg}. ${P[st.thrower].name}, your turn`);
    else speak(l.reason === 'taken' ? `${l.seg} is taken. Throw again` : l.reason === 'bull' ? 'Bull. Throw again' : 'Missed. Throw again');
    if (play.useCam) { play.boWait = true; vision.setMode('removal'); }
    persist(); renderNumThrow();
  }
  function renderNumThrow() {
    const st = ntState(), P = play.nt.players, s = $('#boState');
    $('#boTitle').firstChild.textContent = st.done ? 'Numbers are set' : 'Throw for your number';
    $('#boSub').textContent = 'With your other hand. A miss, the bull or a taken number throws again';
    const marks = [];
    let k = 0;
    play.nt.throws.forEach((t, i) => { const r = O.numberThrow(P.length, play.nt.throws.slice(0, i + 1)).last;
      if (t.x != null && (r.ok || i === play.nt.throws.length - 1)) marks.push({ x: t.x, y: t.y, color: colOf(P[r.player], r.player), label: r.ok ? '' : '×', old: !r.ok, fresh: i === play.nt.throws.length - 1 });
      if (r.ok) k++; });
    drawBoard($('#boBoard'), marks, { onTap: (x, y) => { if (!play.boWait || !play.useCam) ntAdd(Object.assign(O.scoreAt(x, y), { x, y, src: 'tap' })); } });
    if (st.done) { s.className = 'state win'; s.textContent = 'Everyone has a number'; }
    else if (play.boWait) { s.className = 'state pull'; s.textContent = 'Pull the dart out'; }
    else {
      const l = st.last, again = l && !l.ok && l.player === st.thrower;
      const why = again ? (l.reason === 'taken' ? `${l.seg} is taken — ` : l.reason === 'bull' ? 'Bull — ' : 'Missed — ') : '';
      s.className = 'state go'; s.textContent = `${why}${P[st.thrower].name} to throw${again ? ' again' : ''}${play.useCam ? '' : ' — tap where it landed'}`;
    }
    $('#boList').innerHTML = P.map((p, i) => `<li><i class="dot" style="background:${colOf(p, i)}"></i><span>${esc(p.name)}</span><b style="font-weight:400;padding-right:10px">${st.numbers[i] != null ? st.numbers[i] : '—'}</b></li>`).join('');
    $('#boSkip').textContent = 'Random numbers';
    $('#boStart').hidden = !st.done; $('#boUndo').disabled = !play.nt.throws.length;
  }
  function finishNumThrow(numbers) {
    const g = Object.assign({}, play.nt.spec, { players: play.nt.players }); if (numbers) g.numbers = numbers.slice();
    play.nt = null; startMatch(g);
  }
  function finishBullOff(order) {
    const g = Object.assign({}, play.bo.spec, { players: order.map(i => play.bo.players[i]), bull: play.bo.throws.map(t => ({ player: play.bo.players[t.player].id, dist: t.dist })) });
    play.bo = null; startMatch(g);
  }

  /* Game screens fill the visible height exactly (no scrolling) */
  function fitPlay() {
    const r = document.documentElement, top = document.querySelector('header').getBoundingClientRect().bottom;
    // the layout height, not the visible part: zooming in must not squeeze the game screen
    const vh = document.documentElement.clientHeight || window.innerHeight;
    r.style.setProperty('--vh', vh + 'px'); r.style.setProperty('--top', Math.max(0, top) + 'px');
  }
  ['resize', 'orientationchange'].forEach(ev => window.addEventListener(ev, () => { fitPlay(); setTimeout(fitPlay, 350); }));

  /* ======================= MATCH ======================= */
  function startMatch(game) {
    game.order = game.players.map((_, i) => i);
    if (game.type === 'prec') game.opts = Object.assign({}, game.opts, { targets: O.precTargets(game.opts.kinds, game.opts.rounds || 10), hitEnds: true });   // new targets every game
    if (game.type === 'killer' && !game.numbers) {
      const pool = Array.from({ length: 20 }, (_, i) => i + 1).sort(() => Math.random() - .5);
      game.numbers = game.players.map((_, i) => pool[i]);
    }
    play.game = game; play.phase = 'match'; play.waiting = false; play.sel = -1; play.fresh = -1;
    if (play.useCam) vision.setMode('watch');
    persist(); enterPlay(); renderMatch();
    const S = O.replay(game);
    speak(`${game.players[S.cur].name}, game on` + (game.type === 'prec' ? `. First target, ${sayTarget(S.target)}` : ''));
  }
  function enterPlay() {
    document.body.classList.add('playing'); keepAwake(true);
    $('#setup').hidden = play.phase !== 'setup'; $('#bulloff').hidden = play.phase !== 'bulloff' && play.phase !== 'numthrow'; $('#match').hidden = play.phase !== 'match';
    if (view !== 'play') { view = 'play'; ['history', 'stats', 'camera'].forEach(n => $('#v-' + n).hidden = true); $('#v-play').hidden = false; }
    const vl = settings.voice ? 'Caller on' : 'Caller off';
    $('#mVoice').setAttribute('aria-label', vl); $('#mVoice').title = vl;
    $('#mVoice use').setAttribute('href', settings.voice ? '#i-volume-high' : '#i-volume-off');
    fitPlay();
    $('#mCam').hidden = !play.useCam; $('#mSave').hidden = !play.useCam;
    window.scrollTo(0, 0);
  }
  function leavePlay() {
    play.phase = 'setup'; play.game = null; play.bo = null; play.nt = null; play.waiting = false;
    document.body.classList.remove('playing'); keepAwake(false);
    vision.setMode('idle'); if (vision.running && view !== 'camera') vision.stop();
    $('#miniCam').hidden = true; mountVideo($('#camHolder'));
    $('#setup').hidden = false; $('#bulloff').hidden = true; $('#match').hidden = true;
    renderSetup(); window.scrollTo(0, 0);
  }
  function persist() {
    if (play.phase === 'setup' || (play.game && play.game.finished)) { store.del('current'); return; }   // a finished game lives in history, not as the running one
    store.set('current', { phase: play.phase, game: play.game || null, bo: play.bo, nt: play.nt || null, useCam: play.useCam, waiting: play.waiting });
  }
  async function resume(cur) {
    play.phase = cur.phase; play.game = cur.game; play.bo = cur.bo; play.nt = cur.nt || null; play.waiting = false; play.boWait = false;
    play.useCam = false;
    if (cur.useCam && camConfigured()) { play.useCam = await vision.start(); if (play.useCam) vision.setMode('watch'); }
    enterPlay();
    if (play.phase === 'numthrow') { if (!play.nt) { leavePlay(); return; } renderNumThrow(); }
    else if (play.phase === 'bulloff') { if (!play.bo || !play.bo.players) { leavePlay(); return; } renderBullOff(); }
    else renderMatch();
  }

  // Index in the dart log of each dart currently shown in the turn slots
  function shownTurn(S) {
    const g = play.game;
    if ((play.waiting || S.over) && S.lastTurn) { const m = S.lastTurn.darts.length; return { player: S.lastTurn.player, darts: S.lastTurn.darts, base: g.darts.length - m, bust: !!S.lastTurn.bust, total: S.lastTurn.total }; }
    return { player: S.cur, darts: S.turn, base: g.darts.length - S.turn.length, bust: false };
  }

  function matchAdd(d) {
    const g = play.game; if (!g) return;
    let S = O.replay(g);
    if (S.over && play.sel < 0) return;      // a won game takes no new darts, but a dart can still be corrected
    if (play.sel >= 0) {                     // replacing a chosen dart
      const wasOver = S.over;
      const idx = play.sel, old = g.darts[idx];
      // keep which camera dart this replaces and what the camera said, for the check files
      if (old && (old.vid != null || old.wasVid != null)) d = Object.assign({}, d, { wasVid: old.vid != null ? old.vid : old.wasVid, wasLabel: old.wasLabel || O.label(old) });
      g.darts[idx] = d; play.sel = -1; S = O.replay(g);
      // Precision: a dart changed into a hit ends the visit there, so the darts after it in that visit go
      if (g.type === 'prec' && g.opts.hitEnds && S.dartRes[idx] && S.dartRes[idx].hit && g.darts.length > idx + 1) { g.darts.length = idx + 1; S = O.replay(g); }
      if (play.waiting && S.turn.length) { play.waiting = false; if (play.useCam) vision.setMode('watch'); }
      else if (!play.waiting && !S.over && !S.turn.length && g.darts.length) { play.waiting = true; if (play.useCam) vision.setMode('removal'); else announceNext(S); }
      else if (wasOver && !S.over && S.turn.length && play.useCam) vision.setMode('watch');   // the win is undone: the visit goes on
      if (wasOver && !S.over) { g.finished = null; dropFromHistory(g.id); toast('Not a win after all — the game goes on'); }
      if (S.over) finishMatch(S);
      persist(); renderMatch(); return;
    }
    if (play.waiting) {
      if (play.useCam) return;               // darts from a finished turn are still on the board
      play.waiting = false;                  // tapping by hand: the next tap starts the next player's turn
    }
    const before = S;
    g.darts.push(d); play.fresh = g.darts.length - 1;
    S = O.replay(g);
    const i = g.darts.length - 1, evs = S.events.filter(e => e.i === i);
    const turnEnded = S.turn.length === 0;
    afterDart(before, S, evs, turnEnded);
    if (turnEnded && !S.over) {
      play.waiting = true;                   // keep the visit on screen until the darts are pulled (camera) or the next tap
      if (play.useCam) vision.setMode('removal'); else announceNext(S);
    }
    if (S.over) finishMatch(S);
    persist(); renderMatch();
  }
  function afterDart(before, S, evs, turnEnded) {
    const g = play.game, name = (k) => g.players[k].name;
    evs.forEach(e => {
      if (e.type === 'bust') { banner('Bust', `${name(e.player)} stays on ${S.rem[e.player]}`, 'bust'); speak('Bust'); }
      if (e.type === 'leg') { banner(`${name(e.player)} wins the leg`, `Checkout ${e.checkout} · ${e.darts} darts`); speak(`Game shot! And the leg... ${name(e.player)}`, { rate: 0.85 }); }
      if (e.type === 'set') { banner(`${name(e.player)} wins the set`, `Checkout ${e.checkout}`); speak(`Game shot! And the set... ${name(e.player)}`, { rate: 0.85 }); }
      if (e.type === 'killer') { banner(`${name(e.player)} is a killer`); speak(`${name(e.player)} is a killer`); }
      if (e.type === 'life' && e.by !== e.player) speak(`${name(e.player)} loses ${e.n > 1 ? e.n + ' lives' : 'a life'}`);
      if (e.type === 'progress') speak(String(e.n));
      if (e.type === 'life' && e.by === e.player) { banner(`${name(e.player)} hit their own double`, 'Loses a life', 'bust'); speak('Ouch'); }
      if (e.type === 'out') banner(`${name(e.player)} is out`, '', 'bust');
      if (e.type === 'prec') {
        const t = g.opts.targets[e.round];
        if (e.hit) { banner(`${name(e.player)} hits ${O.label(t)}`, '0 mm'); speak('Hit!'); }
        else { banner(`${name(e.player)}: ${mm(e.dist)}`, e.dist >= O.PREC_MISS ? 'No dart on the board' : `Closest dart to ${O.label(t)}`); speak(e.dist >= O.PREC_MISS ? 'Missed the board' : `${Math.round(e.dist)} millimetres`); }
        if (!S.over && S.round > e.round) setTimeout(() => speak(`Next target, ${sayTarget(S.target)}`), 1500);
      }
    });
    if (g.type === 'x01' && turnEnded && !evs.some(e => e.type === 'bust' || e.type === 'leg' || e.type === 'set' || e.type === 'match')) {
      const t = S.lastTurn.total; callScore(t); if (t === 180) banner('180!', name(S.lastTurn.player));
    }
  }
  function announceNext(S) {
    const g = play.game, p = S.cur, nm = g.players[p].name;
    if (g.type === 'x01' && g.opts.doubleOut && S.rem[p] <= 170 && O.checkout(S.rem[p], 3, true)) setTimeout(() => speak(`${nm}, you require ${S.rem[p]}`), 1200);
  }
  function onCleared() {
    const g = play.game; if (!g) return;
    let S = O.replay(g);
    if (play.waiting) { play.waiting = false; persist(); renderMatch(); announceNext(S); return; }
    if (S.turn.length && !S.over) {          // darts pulled before three were found: the rest missed
      padMisses(); S = O.replay(g); persist(); renderMatch(); announceNext(S);
    }
  }
  function padMisses() {
    const g = play.game; let S = O.replay(g); const p = S.cur;
    while (!S.over && S.cur === p && S.turn.length < 3) {
      g.darts.push(Object.assign(O.dart(0, 0), { src: 'btn' })); S = O.replay(g);
      if (S.turn.length === 0) break;
    }
    const evs = S.events.filter(e => e.i === g.darts.length - 1);
    afterDart(null, S, evs, true);
  }
  function finishMatch(S) {
    const g = play.game; g.finished = Date.now();
    const rec = { id: g.id, type: g.type, opts: g.opts, players: g.players, order: g.order, numbers: g.numbers, bull: g.bull || null, created: g.created, finished: g.finished,
      darts: g.darts.map(d => { const o = { s: d.seg, m: d.mult }; if (d.x != null) { o.x = Math.round(d.x * 10) / 10; o.y = Math.round(d.y * 10) / 10; } if (d.src === 'cam') o.c = 1; return o; }), winner: S.winner };
    dropFromHistory(g.id, true); history.unshift(rec); store.set('history', history); store.del('current');
    setTimeout(() => showResult(rec), 900);
    speak(`Game shot! And the match... ${g.players[S.winner].name}`, { rate: 0.82 });
  }
  function dropFromHistory(id, quiet) { const k = history.findIndex(h => h.id === id); if (k >= 0) { history.splice(k, 1); if (!quiet) store.set('history', history); } }
  // A wrong last dart that made someone win: reopen the finished game on that dart so it can be put right.
  function fixLastDart(rec) {
    const g = play.game && play.game.id === rec.id ? play.game : null; if (!g || !g.darts.length) return;
    g.finished = null; play.sel = g.darts.length - 1; play.waiting = false;
    persist(); renderMatch(); toast('Tap the board where the last dart landed, or tap another dart to change it');
  }
  function showResult(rec) {
    const g = fromRec(rec), S = O.replay(g);
    scrim.dataset.lock = '1';
    openSheet(`<h3 id="sheetTitle">${esc(g.players[S.winner].name)} wins</h3><p class="lead">${esc(gameTitle(g))}</p>
      <div class="row" style="margin:0 0 12px"><button class="btn danger" type="button" id="rDone">End game</button><button class="btn primary" type="button" id="rAgain">Play again</button></div>
      <div class="row" style="margin:0 0 20px"><button class="btn ghost" type="button" id="rFix">Wrong dart? Fix the last dart</button></div>${resultTable(g, S)}`, sh => {
      $('#rFix', sh).hidden = !(play.game && play.game.id === rec.id);
      $('#rFix', sh).onclick = () => { delete scrim.dataset.lock; closeSheet(); fixLastDart(rec); };
      $('#rDone', sh).onclick = () => { delete scrim.dataset.lock; closeSheet(); endFinished(); };
      $('#rAgain', sh).onclick = () => { delete scrim.dataset.lock; closeSheet(); playAgain(g); };
    });
  }
  // after a finished game: start the same game again (same players and rules), or go back to the start screen
  function playAgain(g) {
    g = g || play.game; if (!g) return;
    store.del('current');
    beginGame({ type: g.type, opts: g.opts, players: g.players }, g.players.length > 1 && settings.bull, play.useCam);
  }
  function endFinished() { store.del('current'); leavePlay(); }
  function matchOver() { const g = play.game; return !!(g && (g.finished || O.replay(g).over)); }
  function fromRec(r) {
    return { id: r.id, type: r.type, opts: r.opts, players: r.players, order: r.order, numbers: r.numbers, created: r.created, finished: r.finished,
      darts: r.darts.map(d => Object.assign(O.dart(d.s, d.m), d.x != null ? { x: d.x, y: d.y } : {}, d.c ? { src: 'cam' } : {})) };
  }
  const mm = v => nf1.format(v) + ' mm';
  const sayTarget = t => !t ? '' : t.seg === 25 ? 'the bull' : `${t.mult === 3 ? 'treble' : 'double'} ${t.seg}`;
  function targetPath(t) {
    if (!t) return '';
    const R = O.R; if (t.seg === 25) return `<circle class="tgt" r="${R.bull}"/>`;
    const c = O.segAngle(t.seg) * Math.PI / 180, a0 = c - Math.PI / 20, a1 = c + Math.PI / 20;
    return `<path class="tgt" d="${t.mult === 3 ? wedge(R.tripleIn, R.tripleOut, a0, a1) : wedge(R.doubleIn, R.doubleOut, a0, a1)}"/>`;
  }
  function resultTable(g, S) {
    const sm = O.summary(g, S);
    let head, row;
    if (g.type === 'x01') {
      head = '<th>Player</th><th class="num">Avg</th><th class="num">F9</th><th class="num">Out</th><th class="num">180s</th><th class="num">' + (g.opts.sets ? 'Sets' : 'Legs') + '</th>';
      row = s => `<td class="num">${nf1.format(s.avg)}</td><td class="num">${nf1.format(s.f9)}</td><td class="num">${s.co == null ? '—' : nf0.format(s.co) + '%'}</td><td class="num">${s.n180}</td><td class="num">${g.opts.sets ? s.sets : s.legs}</td>`;
    } else if (g.type === 'prec') {
      head = '<th>Player</th><th class="num">Total</th><th class="num">Avg</th><th class="num">Best</th><th class="num">Hits</th>';
      row = s => `<td class="num">${mm(s.total)}</td><td class="num">${mm(s.avg)}</td><td class="num">${s.best == null ? '—' : mm(s.best)}</td><td class="num">${s.hits}</td>`;
    } else if (g.type === 'atc') {
      head = '<th>Player</th><th class="num">Darts</th><th class="num">Hits</th><th class="num">Hit rate</th>';
      row = s => `<td class="num">${s.darts}</td><td class="num">${s.hits}</td><td class="num">${nf0.format(s.rate)}%</td>`;
    } else {
      head = '<th>Player</th><th class="num">Number</th><th class="num">Lives taken</th><th class="num">Lives left</th>';
      row = s => `<td class="num">${s.number}</td><td class="num">${s.taken}</td><td class="num">${Math.max(0, s.lives)}</td>`;
    }
    return `<div class="table-wrap"><table class="st"><thead><tr>${head}</tr></thead><tbody>${sm.map((s, i) => `<tr><td class="name" title="${esc(s.name)}"><span class="boxed" style="gap:8px"><i style="width:8px;height:8px;border-radius:50%;background:${colOf(g.players[i], i)}"></i>${esc(s.name)}</span></td>${row(s)}</tr>`).join('')}</tbody></table></div>`;
  }

  function renderMatch() {
    const g = play.game; if (!g) return;
    const S = O.replay(g), n = g.players.length, pb = $('#pboard');
    pb.classList.toggle('many', n > 4);
    pb.innerHTML = g.players.map((p, k) => {
      const on = !S.over && S.cur === k && !play.waiting;
      let big = '', meta = '';
      if (g.type === 'x01') {
        big = S.rem[k];
        const st = S.stats[k], avg = st.darts ? nf1.format(st.points / st.darts * 3) : '—';
        meta = `${g.opts.sets ? `<span>Sets <b>${S.sets[k]}</b></span>` : ''}${g.opts.legs > 1 || g.opts.sets ? `<span>Legs <b>${S.legs[k]}</b></span>` : ''}<span>Avg <b>${avg}</b></span>${!S.opened[k] ? '<span>Needs a double</span>' : ''}`;
      } else if (g.type === 'prec') {
        const n = S.stats[k].visits.length;
        big = `${nf1.format(S.total[k])}<small class="unit">mm</small>`;
        meta = `<span>Avg <b>${n ? nf1.format(S.total[k] / n) : '—'}</b></span><span>Hits <b>${S.hits[k]}</b></span>`;
      } else if (g.type === 'atc') {
        big = S.pos[k] >= S.seq.length ? 'Done' : (S.seq[S.pos[k]] === 25 ? 'Bull' : S.seq[S.pos[k]]);
        meta = `<span>Target</span><span>Hits <b>${S.stats[k].hits}</b></span>`;
      } else {
        big = S.numbers[k];
        const lv = Array.from({ length: g.opts.lives }, (_, j) => `<i class="${j < S.lives[k] ? '' : 'gone'}"></i>`).join('');
        meta = `<span class="lives" aria-label="${Math.max(0, S.lives[k])} lives">${lv}</span>${S.killer[k] ? '<span class="pill success boxed">Killer</span>' : S.startRule === 'count' ? `<span>Count <b>${S.progress[k]}/${S.need}</b></span>` : '<span>Needs D' + S.numbers[k] + '</span>'}`;
      }
      const meter = g.type === 'atc' ? `<div class="meter"><i style="transform:scaleX(${S.pos[k] / S.seq.length})"></i></div>` : '';
      return `<div class="pc${on ? ' on' : ''}${g.type === 'killer' && S.out[k] ? ' out' : ''}"><div class="nm"><i style="background:${colOf(p, k)}"></i><span title="${esc(p.name)}">${esc(p.name)}</span></div><div class="big">${big}</div><div class="meta${g.type === 'killer' ? ' km' : ''}">${meta}</div>${meter}</div>`;
    }).join('');

    const T = shownTurn(S);
    // Precision: each dart's distance from the target (a hit shows the target)
    const slotText = (d, idx) => { const r = g.type === 'prec' && S.dartRes ? S.dartRes[idx] : null; return !r ? O.label(d) : r.hit ? O.label(d) : r.dist >= O.PREC_MISS ? 'Miss' : `${Math.round(r.dist)} mm`; };
    const slots = [0, 1, 2].map(j => { const d = T.darts[j], idx = T.base + j;
      return `<button class="slot${d ? ' filled' : ''}${play.sel === idx ? ' sel' : ''}${d && idx === play.fresh ? ' just' : ''}" type="button" ${d ? `data-idx="${idx}" aria-label="Dart ${j + 1}: ${O.label(d)}. Tap to change it."` : `aria-label="Dart ${j + 1}: not thrown" disabled`}>${d ? slotText(d, idx) : '–'}</button>`; }).join('');
    const total = T.darts.reduce((a, d) => a + d.value, 0);
    const sumLabel = g.type === 'x01' ? (T.bust ? 'Bust' : total) : (T.darts.length ? total : '–');
    $('#turn').innerHTML = slots + (g.type === 'x01' ? `<div class="sum"><small>Visit</small>${sumLabel}</div>` : '');
    $$('#turn .slot[data-idx]').forEach(b => b.onclick = () => { const idx = +b.dataset.idx; play.sel = play.sel === idx ? -1 : idx; renderMatch();
      if (play.sel >= 0) toast('Tap the board where that dart landed'); });

    const hint = $('#hint');
    // the target card: styled like the score boxes (label line, big light targets, small meta line)
    const card = (label, tg, meta) => { hint.className = 'hint tcard';
      hint.innerHTML = `<div class="nm"><i></i><span>${label}</span></div>${tg && tg.length ? `<div class="tg">${tg.map(t => `<span>${t}</span>`).join('')}</div>` : ''}${meta ? `<div class="meta">${meta}</div>` : ''}`; };
    hint.className = 'hint';
    const left = 3 - S.turn.length, dl = n => `${n} dart${n === 1 ? '' : 's'}`;
    if (play.sel >= 0) hint.innerHTML = `<span>Changing dart ${play.sel - T.base + 1} — ${keysOn() ? 'type it' : 'tap the board'}, or</span><button class="btn ghost sm" type="button" id="selMiss">Make it a miss</button>`;
    else if (g.type === 'x01' && S.hint && !play.waiting) card('Checkout', S.hint.map(d => O.label(d)), `${S.rem[S.cur]} left · ${dl(S.hint.length)}`);
    else if (g.type === 'x01' && !S.over && !play.waiting && S.opened[S.cur] && S.rem[S.cur] <= 170 && S.rem[S.cur] > (g.opts.doubleOut ? 1 : 0)) card(`No checkout with ${dl(left)}`, null, `${S.rem[S.cur]} left · score for a finish`);
    else if (g.type === 'killer' && !S.over && !play.waiting) {
      const c = S.cur, nm = esc(g.players[c].name);
      if (!S.killer[c]) card(`${nm} needs`, [S.startRule === 'count' ? S.numbers[c] : 'D' + S.numbers[c]], S.startRule === 'count' ? `${S.progress[c]} of ${S.need} hits` : 'Hit it to become a killer');
      else { const pre = S.hitRule === 'any' ? '' : 'D', tg = g.players.map((_, k) => k).filter(k => k !== c && !S.out[k]);
        card(`${nm} aims at`, tg.map(k => pre + S.numbers[k]), tg.map(k => `${esc(g.players[k].name)} · ${Math.max(0, S.lives[k])} ${S.lives[k] === 1 ? 'life' : 'lives'}`).join('  ·  ')); }
    }
    else if (g.type === 'prec' && !S.over) card(`Round ${S.round + 1} of ${S.rounds}`, [O.label(S.target)],
      S.turnBest && S.turn.length ? `Closest ${S.turnBest.hit ? 'hit' : mm(S.turnBest.dist)}` : play.waiting && S.lastTurn ? `${esc(g.players[S.lastTurn.player].name)}: ${S.lastTurn.hit ? 'hit' : mm(S.lastTurn.dist)}` : 'Closest dart counts');
    else hint.innerHTML = '';
    const sm = $('#selMiss'); if (sm) sm.onclick = () => matchAdd(Object.assign(O.dart(0, 0), { src: 'btn' }));

    const marks = T.darts.map((d, j) => { const p = dartPos(d); return p ? { x: p.x, y: p.y, color: colOf(g.players[T.player], T.player), label: j + 1, fresh: T.base + j === play.fresh } : null; }).filter(Boolean);
    drawBoard($('#mBoard'), marks, { target: g.type === 'prec' && !S.over ? S.target : null, onTap: (x, y) => matchAdd(Object.assign(O.scoreAt(x, y), { x, y, src: 'tap' })) });
    renderKeypad(S);
    play.fresh = -1;
    renderMatchState(S);
    // a finished game: the buttons under the board become End game / Play again
    $('#mUndo').hidden = S.over; $('#mUndo').disabled = !g.darts.length || S.over;
    $('#mMiss').disabled = !S.over && play.waiting && play.useCam;
    $('#mMiss').textContent = S.over ? 'End game' : 'Miss'; $('#mMiss').classList.toggle('danger', S.over); $('#mMiss').classList.toggle('ghost', !S.over);
    $('#mTitle').textContent = gameTitle(g) + (g.type === 'x01' && !S.over ? ` · leg ${S.legNo + 1}` : '');
    $('#mNext').disabled = false;
    $('#mNext').textContent = S.over ? 'Play again' : play.waiting && play.useCam ? 'Darts pulled' : 'Next player';
  }
  // ---- Keypad: darts typed instead of tapped on the board. Per dart (Double/Treble, then the number) or, in X01, the
  // visit's total, which becomes darts that add up to it (a finish ends on a double when the game asks for one).
  const kp = { mod: 1, total: '' };
  const keysOn = () => settings.input === 'keys';
  const keyTotal = g => keysOn() && g && g.type === 'x01' && settings.keyTab === 'total' && play.sel < 0;
  const ALLD = [];
  for (let n = 1; n <= 20; n++) for (let m = 1; m <= 3; m++) ALLD.push(O.dart(n, m));
  ALLD.push(O.dart(25, 1), O.dart(25, 2)); ALLD.sort((a, b) => b.value - a.value);
  // up to 3 darts that add up to t (first a double when the game must open on one); big trebles first
  function splitTotal(t, firstDouble) {
    if (t === 0) return [];
    for (let n = 1; n <= 3; n++) { let found = null;
      const go = (left, k, route) => { if (found) return; if (k === n) { if (left === 0) found = route; return; }
        for (const d of ALLD) { if (d.value > left) continue; if (k === 0 && firstDouble && d.mult !== 2) continue; if (n - k - 1 === 0 && d.value !== left) continue; if ((n - k) * 60 < left) return; go(left - d.value, k + 1, route.concat([d])); if (found) return; } };
      go(t, 0, []); if (found) return found; }
    return null;
  }
  function typedDart(seg, mult) { const d = O.dart(seg, mult), c = O.targetCentre({ seg, mult }); return Object.assign(d, c ? { x: c.x, y: c.y } : {}, { src: 'key' }); }
  function enterTotal(t) {
    const g = play.game; if (!g) return; let S = O.replay(g); if (S.over) return;
    if (play.waiting && play.useCam) return;
    if (S.turn.length && !play.waiting) { toast('Finish this visit dart by dart'); return; }
    if (t > 180) { toast(`${t} isn't a 3-dart score`); return; }
    const p = S.cur, o = g.opts || {};
    const rem = S.rem[p], open = S.opened ? S.opened[p] : true;
    let darts;
    if (t === rem && t > 0) {   // a finish
      darts = o.doubleOut ? O.checkout(rem, 3, true) : splitTotal(t, !open && o.doubleIn);
      if (!darts) { toast(`${rem} can't be finished in one visit${o.doubleOut ? ' on a double' : ''}`); return; }
    } else {
      darts = splitTotal(t, !open && o.doubleIn && t > 0);
      if (!darts) { toast(`${t} isn't a 3-dart score`); return; }
      while (darts.length < 3) darts.push(O.dart(0, 0));
    }
    kp.total = '';
    const n0 = g.darts.length;
    for (const d of darts) { const x = d.seg ? typedDart(d.seg, d.mult) : Object.assign(O.dart(0, 0), { src: 'key' }); x.total = t; matchAdd(x);
      const S2 = O.replay(g); if (S2.over || (g.darts.length > n0 && !S2.turn.length)) break; }   // a finish or a bust ends the visit early
    if (t > rem || (o.doubleOut && rem - t === 1)) toast(`Bust — ${t} is more than ${rem} left${o.doubleOut && t < rem ? ' (1 left can\'t be finished)' : ''}`);
  }
  function renderKeypad(S) {
    const g = play.game, on = keysOn(), box = $('#kp'), pick = $('#inPick'); if (!box || !g) return;
    pick.dataset.on = on ? '1' : '0';
    $('#mBoard').style.visibility = on ? 'hidden' : '';
    box.hidden = !on; if (!on) return;
    const x01 = g.type === 'x01', tot = keyTotal(g);
    const tabs = x01 ? `<div class="seg kp-tabs" role="group" aria-label="Type" data-on="${tot ? 1 : 0}"><button type="button" data-tab="dart"><span>Per dart</span></button><button type="button" data-tab="total"><span>Visit total</span></button></div>` : '';
    if (!tot) {
      const mods = [[1, 'Single'], [2, 'Double'], [3, 'Treble']].map(([m, t]) => `<button type="button" data-mod="${m}" class="${kp.mod === m ? 'on' : ''}">${t}</button>`).join('');
      box.innerHTML = tabs + `<div class="kp-mod">${mods}</div><div class="kp-grid">${Array.from({ length: 20 }, (_, i) => `<button type="button" data-n="${i + 1}">${i + 1}</button>`).join('')}</div>
        <div class="kp-bull"><button type="button" data-b="1">25<small>Outer bull</small></button><button type="button" data-b="2">50<small>Bull</small></button></div>`;
    } else {
      const v = kp.total;
      box.innerHTML = tabs + `<div class="kp-total${v ? '' : ' empty'}"><b style="font-weight:300">${v || '0'}</b><small>${esc(g.players[S.cur].name)} · ${S.rem[S.cur]} left</small></div>
        <div class="kp-grid num">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button type="button" data-k="${n}">${n}</button>`).join('')}<button type="button" data-k="del" aria-label="Delete"><svg class="i"><use href="#i-backspace"/></svg></button><button type="button" data-k="0">0</button><button type="button" class="go" data-k="ok">Enter</button></div>`;
    }
    box.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.tab) { settings.keyTab = b.dataset.tab; saveSettings(); kp.total = ''; renderMatch(); return; }
      if (b.dataset.mod) { const m = +b.dataset.mod; kp.mod = kp.mod === m ? 1 : m; renderKeypad(O.replay(g)); return; }
      if (b.dataset.n) { const n = +b.dataset.n, m = kp.mod; kp.mod = 1; matchAdd(typedDart(n, m)); return; }
      if (b.dataset.b) { kp.mod = 1; matchAdd(typedDart(25, +b.dataset.b)); return; }
      if (b.dataset.k) { const k = b.dataset.k;
        if (k === 'del') kp.total = kp.total.slice(0, -1);
        else if (k === 'ok') { if (kp.total !== '') enterTotal(+kp.total); else enterTotal(0); return; }
        else if (kp.total.length < 3) kp.total = (kp.total + k).replace(/^0+(?=\d)/, '');
        renderKeypad(O.replay(g)); }
    };
  }
  $('#inPick').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; const keys = b === $('#inPick').lastElementChild;
    if (keys === keysOn()) return; settings.input = keys ? 'keys' : 'board'; saveSettings(); kp.mod = 1; kp.total = ''; renderMatch(); };
  function renderMatchState(S) {
    const g = play.game; if (!g) return; S = S || O.replay(g);
    const el = $('#mState'), nm = g.players[S.cur].name;
    if (S.over) { el.className = 'state win'; el.textContent = `${g.players[S.winner].name} wins`; return; }
    if (play.waiting) { el.className = 'state pull'; el.textContent = play.useCam ? 'Pull the darts' : `Turn over · ${keysOn() ? 'type' : 'tap the board for'} ${nm}'s ${keyTotal(g) ? 'visit' : 'first dart'}`; return; }
    el.className = 'state go';
    const at = '';
    if (!play.useCam) { el.textContent = `${nm} to throw${at} — ` + (!keysOn() ? 'tap where each dart lands' : keyTotal(g) ? 'type the visit total' : 'Double or Treble first, then the number'); return; }
    const st = vision.status;
    el.textContent = st === 'frozen' ? 'The camera picture stopped updating — close and reopen the app' : st === 'moved' ? 'The camera moved too much — calibrate again in the Camera tab, or keep scoring by tapping' : st === 'blocked' ? `${nm} to throw — something is in front of the board` : st === 'orientation' ? 'Turn the phone back to how it was calibrated'
      : `${nm} to throw${at} · dart ${Math.min(3, S.turn.length + 1)}`;
  }

  $('#mUndo').onclick = () => {
    const g = play.game; if (!g || !g.darts.length) return;
    g.darts.pop(); play.sel = -1;
    if (play.waiting) { play.waiting = false; if (play.useCam) vision.setMode('watch'); }
    persist(); renderMatch();
  };
  $('#mMiss').onclick = () => matchOver() ? endFinished() : matchAdd(Object.assign(O.dart(0, 0), { src: 'btn' }));
  $('#mNext').onclick = () => {
    const g = play.game; if (!g) return;
    if (matchOver()) { playAgain(g); return; }
    if (play.waiting) { play.waiting = false; if (play.useCam) vision.setMode('watch'); persist(); renderMatch(); announceNext(O.replay(g)); return; }
    padMisses(); const S = O.replay(g);
    if (S.over) finishMatch(S);
    else if (play.useCam) { play.waiting = true; vision.setMode('removal'); }
    else announceNext(S);
    persist(); renderMatch();
  };
  $('#mVoice').onclick = () => { settings.voice = !settings.voice; saveSettings(); enterPlay(); if (settings.voice) speak('Caller on'); };
  $('#mQuit').onclick = () => {
    if (matchOver()) { endFinished(); return; }   // already finished and saved: nothing to confirm
    openSheet(`<h3 id="sheetTitle">End this game?</h3><p class="lead">It won't be saved to history. You can't undo this.</p>
      <div class="row"><button class="btn ghost" type="button" id="qNo">Keep playing</button><button class="btn danger" type="button" id="qYes">End game</button></div>`, sh => {
      $('#qNo', sh).onclick = closeSheet; $('#qYes', sh).onclick = () => { closeSheet(); store.del('current'); leavePlay(); };
    });
  };

  let miniOn = false;
  function toggleMiniCam() {
    miniOn = !miniOn; const box = $('#miniCam');
    box.hidden = !miniOn; const cl = miniOn ? 'Hide camera' : 'Show camera'; $('#mCam').setAttribute('aria-label', cl); $('#mCam').title = cl;
    $('#mCam use').setAttribute('href', miniOn ? '#i-eye-off' : '#i-eye');
    if (miniOn) {
      box.innerHTML = `<div class="stage${vision.landscape ? '' : ' portrait'}"><svg class="ov" id="miniOv"></svg></div>`;
      mountVideo(box.firstChild); drawOverlay($('#miniOv'), false);
      if (vision.remote) vision.setVideo(true);
    } else { mountVideo($('#camHolder')); if (vision.remote) vision.setVideo(false); }
  }
  $('#mCam').onclick = toggleMiniCam;

  /* ======================= CAMERA TAB ======================= */
  const cam = { pts: null, zoom: null, drag: -1, testing: false, tips: [], edited: false };   // edited: points moved or found but not saved yet
  function enterCamera() {
    mountVideo($('#stage'));
    $('#sens').value = 60 - settings.thr; $('#minSize').value = settings.minSize; renderDartLen();
    renderSnaps(); renderVoicePick();
    $('#setVoice').checked = settings.voice; $('#setAwake').checked = settings.awake; $('#setKeys').checked = !!settings.ownKeys;
    $('#ver').textContent = `Oche ${VERSION} · ` + (ROLE === 'solo' ? 'everything stays on this device' : 'darts and video go directly between your devices');
    $('#camStart').textContent = ROLE === 'board' ? 'Connect to camera' : 'Start camera';
    renderRoleCard();
    if (vision.remote) { if (vision.running) vision.setVideo(true); renderStageMsg(); if (vision.video.videoWidth) camReady(); }
    else if (vision.running) camReady(); else renderStageMsg();
  }
  function leaveCamera() {
    if (cam.testing) stopTest();
    if (play.phase === 'setup' && vision.running && ROLE !== 'camera') vision.stop();
    if (vision.remote && !(miniOn && play.phase === 'match')) vision.setVideo(false);
    if (!miniOn || play.phase !== 'match') mountVideo($('#camHolder'));
    $('#ov').setAttribute('hidden', '');
  }
  function renderStageMsg() {
    if (view !== 'camera') return;
    const s = vision.status, msg = $('#stageMsg'), ph = $('#stagePh');
    const running = vision.running;
    const shown = running && (!vision.remote || vision.video.videoWidth > 0);
    ph.hidden = shown; $('#ov').toggleAttribute('hidden', !shown);
    $('#camStart').hidden = running;
    ['#calSave', '#calReset', '#camTest', '#calFind'].forEach(id => $(id).disabled = !running);
    $('#camTest').disabled = !running || !vision.cal;
    msg.textContent = vision.remote ? (running ? 'Waiting for the camera picture…' : s === 'nocamera' ? 'No camera device with that code is online. Open Oche on the iPhone in camera mode.' : 'Not connected to the camera device')
      : s === 'denied' ? 'Camera access was blocked. Allow it in Settings → Oche (or Safari → Camera), then try again.'
      : s === 'unavailable' || s === 'unsupported' ? 'No camera was found.' : 'The camera is off';
    const note = $('#calNote');
    const vc = vision.cal;
    if (running && vc && vc.landscape !== vision.landscape) { note.hidden = false; note.className = 'notice warn'; note.querySelector('span').textContent = 'The phone is turned differently from when you calibrated. Turn it back, or calibrate again.'; }
    else if (running && !vc) { note.hidden = false; note.className = 'notice ok'; note.querySelector('span').textContent = 'Not calibrated yet: place the four points and save.'; }
    else if (running && s === 'moved') { note.hidden = false; note.className = 'notice warn'; note.querySelector('span').textContent = 'The camera moved more than auto-align can fix. Place the points again and save.'; }
    else if (running && !vc.ref && !vc.hasRef) { note.hidden = false; note.className = 'notice ok'; note.querySelector('span').textContent = 'Save the calibration again (with the board empty) to turn on auto-align.'; }
    else note.hidden = true;
  }
  $('#camStart').onclick = async () => { const b = $('#camStart'), label = b.textContent; b.disabled = true; b.textContent = vision.remote ? 'Connecting…' : 'Starting…';
    const ok = await vision.start(); b.disabled = false; b.textContent = label;
    if (ok && vision.remote) { vision.setVideo(true); renderStageMsg(); return; }
    if (ok) { camReady(); if (host) host.hello(); } else renderStageMsg(); };
  function camReady() {
    const st = $('#stage'); st.classList.toggle('portrait', !vision.landscape);
    const vc = vision.cal, have = vc && vc.landscape === vision.landscape;
    cam.pts = have ? vc.pts.map(p => p.slice()) : defaultPts(); cam.bullR = have && vc.bullR ? vc.bullR.slice() : null; cam.zoom = have && vc.zoom ? vc.zoom : null; cam.edited = false;
    renderStageMsg(); drawOverlay();
    if (!have) setTimeout(() => findBoard(true), 900);   // first time: try to place the points automatically
  }
  function defaultPts() {
    const w = vision.video.videoWidth, h = vision.video.videoHeight, r = Math.min(w, h) * 0.3;
    return [[w / 2, h / 2 - r], [w / 2 + r, h / 2], [w / 2, h / 2 + r], [w / 2 - r, h / 2]].map(([x, y]) => [x / w, y / h]);
  }
  // Board rings + wires through the current points, plus draggable handles (camera tab) or found tips.
  function drawOverlay(svg, handles) {
    svg = svg || $('#ov'); if (handles === undefined) handles = svg.id === 'ov';
    const w = vision.video.videoWidth, h = vision.video.videoHeight; if (!w) return;
    const pts = handles ? cam.pts : vision.cal && vision.cal.pts; if (!pts) { svg.innerHTML = ''; return; }
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    const px = pts.map(([u, v]) => [u * w, v * h]);
    const Hib = O.homography(px, O.CAL_TARGETS), Hbi = Hib && O.invert(Hib);
    let s = '';
    if (Hbi) {
      const P = (x, y) => O.apply(Hbi, x, y).map(v => v.toFixed(1)).join(' ');
      [(cam.bullR || [])[0] || O.R.bull, (cam.bullR || [])[1] || O.R.outer, O.R.tripleIn, O.R.tripleOut, O.R.doubleIn, O.R.doubleOut].forEach(r => {
        let d = ''; for (let a = 0; a <= 360; a += 4) { const t = a * Math.PI / 180; d += (a ? 'L' : 'M') + P(r * Math.cos(t), r * Math.sin(t)); }
        s += `<path class="ring" d="${d}"/>`; });
      let wd = ''; for (let i = 0; i < 20; i++) { const t = (81 - i * 18) * Math.PI / 180; const ob = (cam.bullR || [])[1] || O.R.outer; wd += `M${P(ob * Math.cos(t), ob * Math.sin(t))}L${P(O.R.doubleOut * Math.cos(t), O.R.doubleOut * Math.sin(t))}`; }
      s += `<path class="wire" d="${wd}"/>`;
    }
    const sc = Math.max(w, h) / 640;
    const zr = handles ? cam.zoom : vision.cal && vision.cal.zoom;
    if (zr && zr.w > 0) s += `<rect class="zoombox" x="${zr.x * w}" y="${zr.y * h}" width="${zr.w * w}" height="${zr.h * h}" rx="${8 * sc}"/>`;
    if (handles) px.forEach(([x, y], i) => {
      s += `<g class="h" data-i="${i}"><circle class="hit" cx="${x}" cy="${y}" r="${34 * sc}"/><circle class="ring2" cx="${x}" cy="${y}" r="${9 * sc}"/><text x="${x}" y="${y - 22 * sc}" font-size="${15 * sc}">${O.CAL_NAMES[i]}</text></g>`; });
    const tips = handles ? cam.tips : (vision.last && Date.now() - vision.last.at < 15000 ? vision.last.darts : []);
    tips.forEach(t => { s += `<circle class="tip" cx="${t.img.x * w}" cy="${t.img.y * h}" r="${7 * sc}"/>`; });
    svg.innerHTML = s;
  }
  // Dragging the calibration points, with a magnifier
  (function () {
    const svg = $('#ov'), loupe = $('#loupe'), lc = loupe.getContext('2d');
    const toVid = (e) => { const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; const p = pt.matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y]; };
    let grabOff = [0, 0];
    svg.addEventListener('pointerdown', e => {
      const g = e.target.closest('.h'); if (!g) return;
      cam.drag = +g.dataset.i; cam.edited = true; svg.setPointerCapture(e.pointerId);
      const w = vision.video.videoWidth, h = vision.video.videoHeight, [x, y] = toVid(e);
      grabOff = [cam.pts[cam.drag][0] * w - x, cam.pts[cam.drag][1] * h - y];
      showLoupe(e); e.preventDefault();
    });
    svg.addEventListener('pointermove', e => {
      if (cam.drag < 0) return;
      const w = vision.video.videoWidth, h = vision.video.videoHeight, [x, y] = toVid(e);
      cam.pts[cam.drag] = [Math.min(1, Math.max(0, (x + grabOff[0]) / w)), Math.min(1, Math.max(0, (y + grabOff[1]) / h))];
      drawOverlay(); showLoupe(e);
    });
    const end = () => { cam.drag = -1; loupe.classList.remove('on'); };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => svg.addEventListener(ev, end));
    window.addEventListener('blur', end);
    function showLoupe(e) {
      const st = $('#stage').getBoundingClientRect(), w = vision.video.videoWidth, h = vision.video.videoHeight;
      const k = Math.min(st.width / w, st.height / h), shown = 40 / k;  // 40 css px of picture, 3x bigger
      const [u, v] = cam.pts[cam.drag], cx = u * w, cy = v * h;
      lc.clearRect(0, 0, 240, 240);
      try { lc.drawImage(vision.video, cx - shown / 2, cy - shown / 2, shown, shown, 0, 0, 240, 240); } catch (err) { }
      lc.strokeStyle = '#F7A14A'; lc.lineWidth = 2; lc.beginPath(); lc.moveTo(120, 96); lc.lineTo(120, 144); lc.moveTo(96, 120); lc.lineTo(144, 120); lc.stroke();
      let lx = e.clientX - st.left - 60, ly = e.clientY - st.top - 170;
      if (ly < 4) ly = e.clientY - st.top + 50;
      loupe.style.left = Math.max(4, Math.min(st.width - 124, lx)) + 'px'; loupe.style.top = ly + 'px';
      loupe.classList.add('on');
    }
  })();
  $('#calReset').onclick = () => { cam.pts = defaultPts(); cam.edited = true; drawOverlay(); };
  function findBoard(quiet) {
    if (!vision.running) return;
    const b = $('#calFind'); b.disabled = true; b.lastChild.textContent = 'Looking…';
    setTimeout(async () => {     // let the button repaint first
      const zoomOn = settings.autoZoom !== false;
      const r = await (vision.findAndZoom ? vision.findAndZoom(zoomOn) : vision.autoFind()) || { error: 'link' };
      b.disabled = false; b.lastChild.textContent = 'Find board';
      if (r.pts) {
        cam.pts = r.pts; cam.bullR = r.bullR || null; cam.zoom = r.zoom || null; cam.edited = true; drawOverlay();
        const zt = r.zoom ? ` — zoomed ${r.zoom.native ? nf1.format(r.zoom.native) + '× with the camera' : nf1.format(1 / Math.max(r.zoom.w, r.zoom.h)) + '× (the box shows what is used)'}` : '';
        toast((r.quality >= 0.6 ? 'Board found' : 'Board found, roughly — drag any point that is off') + zt + ', then save');
      } else if (!quiet) toast(r.error === 'link' ? 'No answer from the camera device' : r.error === 'small' ? 'The board is too small in the picture — move the phone closer' : 'Couldn\u2019t find the board — get all of it in view with good light, or drag the points');
    }, 30);
  }
  $('#calFind').onclick = () => findBoard(false);
  $('#calSave').onclick = async () => {
    const px = cam.pts.map(([u, v]) => [u, v]);
    if (!O.homography(px, O.CAL_TARGETS)) { toast('Those points don’t make a board — spread them out'); return; }
    if (vision.remote) {
      const b = $('#calSave'); b.disabled = true;
      const cal = await vision.saveCal(cam.pts.map(p => p.slice()), cam.bullR, cam.zoom); b.disabled = false;
      if (!cal) { toast('No answer from the camera device — try again'); return; }
      if (cal.pts) { cam.pts = cal.pts.map(p => p.slice()); cam.bullR = cal.bullR || cam.bullR; drawOverlay(); } cam.edited = false;
      renderStageMsg();
      toast((cal.tuned ? 'Lined up with the wires and saved on the camera' : 'Calibration saved on the camera') + (cal.hasRef ? ' — auto-align is on' : '')); return;
    }
    const prev = settings.cal;
    let tuned = null; try { tuned = vision.fineTune(cam.pts); } catch (e) { tuned = null; }
    if (tuned) { cam.pts = tuned.pts.map(p => p.slice()); if (tuned.bullR) cam.bullR = tuned.bullR; drawOverlay(); if (!(tuned.moved > 1.5)) tuned = null; }
    settings.cal = { pts: cam.pts.map(p => p.slice()), landscape: vision.landscape, at: Date.now(), bullR: cam.bullR || null, zoom: cam.zoom || null }; cam.edited = false;
    vision.setCalibration(settings.cal);
    const ref = vision.captureRef(); if (ref) settings.cal.ref = ref;
    saveSettings(); renderStageMsg();
    toast((tuned ? 'Lined up with the wires and saved' : 'Calibration saved') + (ref ? ' — auto-align is on' : ' (auto-align needs a clearer view)'), () => { settings.cal = prev; saveSettings(); vision.setCalibration(prev); camReady(); });
  };
  $('#camTest').onclick = () => cam.testing ? stopTest() : startTest();
  function startTest() { cam.testing = true; cam.tips = []; vision.rebase(); vision.setMode('watch'); if (vision.remote) vision.setDiag(true); $('#camTest').textContent = 'Stop test'; renderReadout(); }
  function stopTest() { cam.testing = false; cam.tips = []; vision.setMode('idle'); if (vision.remote) vision.setDiag(false); $('#camTest').textContent = 'Test detection'; renderReadout(); drawOverlay(); }
  let diagT = 0;
  vision.on('diag', d => {
    if (view !== 'camera' || !cam.testing) return;
    const now = Date.now(); if (now - diagT < 300) return; diagT = now;
    const el = $('#diag'); if (!el) return;
    if (d.frozen) { el.textContent = 'Picture is not updating — close and reopen the app'; return; }
    const pct = (n) => d.area ? nf1.format(n / d.area * 100) + '%' : '—';
    const sh = d.shake ? nf1.format(Math.hypot(d.shake.dx, d.shake.dy)) : '—';
    el.textContent = `${nf0.format(d.fps)} fps · shake ${sh} px${d.shake && !d.shake.ok ? ' (lost)' : ''} · noise ${d.noise != null ? nf1.format(d.noise) : '—'} · threshold ${d.thr || '—'} · moving ${pct(d.motion || 0)} · changed ${pct(d.change || 0)} · dart needs ${pct(d.minPx || 0)}`;
  });
  function renderReadout() {
    const r = $('#readout');
    if (!cam.testing) { r.innerHTML = ''; return; }
    r.innerHTML = `<div id="diag" class="faint" style="width:100%;font-size:12px;line-height:1.5;margin-bottom:4px">Starting…</div>` + (cam.tips.length ? cam.tips.map(t => `<span class="pill success boxed">${O.label(t)}</span>`).join('') + `<span class="faint boxed" style="font-size:12px;height:24px">${cam.tips.length >= 3 ? 'Pull the darts to clear' : 'Throw again, or pull the darts to clear'}</span>`
      : `<span class="pill ok boxed">Watching</span><span class="faint boxed" style="font-size:12px;height:24px">Throw a dart</span>`);
    if (cam.tips.length >= 3) vision.setMode('removal');   // like a real turn: up to three darts, then pull them
  }
  $('#sens').oninput = e => { settings.thr = 60 - +e.target.value; vision.thr = settings.thr; saveSettings(); };
  // dart length, learned on the device that runs the camera
  function renderDartLen() {
    const el = $('#dartLenVal'), help = $('#dartLenHelp'), btn = $('#dartLenReset'); if (!el) return;
    if (vision.remote) { el.textContent = ''; btn.hidden = true; help.textContent = 'Learned on the camera device from your throws.'; return; }
    const L = (settings.lenSamples || []).slice().sort((a, b) => a - b), n = L.length;
    el.textContent = n >= 5 ? `· ${L[n >> 1]} mm` : `· learning (${n} of 5 darts)`;
  }
  vision.on('point', samples => { settings.pointSamples = samples.slice(); saveSettings(); if (view === 'camera') renderDartLen(); });
  vision.on('len', samples => { settings.lenSamples = samples.slice(); saveSettings(); if (view === 'camera') renderDartLen(); });
  $('#dartLenReset').onclick = () => { const prev = settings.lenSamples, prevP = settings.pointSamples || []; settings.lenSamples = []; settings.pointSamples = []; vision.lenSamples = []; vision.pointSamples = []; saveSettings(); renderDartLen();
    toast('Dart length reset — it is learned again from the next throws', () => { settings.lenSamples = prev; settings.pointSamples = prevP; vision.lenSamples = prev.slice(); vision.pointSamples = prevP.slice(); saveSettings(); renderDartLen(); }); };
  // detection snapshots
  const HOW = { seen: 'seen', traced: 'traced', point: 'point added', hidden: 'mostly hidden', behind: 'behind a dart', model: 'from flight', fused: '2 cameras' };
  let snaps = [];
  vision.on('snap', sn => { snaps = [sn].concat(snaps).slice(0, 8); if (view === 'camera') renderSnaps(); });
  function renderSnaps() {
    const box = $('#snapBox'); box.hidden = !snaps.length;
    $('#snaps').innerHTML = snaps.map(sn => `<figure class="snap"><img src="${sn.url}" alt="Detected ${esc(sn.label)}"><figcaption><b>${esc(sn.label)}</b><span>${HOW[sn.how] || esc(sn.how)}${sn.wire === 'moved' ? ' · wire moved' : sn.wire === 'checked' ? ' · wire ok' : sn.wire === 'dark' ? ' · moved to dark side' : ''}${vision.count > 1 && sn.cam ? ' · cam ' + sn.cam : ''}</span></figcaption></figure>`).join('');
  }
  $('#minSize').oninput = e => { settings.minSize = +e.target.value; vision.minFrac = settings.minSize / 10000; saveSettings(); };
  $('#rebase').onclick = () => {
    vision.rebase();
    const lv = vision.local || (vision.remote ? null : vision);
    if (lv && settings.cal && lv.running && lv.calOk()) { const ref = lv.captureRef(); if (ref) { settings.cal.ref = ref; lv.cal.ref = ref; saveSettings(); } }
    toast('Empty board re-taken');
  };
  vision.on('realigned', r => {
    if (r.local !== false) { settings.cal = r.cal; saveSettings(); }
    toast(r.auto ? 'Camera moved — board found again' : `Camera moved — re-aligned (${nf1.format(r.shift)} px)`);
    if (view === 'camera' && !cam.edited) { cam.pts = r.cal.pts.map(p => p.slice()); drawOverlay(); }
    const mo = $('#miniOv'); if (mo && miniOn) drawOverlay(mo, false);
  });
  function renderVoicePick() {
    const box = $('#voicePick'); if (!box) return;
    const vs = englishVoices();
    if (!vs.length) { box.innerHTML = '<div class="faint" style="font-size:13px;line-height:42px">No English voices found on this device</div>'; return; }
    const auto = pickVoice(), opts = [{ v: '', t: `Automatic (${settings.voiceName ? 'best male voice' : auto ? auto.name : '—'})` }]
      .concat(vs.slice().sort((a, b) => (MALE.test(b.name) - MALE.test(a.name)) || a.name.localeCompare(b.name)).map(v => ({ v: v.name, t: `${v.name} · ${v.lang.replace('_', '-')}` })));
    box.innerHTML = ''; box.appendChild(dropdown(opts, settings.voiceName || '', v => { settings.voiceName = v || null; saveSettings(); speak('One hundred... and eighty!', { rate: 0.78, pitch: 0.85 }); }));
  }
  $('#voiceTest').onclick = () => { const was = settings.voice; settings.voice = true; speak('One hundred... and eighty!', { rate: 0.78, pitch: 0.85 }); settings.voice = was; };
  $('#setVoice').onchange = e => { settings.voice = e.target.checked; saveSettings(); if (settings.voice) speak('Caller on'); };
  $('#setAwake').onchange = e => { settings.awake = e.target.checked; saveSettings(); };
  $('#setKeys').onchange = e => { settings.ownKeys = e.target.checked; saveSettings(); };

  /* ---------- device role card ---------- */
  const ROLE_OPTS = [{ v: 'solo', t: 'Scoreboard and camera' }, { v: 'board', t: 'Scoreboard only' }, { v: 'camera', t: 'Camera only' }];
  const HOST_STATE = { off: 'Starting…', connecting: 'Going online…', waiting: 'Waiting for the scoreboard to connect', connected: 'Connected to the scoreboard',
    offline: 'Offline — needs internet to pair, retrying', taken: 'Code in use, making a new one…', nolib: 'Pairing is not available in this browser' };
  function renderRoleCard() {
    const box = $('#roleCard'); if (!box || view !== 'camera') return;
    if (!box.dataset.built) {
      box.dataset.built = '1';
      box.innerHTML = `<div class="opt stackopt" style="padding-top:0"><div>Use this device as<small>Pair an iPhone as the camera with an iPad as the scoreboard</small></div><div id="roleDD"></div></div><div id="roleBody" style="margin-top:8px"></div>`;
      $('#roleDD').appendChild(dropdown(ROLE_OPTS, ROLE, v => { if (v === ROLE) return; settings.role = v; saveSettings(); location.reload(); }));
    }
    const body = $('#roleBody');
    if (ROLE === 'camera') {
      const st = host ? host.state : 'off';
      body.innerHTML = `<div class="faint" style="font-size:13px">Type this code on the scoreboard</div><div class="code" aria-label="Camera code">${esc(settings.camCode)}</div>
        <div class="linkstate" data-s="${st}">${HOST_STATE[st] || st}</div>
        <div class="row" style="margin-top:16px"><button class="btn primary" type="button" id="dimBtn">Dim screen</button><button class="btn ghost" type="button" id="newCode">New code</button></div>
        <p class="rolehelp">Keep Oche open on this phone and plug it in. The scoreboard runs the games; this phone only watches the board.</p>`;
      $('#dimBtn').onclick = () => { $('#dim').hidden = false; renderDim(); };
      $('#newCode').onclick = () => { settings.camCode = LINK.newCode(); saveSettings(); location.reload(); };
      return;
    }
    // Camera codes: scoreboard = camera 1 (needed) + camera 2 (optional); scoreboard and camera = an optional second camera
    const slots = ROLE === 'board' ? [{ key: 'linkCode', label: 'Camera 1', src: vision.src[0] }, { key: 'linkCode2', label: 'Camera 2 (optional)', src: vision.src[1] }]
      : [{ key: 'linkCode2', label: 'Second camera (optional)', src: vision.src[1] }];
    if (!body.dataset.slots) {
      body.dataset.slots = '1';
      body.innerHTML = (ROLE === 'solo' ? `<p class="rolehelp" style="margin:0 0 12px">This device films the board and keeps score. Add a second phone as an extra camera from the other side for better accuracy, or set this device to <b>Scoreboard only</b> and use phones as cameras.</p>` : '')
        + slots.map((sl, i) => `<div class="faint" style="font-size:13px;margin-top:${i ? 20 : 4}px">${sl.label}</div>
          <form class="codein" data-slot="${i}" autocomplete="off" style="margin-top:8px"><label class="input"><input maxlength="6" autocapitalize="characters" spellcheck="false" placeholder="ABC123" aria-label="${sl.label} code" value="${esc(settings[sl.key] || '')}"></label><button class="btn primary" type="submit">Connect</button>${settings[sl.key] && sl.key === 'linkCode2' ? '<button class="btn ghost" type="button" data-rm="1">Remove</button>' : ''}</form>
          <div class="linkstate" data-ls="${i}"></div>`).join('')
        + `<p class="rolehelp" style="margin-top:16px">Type the code shown on each camera phone (Camera tab → Camera only). With two cameras, put them on opposite sides of the board.</p>`;
      $$('form[data-slot]', body).forEach(f => {
        const sl = slots[+f.dataset.slot];
        f.onsubmit = async e => { e.preventDefault();
          const inp = f.querySelector('input'), code = LINK.cleanCode(inp.value); inp.value = code;
          if (code.length !== 6) { toast('The code has 6 letters and numbers'); return; }
          if (code === settings[sl.key === 'linkCode' ? 'linkCode2' : 'linkCode']) { toast('That code is already used for the other camera'); return; }
          const isNew = !sl.src; settings[sl.key] = code; saveSettings();
          if (isNew) { location.reload(); return; }          // a new camera joins: restart the app with it
          sl.src.setCode(code); const ok = await sl.src.start();
          if (ok) { if (vision.src[vision.ai] === sl.src) vision.setVideo(true); toast('Connected to the camera'); }
          renderRoleCard(); renderSetupCam(); };
        const rm = f.querySelector('[data-rm]'); if (rm) rm.onclick = () => { settings[sl.key] = null; saveSettings(); location.reload(); };
        keysFor(f.querySelector('input'), { title: sl.label + ' code', max: 6, code: true, submit: () => f.requestSubmit ? f.requestSubmit() : f.dispatchEvent(new Event('submit', { cancelable: true })) });
      });
    }
    slots.forEach((sl, i) => {
      const ls = $(`[data-ls="${i}"]`, body); if (!ls) return;
      const v = sl.src, code = settings[sl.key];
      const st = !code ? 'none' : v && v.running ? 'connected' : v && v.status === 'linking' ? 'linking' : v && v.status === 'nocamera' ? 'nocamera' : 'offline';
      ls.dataset.s = st;
      ls.textContent = { none: sl.key === 'linkCode' ? 'Enter the code shown on the camera phone' : 'Not used', connected: `Connected to ${code}`, linking: 'Connecting…', nocamera: 'No camera with that code is online', offline: 'Not connected' }[st];
    });
    renderCamPick();
  }
  // Which camera the Camera tab shows and calibrates
  function renderCamPick() {
    const box = $('#camPick'); if (!box) return;
    if (ROLE === 'camera' || vision.count < 2) { box.hidden = true; return; }
    box.hidden = false; box.dataset.on = String(vision.ai);
    $$('button', box).forEach((b, i) => b.setAttribute('aria-pressed', String(i === vision.ai)));
  }
  $$('#camPick button').forEach((b, i) => b.addEventListener('click', () => {
    if (i === vision.ai || i >= vision.count) return;
    if (cam.testing) stopTest();
    if (vision.remote) vision.setVideo(false);
    mountVideo($('#camHolder'));
    vision.setActive(i); renderCamPick(); enterCamera();
  }));
  function renderDim() { const d = $('#dim'); if (d.hidden) return; $('#dimState').textContent = (host ? HOST_STATE[host.state] : '') + ' · ' + (PILL[vision.status] || vision.status); }
  $('#dim').addEventListener('click', () => { $('#dim').hidden = true; });

  /* detection data for checking a wrong score */
  // the same from the game's top bar (with the camera on), so a wrong dart can be saved without leaving the game
  $('#mSave').onclick = () => saveChecks($('#mSave'));
  $('#saveRecs').onclick = () => saveChecks($('#saveRecs'));
  async function saveChecks(b) {
    b.disabled = true; const icon = b.classList.contains('icon'), old = b.textContent; if (!icon) b.textContent = 'Collecting…';
    let recs = null; try { recs = vision.getRecords ? await vision.getRecords() : (vision.records || []); } catch (e) { recs = null; }
    b.disabled = false; if (!icon) b.textContent = old;
    if (!recs) { toast('No answer from the camera device — try again'); return; }
    if (!recs.length) { toast('No darts detected yet'); return; }
    // the game as scored (with your corrections) so each camera dart can be checked against what it really was
    const gm = play.game || (history.length ? history[0] : null);
    const game = gm ? { type: gm.type, darts: gm.darts.map((d, i) => ({ i, vid: d.vid != null ? d.vid : (d.wasVid != null ? d.wasVid : null), label: O.label(d),
      camera: d.wasLabel || null, firstLook: d.firstLabel || null, byHand: d.wasVid != null, at: d.at || null })) } : null;
    const data = { app: 'oche', kind: 'detections', version: VERSION, saved: new Date().toISOString(), records: recs, game };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    const d = new Date(), z = n => String(n).padStart(2, '0');
    a.download = `oche-check-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Saved ${recs.length} dart${recs.length > 1 ? 's' : ''} for checking`);
  }
  /* backup */
  $('#exportBtn').onclick = () => {
    const data = { app: 'oche', version: VERSION, exported: new Date().toISOString(), settings, roster, history };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    const d = new Date(); a.download = `oche-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  $('#importFile').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'oche' || !Array.isArray(data.history) || !Array.isArray(data.roster)) throw new Error('not an Oche backup');
      settings = Object.assign(settings, data.settings || {}); roster = data.roster; history = data.history;
      saveSettings(); store.set('roster', roster); store.set('history', history);
      if (settings.cal) vision.setCalibration(settings.cal);
      toast(`Restored ${history.length} games and ${roster.length} players`);
    } catch (err) { toast('That file is not an Oche backup'); }
  };
  $('#wipeBtn').onclick = () => openSheet(`<h3 id="sheetTitle">Delete all data?</h3><p class="lead">Players, ${history.length} finished games and the calibration are removed from this phone. Export a backup first if you want to keep them.</p>
    <div class="row"><button class="btn ghost" type="button" id="wNo">Keep data</button><button class="btn danger" type="button" id="wYes">Delete everything</button></div>`, sh => {
    $('#wNo', sh).onclick = closeSheet;
    $('#wYes', sh).onclick = () => { ['settings', 'roster', 'history', 'current'].forEach(k => store.del(k)); location.reload(); };
  });

  /* ======================= HISTORY ======================= */
  function renderHistory() {
    const box = $('#hlist');
    $('#histSub').textContent = history.length ? `${history.length} finished game${history.length === 1 ? '' : 's'} on this phone` : 'Finished games on this phone';
    if (!history.length) { box.innerHTML = '<p class="empty">No finished games yet. Play one from the Play tab and it shows up here.</p>'; return; }
    const shown = history.slice(0, histLimit);
    box.innerHTML = shown.map((r, i) => { const w = r.players[r.winner];
      return `<button class="hrow" type="button" data-i="${i}"><b>${esc(r.players.map(p => p.name).join(' · '))}</b><small>${esc(gameTitle(r))} · ${df.format(new Date(r.finished))}</small><span class="pill success boxed" title="${esc(w ? w.name : '')}">${esc(w ? w.name : '—')}</span></button>`; }).join('')
      + (history.length > histLimit ? `<button class="btn ghost" type="button" id="more" style="align-self:center;margin-top:8px">Show more</button>` : '');
    $$('.hrow', box).forEach(b => b.onclick = () => showGame(+b.dataset.i));
    const m = $('#more'); if (m) m.onclick = () => { histLimit += 50; renderHistory(); };
  }
  let histLimit = 50;
  function showGame(i) {
    const r = history[i], g = fromRec(r), S = O.replay(g);
    const bull = r.bull && r.bull.length ? `<p class="lead" style="margin-top:16px">Bull-off: ${r.bull.map(b => { const p = r.players.find(x => x.id === b.player); return `${esc(p ? p.name : '?')} ${b.dist < 999 ? nf1.format(b.dist) + ' mm' : 'miss'}`; }).join(' · ')}</p>` : '';
    const legs = g.type === 'x01' && S.legLog.length > 1 ? `<p class="lead" style="margin-top:16px">${S.legLog.map((l, k) => `Leg ${k + 1}: ${esc(g.players[l.winner].name)} (${l.darts} darts, ${l.checkout} out)`).join('<br>')}</p>` : '';
    openSheet(`<h3 id="sheetTitle">${esc(gameTitle(g))}</h3><p class="lead">${df.format(new Date(r.finished))} · ${esc(g.players[S.winner] ? g.players[S.winner].name : '')} won</p>${resultTable(g, S)}${legs}${bull}
      <div class="row"><button class="btn danger" type="button" id="hDel"><svg class="i"><use href="#i-trash"/></svg>Delete game</button><button class="btn ghost" type="button" id="hClose">Close</button></div>`, sh => {
      $('#hClose', sh).onclick = closeSheet;
      $('#hDel', sh).onclick = () => { const rec = history.splice(i, 1)[0]; store.set('history', history); closeSheet(); renderHistory();
        toast('Game deleted', () => { history.splice(i, 0, rec); store.set('history', history); renderHistory(); }); };
    });
  }

  /* ======================= STATS ======================= */
  let statPlayer = null;
  const PERIODS = [{ v: 'all', t: 'All time' }, { v: '7', t: 'Last 7 days' }, { v: '30', t: 'Last 30 days' }, { v: '90', t: 'Last 3 months' },
    { v: '365', t: 'Last 12 months' }, { v: 'year', t: 'This year' }];
  let statPeriod = 'all';
  function periodStart(v) {
    if (v === 'all') return 0;
    if (v === 'year') { const d = new Date(Date.now()); return new Date(d.getFullYear(), 0, 1).getTime(); }
    return Date.now() - (+v) * 864e5;
  }
  function renderStats() {
    const box = $('#statsBody');
    const ids = []; history.forEach(r => r.players.forEach(p => { if (!ids.includes(p.id)) ids.push(p.id); }));
    if (!ids.length) { box.innerHTML = '<p class="empty">No stats yet. Finish a game and each player’s averages, checkouts and 180s appear here.</p>'; return; }
    if (!ids.includes(statPlayer)) statPlayer = ids[0];
    const nameOf = id => { const p = roster.find(x => x.id === id); if (p) return p.name; for (const r of history) { const q = r.players.find(x => x.id === id); if (q) return q.name; } return '?'; };
    const from = periodStart(statPeriod);
    const mx = (a, v) => v == null ? a : a == null ? v : Math.max(a, v), mn = (a, v) => v == null ? a : a == null ? v : Math.min(a, v);
    const A = { x: { games: 0, wins: 0, darts: 0, points: 0, f9p: 0, f9d: 0, coH: 0, coA: 0, hi: 0, hv: 0, n180: 0, n140: 0, n100: 0, best: null, bestAvg: null, bestF9: null, series: [] },
      a: { games: 0, wins: 0, hits: 0, darts: 0, finD: 0, finN: 0, fast: null, bestRate: null },
      k: { games: 0, wins: 0, taken: 0, mostTaken: null },
      p: { games: 0, wins: 0, rounds: 0, mm: 0, hits: 0, bestAvg: null, bestRate: null, mostHits: null } };
    history.slice().reverse().forEach(r => {
      if ((r.finished || r.created || 0) < from) return;
      const k = r.players.findIndex(p => p.id === statPlayer); if (k < 0) return;
      const g = fromRec(r), S = O.replay(g), st = S.stats[k], won = S.winner === k;
      if (g.type === 'x01') { const x = A.x; x.games++; x.wins += won; x.darts += st.darts; x.points += st.points; x.f9p += st.f9Points; x.f9d += st.f9Darts;
        x.coH += st.coHits; x.coA += st.coAttempts; x.hi = Math.max(x.hi, st.highCo); x.hv = Math.max(x.hv, ...st.visits, 0); x.n180 += st.n180; x.n140 += st.n140; x.n100 += st.n100;
        if (st.bestLeg) x.best = mn(x.best, st.bestLeg);
        if (st.darts) { const v = st.points / st.darts * 3; x.bestAvg = mx(x.bestAvg, v); x.series.push({ v, t: r.finished }); }
        if (st.f9Darts) x.bestF9 = mx(x.bestF9, st.f9Points / st.f9Darts * 3); }
      if (g.type === 'atc') { const a = A.a; a.games++; a.wins += won; a.hits += st.hits; a.darts += st.darts;
        if (won) { a.finD += st.darts; a.finN++; a.fast = mn(a.fast, st.darts); }
        if (st.darts) a.bestRate = mx(a.bestRate, st.hits / st.darts); }
      if (g.type === 'killer') { const q = A.k; q.games++; q.wins += won; q.taken += st.lifeTaken; q.mostTaken = mx(q.mostTaken, st.lifeTaken); }
      if (g.type === 'prec') { const q = A.p, n = st.visits.length; q.games++; q.wins += won; q.rounds += n; q.mm += S.total[k]; q.hits += S.hits[k];
        q.mostHits = mx(q.mostHits, S.hits[k]);
        if (n) { q.bestAvg = mn(q.bestAvg, S.total[k] / n); q.bestRate = mx(q.bestRate, S.hits[k] / n); } }
    });
    const tileH = (lbl, val, unit) => `<div class="mini"><small>${lbl}</small><strong>${val}</strong>${unit ? `<span>${unit}</span>` : ''}</div>`;
    const f1 = v => v == null ? '—' : nf1.format(v), f0 = v => v == null ? '—' : nf0.format(v), pc = v => v == null ? '—' : nf0.format(v * 100);
    const u = (v, unit) => v == null ? '' : unit;
    // one section per game: a line of averages, the line of bests under it (same column = same kind of number)
    const section = (name, meta, rows, extra) => `<section class="stsec"><div class="sub">${name}<small>${meta}</small></div>
      ${rows.map(([cap, tiles]) => `<div class="rowcap">${cap}</div><div class="kv${tiles.length === 4 ? ' kv4' : ''}">${tiles.join('')}</div>`).join('')}${extra || ''}</section>`;
    const games = (n, w) => `${n} game${n === 1 ? '' : 's'}` + (w == null ? '' : ` · ${w} won`);   // the meta line beside the heading
    const x = A.x; let html = `<div class="stfilter"><div><label>Player</label><div id="spSel"></div></div><div><label>Period</label><div id="spPer"></div></div></div>`;
    let any = false;
    if (x.games) { any = true; html += section('X01', games(x.games, x.wins) + ` · ${nf0.format(x.darts)} darts`, [
      ['Average', [tileH('3-dart average', f1(x.darts ? x.points / x.darts * 3 : null)), tileH('First 9 average', f1(x.f9d ? x.f9p / x.f9d * 3 : null)), tileH('Checkout', x.coA ? nf0.format(x.coH / x.coA * 100) : '—', x.coA ? '%' : '')]],
      ['Best', [tileH('Game average', f1(x.bestAvg)), tileH('Highest score', x.hv || '—'), tileH('Highest checkout', x.hi || '—'), tileH('Best leg', x.best || '—', x.best ? 'darts' : '')]],
      ['Totals', [tileH('180s', x.n180), tileH('140+', x.n140), tileH('100+', x.n100)]]],
      `<div class="card" style="margin-top:16px"><div class="body"><div class="sub" style="padding:0">3-dart average per game</div><div class="chartbox" id="avgChart"></div></div></div>`); }
    const a = A.a;
    if (a.games) { any = true; html += section('Around the Clock', games(a.games, a.wins), [
      ['Average', [tileH('Darts to finish', f1(a.finN ? a.finD / a.finN : null), u(a.finN || null, 'darts')), tileH('Hit rate', a.darts ? nf0.format(a.hits / a.darts * 100) : '—', a.darts ? '%' : ''), tileH('Win rate', pc(a.wins / a.games), '%')]],
      ['Best', [tileH('Fastest finish', f0(a.fast), u(a.fast, 'darts')), tileH('Hit rate', pc(a.bestRate), u(a.bestRate, '%'))]]]); }
    const q = A.k;
    if (q.games) { any = true; html += section('Killer', games(q.games, q.wins), [
      ['Average', [tileH('Lives taken', f1(q.taken / q.games), 'per game'), tileH('Win rate', pc(q.wins / q.games), '%')]],
      ['Best', [tileH('Lives taken', f0(q.mostTaken), 'in a game')]]]); }
    const P = A.p;
    if (P.games) { any = true; html += section('Precision', games(P.games, P.wins), [
      ['Average', [tileH('Per round', f1(P.rounds ? P.mm / P.rounds : null), u(P.rounds || null, 'mm')), tileH('Hit rate', pc(P.rounds ? P.hits / P.rounds : null), u(P.rounds || null, '%')), tileH('Hits per game', f1(P.hits / P.games))]],
      ['Best', [tileH('Game average', f1(P.bestAvg), u(P.bestAvg, 'mm')), tileH('Hit rate', pc(P.bestRate), u(P.bestRate, '%')), tileH('Hits in a game', f0(P.mostHits))]]]); }
    if (!any) html += `<p class="empty">No finished games for ${esc(nameOf(statPlayer))} in this period. Pick a longer period.</p>`;
    box.innerHTML = html;
    $('#spSel').appendChild(dropdown(ids.map(id => ({ v: id, t: nameOf(id) })), statPlayer, v => { statPlayer = v; renderStats(); }));
    $('#spPer').appendChild(dropdown(PERIODS, statPeriod, v => { statPeriod = v; renderStats(); }));
    if (x.series.length) drawAvgChart($('#avgChart'), x.series);
  }
  function drawAvgChart(host, series) {
    const draw = () => {
      const W = host.clientWidth, H = host.clientHeight; if (!W) return;
      const padL = 32, padR = 12, padT = 12, padB = 24;
      const vals = series.map(s => s.v), lo = Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10), hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10;
      const X = i => series.length === 1 ? (padL + W - padR) / 2 : padL + i * (W - padL - padR) / (series.length - 1);
      const Y = v => padT + (hi - v) * (H - padT - padB) / Math.max(1, hi - lo);
      let grid = ''; const step = (hi - lo) > 40 ? 20 : 10;
      for (let v = lo; v <= hi; v += step) grid += `<line x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${padL - 8}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
      const d = series.map((s, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(s.v).toFixed(1)}`).join('');
      const L = series.length - 1;
      host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="3-dart average per game, latest ${nf1.format(series[L].v)}"><g class="grid">${grid}</g><path class="ln" d="${d}"/><circle class="glow" cx="${X(L)}" cy="${Y(series[L].v)}" r="9"/><circle class="pt" cx="${X(L)}" cy="${Y(series[L].v)}" r="3.5"/><text x="${X(L)}" y="${Y(series[L].v) - 12}" text-anchor="${L ? 'end' : 'middle'}" style="fill:var(--text)">${nf1.format(series[L].v)}</text><text x="${padL}" y="${H - 4}">Oldest</text><text x="${W - padR}" y="${H - 4}" text-anchor="end">Latest</text></svg>`;
    };
    draw(); const ro = new ResizeObserver(draw); ro.observe(host);
  }

  /* ---------- Oche's own keyboard ----------
     iOS Home Screen web apps sometimes select a text field but never show the keyboard (an iOS bug).
     Oche then offers its own keys for names and camera codes. */
  const STANDALONE = navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  function openKeys(o) {
    // o: { title, value, max, code (A-Z0-9 only, upper case), done(value) } — laid out like the iPhone's Swedish keyboard
    let val = (o.value || '').slice(0, o.max || 24), page = 'abc';
    let shift = o.code || val === '' || val.endsWith(' ');
    const SHIFT = '<svg viewBox="0 0 24 24"><path d="M12 4 3.5 13H8v7h8v-7h4.5Z"/></svg>';
    const DEL = '<svg viewBox="0 0 24 24"><path d="M9 5h11v14H9l-6-7Z"/><path d="m12 9 5 6m0-6-5 6"/></svg>';
    const letters = ['qwertyuiopå', 'asdfghjklöä', 'zxcvbnm'];
    const nums = ['1234567890', '-/:;()&@"', ".,?!'"];
    const render = () => {
      const kb = $('#kb', sheet); if (!kb) return;
      const L = (ch) => { const t = shift ? ch.toUpperCase() : ch, dis = o.code && /[åäö]/.test(ch);
        return `<button type="button" data-k="${ch}" class="${dis ? 'dis' : ''}" aria-label="${t}">${t}</button>`; };
      let h;
      if (page === 'abc') {
        h = `<div class="kr">${[...letters[0]].map(L).join('')}</div><div class="kr">${[...letters[1]].map(L).join('')}</div>
          <div class="kr"><button type="button" class="fn s3${shift ? ' on' : ''}" data-k="shift" aria-label="Shift" aria-pressed="${shift}">${SHIFT}</button><span class="gap"></span>${[...letters[2]].map(L).join('')}<span class="gap"></span><button type="button" class="fn s3" data-k="del" aria-label="Delete">${DEL}</button></div>`;
      } else {
        const N = (ch) => `<button type="button" data-k="${ch.replace('"', '&quot;')}" aria-label="${ch.replace('"', '&quot;')}"${o.code && !/[0-9]/.test(ch) ? ' class="dis"' : ''}>${esc(ch)}</button>`;
        h = `<div class="kr n10">${[...nums[0]].map(N).join('')}</div><div class="kr n10">${[...nums[1]].map(N).join('')}<span class="gap"></span><span class="gap"></span></div>
          <div class="kr n10"><span class="gap"></span><span class="gap"></span><span class="gap"></span>${[...nums[2]].map(N).join('').replace(/<button /g, '<button style="grid-column:span 2" ')}<span class="gap"></span><span class="gap"></span><button type="button" class="fn s3" data-k="del" aria-label="Delete">${DEL}</button></div>`;
      }
      h += `<div class="kr"><button type="button" class="fn s3" data-k="page">${page === 'abc' ? '123' : 'ABC'}</button>${o.code ? '<span class="gap"></span>'.repeat(13) : '<button type="button" class="s13" data-k=" " style="font-size:17px">space</button>'}<button type="button" class="fn s6" data-k="ok">done</button></div><div class="pop" id="kPop"></div>`;
      kb.innerHTML = h;
    };
    const show = () => { const el = $('#kShow', sheet); if (el) el.innerHTML = esc(val) + '<span class="caret"></span>'; };
    const press = (k) => {
      if (k === 'ok') { closeSheet(); o.done(val.trim()); return; }
      if (k === 'page') { page = page === 'abc' ? '123' : 'abc'; render(); return; }
      if (k === 'shift') { if (!o.code) { shift = !shift; render(); } return; }
      if (k === 'del') { val = val.slice(0, -1); if (!o.code) shift = val === '' || val.endsWith(' '); render(); show(); return; }
      if (val.length >= (o.max || 24)) return;
      if (k === ' ') { if (val && !val.endsWith(' ')) val += ' '; }
      else val += o.code || shift ? k.toUpperCase() : k;
      if (!o.code) shift = val.endsWith(' ');   // capital at the start of each word, then lower case
      if (k !== ' ' && page === '123' && !o.code) page = 'abc';
      render(); show();
    };
    openSheet(`<h3 id="sheetTitle">${esc(o.title)}</h3><div class="keys-show${o.code ? ' code' : ''}" id="kShow"></div><div class="kb" id="kb"></div>`, sh => {
      render(); show();
      const kb = $('#kb', sh); let rep = null, repT = null;
      const stop = () => { clearTimeout(repT); clearInterval(rep); rep = repT = null; const p = $('#kPop', sh); if (p) p.style.visibility = 'hidden'; };
      kb.addEventListener('pointerdown', e => {
        const b = e.target.closest('button'); if (!b || b.classList.contains('dis')) return;
        e.preventDefault(); const k = b.dataset.k;
        const r = b.getBoundingClientRect(), kr = kb.getBoundingClientRect(), label = b.textContent;
        press(k);
        // letter preview above the key, like the iPhone (drawn after the keys are redrawn)
        if (k.length === 1 && k !== ' ') {
          const p = $('#kPop', sh);
          if (p) { p.textContent = label; p.style.left = (r.left - kr.left + r.width / 2) + 'px'; p.style.top = (r.top - kr.top + 4) + 'px'; p.style.visibility = 'visible'; }
        }
        if (k === 'del') repT = setTimeout(() => { rep = setInterval(() => press('del'), 90); }, 450);   // hold to keep deleting
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => kb.addEventListener(ev, stop));
      kb.addEventListener('click', e => e.preventDefault());
    });
  }
  // Hook a text field: use Oche's keys when chosen, or when the iPhone keyboard did not appear
  function keysFor(inp, o) {
    const use = () => { inp.blur(); openKeys(Object.assign({ value: inp.value, done: v => { inp.value = v; o.submit(v); } }, o)); };
    inp.addEventListener('pointerdown', e => { if (settings.ownKeys) { e.preventDefault(); use(); } });
    inp.addEventListener('focus', () => {
      if (settings.ownKeys) { use(); return; }
      if (!STANDALONE) return;
      const h0 = window.innerHeight;
      setTimeout(() => {
        const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        if (document.activeElement === inp && vh > h0 * 0.82) {      // no keyboard came up
          settings.ownKeys = true; saveSettings(); use();
          toast("The iPhone keyboard didn't open, so Oche's own keys are on (Camera tab to change)");
        }
      }, 700);
    });
  }
  keysFor($('#newName'), { title: 'Player name', max: 24, submit: () => { const f = $('#addForm'); f.requestSubmit ? f.requestSubmit() : f.dispatchEvent(new Event('submit', { cancelable: true })); } });

  /* ---------- updates: a Home Screen app keeps its own copy, so check GitHub for a newer one ---------- */
  async function hardUpdate() {
    try { if (navigator.serviceWorker) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); } catch (e) { }
    try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch (e) { }
    location.replace(location.pathname + '?v=' + Date.now());
  }
  async function checkUpdate(manual) {
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error();
      const v = (await r.json()).version;
      if (v && v !== VERSION) {
        const n = $('#updateNote'); n.hidden = false; n.querySelector('span').textContent = `Oche ${v} is available (this is ${VERSION}).`;
        if (manual) hardUpdate();
      } else if (manual) toast(`Oche ${VERSION} is the newest version`);
    } catch (e) { if (manual) toast('Could not check for updates — are you online?'); }
  }
  $('#updateBtn').onclick = hardUpdate;
  $('#checkUpd').onclick = () => checkUpdate(true);
  if (location.search.includes('v=')) window.history.replaceState(null, '', location.pathname);
  setTimeout(() => checkUpdate(false), 1500);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(false); });

  /* ---------- start ---------- */
  if (ROLE === 'camera') {
    document.body.classList.add('cam-role');
    showView('camera');
    $('#camTitle').firstChild.textContent = 'Camera mode';
    host.start();
    vision.start().then(ok => { if (ok) { camReady(); host.hello(); keepAwake(true); } else renderStageMsg(); });
  } else {
    showView('play');
    // connect to cameras on other devices straight away (a local camera only starts when a game or the Camera tab needs it)
    sources.forEach(v => { if (v.remote && v.code) v.start().then(() => { renderRoleCard(); renderSetupCam(); }); });
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
  window.__oche = { play, vision, settings, O };   // for debugging
})();
