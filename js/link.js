/* Oche link: iPhone as the camera, iPad as the scoreboard.
   The camera device registers under a short code on the PeerJS relay; the scoreboard types the code and connects.
   The relay only introduces the two devices. Darts and video then go directly between them (WebRTC). */
(function (root) {
  'use strict';
  const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const newCode = () => Array.from({ length: 6 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');
  const peerId = (code) => 'oche-cam-' + String(code).toUpperCase();
  const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

  class Emitter {
    constructor() { this.listeners = {}; }
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, d) { (this.listeners[ev] || []).forEach(fn => { try { fn(d); } catch (e) { console.error(e); } }); }
  }
  const slimDart = (d) => ({ seg: d.seg, mult: d.mult, value: d.value, x: d.x, y: d.y, src: 'cam', img: d.img, how: d.how, cam: d.cam, vid: d.vid });
  const slimCal = (c) => c ? { pts: c.pts, landscape: c.landscape, at: c.at, hasRef: !!c.ref, tuned: !!c.tuned, bullR: c.bullR || null, zoom: c.zoom || null } : null;

  /* ---------- Camera side (iPhone): runs the detector, takes orders from the scoreboard ---------- */
  class CameraHost extends Emitter {
    constructor(vision, code, peerOpts) {
      super(); this.v = vision; this.code = code; this.peerOpts = peerOpts || {}; this.conn = null; this.state = 'off'; this.diagOn = false;
      vision.on('status', s => this.send({ t: 'status', s }));
      vision.on('darts', ds => this.send({ t: 'darts', darts: ds.map(slimDart) }));
      vision.on('cleared', () => this.send({ t: 'cleared' }));
      vision.on('corrected', c => this.send({ t: 'corrected', vid: c.vid, dart: slimDart(c.dart) }));
      vision.on('snap', sn => this.send({ t: 'snap', s: sn }));
      vision.on('realigned', r => this.send({ t: 'realigned', cal: slimCal(r.cal), auto: !!r.auto, shift: r.shift || 0 }));
      let dT = 0;
      vision.on('diag', d => { if (!this.diagOn) return; const now = Date.now(); if (now - dT < 300) return; dT = now;
        this.send({ t: 'diag', d: { fps: d.fps, shake: d.shake && { dx: d.shake.dx, dy: d.shake.dy, ok: d.shake.ok }, noise: d.noise, thr: d.thr, motion: d.motion, change: d.change, minPx: d.minPx, area: d.area, frozen: d.frozen } }); });
    }
    setState(s) { if (s !== this.state) { this.state = s; this.emit('state', s); } }
    start() {
      if (this.peer && !this.peer.destroyed) return;
      if (!root.Peer) { this.setState('nolib'); return; }
      this.setState('connecting');
      const p = this.peer = new root.Peer(peerId(this.code), Object.assign({ debug: 1 }, this.peerOpts));
      p.on('open', () => this.setState(this.conn && this.conn.open ? 'connected' : 'waiting'));
      p.on('connection', c => {
        if (this.conn && this.conn !== c) { try { this.conn.close(); } catch (e) { } }
        this.conn = c;
        c.on('open', () => { this.setState('connected'); this.hello(); this.emit('board', c.metadata || {}); });
        c.on('data', m => this.handle(m));
        c.on('close', () => { if (this.conn === c) { this.conn = null; this.stopVideo(); this.v.setMode('idle'); this.diagOn = false; this.setState(p.disconnected ? 'offline' : 'waiting'); } });
      });
      p.on('error', e => {
        if (e.type === 'unavailable-id') { this.setState('taken'); this.emit('taken'); return; }
        if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) { this.setState('offline'); this.retry(); }
      });
      p.on('disconnected', () => { if (!(this.conn && this.conn.open)) this.setState('offline'); this.retry(); });
    }
    retry() {
      clearTimeout(this.rt);
      this.rt = setTimeout(() => {
        if (!this.peer || this.peer.destroyed) { this.peer = null; this.start(); }
        else if (this.peer.disconnected) { try { this.peer.reconnect(); } catch (e) { this.peer.destroy(); this.peer = null; this.start(); } }
      }, 4000);
    }
    stop() { clearTimeout(this.rt); this.stopVideo(); if (this.peer) this.peer.destroy(); this.peer = null; this.conn = null; this.setState('off'); }
    send(m) { if (this.conn && this.conn.open) { try { this.conn.send(m); } catch (e) { } } }
    hello() {
      this.send({ t: 'hello', running: this.v.running, landscape: this.v.running ? this.v.landscape : null, cal: slimCal(this.v.cal), status: this.v.status });
    }
    startVideo() {
      if (!this.conn || !this.v.stream || !this.peer) return;
      this.stopVideo();
      this.call = this.peer.call(this.conn.peer, this.v.stream);
    }
    stopVideo() { if (this.call) { try { this.call.close(); } catch (e) { } this.call = null; } }
    async handle(m) {
      if (!m || typeof m !== 'object') return;
      const v = this.v;
      if (m.t === 'mode' && ['idle', 'watch', 'removal'].includes(m.m)) { if (!v.running) await v.start(); v.setMode(m.m); this.hello(); }
      else if (m.t === 'start') { const ok = await v.start(); this.hello(); this.send({ t: 'started', ok }); }
      else if (m.t === 'rebase') { v.rebase(); if (v.cal && v.calOk()) { const ref = v.captureRef(); if (ref) { v.cal.ref = ref; this.emit('cal', v.cal); } } }
      else if (m.t === 'recs') this.send({ t: 'recs', id: m.id, r: v.records || [] });
      else if (m.t === 'find') { if (!v.running) await v.start(); const r = v.findAndZoom ? await v.findAndZoom(!!m.zoom) : v.autoFind(); this.send({ t: 'found', id: m.id, r: r.pts ? { pts: r.pts, quality: r.quality, bullR: r.bullR, zoom: r.zoom || null } : { error: r.error } }); }
      else if (m.t === 'setcal' && Array.isArray(m.pts) && m.pts.length === 4) {
        let pts = m.pts.map(p => [+p[0], +p[1]]), tuned = false, bullR = Array.isArray(m.bullR) ? m.bullR : null;
        try { const ft = v.fineTune && v.fineTune(pts); if (ft) { pts = ft.pts; tuned = ft.moved > 1.5; if (ft.bullR) bullR = ft.bullR; } } catch (e) { /* keep the points */ }
        const zoom = m.zoom && (m.zoom.native > 0 || (m.zoom.w > 0 && m.zoom.h > 0)) ? m.zoom : null;
        const cal = { pts, landscape: v.landscape, at: Date.now(), tuned, bullR, zoom };
        v.setCalibration(cal); const ref = v.captureRef(); if (ref) cal.ref = ref;
        this.emit('cal', cal); this.send({ t: 'cal', id: m.id, cal: slimCal(cal) });
      }
      else if (m.t === 'video') { if (m.on) { if (!v.running) await v.start(); this.startVideo(); } else this.stopVideo(); }
      else if (m.t === 'diag') this.diagOn = !!m.on;
      else if (m.t === 'settings') { if (typeof m.thr === 'number') v.thr = m.thr; if (typeof m.minFrac === 'number') v.minFrac = m.minFrac; this.emit('settings', m); }
    }
  }

  /* ---------- Scoreboard side (iPad): looks like a local Vision to the rest of the app ---------- */
  class RemoteVision extends Emitter {
    constructor(code, peerOpts) {
      super(); this.code = code || ''; this.peerOpts = peerOpts || {};
      this.video = document.createElement('video'); this.video.setAttribute('playsinline', ''); this.video.muted = true; this.video.autoplay = true;
      this.status = 'offline'; this.running = false; this.cal = null; this.last = null; this.mode = 'idle'; this.remote = true;
      this._thr = 14; this._minFrac = 0.0012; this.waiters = {}; this.seq = 0; this.camLandscape = null;
    }
    setStatus(s) { if (s !== this.status) { this.status = s; this.emit('status', s); } }
    get landscape() { return this.camLandscape != null ? this.camLandscape : (this.cal ? this.cal.landscape : true); }
    get thr() { return this._thr; } set thr(v) { this._thr = v; this.send({ t: 'settings', thr: v }); }
    get minFrac() { return this._minFrac; } set minFrac(v) { this._minFrac = v; this.send({ t: 'settings', minFrac: v }); }
    setCode(code) { if (code !== this.code) { this.code = code; this.disconnect(); } }
    ensurePeer() {
      if (this.peer && !this.peer.destroyed) return Promise.resolve(this.peer);
      if (!root.Peer) return Promise.reject(new Error('nolib'));
      return new Promise((res, rej) => {
        const p = this.peer = new root.Peer(Object.assign({ debug: 1 }, this.peerOpts));
        const t = setTimeout(() => rej(new Error('timeout')), 9000);
        p.on('open', () => { clearTimeout(t); res(p); });
        p.on('call', call => { call.answer(); call.on('stream', s => { this.video.srcObject = s; this.video.play().catch(() => { }); this.emit('video', true); }); call.on('close', () => this.emit('video', false)); });
        p.on('error', e => {
          if (e.type === 'peer-unavailable') { this.setStatus('nocamera'); this.running = false; this.scheduleRetry(); }
          else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) { this.setStatus('offline'); this.scheduleRetry(); }
          clearTimeout(t); rej(e);
        });
        p.on('disconnected', () => { setTimeout(() => { if (p.disconnected && !p.destroyed) { try { p.reconnect(); } catch (e) { } } }, 2000); });
      });
    }
    scheduleRetry() { clearTimeout(this.rt); if (this.wantLink) this.rt = setTimeout(() => this.connect().catch(() => { }), 5000); }
    connect() {
      if (!this.code) { this.setStatus('nocode'); return Promise.resolve(false); }
      if (this.conn && this.conn.open) return Promise.resolve(true);
      this.wantLink = true; this.setStatus('linking');
      return this.ensurePeer().then(p => new Promise(res => {
        const c = this.conn = p.connect(peerId(this.code), { reliable: true, metadata: { app: 'oche' } });
        const t = setTimeout(() => { if (!c.open) { this.setStatus(this.status === 'nocamera' ? 'nocamera' : 'offline'); res(false); this.scheduleRetry(); } }, 9000);
        c.on('open', () => { clearTimeout(t); this.running = true; this.setStatus('ready'); this.send({ t: 'mode', m: this.mode }); this.send({ t: 'settings', thr: this._thr, minFrac: this._minFrac }); if (this.wantVideo) this.send({ t: 'video', on: true }); if (this.wantDiag) this.send({ t: 'diag', on: true }); this.emit('link', true); res(true); });
        c.on('data', m => this.handle(m));
        c.on('close', () => { if (this.conn === c) { this.conn = null; this.running = false; this.setStatus('offline'); this.emit('link', false); this.scheduleRetry(); } });
      })).catch(() => false);
    }
    disconnect() { this.wantLink = false; clearTimeout(this.rt); if (this.conn) { try { this.conn.close(); } catch (e) { } } this.conn = null; this.running = false; this.setStatus('offline'); }
    send(m) { if (this.conn && this.conn.open) { try { this.conn.send(m); return true; } catch (e) { } } return false; }
    ask(m, timeout) {
      const id = ++this.seq; m.id = id;
      return new Promise(res => { this.waiters[id] = res; if (!this.send(m)) { delete this.waiters[id]; res(null); return; }
        setTimeout(() => { if (this.waiters[id]) { delete this.waiters[id]; res(null); } }, timeout || 12000); });
    }
    handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.id && this.waiters[m.id]) { const w = this.waiters[m.id]; delete this.waiters[m.id]; w(m); }
      switch (m.t) {
        case 'hello': this.camLandscape = m.landscape; if (m.cal) { this.cal = m.cal; this.emit('cal', m.cal); } if (m.status) this.setStatus(m.status === 'off' ? 'ready' : m.status); break;
        case 'status': this.setStatus(m.s === 'off' ? 'ready' : m.s); break;
        case 'darts': this.last = { darts: m.darts, at: Date.now() }; this.emit('darts', m.darts); break;
        case 'cleared': this.emit('cleared'); break;
        case 'corrected': if (m.dart) this.emit('corrected', { vid: m.vid, dart: m.dart }); break;
        case 'realigned': this.cal = m.cal; this.emit('cal', m.cal); this.emit('realigned', { cal: m.cal, auto: m.auto, shift: m.shift }); break;
        case 'cal': this.cal = m.cal; this.emit('cal', m.cal); break;
        case 'diag': this.emit('diag', m.d); break;
        case 'snap': if (m.s && typeof m.s.url === 'string' && m.s.url.startsWith('data:image/jpeg')) this.emit('snap', m.s); break;
      }
    }
    /* Vision-like API used by the app */
    async start() { this.wantLink = true; return this.connect(); }
    stop() { this.setMode('idle'); this.setVideo(false); }
    setMode(m) { this.mode = m; this.send({ t: 'mode', m }); }
    rebase() { this.send({ t: 'rebase' }); }
    setCalibration(cal) { if (cal) this.cal = cal; }
    calOk() { return this.running && !!this.cal; }
    captureRef() { return null; }
    async autoFind() { const r = await this.ask({ t: 'find' }); return r ? r.r : { error: 'link' }; }
    async findAndZoom(on) { const r = await this.ask({ t: 'find', zoom: !!on }, 20000); return r ? r.r : { error: 'link' }; }
    async getRecords() { const r = await this.ask({ t: 'recs' }, 45000); return r && Array.isArray(r.r) ? r.r : null; }
    async saveCal(pts, bullR, zoom) { const r = await this.ask({ t: 'setcal', pts, bullR, zoom: zoom || null }); if (r && r.cal) { this.cal = r.cal; return r.cal; } return null; }
    setVideo(on) { this.wantVideo = on; this.send({ t: 'video', on }); if (!on) this.video.srcObject = null; }
    setDiag(on) { this.wantDiag = on; this.send({ t: 'diag', on }); }
  }


  /* ---------- Several cameras as one ----------
     Each camera's estimate is good across its line of sight and weak along it (a point seen a little above the board
     lands further from that camera). Two cameras from different sides therefore complement each other: each report
     gets a 2D uncertainty stretched along its line of sight, and the darts are combined by weighted least squares.
     If only one camera reports a dart (the other's view is blocked), that report is used alone after a short wait. */
  // how sure each camera is along its line of sight, by how the tip was found (mm); a guessed tip is much less sure
  const SIG_ACROSS = 3, SIG_ALONG = { seen: 8, traced: 7, normal: 9, point: 10, fused: 8, behind: 20, model: 22, hidden: 25 };
  const RANK = { seen: 0, traced: 0, fused: 0, normal: 1, point: 1, behind: 2, model: 3, hidden: 3 };
  function fuseDarts(list) {
    if (list.length === 1) return list[0];
    // far apart: one camera is wrong (usually a guessed tip), so averaging would put the dart where neither saw it.
    // Take the more certain one instead.
    if (list.length === 2 && Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y) > 25) {
      const r = d => (RANK[d.how] ?? 2) * 100 + (SIG_ALONG[d.how] || 9);
      const best = r(list[1]) < r(list[0]) ? list[1] : list[0];
      return Object.assign({}, best, { from: list.map(d => [d.x, d.y]), picked: true });
    }
    let a = 0, b = 0, c = 0, rx = 0, ry = 0;
    for (const d of list) {
      let ux = 0, uy = 0;
      if (d.cam) { ux = d.x - d.cam[0]; uy = d.y - d.cam[1]; const l = Math.hypot(ux, uy) || 1; ux /= l; uy /= l; }
      const wc = 1 / SIG_ACROSS ** 2, wa = d.cam ? 1 / (SIG_ALONG[d.how] || 9) ** 2 : wc;
      // information matrix: wc * (I - u u^T) + wa * u u^T
      const m11 = wc + (wa - wc) * ux * ux, m12 = (wa - wc) * ux * uy, m22 = wc + (wa - wc) * uy * uy;
      a += m11; b += m12; c += m22; rx += m11 * d.x + m12 * d.y; ry += m12 * d.x + m22 * d.y;
    }
    const det = a * c - b * b; if (Math.abs(det) < 1e-12) return list[0];
    const x = (c * rx - b * ry) / det, y = (a * ry - b * rx) / det;
    const O = root.Oche;
    return Object.assign(O.scoreAt(x, y), { x, y, src: 'cam', how: 'fused', img: list[0].img, from: list.map(d => [d.x, d.y]) });
  }

  class Fusion extends Emitter {
    async getRecords() { const all = []; for (let i = 0; i < this.src.length; i++) { const v = this.src[i]; const r = v.getRecords ? await v.getRecords() : (v.records || []); if (r) r.forEach(x => all.push(Object.assign({}, x, { camera: i + 1 }))); } return all; }   // x.cam is the camera's own field: keep it, add the camera number
    constructor(sources) {
      super(); this.src = sources; this.ai = 0; this.pending = []; this.seq = sources.map(() => 0); this.clearedBy = new Set(); this.mode = 'idle';
      sources.forEach((v, i) => {
        v.on('status', s => { if (i === this.ai) this.emit('status', s); else this.emit('status2', { i, s }); });
        v.on('darts', ds => this.onDarts(i, ds));
        v.on('cleared', () => this.onCleared(i));
        v.on('corrected', c => { if (this.watching() <= 1) this.emit('corrected', c); });
        v.on('realigned', r => this.emit('realigned', Object.assign({ src: i, local: !v.remote }, r)));
        v.on('cal', cal => { if (i === this.ai) this.emit('cal', cal); });
        v.on('link', on => this.emit('link', { i, on }));
        v.on('video', on => { if (i === this.ai) this.emit('video', on); });
        v.on('diag', d => { if (i === this.ai) this.emit('diag', d); });
        v.on('snap', sn => this.emit('snap', Object.assign({ cam: i + 1 }, sn)));
        v.on('len', l => this.emit('len', l));
        v.on('point', l => this.emit('point', l));
      });
    }
    get count() { return this.src.length; }
    get act() { return this.src[this.ai]; }
    get local() { return this.src.find(v => !v.remote) || null; }
    setActive(i) { if (i >= 0 && i < this.src.length) this.ai = i; }
    // camera-specific things go to the selected camera
    get video() { return this.act.video; } get remote() { return !!this.act.remote; } get cal() { return this.act.cal; }
    get landscape() { return this.act.landscape; } get last() { return this.act.last; } get status() { return this.act.status; }
    get running() { return this.act.running; } get anyRunning() { return this.src.some(v => v.running); }
    get runningCount() { return this.src.filter(v => v.running).length; }
    get stream() { return this.act.stream; } get snaps() { return this.act.snaps; }
    calOk() { return this.act.calOk(); } captureRef() { return this.act.captureRef(); } autoFind() { return this.act.autoFind(); } findAndZoom(on) { return this.act.findAndZoom ? this.act.findAndZoom(on) : this.act.autoFind(); }
    saveCal(pts, bullR, zoom) { return this.act.saveCal(pts, bullR, zoom); } fineTune(pts) { return this.act.fineTune ? this.act.fineTune(pts) : null; } setVideo(on) { if (this.act.setVideo) this.act.setVideo(on); } setDiag(on) { if (this.act.setDiag) this.act.setDiag(on); }
    setCalibration(cal) { const l = this.local; if (l) l.setCalibration(cal); }
    // the game drives all cameras together
    async start() { const r = await Promise.all(this.src.map(v => Promise.resolve(v.start()).catch(() => false))); return r.some(Boolean); }
    stop() { this.src.forEach(v => v.stop()); }
    setMode(m) {
      if (m !== 'removal') { this.flush(); this.seq = this.src.map(() => 0); this.sent = []; }
      this.clearedBy.clear(); clearTimeout(this.clearT); this.mode = m; this.src.forEach(v => v.setMode(m));
    }
    rebase() { this.src.forEach(v => v.rebase()); }
    set thr(x) { this.src.forEach(v => { v.thr = x; }); } get thr() { return this.act.thr; }
    set minFrac(x) { this.src.forEach(v => { v.minFrac = x; }); } get minFrac() { return this.act.minFrac; }
    set lenSamples(x) { const l = this.local; if (l) l.lenSamples = x; } get lenSamples() { const l = this.local; return l ? l.lenSamples : []; }
    set pointSamples(x) { const l = this.local; if (l) l.pointSamples = x; } get pointSamples() { const l = this.local; return l ? l.pointSamples : []; }
    watching() { return this.src.filter(v => v.running && v.calOk()).length; }
    // Two cameras see the same dart: pair the two reports into one dart. Pair by place first (same dart, < 35 mm), then
    // by order in the turn (k-th dart of each camera, < 150 mm, so a badly guessed tip still pairs). A report with no
    // partner waits up to 2.5 s for the other camera; if the partner arrives after the dart was already sent, it is
    // never a new dart: it is merged in and sent as a correction of the dart already scored.
    onDarts(i, ds) {
      if (this.watching() <= 1) { this.emit('darts', ds); return; }
      const near = (p, d, lim) => Math.hypot(p.d.x - d.x, p.d.y - d.y) < lim;
      for (const d of ds) {
        const k = ++this.seq[i];
        const sent = this.sent || (this.sent = []);
        const late = sent.find(p => p.i !== i && !p.paired && near(p, d, 35)) || sent.find(p => p.i !== i && !p.paired && p.k === k && near(p, d, 150));
        if (late) {
          late.paired = true;
          const f = Object.assign(fuseDarts([late.d, d]), { vid: late.vid });
          if (f.seg !== late.d.seg || f.mult !== late.d.mult || Math.hypot(f.x - late.d.x, f.y - late.d.y) > 2) this.emit('corrected', { vid: late.vid, dart: f });
          continue;
        }
        const m = this.pending.find(p => p.i !== i && near(p, d, 35)) || this.pending.find(p => p.i !== i && p.k === k && near(p, d, 150));
        if (m) {
          // darts reported before this one that the other camera missed go first, so the game gets them in order
          this.pending.slice(0, this.pending.indexOf(m)).forEach(p => this.sendAlone(p));
          clearTimeout(m.t); this.pending.splice(this.pending.indexOf(m), 1);
          const vid = 'f' + (this.vidN = (this.vidN || 0) + 1);
          sent.push({ i: m.i, k: m.k, d: m.d, vid, paired: true });
          this.emit('darts', [Object.assign(fuseDarts([m.d, d]), { vid })]);
        } else {
          const p = { i, k, d }; p.t = setTimeout(() => this.sendAlone(p), 2500); this.pending.push(p);
        }
      }
    }
    sendAlone(p) {
      const j = this.pending.indexOf(p); if (j < 0) return;
      this.pending.splice(j, 1); clearTimeout(p.t);
      const vid = 'f' + (this.vidN = (this.vidN || 0) + 1);
      (this.sent || (this.sent = [])).push({ i: p.i, k: p.k, d: p.d, vid, paired: false });
      this.emit('darts', [Object.assign({}, p.d, { vid })]);
    }
    flush() { this.pending.slice().forEach(p => this.sendAlone(p)); }
    onCleared(i) {
      const n = this.watching();
      if (n <= 1) { this.emit('cleared'); return; }
      this.clearedBy.add(i);
      const fire = () => { clearTimeout(this.clearT); this.clearedBy.clear(); this.flush(); this.seq = this.src.map(() => 0); this.sent = []; this.mode = 'watch'; this.src.forEach(v => v.setMode('watch')); this.emit('cleared'); };
      if (this.clearedBy.size >= n) fire(); else { clearTimeout(this.clearT); this.clearT = setTimeout(fire, 2500); }
    }
  }

  const api = { CameraHost, RemoteVision, Fusion, fuseDarts, newCode, cleanCode, peerId };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OcheLink = api;
})(typeof window !== 'undefined' ? window : this);
