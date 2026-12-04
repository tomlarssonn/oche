/* Oche vision: camera, calibration and dart detection by comparing frames.
   The board and camera are still, so a new dart is whatever changed since the last still frame.
   Pure helpers are exported for testing; the Vision class drives the camera in the browser. */
(function (root) {
  'use strict';
  const O = root.Oche || (typeof require !== 'undefined' ? require('./core.js') : null);
  const btoa = root.btoa || ((s) => Buffer.from(s, 'binary').toString('base64')), atob = root.atob || ((s) => Buffer.from(s, 'base64').toString('binary'));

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


  /* ---------- Auto-alignment (the tripod moved a little) ----------
     At calibration we keep small patches of the empty board around sharp corners (wire crossings, number edges).
     Later we find each patch again near its old spot, fit the small shift/turn with RANSAC and move the calibration with it. */
  const PATCH = 21, SEARCH = 48;

  // Corner strength (smaller eigenvalue of the structure tensor) in a window around (x, y)
  function corner(g, w, x, y, r) {
    let a = 0, b = 0, c = 0;
    for (let yy = y - r; yy <= y + r; yy++) for (let xx = x - r; xx <= x + r; xx++) {
      const i = yy * w + xx, gx = g[i + 1] - g[i - 1], gy = g[i + w] - g[i - w];
      a += gx * gx; b += gx * gy; c += gy * gy;
    }
    return (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b);
  }
  // g: grey full frame (W x H), Hib: image->board. Returns {W, H, pts:[[x,y]], tpl:Uint8Array}
  function makeRef(g, W, H, Hib, n) {
    n = n || 30;
    const half = PATCH >> 1, m = SEARCH + half + 2, cand = [];
    for (let y = m; y < H - m; y += 5) for (let x = m; x < W - m; x += 5) {
      const [bx, by] = O.apply(Hib, x, y), r = Math.hypot(bx, by);
      if (r > 222 || r < 20) continue;                 // board face incl. the number ring, not the bull
      cand.push([corner(g, W, x, y, 4), x, y]);
    }
    cand.sort((p, q) => q[0] - p[0]);
    const pts = [], minD = Math.max(28, Math.min(W, H) * 0.05);
    for (const [, x, y] of cand) {
      if (pts.every(([px, py]) => Math.hypot(px - x, py - y) >= minD)) pts.push([x, y]);
      if (pts.length >= n) break;
    }
    const tpl = new Uint8Array(pts.length * PATCH * PATCH);
    pts.forEach(([x, y], k) => { for (let j = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++) tpl[k * PATCH * PATCH + j * PATCH + i] = g[(y - half + j) * W + (x - half + i)]; });
    return { W, H, pts, tpl };
  }
  // Best normalised cross-correlation of template k around (x0, y0)
  function matchPatch(g, W, H, tpl, k, x0, y0) {
    const half = PATCH >> 1, N = PATCH * PATCH, off = k * N;
    let tm = 0; for (let i = 0; i < N; i++) tm += tpl[off + i]; tm /= N;
    let tv = 0; for (let i = 0; i < N; i++) tv += (tpl[off + i] - tm) ** 2;
    if (tv < 1) return null;
    let best = -2, bx = 0, by = 0;
    const scan = (xa, xb, ya, yb, step) => {
      for (let y = ya; y <= yb; y += step) for (let x = xa; x <= xb; x += step) {
        if (x - half < 1 || y - half < 1 || x + half >= W - 1 || y + half >= H - 1) continue;
        let sm = 0, sv = 0, cr = 0;
        for (let j = 0; j < PATCH; j++) { const row = (y - half + j) * W + x - half; for (let i = 0; i < PATCH; i++) { const v = g[row + i]; sm += v; sv += v * v; cr += v * (tpl[off + j * PATCH + i] - tm); } }
        const varI = sv - sm * sm / N; if (varI < 1) continue;
        const ncc = cr / Math.sqrt(varI * tv);
        if (ncc > best) { best = ncc; bx = x; by = y; }
      }
    };
    scan(x0 - SEARCH, x0 + SEARCH, y0 - SEARCH, y0 + SEARCH, 2);     // coarse
    const cx = bx, cy = by; scan(cx - 2, cx + 2, cy - 2, cy + 2, 1);    // fine
    return { x: bx, y: by, ncc: best };
  }
  // Least-squares affine [a b c d e f] with x' = a x + b y + c, y' = d x + e y + f
  function fitAffine(pairs) {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    for (const [[x, y], [u, v]] of pairs) { const r = [x, y, 1];
      for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i][j] += r[i] * r[j]; bx[i] += r[i] * u; by[i] += r[i] * v; } }
    const p = O.solve(A, bx), q = O.solve(A, by);
    return p && q ? p.concat(q) : null;
  }
  const affApply = (T, x, y) => [T[0] * x + T[1] * y + T[2], T[3] * x + T[4] * y + T[5]];
  // ref from makeRef (pts = where each patch was last seen). Returns {ok, T, inliers, shift} or {ok:false, inliers}
  function align(ref, g, W, H) {
    if (ref.W !== W || ref.H !== H) return { ok: false, inliers: 0, reason: 'size' };
    const pairs = [];
    ref.pts.forEach(([x, y], k) => { const m = matchPatch(g, W, H, ref.tpl, k, x, y); if (m && m.ncc > 0.8) pairs.push([[x, y], [m.x, m.y]]); });
    const need = Math.max(6, Math.ceil(ref.pts.length * 0.35));
    if (pairs.length < need) return { ok: false, inliers: pairs.length };
    let best = null;
    for (let it = 0; it < 150; it++) {
      const s = []; while (s.length < 3) { const k = (Math.random() * pairs.length) | 0; if (!s.includes(k)) s.push(k); }
      const T = fitAffine(s.map(k => pairs[k])); if (!T) continue;
      const inl = pairs.filter(([a, b]) => { const [u, v] = affApply(T, a[0], a[1]); return Math.hypot(u - b[0], v - b[1]) < 2.5; });
      if (!best || inl.length > best.length) best = inl;
    }
    if (!best || best.length < need) return { ok: false, inliers: best ? best.length : 0 };
    const T = fitAffine(best);
    // keep it to a believable bump: little scaling, a few degrees at most
    const sx = Math.hypot(T[0], T[3]), sy = Math.hypot(T[1], T[4]);
    if (Math.abs(sx - 1) > 0.08 || Math.abs(sy - 1) > 0.08) return { ok: false, inliers: best.length, reason: 'scale' };
    const shift = Math.max(...best.map(([a]) => { const [u, v] = affApply(T, a[0], a[1]); return Math.hypot(u - a[0], v - a[1]); }));
    return { ok: true, T, inliers: best.length, total: ref.pts.length, shift };
  }
  // Resample a ROI grey image after the camera moved by affine T (old image px -> new image px)
  function warpRoi(old, oldRoi, newRoi, T) {
    const det = T[0] * T[4] - T[1] * T[3];
    const Ti = [T[4] / det, -T[1] / det, 0, -T[3] / det, T[0] / det, 0];
    Ti[2] = -(Ti[0] * T[2] + Ti[1] * T[5]); Ti[5] = -(Ti[3] * T[2] + Ti[4] * T[5]);
    const out = new Uint8Array(newRoi.w * newRoi.h);
    for (let y = 0; y < newRoi.h; y++) for (let x = 0; x < newRoi.w; x++) {
      const [u, v] = affApply(Ti, x + newRoi.x, y + newRoi.y), ox = u - oldRoi.x, oy = v - oldRoi.y;
      const x0 = Math.floor(ox), y0 = Math.floor(oy);
      if (x0 < 0 || y0 < 0 || x0 >= oldRoi.w - 1 || y0 >= oldRoi.h - 1) { out[y * newRoi.w + x] = 0; continue; }
      const fx = ox - x0, fy = oy - y0, i = y0 * oldRoi.w + x0;
      out[y * newRoi.w + x] = (old[i] * (1 - fx) + old[i + 1] * fx) * (1 - fy) + (old[i + oldRoi.w] * (1 - fx) + old[i + oldRoi.w + 1] * fx) * fy;
    }
    return out;
  }
  const b64 = { enc: (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); },
    dec: (str) => { const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; } };


  /* ---------- Automatic first calibration ----------
     Finds the board from its coloured double and treble rings (red/orange on the dark segments, green on the light ones),
     fits an ellipse, works out which way is 20 (the red/orange segment nearest the top), then refines a full
     perspective fit from the ring edges along 60 rays. Returns { pts:[[u,v] x4 normalised], quality, rays } or { error }. */
  function ringClass(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (mx < 45 || d < 25) return 0;
    const sat = d / mx;
    let h;
    if (mx === r) h = 60 * (((g - b) / d) % 6); else if (mx === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
    if ((h < 50 || h > 330) && sat > 0.55) return 1;          // red / orange ring
    if (h > 75 && h < 175 && sat > 0.3) return 2;            // green ring
    return 0;
  }
  function fitEllipse(P) {
    // conic a x^2 + b xy + c y^2 + d x + e y = 1 (points centred first)
    const mx = P.reduce((s, p) => s + p[0], 0) / P.length, my = P.reduce((s, p) => s + p[1], 0) / P.length;
    const A = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]), B = [0, 0, 0, 0, 0];
    for (const [x0, y0] of P) { const x = x0 - mx, y = y0 - my, r = [x * x, x * y, y * y, x, y];
      for (let i = 0; i < 5; i++) { B[i] += r[i]; for (let j = 0; j < 5; j++) A[i][j] += r[i] * r[j]; } }
    const q = O.solve(A, B); if (!q) return null;
    const [a, b, c, d, e] = q;
    const den = 4 * a * c - b * b; if (den <= 0) return null;
    const cx = (b * e - 2 * c * d) / den, cy = (b * d - 2 * a * e) / den;
    const F = 1 + a * cx * cx + b * cx * cy + c * cy * cy;    // value of 1 - (quadratic at centre)
    const th = 0.5 * Math.atan2(b, a - c);
    const ct = Math.cos(th), st = Math.sin(th);
    const A2 = a * ct * ct + b * ct * st + c * st * st, C2 = a * st * st - b * ct * st + c * ct * ct;
    if (A2 <= 0 || C2 <= 0 || F <= 0) return null;
    const ra = Math.sqrt(F / A2), rb = Math.sqrt(F / C2);
    const res = (x0, y0) => { const x = x0 - mx, y = y0 - my; return Math.abs(a * x * x + b * x * y + c * y * y + d * x + e * y - 1); };
    return { cx: cx + mx, cy: cy + my, ra, rb, th, res };
  }
  // Least-squares homography (src -> dst, N >= 4) with Hartley normalisation
  function homographyLS(src, dst) {
    const norm = (P) => { const mx = P.reduce((s, p) => s + p[0], 0) / P.length, my = P.reduce((s, p) => s + p[1], 0) / P.length;
      const d = P.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / P.length || 1, k = Math.SQRT2 / d;
      return { T: [k, 0, -k * mx, 0, k, -k * my, 0, 0, 1], P: P.map(p => [(p[0] - mx) * k, (p[1] - my) * k]) }; };
    const a = norm(src), b = norm(dst);
    const M = Array.from({ length: 8 }, () => Array(8).fill(0)), v = Array(8).fill(0);
    a.P.forEach(([x, y], i) => { const [u, w] = b.P[i];
      const r1 = [x, y, 1, 0, 0, 0, -u * x, -u * y], r2 = [0, 0, 0, x, y, 1, -w * x, -w * y];
      for (let r = 0; r < 8; r++) { v[r] += r1[r] * u + r2[r] * w; for (let c = 0; c < 8; c++) M[r][c] += r1[r] * r1[c] + r2[r] * r2[c]; } });
    const h = O.solve(M, v); if (!h) return null;
    const Hn = h.concat([1]), mm = (X, Y) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => X[r * 3] * Y[c] + X[r * 3 + 1] * Y[3 + c] + X[r * 3 + 2] * Y[6 + c]));
    const H = mm(O.invert(b.T), mm(Hn, a.T));
    return H.map(x => x / H[8]);
  }
  function autoCalibrate(rgba, W, H) {
    const cls = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return -1; const i = (y * W + x) * 4; return ringClass(rgba[i], rgba[i + 1], rgba[i + 2]); };
    // 1. green ring pixels on a coarse grid
    const step = Math.max(1, Math.round(Math.max(W, H) / 700)), G = [];
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (cls(x, y) === 2) G.push([x, y]);
    if (G.length < 200) return { error: 'board' };
    // keep the largest cluster around the median (ignores stray green things in the room)
    const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
    let cx = med(G.map(p => p[0])), cy = med(G.map(p => p[1]));
    const dists = G.map(p => Math.hypot(p[0] - cx, p[1] - cy)), cut = med(dists) * 2.2;
    const Gc = G.filter((p, i) => dists[i] < cut);
    cx = Gc.reduce((s, p) => s + p[0], 0) / Gc.length; cy = Gc.reduce((s, p) => s + p[1], 0) / Gc.length;
    // 2. outermost green per angle bin = outer edge of the double ring
    const bins = new Array(240).fill(null);
    for (const [x, y] of Gc) { const a = Math.atan2(y - cy, x - cx), k = Math.floor((a + Math.PI) / (2 * Math.PI) * 240) % 240, d = Math.hypot(x - cx, y - cy);
      if (!bins[k] || d > bins[k][2]) bins[k] = [x, y, d]; }
    let P = bins.filter(Boolean).map(b => [b[0], b[1]]);
    if (P.length < 30) return { error: 'board' };
    let E = null;
    for (let it = 0; it < 4; it++) { E = fitEllipse(P); if (!E) return { error: 'board' };
      const r = P.map(p => E.res(p[0], p[1])), lim = r.slice().sort((a, b) => a - b)[Math.floor(r.length * 0.75)] * 1.5;
      P = P.filter((p, i) => r[i] <= lim); }
    if (Math.min(E.ra, E.rb) < 25) return { error: 'small' };
    // 3. affine board->image guess, rotation alpha unknown. Board (x, y up) -> image (x, y down).
    const ct = Math.cos(E.th), st = Math.sin(E.th);
    const affine = (alpha) => { const ca = Math.cos(alpha), sa = Math.sin(alpha);
      // rotate board by alpha, flip y, scale to the ellipse axes, rotate by th
      return (x, y) => { const xr = (x * ca - y * sa) / 170, yr = -(x * sa + y * ca) / 170; const u = xr * E.ra, v = yr * E.rb; return [E.cx + u * ct - v * st, E.cy + u * st + v * ct]; }; };
    const want = (deg) => { const i = O.ORDER.indexOf(O.segAt(Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180))); return i % 2 === 0 ? 1 : 2; };
    let best = [];
    for (let ad = 0; ad < 360; ad += 1) {
      const f = affine(ad * Math.PI / 180); let sc = 0;
      for (let t = 0; t < 360; t += 2) for (const r of [103, 166]) { const [u, v] = f(r * Math.cos(t * Math.PI / 180), r * Math.sin(t * Math.PI / 180)); const c = cls(u, v); if (c > 0) sc += c === want(t) ? 1 : -1; }
      best.push([sc, ad]);
    }
    best.sort((a, b) => b[0] - a[0]);
    const top = best[0][0]; if (top < 40) return { error: 'board' };
    // among the near-equal (36 deg apart) candidates, 20 goes nearest the top of the picture
    let pick = null;
    for (const [sc, ad] of best) { if (sc < top * 0.85) break; const f = affine(ad * Math.PI / 180), [u, v] = f(0, 170);
      const ang = Math.abs(Math.atan2(u - E.cx, -(v - E.cy))); if (!pick || ang < pick[1]) pick = [ad, ang]; }
    const f0 = affine(pick[0] * Math.PI / 180);
    // 4. refine a full perspective fit from ring edges
    const src = [], dst = [];
    for (const [x, y] of [[0, 0], [170, 0], [0, 170], [-170, 0], [0, -170], [120, 120], [-120, -120]]) { src.push([x, y]); dst.push(f0(x, y)); }
    let Hbi = homographyLS(src, dst), rays = 0, total = 0;
    for (let it = 0; it < 6 && Hbi; it++) {
      const S = [], D = []; rays = 0; total = 0;
      for (let k = 0; k < 20; k++) for (const off of [-4.5, 0, 4.5]) {
        const t = (90 - k * 18 + off) * Math.PI / 180, ring = k % 2 === 0 ? 1 : 2; total++;
        const seq = []; for (let r = 80; r <= 190; r += 0.5) { const [u, v] = O.apply(Hbi, r * Math.cos(t), r * Math.sin(t)); seq.push([r, cls(u, v), u, v]); }
        let found = 0;
        for (const [r0, r1] of [[99, 107], [162, 170]]) {
          // run of the expected colour nearest the expected ring
          let bestRun = null;
          for (let i = 0; i < seq.length; i++) { if (seq[i][1] !== ring) continue; let j = i; while (j + 1 < seq.length && seq[j + 1][1] === ring) j++;
            const a = seq[i][0], b = seq[j][0], len = b - a, mid = (a + b) / 2;
            if (len > 3 && len < 14 && Math.abs(mid - (r0 + r1) / 2) < 14 && (!bestRun || Math.abs(mid - (r0 + r1) / 2) < Math.abs(bestRun[2] - (r0 + r1) / 2))) bestRun = [i, j, mid];
            i = j; }
          if (!bestRun) continue;
          found++;
          const [i, j] = bestRun;
          S.push([r0 * Math.cos(t), r0 * Math.sin(t)]); D.push([seq[i][2], seq[i][3]]);
          S.push([r1 * Math.cos(t), r1 * Math.sin(t)]); D.push([seq[j][2], seq[j][3]]);
        }
        if (found === 2) rays++;
      }
      // segment boundaries: where the ring colour switches between red/orange and green (fixes the rotation)
      for (let k = 0; k < 20; k++) for (const r of [103, 166]) {
        const tb = 81 - k * 18;   // boundary between segment k (left, counter-clockwise side) and k+1
        const left = k % 2 === 0 ? 1 : 2, right = left === 1 ? 2 : 1;
        let lastL = null, firstR = null;
        for (let dt = 7; dt >= -7; dt -= 0.25) {           // walk clockwise across the boundary
          const t = (tb + dt) * Math.PI / 180, [u, v] = O.apply(Hbi, r * Math.cos(t), r * Math.sin(t)), c = cls(u, v);
          if (c === left && firstR === null) lastL = dt;
          if (c === right && lastL !== null && firstR === null) firstR = dt;
        }
        if (lastL === null || firstR === null || lastL - firstR > 3) continue;
        const tm = (tb + (lastL + firstR) / 2) * Math.PI / 180, [u, v] = O.apply(Hbi, r * Math.cos(tm), r * Math.sin(tm));
        S.push([r * Math.cos(tb * Math.PI / 180), r * Math.sin(tb * Math.PI / 180)]); D.push([u, v]);
      }
      if (S.length < 24) return { error: 'fit' };
      Hbi = homographyLS(S, D);
    }
    if (!Hbi) return { error: 'fit' };
    const pts = O.CAL_TARGETS.map(([x, y]) => { const [u, v] = O.apply(Hbi, x, y); return [u / W, v / H]; });
    return { pts, quality: rays / total, rays, total, Hbi };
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
    setMode(m) { if (m === 'watch' && this.mode !== 'watch') this.alignCheck = true; this.mode = m; this.stable = 0; if (m === 'watch' && this.cur) this.ref = this.cur.slice(); if (!this.empty && this.cur) this.empty = this.cur.slice(); }

    grabFull() {
      this.ctx.drawImage(this.video, 0, 0, this.W, this.H);
      return grey(this.ctx.getImageData(0, 0, this.W, this.H).data, this.W, this.H);
    }
    // Store patches of the (empty) board for auto-alignment. Returns a serialisable ref, or null.
    captureRef() {
      if (!this.geo || !this.running) return null;
      const r = makeRef(this.grabFull(), this.W, this.H, this.geo.Hib);
      if (r.pts.length < 8) return null;
      return { W: r.W, H: r.H, pts: r.pts, tpl: b64.enc(r.tpl) };
    }
    // Find the board in the current picture (full resolution, up to 1920 px). See autoCalibrate.
    autoFind() {
      const vw = this.video.videoWidth, vh = this.video.videoHeight; if (!vw) return { error: 'camera' };
      const k = Math.min(1, 1920 / Math.max(vw, vh)), w = Math.round(vw * k), h = Math.round(vh * k);
      const c = this.bigCanvas || (this.bigCanvas = document.createElement('canvas'));
      c.width = w; c.height = h; const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(this.video, 0, 0, w, h);
      return autoCalibrate(cx.getImageData(0, 0, w, h).data, w, h);
    }
    // Look for a small camera move; if found, move the calibration with it.
    tryAlign(force) {
      const ref = this.cal && this.cal.ref; if (!ref || !this.geo) return null;
      const now = Date.now(); if (!force && now - (this.lastAlign || 0) < 2500) return null;
      this.lastAlign = now;
      if (!this.tplCache || this.tplCache.src !== ref.tpl) this.tplCache = { src: ref.tpl, u8: b64.dec(ref.tpl) };
      const res = align({ W: ref.W, H: ref.H, pts: ref.pts, tpl: this.tplCache.u8 }, this.grabFull(), this.W, this.H);
      if (!res.ok) { this.alignFails = (this.alignFails || 0) + 1; return res; }
      this.alignFails = 0;
      if (res.shift < 0.8) return res;                         // nothing worth correcting
      const T = res.T, W = this.W, H = this.H;
      const pts = this.cal.pts.map(([u, v]) => { const [x, y] = affApply(T, u * W, v * H); return [x / W, y / H]; });
      const rpts = ref.pts.map(([x, y]) => affApply(T, x, y).map(Math.round));
      const oldEmpty = this.empty, oldRoi = this.geo.roi;
      this.cal = Object.assign({}, this.cal, { pts, ref: Object.assign({}, ref, { pts: rpts }), aligned: now });
      this.buildGeometry();
      if (oldEmpty) this.empty = warpRoi(oldEmpty, oldRoi, this.geo.roi, T);
      res.moved = true; res.cal = this.cal;
      this.emit('realigned', res);
      return res;
    }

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
      if (!this.ref) { this.ref = F.slice(); if (!this.empty || this.empty.length !== F.length) this.empty = F.slice(); this.prev = F; return; }
      const motion = diff(F, this.prev, g.mask, this.thr); this.prev = F;
      if (motion > minPx * 0.6) { this.stable = 0; this.bigSince = 0; if (this.mode !== 'idle') this.setStatus('moving'); return; }
      if (++this.stable < this.stableNeeded) return;
      // A check when a game or turn starts, and whenever the whole view looks different while still
      if (this.alignCheck) { this.alignCheck = false; const r = this.tryAlign(true); if (r && r.moved) return; }
      const nAll = diff(F, this.mode === 'watch' ? this.ref : this.empty, g.mask, this.thr);
      if (nAll > maxPx) {
        this.bigSince = this.bigSince || Date.now();
        if (Date.now() - this.bigSince > 1200) {
          const r = this.tryAlign();
          if (r && r.moved) { this.bigSince = 0; return; }
          if (this.alignFails >= 3) {
            // too big for patch tracking: look for the whole board again (not while darts wait to be pulled)
            if (this.mode !== 'removal' && Date.now() - (this.autoTried || 0) > 8000) {
              this.autoTried = Date.now();
              const a = this.autoFind();
              if (a.pts && a.quality >= 0.7) {
                this.cal = Object.assign({}, this.cal, { pts: a.pts, aligned: Date.now() });
                this.buildGeometry(); const ref = this.captureRef(); if (ref) this.cal.ref = ref;
                this.alignFails = 0; this.bigSince = 0;
                this.emit('realigned', { cal: this.cal, auto: true, quality: a.quality }); return;
              }
            }
            this.setStatus('moved'); return;
          }
        }
        this.setStatus(this.mode === 'removal' ? 'pull' : 'blocked'); return;
      }
      this.bigSince = 0;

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
      // Changes scattered over the whole board are a nudged camera, not darts
      if (found.length > 3) { const r = this.tryAlign(true); if (r && r.moved) return; }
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

  const api = { normalDir, roiFor, maskFor, grey, diff, blobs, tipOf, makeRef, align, warpRoi, fitAffine, autoCalibrate, ringClass, Vision };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OcheVision = api;
})(typeof window !== 'undefined' ? window : this);
