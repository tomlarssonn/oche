/* Oche vision: camera, calibration and dart detection by comparing frames.
   The board and camera are still, so a new dart is whatever changed since the last still frame.
   Pure helpers are exported for testing; the Vision class drives the camera in the browser. */
(function (root) {
  'use strict';
  const O = root.Oche || (typeof require !== 'undefined' ? require('./core.js') : null);

  /* ---------- Pure helpers (work on grey Uint8Arrays of the region of interest) ---------- */

  // Board->image homography decomposition: image direction of the board normal (pointing out of the board)
  function normalDir(Hbi, bx, by, f, cx, cy) {
    // M = K^-1 * H
    const k = (r, c) => Hbi[r * 3 + c];
    const m = [];
    for (let c = 0; c < 3; c++) m.push([(k(0, c) - cx * k(2, c)) / f, (k(1, c) - cy * k(2, c)) / f, k(2, c)]);
    const n1 = Math.hypot(...m[0]), n2 = Math.hypot(...m[1]);
    if (!n1 || !n2) return null;
    const lam = 2 / (n1 + n2);
    let r1 = m[0].map(v => v / n1), r2 = m[1].map(v => v / n2), t = m[2].map(v => v * lam);
    if (t[2] < 0) { r1 = r1.map(v => -v); r2 = r2.map(v => -v); t = t.map(v => -v); }
    let r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    if (r3[0] * -t[0] + r3[1] * -t[1] + r3[2] * -t[2] < 0) r3 = r3.map(v => -v);
    const P = [r1[0] * bx + r2[0] * by + t[0], r1[1] * bx + r2[1] * by + t[1], r1[2] * bx + r2[2] * by + t[2]];
    const Q = P.map((v, i) => v + r3[i] * 40);
    const proj = (X) => [f * X[0] / X[2] + cx, f * X[1] / X[2] + cy];
    const a = proj(P), b = proj(Q), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    return L > 1e-6 ? { x: dx / L, y: dy / L, len: L } : null;
  }

  // Bounding box (in image pixels) of the board out to radius rMax, clamped to the frame.
  function roiFor(Hbi, W, H, rMax) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let a = 0; a < 360; a += 5) {
      const [u, v] = O.apply(Hbi, rMax * Math.cos(a * Math.PI / 180), rMax * Math.sin(a * Math.PI / 180));
      x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }

  // 1 where the image pixel lies on the board (radius <= rMax), else 0.
  function maskFor(Hib, roi, rMax) {
    const m = new Uint8Array(roi.w * roi.h); let n = 0;
    for (let y = 0; y < roi.h; y++) for (let x = 0; x < roi.w; x++) {
      const [bx, by] = O.apply(Hib, x + roi.x + .5, y + roi.y + .5);
      if (bx * bx + by * by <= rMax * rMax) { m[y * roi.w + x] = 1; n++; }
    }
    m.count = n; return m;
  }

  // RGBA -> grey with a 3x3 box blur (cuts sensor noise).
  function grey(rgba, w, h, out) {
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < w * h; i += 4, j++) g[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    out = out || new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; s += g[yy * w + xx]; c++; } }
      out[y * w + x] = s / c;
    }
    return out;
  }

  // Count of masked pixels whose brightness changed by more than thr; fills bin (0/1) when given.
  function diff(a, b, mask, thr, bin) {
    let n = 0;
    for (let i = 0; i < a.length; i++) {
      const on = mask[i] && Math.abs(a[i] - b[i]) > thr ? 1 : 0;
      if (bin) bin[i] = on; n += on;
    }
    return n;
  }

  // Connected groups of changed pixels (8-connected, after a 1 px dilation so shaft and flight join).
  function blobs(bin, w, h, minPx, mergeDist) {
    const d = new Uint8Array(bin.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!bin[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) d[yy * w + xx] = 1;
      }
    }
    const lab = new Int32Array(bin.length), out = [], stack = [];
    let id = 0;
    for (let s = 0; s < d.length; s++) {
      if (!d[s] || lab[s]) continue;
      id++; const px = []; stack.push(s); lab[s] = id;
      while (stack.length) {
        const p = stack.pop(); if (bin[p]) px.push(p);
        const x = p % w, y = (p - x) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx; if (d[q] && !lab[q]) { lab[q] = id; stack.push(q); }
        }
      }
      if (px.length >= Math.max(4, minPx * 0.15)) out.push(px);
    }
    // A dart often breaks into pieces (a thin barrel over a light segment barely changes):
    // join pieces whose bounding boxes are closer than mergeDist.
    if (mergeDist > 0 && out.length > 1) {
      const box = out.map(px => { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
        for (const p of px) { const x = p % w, y = (p - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        return [x0, y0, x1, y1]; });
      const par = out.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
      for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
        const a = box[i], b = box[j];
        const gx = Math.max(0, a[0] - b[2], b[0] - a[2]), gy = Math.max(0, a[1] - b[3], b[1] - a[3]);
        if (Math.hypot(gx, gy) <= mergeDist) par[find(i)] = find(j);
      }
      const groups = {};
      out.forEach((px, i) => { const r = find(i); (groups[r] = groups[r] || []).push(px); });
      return Object.values(groups).map(g => [].concat(...g)).filter(px => px.length >= minPx).sort((a, b) => b.length - a.length);
    }
    return out.filter(px => px.length >= minPx).sort((a, b) => b.length - a.length);
  }

  // Tip of a dart blob. ndir = image direction pointing out of the board (null if unknown).
  // The tip is where the dart meets the board: the end of the blob that is lowest along the board normal,
  // or, without a normal, the narrow end (the flights make the other end wide).
  function tipOf(px, w, ndir) {
    const n = px.length; let mx = 0, my = 0;
    const X = new Float32Array(n), Y = new Float32Array(n);
    for (let i = 0; i < n; i++) { X[i] = px[i] % w; Y[i] = (px[i] - X[i]) / w; mx += X[i]; my += Y[i]; }
    mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < n; i++) { const dx = X[i] - mx, dy = Y[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ax = Math.cos(ang), ay = Math.sin(ang);
    const l1 = (sxx + syy) / 2 + Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy), l2 = (sxx + syy) / 2 - Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
    const elong = l2 > 0 ? Math.sqrt(l1 / l2) : 99;
    const t = new Float32Array(n), s = new Float32Array(n);
    let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < n; i++) {
      t[i] = (X[i] - mx) * ax + (Y[i] - my) * ay; s[i] = (X[i] - mx) * -ay + (Y[i] - my) * ax;
      if (t[i] < tmin) tmin = t[i]; if (t[i] > tmax) tmax = t[i];
    }
    const span = tmax - tmin, band = Math.max(2, span * 0.15);
    // which end is the tip?
    let sign;
    const along = ndir ? ax * ndir.x + ay * ndir.y : 0;
    if (ndir && Math.abs(along) > 0.3 && elong > 1.6) sign = along > 0 ? 1 : -1;   // tip is at the low (board) end (1 = tmin)
    else if (ndir && elong <= 1.6) {
      // compact blob (dart seen nearly end-on): take the pixels lowest along the normal
      let best = []; const h = new Float32Array(n);
      for (let i = 0; i < n; i++) h[i] = X[i] * ndir.x + Y[i] * ndir.y;
      const idx = Array.from(h.keys()).sort((a, b) => h[a] - h[b]).slice(0, Math.max(3, Math.round(n * 0.05)));
      let sx = 0, sy = 0; idx.forEach(i => { sx += X[i]; sy += Y[i]; });
      return { x: sx / idx.length, y: sy / idx.length, len: span, elong, how: 'normal' };
    } else {
      const width = (lo) => { let a = Infinity, b = -Infinity;
        for (let i = 0; i < n; i++) if (lo ? t[i] < tmin + band : t[i] > tmax - band) { a = Math.min(a, s[i]); b = Math.max(b, s[i]); }
        return b - a; };
      sign = width(true) < width(false) ? 1 : -1;      // 1 = tip at tmin
    }
    // average the few most extreme pixels at the tip end
    const tip = sign === 1 ? tmin : tmax, eps = Math.max(1.5, span * 0.03);
    let sx = 0, sy = 0, c = 0;
    for (let i = 0; i < n; i++) if (Math.abs(t[i] - tip) <= eps) { sx += X[i]; sy += Y[i]; c++; }
    return { x: sx / c, y: sy / c, len: span, elong, how: ndir && Math.abs(along) > 0.3 ? 'normal' : 'width' };
  }

  /* ---------- Camera + detection loop ---------- */
  class Vision {
    constructor() {
      this.video = document.createElement('video');
      this.video.setAttribute('playsinline', ''); this.video.muted = true; this.video.autoplay = true;
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      this.mode = 'idle';          // idle | watch | removal
      this.listeners = {};
      this.thr = 26; this.minFrac = 0.0012; this.maxFrac = 0.10; this.stableNeeded = 3;
      this.cal = null; this.running = false; this.status = 'off'; this.last = null;
    }
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, data) { (this.listeners[ev] || []).forEach(fn => fn(data)); }
    setStatus(s) { if (s !== this.status) { this.status = s; this.emit('status', s); } }

    async start() {
      if (this.running) return true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { this.setStatus('unsupported'); return false; }
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
      } catch (e) { this.setStatus(e && e.name === 'NotAllowedError' ? 'denied' : 'unavailable'); return false; }
      this.video.srcObject = this.stream;
      try { await this.video.play(); } catch (e) { /* plays once attached */ }
      await new Promise(r => { if (this.video.videoWidth) r(); else this.video.onloadedmetadata = () => r(); });
      this.running = true;
      this.resize();
      this.timer = setInterval(() => this.tick(), 100);
      this.setStatus(this.cal ? 'ready' : 'uncalibrated');
      return true;
    }
    stop() {
      clearInterval(this.timer); this.running = false;
      if (this.stream) this.stream.getTracks().forEach(t => t.stop());
      this.stream = null; this.setStatus('off');
    }
    get frameSize() { return { w: this.video.videoWidth, h: this.video.videoHeight }; }
    get landscape() { return this.video.videoWidth >= this.video.videoHeight; }

    // Processing size: longest side 1280 px
    resize() {
      const vw = this.video.videoWidth, vh = this.video.videoHeight; if (!vw) return;
      const k = Math.min(1, 1280 / Math.max(vw, vh));
      this.W = Math.round(vw * k); this.H = Math.round(vh * k);
      this.canvas.width = this.W; this.canvas.height = this.H;
      this.buildGeometry();
    }
    // cal: { pts: [[u,v] x4] normalised 0..1 in the video frame, landscape: bool }
    setCalibration(cal) { this.cal = cal; this.buildGeometry(); this.rebase(); if (this.running) this.setStatus(cal ? 'ready' : 'uncalibrated'); }
    calOk() { return !!(this.cal && this.running && this.cal.landscape === this.landscape); }
    buildGeometry() {
      this.geo = null;
      if (!this.cal || !this.W) return;
      const px = this.cal.pts.map(([u, v]) => [u * this.W, v * this.H]);
      const Hib = O.homography(px, O.CAL_TARGETS); if (!Hib) return;
      const Hbi = O.invert(Hib);
      const roi = roiFor(Hbi, this.W, this.H, 235);
      const mask = maskFor(Hib, roi, 235);
      const f = 0.75 * Math.max(this.W, this.H);
      // 25 mm on the board, in image pixels (pieces of one dart closer than this are joined)
      const [ax, ay] = O.apply(Hbi, 0, 0), [bx, by] = O.apply(Hbi, 0, 25), [cx, cy] = O.apply(Hbi, 25, 0);
      const mergePx = Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - ax, cy - ay));
      this.geo = { Hib, Hbi, roi, mask, f, mergePx };
      this.prev = this.ref = this.empty = this.cur = null; this.stable = 0;
    }
    rebase() { this.stable = 0; if (this.cur) { this.ref = this.cur.slice(); this.empty = this.cur.slice(); } else this.ref = this.empty = null; }
    setMode(m) { this.mode = m; this.stable = 0; if (m === 'watch' && this.cur) this.ref = this.cur.slice(); if (!this.empty && this.cur) this.empty = this.cur.slice(); }

    grab() {
      const g = this.geo, r = g.roi;
      this.ctx.drawImage(this.video, 0, 0, this.W, this.H);
      const img = this.ctx.getImageData(r.x, r.y, r.w, r.h);
      return grey(img.data, r.w, r.h);
    }

    tick() {
      if (!this.running || !this.video.videoWidth) return;
      if (this.W !== Math.round(this.video.videoWidth * Math.min(1, 1280 / Math.max(this.video.videoWidth, this.video.videoHeight)))) this.resize();
      if (!this.calOk() || !this.geo) { this.setStatus(this.cal ? 'orientation' : 'uncalibrated'); return; }
      const g = this.geo, F = this.grab(), area = g.mask.count;
      const minPx = Math.max(12, area * this.minFrac), maxPx = area * this.maxFrac;
      this.cur = F;
      if (!this.ref) { this.ref = F.slice(); this.empty = F.slice(); this.prev = F; return; }
      const motion = diff(F, this.prev, g.mask, this.thr); this.prev = F;
      if (motion > minPx * 0.6) { this.stable = 0; if (this.mode !== 'idle') this.setStatus('moving'); return; }
      if (++this.stable < this.stableNeeded) return;

      if (this.mode === 'removal') {
        const nE = diff(F, this.empty, g.mask, this.thr);
        if (nE < minPx) {
          blend(this.empty, F); this.ref = F.slice();
          this.mode = 'watch'; this.setStatus('watching'); this.emit('cleared');
        } else this.setStatus('pull');
        return;
      }
      if (this.mode !== 'watch') {
        const nE = diff(F, this.empty, g.mask, this.thr);
        if (nE < minPx) blend(this.empty, F);
        this.setStatus('ready'); return;
      }
      const bin = new Uint8Array(F.length);
      const n = diff(F, this.ref, g.mask, this.thr, bin);
      if (n < minPx) { blend(this.ref, F); this.setStatus('watching'); return; }
      if (n > maxPx) { this.setStatus('blocked'); return; }
      const found = blobs(bin, g.roi.w, g.roi.h, minPx, g.mergePx);
      if (!found.length) { this.setStatus('watching'); return; }
      const darts = [];
      for (const px of found.slice(0, 3)) {
        const c = px.reduce((a, p) => { a.x += p % g.roi.w; a.y += Math.floor(p / g.roi.w); return a; }, { x: 0, y: 0 });
        const cx = c.x / px.length + g.roi.x, cy = c.y / px.length + g.roi.y;
        const [bx, by] = O.apply(g.Hib, cx, cy);
        const nd = normalDir(g.Hbi, bx, by, g.f, this.W / 2, this.H / 2);
        const tip = tipOf(px, g.roi.w, nd);
        const ix = tip.x + g.roi.x, iy = tip.y + g.roi.y;
        const [x, y] = O.apply(g.Hib, ix, iy);
        darts.push(Object.assign(O.scoreAt(x, y), { x, y, src: 'cam', img: { x: ix / this.W, y: iy / this.H }, size: px.length }));
      }
      this.ref = F.slice();
      this.last = { darts, at: Date.now() };
      this.setStatus('watching');
      this.emit('darts', darts);
    }
  }
  function blend(dst, src) { for (let i = 0; i < dst.length; i++) dst[i] = (dst[i] * 7 + src[i]) >> 3; }

  const api = { normalDir, roiFor, maskFor, grey, diff, blobs, tipOf, Vision };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OcheVision = api;
})(typeof window !== 'undefined' ? window : this);
