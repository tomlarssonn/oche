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

  /* Camera model from the board homography (board mm -> image px).
     Focal length from the two constraints a real rotation must meet (columns orthogonal, equal length),
     falling back to a typical phone value. Board coordinates: x right, y up, z out of the board towards the camera. */
  function camModel(Hbi, W, H) {
    const cx = W / 2, cy = H / 2, k = (r, c) => Hbi[r * 3 + c];
    const col = (c) => [k(0, c) - cx * k(2, c), k(1, c) - cy * k(2, c), k(2, c)];
    const a = col(0), b = col(1);
    const fs = [];
    const f1 = -(a[0] * b[0] + a[1] * b[1]) / (a[2] * b[2]); if (f1 > 0) fs.push(Math.sqrt(f1));
    const den = b[2] * b[2] - a[2] * a[2]; if (Math.abs(den) > 1e-12) { const f2 = (a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1]) / den; if (f2 > 0) fs.push(Math.sqrt(f2)); }
    const guess = 0.8 * Math.max(W, H);
    let f = fs.length ? fs.reduce((p, q) => p + q, 0) / fs.length : guess;
    if (!(f > guess * 0.45 && f < guess * 2.2)) f = guess;
    const m = [0, 1, 2].map(c => [(k(0, c) - cx * k(2, c)) / f, (k(1, c) - cy * k(2, c)) / f, k(2, c)]);
    const n1 = Math.hypot(...m[0]), n2 = Math.hypot(...m[1]), lam = 2 / (n1 + n2);
    let r1 = m[0].map(v => v / n1), r2 = m[1].map(v => v / n2), t = m[2].map(v => v * lam);
    if (t[2] < 0) { r1 = r1.map(v => -v); r2 = r2.map(v => -v); t = t.map(v => -v); }
    let r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    if (r3[0] * -t[0] + r3[1] * -t[1] + r3[2] * -t[2] < 0) r3 = r3.map(v => -v);
    // camera centre in board coordinates: C = -R^T t, with R = [r1 r2 r3] as columns
    const C = [-(r1[0] * t[0] + r1[1] * t[1] + r1[2] * t[2]), -(r2[0] * t[0] + r2[1] * t[1] + r2[2] * t[2]), -(r3[0] * t[0] + r3[1] * t[1] + r3[2] * t[2])];
    const project = (X, Y, Z) => { const p = [0, 1, 2].map(i => r1[i] * X + r2[i] * Y + r3[i] * Z + t[i]); return [f * p[0] / p[2] + cx, f * p[1] / p[2] + cy, p[2]]; };
    const ray = (u, v) => { const d = [(u - cx) / f, (v - cy) / f, 1]; return [r1[0] * d[0] + r1[1] * d[1] + r1[2] * d[2], r2[0] * d[0] + r2[1] * d[1] + r2[2] * d[2], r3[0] * d[0] + r3[1] * d[1] + r3[2] * d[2]]; };
    return { f, cx, cy, C, project, ray };
  }
  // Pixels where a dart can show up: rays that pass through the space in front of the board (radius rMax, up to zMax out)
  function dartMask(cam, roi, rMax, zMax) {
    const m = new Uint8Array(roi.w * roi.h), C = cam.C; let n = 0;
    for (let y = 0; y < roi.h; y++) for (let x = 0; x < roi.w; x++) {
      const D = cam.ray(x + roi.x + .5, y + roi.y + .5); if (Math.abs(D[2]) < 1e-9) continue;
      // lambda range where 0 <= z <= zMax
      let l0 = (0 - C[2]) / D[2], l1 = (zMax - C[2]) / D[2]; if (l0 > l1) [l0, l1] = [l1, l0]; l0 = Math.max(l0, 0); if (l1 < l0) continue;
      // min of |xy|^2 over [l0, l1]
      const A = D[0] * D[0] + D[1] * D[1], B = 2 * (C[0] * D[0] + C[1] * D[1]); let lm = A > 0 ? -B / (2 * A) : l0; lm = Math.min(l1, Math.max(l0, lm));
      const px = C[0] + lm * D[0], py = C[1] + lm * D[1];
      if (px * px + py * py <= rMax * rMax) { m[y * roi.w + x] = 1; n++; }
    }
    m.count = n; return m;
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

  // RGBA -> three blurred planes: brightness and two colour differences (red-green, blue-green, centred on 128).
  // Colour helps where a dart is about as bright as the board behind it (silver barrel on beige sisal).
  function blur3(src, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) { const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x; let s = 0, c = 0;
        for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) { s += src[yy * w + xx]; c++; }
        out[y * w + x] = s / c; } }
    return out;
  }
  function planes(rgba, w, h) {
    const n = w * h, Y = new Uint8Array(n), A = new Uint8Array(n), B = new Uint8Array(n);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      Y[j] = (r * 77 + g * 150 + b * 29) >> 8; A[j] = ((r - g) >> 1) + 128; B[j] = ((b - g) >> 1) + 128;
    }
    return { y: blur3(Y, w, h), a: blur3(A, w, h), b: blur3(B, w, h) };
  }
  // Tolerant change test on packed frames [brightness | colour A | colour B], each w x h.
  // A pixel changed if any plane differs from every pixel around the same spot in the reference.
  function diffTol3(a, b, mask, thr, w, h, bin) {
    const n = w * h, tc = Math.max(8, Math.round(thr * 0.7));
    let cnt = 0;
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) { if (bin) bin[i] = 0; continue; }
        const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x;
        let on = 0;
        for (let pl = 0; pl < 3 && !on; pl++) {
          const o = pl * n, v = a[o + i], t = pl ? tc : thr; let mn = 255, mx = 0;
          for (let yy = y0; yy <= y1; yy++) { const r = o + yy * w; for (let xx = x0; xx <= x1; xx++) { const q = b[r + xx]; if (q < mn) mn = q; if (q > mx) mx = q; } }
          if (v > mx + t || v < mn - t) on = 1;
        }
        if (bin) bin[i] = on; cnt += on;
      }
    }
    return cnt;
  }
  // Same test at one point (for tracing a thin tip), with its own threshold
  function changedAt(a, b, w, h, x, y, thr) {
    x = Math.round(x); y = Math.round(y); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return false;
    const n = w * h, tc = Math.max(6, Math.round(thr * 0.7)), i = y * w + x;
    for (let pl = 0; pl < 3; pl++) {
      const o = pl * n, v = a[o + i], t = pl ? tc : thr; let mn = 255, mx = 0;
      for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) { const q = b[o + yy * w + xx]; if (q < mn) mn = q; if (q > mx) mx = q; }
      if (v > mx + t || v < mn - t) return true;
    }
    return false;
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
      let fx = 0, fy = 0; const top = Array.from(h.keys()).sort((a, b) => h[b] - h[a]).slice(0, Math.max(3, Math.round(n * 0.05)));
      top.forEach(i => { fx += X[i]; fy += Y[i]; });
      return { x: sx / idx.length, y: sy / idx.length, len: span, elong, how: 'normal', dir: { x: -ndir.x, y: -ndir.y }, far: { x: fx / top.length, y: fy / top.length }, wTip: 1, wFar: 1 };
    } else {
      const width = (lo) => { let a = Infinity, b = -Infinity;
        for (let i = 0; i < n; i++) if (lo ? t[i] < tmin + band : t[i] > tmax - band) { a = Math.min(a, s[i]); b = Math.max(b, s[i]); }
        return b - a; };
      sign = width(true) < width(false) ? 1 : -1;      // 1 = tip at tmin
    }
    // average the few most extreme pixels at the tip end, and at the far (flight) end
    const tip = sign === 1 ? tmin : tmax, far = sign === 1 ? tmax : tmin, eps = Math.max(1.5, span * 0.03);
    let sx = 0, sy = 0, c = 0, fx = 0, fy = 0, fc = 0;
    for (let i = 0; i < n; i++) { if (Math.abs(t[i] - tip) <= eps) { sx += X[i]; sy += Y[i]; c++; } if (Math.abs(t[i] - far) <= eps) { fx += X[i]; fy += Y[i]; fc++; } }
    const width = (lo) => { let a = Infinity, b = -Infinity;
      for (let i = 0; i < n; i++) if (lo ? t[i] < tmin + band : t[i] > tmax - band) { a = Math.min(a, s[i]); b = Math.max(b, s[i]); }
      return Math.max(1, b - a); };
    const wLo = width(true), wHi = width(false);
    return { x: sx / c, y: sy / c, len: span, elong, how: ndir && Math.abs(along) > 0.3 ? 'normal' : 'width',
      dir: { x: ax * -sign, y: ay * -sign }, far: { x: fx / fc, y: fy / fc }, wTip: sign === 1 ? wLo : wHi, wFar: sign === 1 ? wHi : wLo };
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



  /* ---------- Shake handling ----------
     A tripod is never perfectly still. Every frame is lined up with a reference frame first (digital stabilisation),
     and the comparison forgives a 1 px wobble: a pixel only counts as changed if it differs from every pixel
     around the same spot in the reference. */
  function diffTol(a, b, mask, thr, w, h, bin) {
    let n = 0;
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) { if (bin) bin[i] = 0; continue; }
        const v = a[i]; let mn = 255, mx = 0;
        const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x;
        for (let yy = y0; yy <= y1; yy++) { const r = yy * w; for (let xx = x0; xx <= x1; xx++) { const q = b[r + xx]; if (q < mn) mn = q; if (q > mx) mx = q; } }
        const on = v > mx + thr || v < mn - thr ? 1 : 0;
        if (bin) bin[i] = on; n += on;
      }
    }
    return n;
  }
  // Pick up to n corner points (in a w x h grey image) for tracking, away from the edges by margin
  function pickCorners(g, w, h, ok, n, margin, minD) {
    const cand = [];
    for (let y = margin; y < h - margin; y += 4) for (let x = margin; x < w - margin; x += 4) if (ok(x, y)) cand.push([corner(g, w, x, y, 3), x, y]);
    cand.sort((p, q) => q[0] - p[0]);
    const pts = [];
    for (const [sc, x, y] of cand) { if (sc <= 0) break; if (pts.every(([px, py]) => Math.hypot(px - x, py - y) >= minD)) pts.push([x, y]); if (pts.length >= n) break; }
    return pts;
  }
  const TP = 15;   // tracking patch size
  function cutPatch(g, w, x, y) { const h = TP >> 1, o = new Uint8Array(TP * TP); for (let j = 0; j < TP; j++) for (let i = 0; i < TP; i++) o[j * TP + i] = g[(y - h + j) * w + x - h + i]; return o; }
  // Where did patch t (taken at x0,y0) move to? Searches +-r around (x0+gx, y0+gy). Sub-pixel by parabola fit.
  function trackPatch(g, w, h, t, x0, y0, gx, gy, r) {
    const hh = TP >> 1, N = TP * TP;
    let tm = 0; for (let i = 0; i < N; i++) tm += t[i]; tm /= N;
    let tv = 0; for (let i = 0; i < N; i++) tv += (t[i] - tm) ** 2; if (tv < 50) return null;
    const cx = Math.round(x0 + gx), cy = Math.round(y0 + gy), S = 2 * r + 1, sc = new Float32Array(S * S).fill(-2);
    let best = -2, bi = -1;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx, y = cy + dy; if (x - hh < 0 || y - hh < 0 || x + hh >= w || y + hh >= h) continue;
      let sm = 0, sv = 0, cr = 0;
      for (let j = 0; j < TP; j++) { const row = (y - hh + j) * w + x - hh; for (let i = 0; i < TP; i++) { const v = g[row + i]; sm += v; sv += v * v; cr += v * (t[j * TP + i] - tm); } }
      const vi = sv - sm * sm / N; if (vi < 1) continue;
      const ncc = cr / Math.sqrt(vi * tv), k = (dy + r) * S + dx + r; sc[k] = ncc;
      if (ncc > best) { best = ncc; bi = k; }
    }
    if (bi < 0 || best < 0.7) return null;
    const bx = bi % S, by = (bi - bx) / S;
    const sub = (a, b, c) => { const d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : 0; };
    const fx = bx > 0 && bx < S - 1 && sc[bi - 1] > -2 && sc[bi + 1] > -2 ? sub(sc[bi - 1], best, sc[bi + 1]) : 0;
    const fy = by > 0 && by < S - 1 && sc[bi - S] > -2 && sc[bi + S] > -2 ? sub(sc[bi - S], best, sc[bi + S]) : 0;
    return { dx: cx + bx - r + fx - x0, dy: cy + by - r + fy - y0, ncc: best };
  }
  // out(x, y) = src(T(x + ox, y + oy)), bilinear, T affine [a b c d e f]
  function warpInto(src, sw, sh, ox, oy, T, w, h, out) {
    for (let y = 0; y < h; y++) {
      let u = T[0] * ox + T[1] * (y + oy) + T[2], v = T[3] * ox + T[4] * (y + oy) + T[5];
      for (let x = 0; x < w; x++, u += T[0], v += T[3]) {
        const ix = Math.min(sw - 2, Math.max(0, Math.floor(u))), iy = Math.min(sh - 2, Math.max(0, Math.floor(v))), fx = u - ix, fy = v - iy, i = iy * sw + ix;
        out[y * w + x] = (src[i] * (1 - fx) + src[i + 1] * fx) * (1 - fy) + (src[i + sw] * (1 - fx) + src[i + sw + 1] * fx) * fy;
      }
    }
    return out;
  }
  // out(x, y) = src(x + ox + dx, y + oy + dy), bilinear; src is a padded image of width sw
  function shiftInto(src, sw, sh, ox, oy, dx, dy, w, h, out) {
    const fx0 = ox + dx, fy0 = oy + dy, ix = Math.floor(fx0), iy = Math.floor(fy0), fx = fx0 - ix, fy = fy0 - iy;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
    for (let y = 0; y < h; y++) { const sy = Math.min(sh - 2, Math.max(0, y + iy)), r0 = sy * sw, r1 = r0 + sw;
      for (let x = 0; x < w; x++) { const sx = Math.min(sw - 2, Math.max(0, x + ix));
        out[y * w + x] = a * src[r0 + sx] + b * src[r0 + sx + 1] + c * src[r1 + sx] + d * src[r1 + sx + 1]; } }
    return out;
  }

  /* ---------- Automatic first calibration ----------
     Finds the board from its coloured double and treble rings (red/orange on the dark segments, green on the light ones),
     fits an ellipse, works out which way is 20 (the red/orange segment nearest the top), then refines a full
     perspective fit from the ring edges along 60 rays. Returns { pts:[[u,v] x4 normalised], quality, rays } or { error }. */
  function ringClass(r, g, b, oSat) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (mx < 45 || d < 25) return 0;
    const sat = d / mx;
    let h;
    if (mx === r) h = 60 * (((g - b) / d) % 6); else if (mx === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
    if ((h < 22 || h > 330) && sat > 0.55) return 1;          // red ring
    if (h >= 22 && h < 50 && sat > (oSat || 0.55)) return 1;  // orange ring (light segments share its hue but are paler: see orangeSat)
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
  // Refine a board->image homography with the bull centre, black/light segment edges and the ring edges.
  function refineCal(rgba, W, H, Hbi, opt) {
    opt = opt || {};
    const at = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return null; return (y * W + x) * 4; };
    const lum = (u, v) => { const i = at(u, v); return i == null ? null : (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8; };
    const oS = opt.oSat || orangeSat(rgba, W, H);
    const cls = (u, v) => { const i = at(u, v); return i == null ? -1 : ringClass(rgba[i], rgba[i + 1], rgba[i + 2], oS); };
    let H0 = Hbi, info = null;
    for (let it = 0; it < 5; it++) {
      const S = [], D = [], wt = [];
      const add = (bx, by, u, v, w) => { S.push([bx, by]); D.push([u, v]); wt.push(w); };
      // a) bull centre: middle of the inner bull's colour, looked for in the image around where the bull should be
      const [c0, c1] = O.apply(H0, 0, 0), [e0, e1] = O.apply(H0, 15.9, 0), [f0, f1] = O.apply(H0, 0, 15.9);
      const rb = Math.max(4, Math.hypot(e0 - c0, e1 - c1), Math.hypot(f0 - c0, f1 - c1));
      let bx = 0, by = 0, bn = 0, gn = 0; const Hinv = O.invert(H0);
      for (let v = Math.floor(c1 - rb * 1.3); v <= c1 + rb * 1.3; v++) for (let u = Math.floor(c0 - rb * 1.3); u <= c0 + rb * 1.3; u++) {
        const c = cls(u, v); if (c === 2) gn++;
        if (c === 1) { const [x, y] = O.apply(Hinv, u, v); if (Math.hypot(x, y) < 9) { bx += u; by += v; bn++; } } }
      const bullOk = bn >= 6 && gn >= bn;
      if (bullOk) add(0, 0, bx / bn, by / bn, 40);
      // b) black/light segment edges at several distances (the wires between big single areas)
      let edges = 0;
      for (const r of [28, 40, 55, 70, 85, 118, 132, 146, 156]) for (let k = 0; k < 20; k++) {
        const tb = 81 - k * 18, sg = k % 2 === 0 ? 1 : -1;     // segment k is black when k is even; it lies at larger angles
        const prof = [];
        for (let dt = -6; dt <= 6.001; dt += 0.25) { const t = (tb + dt) * Math.PI / 180, [u, v] = O.apply(H0, r * Math.cos(t), r * Math.sin(t)); prof.push([dt, lum(u, v)]); }
        if (prof.some(q => q[1] == null)) continue;
        let best = 0, bd = null;
        for (let i = 6; i < prof.length - 6; i++) { let a = 0, b = 0; for (let j = 2; j <= 6; j++) { a += prof[i + j][1]; b += prof[i - j][1]; }
          const st = (b - a) / 5 * sg; if (st > best) { best = st; bd = prof[i][0]; } }
        if (bd == null || best < 25) continue;
        const t = (tb + bd) * Math.PI / 180, [u, v] = O.apply(H0, r * Math.cos(t), r * Math.sin(t));
        add(r * Math.cos(tb * Math.PI / 180), r * Math.sin(tb * Math.PI / 180), u, v, 1); edges++;
      }
      // c) ring edges: the double and treble bands along rays through the middle of each segment
      let rings = 0;
      for (let k = 0; k < 20; k++) for (const off of [-4, 4]) {
        const t = (90 - k * 18 + off) * Math.PI / 180, ring = k % 2 === 0 ? 1 : 2;
        const seq = []; for (let r = 85; r <= 185; r += 0.5) { const [u, v] = O.apply(H0, r * Math.cos(t), r * Math.sin(t)); seq.push([r, cls(u, v), u, v]); }
        for (const [r0, r1] of [[99, 107], [162, 170]]) {
          let bestRun = null;
          for (let i = 0; i < seq.length; i++) { if (seq[i][1] !== ring) continue; let j = i; while (j + 1 < seq.length && seq[j + 1][1] === ring) j++;
            const len = seq[j][0] - seq[i][0], mid = (seq[i][0] + seq[j][0]) / 2;
            if (len > 3 && len < 14 && Math.abs(mid - (r0 + r1) / 2) < 10 && (!bestRun || Math.abs(mid - (r0 + r1) / 2) < Math.abs(bestRun[2] - (r0 + r1) / 2))) bestRun = [i, j, mid];
            i = j; }
          if (!bestRun) continue;
          const [i, j] = bestRun; rings++;
          add(r0 * Math.cos(t), r0 * Math.sin(t), seq[i][2], seq[i][3], 1);
          add(r1 * Math.cos(t), r1 * Math.sin(t), seq[j][2], seq[j][3], 1);
        }
      }
      // d) the outer edge of the double ring by brightness: coloured ring inside, black number ring outside (any board)
      for (let k = 0; k < 40 && rings < 15; k++) {   // only needed when the ring colours can't be read
        const t = (90 - k * 9 + 4.5) * Math.PI / 180, prof = [];
        for (let r = 158; r <= 182.001; r += 0.5) { const [u, v] = O.apply(H0, r * Math.cos(t), r * Math.sin(t)); prof.push([r, lum(u, v)]); }
        if (prof.some(q => q[1] == null)) continue;
        let best = 0, br = null;
        for (let i = 3; i < prof.length - 3; i++) { const st = (prof[i - 1][1] + prof[i - 2][1] + prof[i - 3][1] - prof[i + 1][1] - prof[i + 2][1] - prof[i + 3][1]) / 3; if (st > best) { best = st; br = prof[i][0]; } }
        if (br == null || best < 25) continue;
        const [u, v] = O.apply(H0, br * Math.cos(t), br * Math.sin(t)); add(170 * Math.cos(t), 170 * Math.sin(t), u, v, 2);
      }
      if (edges < 30 || S.length < 60) return info;
      // weighted fit (repeat heavy points), then drop the worst matches and fit again
      const fit = (keep) => { const s2 = [], d2 = []; S.forEach((p, i) => { if (!keep[i]) return; for (let k = 0; k < wt[i]; k++) { s2.push(p); d2.push(D[i]); } }); return homographyLS(s2, d2); };
      let keep = S.map(() => true), Hn = fit(keep); if (!Hn) return info;
      for (let pass = 0; pass < 2; pass++) {
        const res = S.map((p, i) => { const [u, v] = O.apply(Hn, p[0], p[1]); return Math.hypot(u - D[i][0], v - D[i][1]); });
        const md = res.slice().sort((a, b) => a - b)[res.length >> 1]; keep = res.map((e, i) => wt[i] > 1 || e <= Math.max(1.5, md * 3));
        const H2 = fit(keep); if (!H2) break; Hn = H2;
      }
      const res = S.map((p, i) => { const [u, v] = O.apply(Hn, p[0], p[1]); return Math.hypot(u - D[i][0], v - D[i][1]); }).filter((e, i) => keep[i]);
      info = { H: Hn, edges, rings, bull: bullOk, err: res.reduce((a, b) => a + b, 0) / res.length };
      H0 = Hn;
    }
    return info;
  }
  // The bull rings' real size on this board, in the calibration's board millimetres: [inner bull, outer bull].
  // Measured along rays from the centre: where the inner bull's colour ends, and where the green ring ends.
  function measureBull(rgba, W, H, Hbi, oS) {
    oS = oS || orangeSat(rgba, W, H);
    const cls = (u, v) => { u = Math.round(u); v = Math.round(v); if (u < 0 || v < 0 || u >= W || v >= H) return -1; const i = (v * W + u) * 4; return ringClass(rgba[i], rgba[i + 1], rgba[i + 2], oS); };
    const ins = [], outs = [];
    for (let k = 0; k < 36; k++) {
      const t = (k * 10 + 5) * Math.PI / 180, ct = Math.cos(t), st = Math.sin(t), seq = [];
      for (let r = 0.6; r <= 24; r += 0.2) { const [u, v] = O.apply(Hbi, r * ct, r * st); seq.push([r, cls(u, v)]); }
      const first = seq.findIndex(q => q[0] >= 1 && q[0] <= 3 && q[1] === 1); if (first < 0) continue;
      let i = first; while (i + 1 < seq.length && seq[i + 1][1] === 1) i++;
      let j = i + 1; while (j < seq.length && seq[j][1] !== 2 && seq[j][0] - seq[i][0] < 3.5) j++;   // the wire between them
      if (j >= seq.length || seq[j][1] !== 2) continue;
      let e = j; while (e + 1 < seq.length && seq[e + 1][1] === 2) e++;
      ins.push((seq[i][0] + seq[j][0]) / 2); outs.push(seq[e][0] + 0.1);
    }
    if (ins.length < 12) return null;
    const med = A => A.slice().sort((a, b) => a - b)[A.length >> 1], bi = med(ins), bo = med(outs);
    if (!(bi > 3 && bi < 10 && bo > 9 && bo < 22 && bo > bi * 1.6)) return null;
    return [+bi.toFixed(2), +bo.toFixed(2)];
  }
  // board mm from the calibration -> standard board mm, using the measured bull rings (only near the bull)
  function stdBull(x, y, br) {
    if (!br) return [x, y];
    const r = Math.hypot(x, y); if (r >= 25 || r === 0) return [x, y];
    let q; if (r <= br[0]) q = r * O.R.bull / br[0];
    else if (r <= br[1]) q = O.R.bull + (r - br[0]) * (O.R.outer - O.R.bull) / (br[1] - br[0]);
    else q = O.R.outer + (r - br[1]) * (25 - O.R.outer) / (25 - br[1]);
    return [x * q / r, y * q / r];
  }
  function fineTunePts(rgba, W, H, pts) {
    const px = pts.map(p => [p[0] * W, p[1] * H]), Hbi = O.homography(O.CAL_TARGETS, px); if (!Hbi) return null;
    const r = refineCal(rgba, W, H, Hbi); if (!r || r.edges < 60 || !(r.err < 3)) return null;
    const out = O.CAL_TARGETS.map(([x, y]) => O.apply(r.H, x, y));
    const size = Math.hypot(px[0][0] - px[2][0], px[0][1] - px[2][1]) + Math.hypot(px[1][0] - px[3][0], px[1][1] - px[3][1]);
    const moved = Math.max(...out.map((q, i) => Math.hypot(q[0] - px[i][0], q[1] - px[i][1])));
    if (moved > size * 0.04) return null;      // far from where the points were put: don't override the user
    return { pts: out.map(([u, v]) => [u / W, v / H]), moved, err: r.err, edges: r.edges, bullR: measureBull(rgba, W, H, r.H) };
  }
  // Orange rings and light (tan) segments share a hue; under warm light or HDR the segments get quite saturated.
  // Split the orange-hued pixels by saturation (Otsu) into pale segments and the strong ring colour.
  function orangeSat(rgba, W, H) {
    const hist = new Array(50).fill(0); let n = 0;
    const step = Math.max(1, Math.round(Math.max(W, H) / 500));
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (mx < 60 || d < 25 || mx !== r) continue;
      const h = 60 * (((g - b) / d) % 6); if (h < 22 || h >= 50) continue;
      const sat = d / mx; if (sat < 0.3) continue; hist[Math.min(49, Math.floor(sat * 50))]++; n++; }
    if (n < 200) return 0.55;
    let best = 0, thr = 0.55, sAll = 0; for (let k = 0; k < 50; k++) sAll += k * hist[k];
    let w0 = 0, s0 = 0;
    for (let k = 0; k < 49; k++) { w0 += hist[k]; s0 += k * hist[k]; const w1 = n - w0; if (!w0 || !w1) continue;
      const m0 = s0 / w0, m1 = (sAll - s0) / w1, v = w0 * w1 * (m0 - m1) ** 2; if (v > best) { best = v; thr = (k + 1) / 50; } }
    return Math.min(0.9, Math.max(0.55, thr));
  }
  function autoCalibrate(rgba, W, H) {
    const oS = orangeSat(rgba, W, H);
    const cls = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return -1; const i = (y * W + x) * 4; return ringClass(rgba[i], rgba[i + 1], rgba[i + 2], oS); };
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
      for (let t = 0; t < 360; t += 2) for (const r of [164, 167]) { const [u, v] = f(r * Math.cos(t * Math.PI / 180), r * Math.sin(t * Math.PI / 180)); const c = cls(u, v); if (c > 0) sc += c === want(t) ? 1 : -1; }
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
    // 5. pin the perspective: a circle seen at an angle fits many slightly different views, which turn the segment
    // lines a few degrees off the wires. The bull's centre and the edges between black and light segments fix that.
    const ref = refineCal(rgba, W, H, Hbi); if (ref) Hbi = ref.H;
    const pts = O.CAL_TARGETS.map(([x, y]) => { const [u, v] = O.apply(Hbi, x, y); return [u / W, v / H]; });
    return { pts, quality: rays / total, rays, total, Hbi, bullR: measureBull(rgba, W, H, Hbi, oS) };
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
      this.thr = 14; this.minFrac = 0.0012; this.maxFrac = 0.10; this.stableNeeded = 4;
      this.cal = null; this.running = false; this.status = 'off'; this.last = null;
      this.hiRes = false;           // true: ask the camera for 4K (the sharp second look crops from the full picture)
    }
    emitDiag(extra) {
      if (!this.listeners.diag) return;
      const now = performance.now(); this.fpsT = this.fpsT || []; this.fpsT.push(now); while (this.fpsT.length > 10) this.fpsT.shift();
      const fps = this.fpsT.length > 1 ? (this.fpsT.length - 1) * 1000 / (now - this.fpsT[0]) : 0;
      this.emit('diag', Object.assign({ fps, shake: this.shake, noise: this.noise, thr: this.thrEff, motion: this.diagMotion, change: this.diagChange, area: this.geo ? this.geo.area : 0, status: this.status }, extra || {}));
    }
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, data) { (this.listeners[ev] || []).forEach(fn => fn(data)); }
    setStatus(s) { if (s !== this.status) { this.status = s; this.emit('status', s); } }

    async start() {
      if (this.running) return true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { this.setStatus('unsupported'); return false; }
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: this.hiRes ? 3840 : 1920 }, height: { ideal: this.hiRes ? 2160 : 1080 }, frameRate: { ideal: 30 } } });
      } catch (e) { this.setStatus(e && e.name === 'NotAllowedError' ? 'denied' : 'unavailable'); return false; }
      this.video.srcObject = this.stream;
      try { await this.video.play(); } catch (e) { /* plays once attached */ }
      await new Promise(r => { if (this.video.videoWidth) r(); else this.video.onloadedmetadata = () => r(); });
      this.running = true; this.sharp = null; this.wantSharp = true;
      if (this.cal && this.cal.zoom && this.cal.zoom.native) await this.setNativeZoom(this.cal.zoom.native);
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
      const c = this.crop(), k = Math.min(1, 1280 / Math.max(c.w, c.h));
      this.W = Math.round(c.w * k); this.H = Math.round(c.h * k);
      this.canvas.width = this.W; this.canvas.height = this.H;
      this.buildGeometry();
    }
    // Zoom. cal.zoom = { x, y, w, h }: a crop of the camera picture (0..1), processed at the camera's full size, so a
    // board far away gets more pixels; or { native: z }: the camera's own zoom, where the browser offers it.
    zoomRect() { const z = this.cal && this.cal.zoom; return z && z.w > 0 && z.h > 0 && z.w < 1 + 1e-9 ? z : null; }
    crop() { const vw = this.video.videoWidth || 0, vh = this.video.videoHeight || 0, z = this.zoomRect();
      return z ? { x: z.x * vw, y: z.y * vh, w: z.w * vw, h: z.h * vh } : { x: 0, y: 0, w: vw, h: vh }; }
    drawDet(ctx) { const c = this.crop(); ctx.drawImage(this.video, c.x, c.y, c.w, c.h, 0, 0, this.W, this.H); }
    v2d(u, v) { const z = this.zoomRect(); return z ? [(u - z.x) / z.w * this.W, (v - z.y) / z.h * this.H] : [u * this.W, v * this.H]; }
    d2v(x, y) { const z = this.zoomRect(); return z ? [z.x + x / this.W * z.w, z.y + y / this.H * z.h] : [x / this.W, y / this.H]; }
    nativeZoom() { try { const t = this.stream && this.stream.getVideoTracks()[0], c = t && t.getCapabilities && t.getCapabilities(); return c && c.zoom && c.zoom.max > (c.zoom.min || 1) ? { t, min: c.zoom.min || 1, max: c.zoom.max, now: (t.getSettings().zoom || 1) } : null; } catch (e) { return null; } }
    async setNativeZoom(z) { const n = this.nativeZoom(); if (!n) return false; try { await n.t.applyConstraints({ advanced: [{ zoom: Math.max(n.min, Math.min(n.max, z)) }] }); return true; } catch (e) { return false; } }
    // How much to zoom so the board (with room for flights sticking out) just fits; null when not worth it.
    planZoom(pts) {
      const vw = this.video.videoWidth, vh = this.video.videoHeight; if (!vw || !pts) return null;
      const Hib = O.homography(pts.map(([u, v]) => [u * vw, v * vh]), O.CAL_TARGETS); if (!Hib) return null; const Hbi = O.invert(Hib);
      let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
      for (let a = 0; a < 360; a += 10) { const [x, y] = O.apply(Hbi, 235 * Math.cos(a * Math.PI / 180), 235 * Math.sin(a * Math.PI / 180)); x0 = Math.min(x0, x / vw); x1 = Math.max(x1, x / vw); y0 = Math.min(y0, y / vh); y1 = Math.max(y1, y / vh); }
      // flights stick out towards the camera: a quarter more room around the board
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; let w = (x1 - x0) * 1.25, h = (y1 - y0) * 1.25;
      const ar = vw / vh; if (w * vw / (h * vh) < ar) w = h * vh * ar / vw; else h = w * vw / ar / vh;   // the picture's shape
      const f = Math.min(1 / w, 1 / h); if (f < (this.minZoom || 1.25)) return null;
      w = Math.min(1, w); h = Math.min(1, h);
      return { f, rect: { x: Math.max(0, Math.min(1 - w, cx - w / 2)), y: Math.max(0, Math.min(1 - h, cy - h / 2)), w, h } };
    }
    // Find the board, then zoom to fit it (the camera's own zoom if offered, else a crop) and find it again.
    async findAndZoom(on) {
      let r = this.autoFind(); if (!r.pts || !on) return r;
      const n = this.nativeZoom(), plan = this.planZoom(r.pts); if (!plan) { r.zoom = null; return r; }
      if (n) { const z = Math.min(n.max, n.now * plan.f * 0.95); if (z > n.now * 1.2 && await this.setNativeZoom(z)) {
          await new Promise(res => setTimeout(res, 1200)); const r2 = this.autoFind();
          if (r2.pts) { r2.zoom = { native: this.nativeZoom() ? this.nativeZoom().now : z }; return r2; }
          await this.setNativeZoom(n.now); return r; } }
      r.zoom = plan.rect; return r;
    }
    // cal: { pts: [[u,v] x4] normalised 0..1 in the video frame, landscape: bool }
    setCalibration(cal) { this.cal = cal; if (cal && cal.zoom && cal.zoom.native) this.setNativeZoom(cal.zoom.native); this.resize(); this.buildGeometry(); this.rebase(); if (this.running) this.setStatus(cal ? 'ready' : 'uncalibrated'); }
    calOk() { return !!(this.cal && this.running && this.cal.landscape === this.landscape); }
    buildGeometry() {
      this.geo = null;
      if (!this.cal || !this.W) return;
      const px = this.cal.pts.map(([u, v]) => this.v2d(u, v));
      const Hib = O.homography(px, O.CAL_TARGETS); if (!Hib) return;
      const Hbi = O.invert(Hib);
      const cam = camModel(Hbi, this.W, this.H), f = cam.f;
      // region of interest: the board face plus the space in front of it where flights stick out
      let roi = roiFor(Hbi, this.W, this.H, 235);
      { let x0 = roi.x, y0 = roi.y, x1 = roi.x + roi.w, y1 = roi.y + roi.h;
        for (let a = 0; a < 360; a += 10) for (const z of [80, 160]) { const p = cam.project(235 * Math.cos(a * Math.PI / 180), 235 * Math.sin(a * Math.PI / 180), z);
          if (p[2] > 0) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); } }
        x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(this.W, Math.ceil(x1)); y1 = Math.min(this.H, Math.ceil(y1));
        roi = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) }; }
      const face = maskFor(Hib, roi, 235), mask = dartMask(cam, roi, 235, 160);
      for (let i = 0; i < mask.length; i++) if (face[i] && !mask[i]) { mask[i] = 1; mask.count++; }
      // 25 mm on the board, in image pixels (pieces of one dart closer than this are joined)
      const [ax, ay] = O.apply(Hbi, 0, 0), [bx, by] = O.apply(Hbi, 0, 25), [cx, cy] = O.apply(Hbi, 25, 0);
      const mergePx = Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - ax, cy - ay));
      this.geo = { Hib, Hbi, roi, mask, area: face.count, f, cam, mergePx };
      this.prev = this.ref = this.empty = this.cur = null; this.anchor = null; this.shake = { dx: 0, dy: 0, n: 0, ok: false }; this.stable = 0;
    }
    rebase() { this.stable = 0; this.turnPx = null; this.withDarts = null; this.pending = []; if (this.cur) { this.ref = this.cur.slice(); this.empty = this.cur.slice(); } else this.ref = this.empty = null; }
    setMode(m) { if (m === 'watch') this.wantSharp = true; if (m === 'watch' && this.mode !== 'watch') { this.alignCheck = true; this.turnPx = null; this.withDarts = null; this.hiddenWatch = []; } this.mode = m; this.stable = 0; if (m === 'watch' && this.cur) this.ref = this.cur.slice(); if (!this.empty && this.cur) this.empty = this.cur.slice(); }

    grabFull() {
      this.drawDet(this.ctx);
      return grey(this.ctx.getImageData(0, 0, this.W, this.H).data, this.W, this.H);
    }
    // Store patches of the (empty) board for auto-alignment. Returns a serialisable ref, or null.
    captureRef() {
      if (!this.geo || !this.running) return null;
      const r = makeRef(this.grabFull(), this.W, this.H, this.geo.Hib);
      if (r.pts.length < 8) return null;
      return { W: r.W, H: r.H, pts: r.pts, tpl: b64.enc(r.tpl) };
    }
    // Fine-tune calibration points (normalised 0..1) to the wires and rings in the current picture.
    // Returns { pts, moved } or null when the picture doesn't give a clear, close answer (then keep the points as they are).
    fineTune(pts) {
      const vw = this.video.videoWidth, vh = this.video.videoHeight; if (!vw || !pts) return null;
      const k = Math.min(1, 1920 / Math.max(vw, vh)), w = Math.round(vw * k), h = Math.round(vh * k);
      const c = this.bigCanvas || (this.bigCanvas = document.createElement('canvas'));
      c.width = w; c.height = h; const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(this.video, 0, 0, w, h);
      return fineTunePts(cx.getImageData(0, 0, w, h).data, w, h, pts);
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
      const pts = this.cal.pts.map(([u, v]) => { const [x0, y0] = this.v2d(u, v), [x, y] = affApply(T, x0, y0); return this.d2v(x, y); });
      const rpts = ref.pts.map(([x, y]) => affApply(T, x, y).map(Math.round));
      const oldEmpty = this.empty, oldRoi = this.geo.roi;
      this.cal = Object.assign({}, this.cal, { pts, ref: Object.assign({}, ref, { pts: rpts }), aligned: now });
      this.buildGeometry();
      if (oldEmpty) {
        const on = oldRoi.w * oldRoi.h, nr = this.geo.roi, nn = nr.w * nr.h, E = new Uint8Array(nn * 3);
        for (let k = 0; k < 3; k++) E.set(warpRoi(oldEmpty.subarray(k * on, (k + 1) * on), oldRoi, nr, T), k * nn);
        this.empty = E;
      }
      res.moved = true; res.cal = this.cal;
      this.emit('realigned', res);
      return res;
    }

    // Grey ROI plus a margin, so the frame can be shifted back into place
    grab() {
      const g = this.geo, r = g.roi, P = 14;
      const x0 = Math.max(0, r.x - P), y0 = Math.max(0, r.y - P), x1 = Math.min(this.W, r.x + r.w + P), y1 = Math.min(this.H, r.y + r.h + P);
      this.drawDet(this.ctx);
      const img = this.ctx.getImageData(x0, y0, x1 - x0, y1 - y0), pl = planes(img.data, x1 - x0, y1 - y0);
      return { g: pl.y, a: pl.a, b: pl.b, w: x1 - x0, h: y1 - y0, ox: r.x - x0, oy: r.y - y0, x0, y0 };
    }
    // One dart can show up as separate pieces (flight, barrel) when the shaft is hard to see.
    // Pieces lined up along the direction a dart sticks out of the board, within a dart's length, are one dart.
    joinAlongDart(list) {
      const g = this.geo, w = g.roi.w;
      // per piece: centre, and its own axis if it is long and thin (a barrel or shaft)
      const axis = (px, cx, cy) => { let sxx = 0, syy = 0, sxy = 0; for (const p of px) { const u = p % w + g.roi.x - cx, v = (p - p % w) / w + g.roi.y - cy; sxx += u * u; syy += v * v; sxy += u * v; }
        const n = px.length; sxx /= n; syy /= n; sxy /= n; const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { ux: Math.cos(ang), uy: Math.sin(ang), elong: Math.sqrt(l1 / Math.max(l2, 0.25)), len: Math.sqrt(l1) * 3.5 }; };
      const info = list.map(px => { let x = 0, y = 0; for (const p of px) { x += p % w; y += (p - p % w) / w; } const o = { px, x: x / px.length + g.roi.x, y: y / px.length + g.roi.y }; o.ax = axis(px, o.x, o.y); return o; });
      let merged = true;
      while (merged && info.length > 1) {
        merged = false;
        for (let i = 0; i < info.length && !merged; i++) for (let j = i + 1; j < info.length && !merged; j++) {
          const a = info[i], b = info[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy); if (d < 1) continue;
          const [bx, by] = O.apply(g.Hib, (a.x + b.x) / 2, (a.y + b.y) / 2);
          const nd = normalDir(g.Hbi, bx, by, g.f, this.W / 2, this.H / 2); if (!nd) continue;
          const along = Math.abs(dx * nd.x + dy * nd.y) / d, dartLen = nd.len * 130 / 40;   // nd.len = pixels per 40 mm out of the board
          // or: one piece is long and thin and the other's centre lies on its line (a dart thrown at an angle, its
          // middle hidden behind a dart already in: flight and barrel come out as two pieces)
          const onLine = (p, q) => p.ax.elong > 3 && p.px.length >= q.px.length * 0.15 &&
            Math.abs((q.x - p.x) * p.ax.uy - (q.y - p.y) * p.ax.ux) < Math.max(6, (this.trace || {}).joinTol * d || 0.12 * d);
          const tr = this.trace || {};
          if ((along > 0.8 && d < dartLen) || (!tr.noAxisJoin && d < dartLen * 1.2 && (onLine(a, b) || onLine(b, a)))) {
            const px = a.px.concat(b.px), n = px.length;
            info.splice(j, 1); const o = { px, x: (a.x * a.px.length + b.x * b.px.length) / n, y: (a.y * a.px.length + b.y * b.px.length) / n }; o.ax = axis(px, o.x, o.y); info[i] = o; merged = true;
          }
        }
      }
      return info.map(o => o.px).sort((p, q) => q.length - p.length);
    }
    // Shake estimate for this frame (padded frame coordinates), then the frame shifted into the reference position
    stabilise(Fp) {
      const g = this.geo, r = g.roi;
      if (!this.anchor) {
        const pts = pickCorners(Fp.g, Fp.w, Fp.h, (x, y) => { const i = (y - Fp.oy) * r.w + (x - Fp.ox); return x - Fp.ox >= 0 && y - Fp.oy >= 0 && x - Fp.ox < r.w && y - Fp.oy < r.h && g.mask[i]; }, 16, 24, Math.max(18, Math.min(r.w, r.h) / 9));
        this.anchor = pts.map(([x, y]) => ({ x, y, t: cutPatch(Fp.g, Fp.w, x, y) }));
        this.shake = { dx: 0, dy: 0, n: this.anchor.length, ok: this.anchor.length >= 4 };
      } else if (this.anchor.length >= 4) {
        const T0 = this.shake.T || [1, 0, 0, 0, 1, 0], pairs = [];
        for (const a of this.anchor) {
          const [gx, gy] = affApply(T0, a.x, a.y);
          const m = trackPatch(Fp.g, Fp.w, Fp.h, a.t, a.x, a.y, gx - a.x, gy - a.y, 4);
          if (m) pairs.push([[a.x, a.y], [a.x + m.dx, a.y + m.dy]]);
        }
        if (pairs.length >= Math.max(4, this.anchor.length * 0.4)) {
          const med = (k) => pairs.map(p => p[1][k] - p[0][k]).sort((p, q) => p - q)[pairs.length >> 1];
          const mdx = med(0), mdy = med(1);
          let use = pairs.filter(p => Math.hypot(p[1][0] - p[0][0] - mdx, p[1][1] - p[0][1] - mdy) < 2);
          let T = use.length >= 6 ? fitAffine(use) : null;
          if (T) {   // drop the worst matches once and refit
            use = use.filter(p => { const [u, v] = affApply(T, p[0][0], p[0][1]); return Math.hypot(u - p[1][0], v - p[1][1]) < 0.8; });
            if (use.length >= 6) T = fitAffine(use) || T;
          }
          if (!T || Math.abs(Math.hypot(T[0], T[3]) - 1) > 0.03) T = [1, 0, mdx, 0, 1, mdy];
          const cx = Fp.ox + r.w / 2, cy = Fp.oy + r.h / 2, [ux, uy] = affApply(T, cx, cy);
          this.shake = { T, dx: ux - cx, dy: uy - cy, n: pairs.length, ok: true };
        } else this.shake = Object.assign({}, this.shake, { n: pairs.length, ok: false });
      }
      const n = r.w * r.h, F = new Uint8Array(n * 3), tmp = new Uint8Array(n);
      [Fp.g, Fp.a, Fp.b].forEach((src, k) => {
        if (this.shake.T) warpInto(src, Fp.w, Fp.h, Fp.ox, Fp.oy, this.shake.T, r.w, r.h, tmp);
        else shiftInto(src, Fp.w, Fp.h, Fp.ox, Fp.oy, this.shake.dx, this.shake.dy, r.w, r.h, tmp);
        F.set(tmp, k * n);
      });
      return F;
    }

    tick() {
      if (!this.running || !this.video.videoWidth) return;
      { const c = this.crop(); if (this.W !== Math.round(c.w * Math.min(1, 1280 / Math.max(c.w, c.h)))) this.resize(); }
      if (!this.calOk() || !this.geo) { this.setStatus(this.cal ? 'orientation' : 'uncalibrated'); return; }
      const g = this.geo, Fp = this.lastFp = this.grab(), area = g.area, W = g.roi.w, H = g.roi.h;
      // frozen picture? (iOS can stop updating a hidden video)
      const probe = Fp.g[(Fp.h >> 1) * Fp.w + (Fp.w >> 1)] + Fp.g[(Fp.h >> 2) * Fp.w + (Fp.w >> 2)] * 3 + Fp.g[((Fp.h * 3) >> 2) * Fp.w + ((Fp.w * 3) >> 2)] * 7;
      let rawSum = 0; for (let i = 0; i < Fp.g.length; i += 97) rawSum += Fp.g[i];
      this.frozenTicks = rawSum + probe === this.lastRaw ? (this.frozenTicks || 0) + 1 : 0; this.lastRaw = rawSum + probe;
      if (this.frozenTicks > 30) { this.setStatus('frozen'); this.emitDiag({ frozen: true }); return; }
      const F = this.stabilise(Fp);
      // big drift: move the calibration itself
      if (Math.hypot(this.shake.dx, this.shake.dy) > 8 && this.cal && this.cal.ref) { const r = this.tryAlign(true); if (r && r.moved) return; }
      const minPx = Math.max(12, area * this.minFrac), maxPx = area * this.maxFrac;
      this.cur = F;
      if (!this.ref) { this.ref = F.slice(); if (!this.empty || this.empty.length !== F.length) this.empty = F.slice(); this.prev = F; return; }
      // sensor noise (rises in low light) sets the floor for what counts as a change
      let nd = 0, nc = 0; for (let i = 0; i < W * H; i += 53) if (g.mask[i]) { nd += Math.abs(F[i] - this.prev[i]); nc++; }
      const nz = nc ? nd / nc : 0; this.noise = this.noise == null ? nz : this.noise * 0.9 + Math.min(nz, this.noise * 3 + 2) * 0.1;
      const thr = this.thrEff = Math.max(this.thr, Math.round(this.noise * 3 + 6));
      const motion = diffTol3(F, this.prev, g.mask, thr, W, H); this.prev = F;
      this.diagMotion = motion;
      if (motion > minPx * 0.6) { this.stable = 0; this.bigSince = 0; if (this.mode !== 'idle') this.setStatus('moving'); this.emitDiag({ minPx }); return; }
      if (++this.stable < this.stableNeeded) { this.emitDiag({ minPx }); return; }
      // A check when a game or turn starts, and whenever the whole view looks different while still
      if (this.alignCheck) { this.alignCheck = false; const r = this.tryAlign(true); if (r && r.moved) return; }
      // Darts pulled? Second check besides 'looks like the empty board again': where the darts were, the picture has
      // changed back towards the empty board, while the rest of the board still looks as it did with the darts in.
      // Catches pulls the first check misses (a changed light, fibres or holes left behind, an old empty picture).
      // second look at the darts just scored, once the board has been still a while (and nothing new has landed)
      if (this.pending && this.pending.length && Date.now() >= this.pending[0].due && !this.replaying
          && (this.mode !== 'watch' || diffTol3(F, this.ref, g.mask, thr, W, H) < minPx)) this.recheck(F, minPx, maxPx, W, H);
      if (this.mode === 'removal' && this.hiddenWatch && this.hiddenWatch.length) { try { this.revealCheck(F, thr, minPx, maxPx, W, H); } catch (e) { this.hiddenWatch = []; } }
      if (this.mode === 'removal' && this.pulledCheck(F, thr, minPx, W, H)) {
        this.empty = F.slice(); this.ref = F.slice(); this.withDarts = null;
        this.mode = 'watch'; this.turnPx = null; this.wantSharp = true; this.setStatus('watching'); this.emit('cleared'); return;
      }
      const nAll = diffTol3(F, this.mode === 'watch' ? this.ref : this.empty, g.mask, thr, W, H);
      this.diagChange = nAll; this.emitDiag({ minPx });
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
        const nE = diffTol3(F, this.empty, g.mask, thr, W, H);
        if (nE < minPx) {
          blend(this.empty, F); this.ref = F.slice();
          this.mode = 'watch'; this.turnPx = null; this.wantSharp = true; this.setStatus('watching'); this.emit('cleared');
        } else this.setStatus('pull');
        return;
      }
      if (this.mode !== 'watch') {
        const nE = diffTol3(F, this.empty, g.mask, thr, W, H);
        if (nE < minPx) blend(this.empty, F);
        this.setStatus('ready'); return;
      }
      return this.detect(F, thr, minPx, maxPx, W, H);
    }
  }
  // While darts are pulled: a dart scored by a guess (its tip hidden behind darts already in) may show once the darts
  // in front of it are out. Score it again against the empty board; if its tip is now seen, correct the score.
  Vision.prototype.revealCheck = function (F, thr, minPx, maxPx, W, H) {
    const g = this.geo, E = this.empty; if (!g || !E || E.length !== F.length) return;
    const now = Date.now(), bin = new Uint8Array(W * H); diffTol3(F, E, g.mask, thr, W, H, bin);
    const list = blobs(bin, g.roi.w, g.roi.h, minPx * 0.25, g.mergePx);
    const keep = { ref: this.ref, prevTurn: this.prevTurn, _bin: this._bin, recRef: this.recRef, _lastRec: this._lastRec, _lastFin: this._lastFin };
    for (const hw of this.hiddenWatch) {
      if (hw.done || now < hw.next) continue; hw.next = now + 600;
      // the dart itself is still in: most of what was seen of it still differs from the empty board
      let still = 0; for (const p of hw.px) still += bin[p] ? 1 : 0;
      if (still < hw.px.length * 0.6) { hw.done = true; continue; }   // pulled: nothing more to see
      // its piece now: the part of the picture that overlaps it most
      const mine = new Uint8Array(W * H); for (const p of hw.px) mine[p] = 1;
      let best = null, bo = 0; for (const b of list) { let o = 0; for (const p of b) o += mine[p]; if (o > bo) { bo = o; best = b; } }
      if (!best || bo < hw.px.length * 0.5) continue;
      // darts still in front: everything else that differs from the empty board
      const others = new Uint8Array(W * H); for (const b of list) if (b !== best) for (const p of b) others[p] = 1;
      try {
        this.ref = E; this.recRef = E; this.prevTurn = others; this._bin = bin; this.recheckOn = true;
        const d = this.scoreBlob(F, best, hw.thr, minPx, maxPx, W, H, true);
        if (!d || !(d.how === 'seen' || d.how === 'traced' || d.how === 'point')) { if (++hw.tries > 40) hw.done = true; continue; }
        hw.done = true;
        if (d.seg !== hw.d.seg || d.mult !== hw.d.mult) { d.vid = hw.vid; d.was = O.label(hw.d); d.revealed = true; this.emit('corrected', { vid: hw.vid, dart: d, was: hw.d, revealed: true }); }
      } finally { Object.assign(this, keep); this.recheckOn = false; }
    }
    this.hiddenWatch = this.hiddenWatch.filter(h => !h.done);
  };
  Vision.prototype.pulledCheck = function (F, thr, minPx, W, H) {
    const D = this.turnPx, WD = this.withDarts, g = this.geo;
    if (!D || !WD || D.length !== W * H || WD.length !== F.length || !this.empty || this.empty.length !== F.length) return false;
    let nD = 0; for (let i = 0; i < D.length; i++) nD += D[i];
    if (nD < minPx) return false;
    const bW = new Uint8Array(W * H), bE = new Uint8Array(W * H);
    diffTol3(F, WD, g.mask, thr, W, H, bW); diffTol3(F, this.empty, g.mask, thr, W, H, bE);
    let gone = 0, back = 0, outside = 0;
    for (let i = 0; i < D.length; i++) {
      if (D[i]) { if (bW[i]) gone++; if (!bE[i]) back++; }
      else if (bW[i]) outside++;
    }
    const ok = gone >= nD * 0.6 && back >= nD * 0.55 && outside < Math.max(minPx * 3, nD * 0.5);
    this.pullDiag = { nD, gone, back, outside, ok };
    return ok;
  };
  // Score one dart: blob px (ROI pixels) in frame F against this.ref. again = a second look at a dart already scored.
  Vision.prototype.scoreBlob = function (F, px, thr, minPx, maxPx, W, H, again) {
    const g = this.geo;
        const c = px.reduce((a, p) => { a.x += p % g.roi.w; a.y += Math.floor(p / g.roi.w); return a; }, { x: 0, y: 0 });
        const cx = c.x / px.length + g.roi.x, cy = c.y / px.length + g.roi.y;
        const [bx, by] = O.apply(g.Hib, cx, cy);
        const nd = normalDir(g.Hbi, bx, by, g.f, this.W / 2, this.H / 2);
        let tip = tipOf(px, g.roi.w, nd);
        // only the flights seen: before guessing a hidden tip, look along where the dart must run for more of it (the
        // barrel and point coming out again behind a dart already in). Found: join it, and trace that like any dart.
        if (!(this.trace || {}).noCorridor && this._bin) { try { if (this.flightOnly(px, tip)) { const piece = this.corridorPiece(px, tip);
          if (piece) { px = px.concat(piece); const c2 = px.reduce((a, p) => { a.x += p % g.roi.w; a.y += Math.floor(p / g.roi.w); return a; }, { x: 0, y: 0 });
            const [b2x, b2y] = O.apply(g.Hib, c2.x / px.length + g.roi.x, c2.y / px.length + g.roi.y); const nd2 = normalDir(g.Hbi, b2x, b2y, g.f, this.W / 2, this.H / 2) || nd;
            tip = tipOf(px, g.roi.w, nd2); } } } catch (e) { /* guess as before */ } }
        // The dart seen to stop where a dart already in crosses its line: follow the line past it. If more of this dart
        // comes out again on the same line (barrel and point beyond the earlier dart's flight), join it.
        if (!(this.trace || {}).noLinePast && this._bin && tip.far) { try { const piece = this.linePast(px, tip, F);
          if (piece) { px = px.concat(piece); tip = tipOf(px, g.roi.w, nd); tip.joinedPast = piece.length; } } catch (e) { /* as before */ } }
        const fin = this.refineTip(F, tip, nd, thr, W, H, px);
        const ix = fin.x + g.roi.x, iy = fin.y + g.roi.y;
        let [x, y] = O.apply(g.Hib, ix, iy);
        if (Math.hypot(x, y) > 235) return null;   // well off the board (a shadow or an arm on the wall, not a dart)
        // The same limit for the other estimates (the "dart length" fallback, a tip behind a dart already in): from where
        // the dart was last seen, the tip can't lie past light board where nothing changed.
        const TRl = this.trace || {}, seenPt = tip.raw || tip;
        if (!TRl.noLimit && (fin.how === 'model' || fin.how === 'behind') && seenPt) {
          const dx = fin.x - seenPt.x, dy = fin.y - seenPt.y, want = Math.hypot(dx, dy);
          if (want > 1) { const t = this.tipLimit(F, seenPt.x, seenPt.y, -dx / want, -dy / want, want);
            if (t < want - 0.5) { fin.x = seenPt.x + dx / want * t; fin.y = seenPt.y + dy / want * t; fin.limited = true;
              [x, y] = O.apply(g.Hib, fin.x + g.roi.x, fin.y + g.roi.y); } } }
        // Field check (every dart): on a light field or a red/green ring a dart always shows. If the dart visibly goes on
        // along its line past the tip we have, over fields where it would show, and then clearly ends there, the tip is
        // there: the trace stopped too early (e.g. at a gap over black) and the rest was guessed.
        if (!(this.trace || {}).noField) { try { const ve = this.visibleEnd(F, fin, tip, thr); if (ve) {
          if ((this.trace || {}).dbgField) console.log('FIELD moved', ve.moved.toFixed(1), 'mm from', fin.how);
          fin.fieldFrom = { x: fin.x, y: fin.y, how: fin.how }; fin.x = ve.x; fin.y = ve.y; fin.how = 'seen'; fin.field = ve.moved;
          [x, y] = O.apply(g.Hib, fin.x + g.roi.x, fin.y + g.roi.y); } } catch (e) { /* keep */ } }
        // Near a wire: look at the real wire in the picture and see which side of it the tip is on (only for a tip we really saw)
        this._wc = { F, seen: tip.raw || tip, body: [cx - g.roi.x, cy - g.roi.y] };
        if (fin.how === 'traced' || fin.how === 'seen') { try { const wc = this.wireCheck(fin.x, fin.y, x, y); if (wc) { x = wc.x; y = wc.y; fin.wires = wc.wires; fin.flipped = wc.flipped; } } catch (e) { /* keep the calibration's answer */ } }
        // A tip we didn't see can't be on a light segment: a dark steel point would show there. If it was put on a light
        // spot where nothing changed, it is just across the nearest wire, in the dark segment.
        if (fin.how !== 'traced' && fin.how !== 'seen') { try { const dr = this.darkRule(F, fin.x, fin.y, x, y); if (dr) { x = dr.x; y = dr.y; fin.darkRule = true; } } catch (e) { /* keep */ } }
        // An estimate (the part of the point nobody saw) may not carry the tip across a wire into another number:
        // crossing needs something seen there. Stay on the side where the dart was last seen.
        if (fin.how === 'point' && fin.barrel && (this.trace || {}).cross) { try {   // tested: helps as often as it hurts, so off
          const bE = O.apply(g.Hib, fin.barrel.x + g.roi.x, fin.barrel.y + g.roi.y), sE = O.scoreAt(bE[0], bE[1]), sT = O.scoreAt(x, y);
          if (sE.seg !== sT.seg || sE.mult !== sT.mult) {
            let lo = 0, hi = 1; for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2, px = bE[0] + (x - bE[0]) * m, py = bE[1] + (y - bE[1]) * m, sm = O.scoreAt(px, py); if (sm.seg === sE.seg && sm.mult === sE.mult) lo = m; else hi = m; }
            // Look just past the wire: if the dart goes on there, something has changed on the other side. If that side
            // looks exactly like the empty board, the dart stops at the wire, and stays on the side it was seen on.
            const cx = bE[0] + (x - bE[0]) * lo, cy = bE[1] + (y - bE[1]) * lo, cp = O.apply(g.Hbi, cx, cy), C0 = [cp[0] - g.roi.x, cp[1] - g.roi.y];
            const S0 = tip.raw || tip;
            if (!this.beyondWire(F, S0.x, S0.y, C0[0], C0[1])) {
              const L = Math.hypot(x - bE[0], y - bE[1]), back = L ? Math.max(0, lo - 0.4 / L) : 0;
              x = bE[0] + (x - bE[0]) * back; y = bE[1] + (y - bE[1]) * back; fin.kept = true;
            }
          } } catch (e) { /* keep */ } }
        [x, y] = stdBull(x, y, this.bullR());
        const d = Object.assign(O.scoreAt(x, y), { x, y, src: 'cam', img: (([u, v]) => ({ x: u, y: v }))(this.d2v(ix, iy)), dimg: { x: ix / this.W, y: iy / this.H }, size: px.length, how: fin.how, wire: fin.darkRule ? 'dark' : fin.flipped ? 'moved' : (fin.wires && fin.wires.length ? 'checked' : undefined), cam: g.cam ? [g.cam.C[0], g.cam.C[1]] : null });
        this._lastFin = { x: fin.x, y: fin.y, far: fin.axisFar || tip.far };
        if (again) return d;   // a second look: score only, no measuring sticks or extra snapshots
        // remember darts seen whole (tip seen, flights seen) as measuring sticks for hidden ones
        const farA = fin.axisFar || tip.far;
        if ((fin.how === 'traced' || fin.how === 'seen') && farA && fin.barrel) {
          const len = Math.hypot(fin.x - farA.x, fin.y - farA.y);
          if (len > 20) this.refDarts = (this.refDarts || []).concat([{ len, b: O.apply(g.Hib, fin.x + g.roi.x, fin.y + g.roi.y) }]).slice(-12);
        }
        try { this.snapshot(px, tip, fin, d); } catch (e) { /* snapshots are only for checking */ }
        try { this.record(F, px, d, thr, minPx, maxPx, W, H); } catch (e) { /* only for checking */ }
    return d;
  };
  // The second look: about a second after a dart was scored, with the board still, find the same dart again in a fresh
  // picture (against the board as it was before it landed) and score it again. A different answer is sent as a correction.
  Vision.prototype.recheck = function (F, minPx, maxPx, W, H) {
    const g = this.geo, list = this.pending || []; this.pending = [];
    const DBG = (this.trace || {}).dbgRC; if (DBG) console.log('recheck', list.length);
    const keep = { ref: this.ref, prevTurn: this.prevTurn, recRef: this.recRef, cur: this.cur };
    this.recheckOn = true;
    try {
      for (const p of list) {
        if (!p.ref || p.ref.length !== F.length) continue;
        const bin = new Uint8Array(W * H);
        diffTol3(F, p.ref, g.mask, p.thr, W, H, bin); this._bin = bin;
        const mark = new Uint8Array(W * H); for (const q of p.px) mark[q] = 1;
        let best = null, bo = 0;
        for (const b of this.joinAlongDart(blobs(bin, g.roi.w, g.roi.h, minPx * 0.25, g.mergePx))) {
          let o = 0; for (const q of b) o += mark[q];
          if (o > bo) { bo = o; best = b; }
        }
        // the same dart, and nothing else stuck to it (a hand, the next dart)
        if (DBG) console.log(' blob', p.px.length, best && best.length, bo);
        if (!best || bo < p.px.length * 0.6 || best.length > p.px.length * 1.8) continue;
        let shp = null;
        if (p.sharp && p.d.img && nearWire(p.d.x, p.d.y) < 5) { try { shp = this.sharpCrops(p); } catch (e) { /* only for checking */ } }
        p.sharp = null;   // done with its 'before' picture (frees the canvas)
        this.ref = p.ref; this.recRef = p.ref; this.prevTurn = p.prevTurn; this.cur = F;
        const d = this.scoreBlob(F, best, p.thr, minPx, maxPx, W, H, true);
        if (!d) continue;
        // the sharp look: in the full-size crops, which side of the nearby wire is the tip on?
        if (shp && shp.refAge < 8000 && p.fin && p.fin.far && !(this.trace || {}).noSharp && (d.how === 'traced' || d.how === 'seen' || d.how === 'point')) { try {
          const s2 = this.sharpLook(shp, p.fin, p.fin.far, d.x, d.y);
          if (s2 && s2.moved) { const sc = O.scoreAt(s2.x, s2.y); Object.assign(d, sc, { x: s2.x, y: s2.y, wire: 'sharp' }); }
        } catch (e) { /* keep */ } }
        d.vid = p.vid; p.d.checked = true;
        if (DBG) console.log(' rescored', O.label(p.d), '->', O.label(d), d.how);
        if (d.seg !== p.d.seg || d.mult !== p.d.mult) {
          d.was = O.label(p.d);
          try { this.record(F, best, d, p.thr, minPx, maxPx, W, H); } catch (e) { /* only for checking */ }
          this.emit('corrected', { vid: p.vid, dart: d, was: p.d });
        }
      }
    } finally { Object.assign(this, keep); this.recheckOn = false; }
  };
  // Find new darts: the frame F against the reference (the board just before). Separate from tick so that saved
  // detections can be replayed exactly with the same code.
  Vision.prototype.detect = function (F, thr, minPx, maxPx, W, H) {
    const g = this.geo; this.recRef = this.ref;
    {
      const bin = new Uint8Array(W * H);
      const n = diffTol3(F, this.ref, g.mask, thr, W, H, bin); this._bin = bin;
      if (this.wantMask) this.lastMask = { bin, w: W, h: H, roi: g.roi };
      if (n < minPx) { blend(this.ref, F); if (this.wantSharp && !this.replaying) { try { this.sharpSnap(); } catch (e) { this.sharp = null; } this.wantSharp = false; } this.setStatus('watching'); return; }
      if (n > maxPx) { this.setStatus('blocked'); return; }
      const found = this.joinAlongDart(blobs(bin, g.roi.w, g.roi.h, minPx * 0.25, g.mergePx)).filter(px => px.length >= minPx);
      if (!found.length) { this.setStatus('watching'); return; }
      // Changes scattered over the whole board are a nudged camera, not darts
      if (found.length > 3 && !this.replaying) { const r = this.tryAlign(true); if (r && r.moved) return; }
      const darts = [], pend = [];
      // pieces that mostly cover a dart already found this turn are that dart again, not a new one
      this.turnPx = this.turnPx || new Uint8Array(W * H);
      if (this.turnPx.length !== W * H) this.turnPx = new Uint8Array(W * H);
      const fresh = found.filter(px => { let o = 0; for (const p of px) o += this.turnPx[p]; return o < px.length * 0.4; });
      this.prevTurn = this.turnPx.slice(); this.withDarts = F;   // the board with this turn's darts in (for spotting their removal)
      for (const px of found) for (const p of px) this.turnPx[p] = 1;
      if (!fresh.length) { this.ref = F.slice(); this.wantSharp = true; this.setStatus('watching'); return; }
      this.pending = [];   // a new dart before the second look at the last one: that one keeps its first score
      for (const px of fresh.slice(0, 3)) {
        const d = this.scoreBlob(F, px, thr, minPx, maxPx, W, H, false);
        if (!d) continue;
        d.vid = this.vidN = (this.vidN || 0) + 1;
        if (this._lastRec) { this._lastRec.vid = d.vid; this._lastRec = null; }
        darts.push(d);
        // a guessed tip (hidden behind darts already in): watch it while the darts are pulled, in case it shows
        if ((d.how === 'hidden' || d.how === 'behind' || d.how === 'model') && !this.replaying) (this.hiddenWatch = this.hiddenWatch || []).push({ vid: d.vid, px: px.slice(), d, thr, tries: 0, next: 0 });
        // keep what's needed to look at this dart again in a moment, in a sharper picture (it may still have been wobbling)
        pend.push({ vid: d.vid, d, fin: this._lastFin, px, ref: this.recRef, prevTurn: this.prevTurn, thr, due: Date.now() + 900, sharp: this.wantSharp ? null : this.sharp });
      }
      this.ref = F.slice(); this.pending = pend; this.wantSharp = true;   // the board with this dart in: the 'before' picture for the next one
      this.last = { darts, at: Date.now() };
      this.setStatus('watching');
      if (darts.length) this.emit('darts', darts);   // only off-board changes (an arm, a shadow): nothing to report
    }
  };
  // ---- Wire check --------------------------------------------------------------------------------------------
  // The calibration can be a few pixels off locally; right next to a wire that decides the number. So when the tip is
  // close to a wire, find that wire in the picture taken just before the dart landed (nothing covers it there), fit a
  // line through it right beside the tip, and see which side of the real wire the tip is on.
  const RINGS = [6.35, 15.9, 99, 107, 162, 170];
  // distance (mm) from a board point to the nearest wire (segment wire or ring)
  function nearWire(x, y) {
    const r = Math.hypot(x, y); let d = Infinity; for (const R of RINGS) d = Math.min(d, Math.abs(r - R));
    if (r > 15.9 && r < 170) { const a = Math.atan2(y, x), k = Math.round((a * 180 / Math.PI - 9) / 18), tb = (9 + 18 * k) * Math.PI / 180; d = Math.min(d, Math.abs(r * Math.sin(a - tb))); }
    return d;
  }
  // ---- Sharp pictures -----------------------------------------------------------------------------------------
  // Detection runs on a smaller picture (1280 px). For a closer look at tips near a wire, keep the board as it was
  // before each dart at the camera's full size (a GPU copy, only once the board is still) and cut small full-size
  // pieces around the tip a moment after the dart landed. For now they are only kept for checking (saved with the
  // detections), not used for the score.
  Vision.prototype.sharpSnap = function () {
    const vw = this.video.videoWidth, vh = this.video.videoHeight, g = this.geo; if (!vw || !g) return;
    const cr = this.crop(), S = cr.w / this.W, r = g.roi, M = 24, ox = cr.x, oy = cr.y;
    const x0 = Math.max(0, Math.floor(ox + (r.x - M) * S)), y0 = Math.max(0, Math.floor(oy + (r.y - M) * S)), x1 = Math.min(vw, Math.ceil(ox + (r.x + r.w + M) * S)), y1 = Math.min(vh, Math.ceil(oy + (r.y + r.h + M) * S));
    this.sharpPool = this.sharpPool || [];
    const busy = new Set([this.sharp && this.sharp.c].concat((this.pending || []).map(p => p.sharp && p.sharp.c)));
    let c = this.sharpPool.find(q => !busy.has(q));
    // never keep an old picture as 'before': no free canvas means no sharp look for the next dart
    if (!c) { if (this.sharpPool.length >= 5) { this.sharp = null; return; } c = document.createElement('canvas'); this.sharpPool.push(c); }
    if (c.width !== x1 - x0 || c.height !== y1 - y0) { c.width = x1 - x0; c.height = y1 - y0; }
    c.getContext('2d', { willReadFrequently: true }).drawImage(this.video, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    this.sharp = { c, x0, y0, S, ox, oy, vw, vh, shake: { dx: this.shake.dx || 0, dy: this.shake.dy || 0 }, at: Date.now() };
  };
  // The sharp second look: decide which side of a nearby wire the tip is on, in the full-size crops.
  // sh = the saved crops (record.sharp), fin/far = the tip and the dart's far end (stabilised ROI px), (bx, by) = the score's
  // board point. Where the dart visibly ends (E) is measured in the sharp picture, and the real wire found there as a bright
  // line. E clearly on one side: that side. E right at the wire with dark board beyond and light on the other side: a dark
  // point doesn't show over black, so it went on into the dark field. Returns { x, y, side info } or null (no clear answer).
  Vision.prototype.sharpLook = function (sh, fin, far, bx, by) {
    const g = this.geo, TR = this.trace || {}; if (!sh || !g || !fin || !far) return null;
    const sz = sh.sz, n = sz * sz, S = sh.S, dec = (b) => typeof b === 'string' ? (typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(b, 'base64')) : Uint8Array.from(atob(b), ch => ch.charCodeAt(0))) : b;
    const R = dec(sh.ref), C = dec(sh.cur);
    const Y = (A) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = (A[i] + 2 * A[n + i] + A[2 * n + i]) / 4; return o; };
    const RP = [R.subarray(0, n), R.subarray(n, 2 * n), R.subarray(2 * n, 3 * n)], CP = [C.subarray(0, n), C.subarray(n, 2 * n), C.subarray(2 * n, 3 * n)];
    const ratio = (PL, i) => { const a = PL[0][i], b = PL[1][i], c3 = PL[2][i], mx = Math.max(a, b, c3); return mx ? (mx - Math.min(a, b, c3)) / mx : 0; };
    const YR = Y(R), YC = Y(C), at = (A, x, y) => { const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= sz - 1 || y0 >= sz - 1) return null;
      const ax = x - x0, ay = y - y0, i = y0 * sz + x0; return (A[i] * (1 - ax) + A[i + 1] * ax) * (1 - ay) + (A[i + sz] * (1 - ax) + A[i + sz + 1] * ax) * ay; };
    // change at a pixel: any colour plane differs from all of the reference's 3x3 neighbourhood
    const chg = (x, y) => { const u = Math.round(x), v = Math.round(y); if (u < 1 || v < 1 || u >= sz - 1 || v >= sz - 1) return 0; let best = 0;
      for (let k = 0; k < 3; k++) { let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = R[k * n + (v + j) * sz + u + i]; if (q < mn) mn = q; if (q > mx) mx = q; }
        const f = C[k * n + v * sz + u]; best = Math.max(best, f > mx ? f - mx : f < mn ? mn - f : 0); } return best; };
    // board mm -> sharp crop px: the calibration's picture position, moved by the shake at that moment, at full size
    const ox = g.roi.x, oy = g.roi.y, bF = O.apply(g.Hib, fin.x + ox, fin.y + oy), shk = sh.curShake || { dx: 0, dy: 0 };
    const map = (x, y) => { const p = O.apply(g.Hbi, x, y); return [(p[0] + shk.dx) * S - sh.x, (p[1] + shk.dy) * S - sh.y]; };
    const m1 = map(bF[0] + 1, bF[1]), m0 = map(bF[0], bF[1]), pxS = Math.hypot(m1[0] - m0[0], m1[1] - m0[1]);   // sharp px per mm (about)
    let ux = fin.x - far.x, uy = fin.y - far.y; const ul = Math.hypot(ux, uy); if (!ul || pxS < (TR.sharpMinPx || 0.9)) return null; ux /= ul; uy /= ul;
    const T = TR.sharpT || 14, step = 0.5, gapPx = 1.2 * pxS; let E = null, lastHit = null;
    // the dart's centre line in the sharp picture: the middle of the changed band across the dart at a few places
    // behind the tip, a line through those middles (as for the barrel in the normal picture)
    let o0x = sh.tip[0], o0y = sh.tip[1], ringsUsed = null;
    if (!TR.noSharpAxis) { const mids = [];
      for (let t = -6 * pxS; t <= -1.5 * pxS; t += 0.75 * pxS) { const bx0 = sh.tip[0] + ux * t, by0 = sh.tip[1] + uy * t, run = [];
        const OW = (TR.axWide ? 6 : 3) * pxS; for (let o = -OW; o <= OW; o += 0.5) { const qx = bx0 - uy * o, qy = by0 + ux * o; let on = chg(qx, qy) >= T;
          if (!on && TR.axExact) { const r0 = at(YR, qx, qy), c0 = at(YC, qx, qy); on = r0 != null && c0 != null && Math.abs(c0 - r0) >= (TR.axD || 18); }
          run.push([o, on]); }
        // the changed run nearest the line
        let best = null; for (let i = 0; i < run.length; i++) if (run[i][1]) { let j = i; while (j + 1 < run.length && run[j + 1][1]) j++;
          const m = (run[i][0] + run[j][0]) / 2, wdt = run[j][0] - run[i][0]; if (i > 0 && j < run.length - 1 && wdt >= 1 && (!best || (TR.axWide ? wdt > best.w : Math.abs(m) < Math.abs(best.m)))) best = { m, t, w: wdt }; i = j; }
        if (best) mids.push([bx0 - uy * best.m, by0 + ux * best.m]); }
      // the barrel's silver rings: they light up across the barrel's whole width, also over black, where the dark
      // barrel itself hardly differs from the board. Their middle is the dart's middle.
      // The barrel's silver rings have sharp edges: across the barrel at several places along it, the two edges of the
      // rings (both sides of the barrel), the middle between them, and a line through those middles: the centre line,
      // its angle and its place. Measured twice, the second time straight across the line from the first.
      if (!TR.noAxRings) {
        const silver = (x, y) => { let mx = 0, mn = 255, ok = true; for (let k = 0; k < 3; k++) { const q = at(CP[k], x, y); if (q == null) { ok = false; break; } mx = Math.max(mx, q); mn = Math.min(mn, q); }
          if (!ok) return false; const c0 = at(YC, x, y), r0 = at(YR, x, y); return c0 >= (TR.ringC || 100) && mx - mn <= (TR.ringSat || 45) && Math.abs(c0 - r0) >= (TR.ringD2 || 25); };
        let ax = sh.tip[0], ay = sh.tip[1], vx = ux, vy = uy, got = null, pca = null;
        // The angle: the dart as a whole, every pixel that changed near the line and behind the tip, and the direction it
        // is longest in (a barrel is long and narrow, so even with parts missing over black its length shows the angle).
        if (!TR.noPca) for (let it = 0; it < 3; it++) { let n0 = 0, mx = 0, my = 0; const P = [];
          for (let y = 1; y < sz - 1; y++) for (let x = 1; x < sz - 1; x++) { const dx = x - ax, dy = y - ay, along = dx * vx + dy * vy, across = Math.abs(-dx * vy + dy * vx);
            if (along > 1 * pxS || along < -(TR.pcaBack || 30) * pxS || across > (it ? 5 : 8) * pxS) continue;
            const i = y * sz + x; if (Math.abs(YC[i] - YR[i]) < (TR.pcaD || 22)) continue;
            // a shadow only darkens the field and keeps its colour: not the dart, leave it out
            if (TR.pcaNoShadows && YC[i] < YR[i] && YR[i] >= 60) { const rr = ratio(RP, i), rc = ratio(CP, i); if (rr >= 0.12 && rc >= 0.7 * rr) continue; }
            P.push([x, y]); mx += x; my += y; n0++; }
          if (n0 < 30) break; mx /= n0; my /= n0; let sxx = 0, sxy = 0, syy = 0; for (const [x, y] of P) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
          const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); let nvx = Math.cos(th), nvy = Math.sin(th); if (nvx * ux + nvy * uy < 0) { nvx = -nvx; nvy = -nvy; }
          if (nvx * ux + nvy * uy < Math.cos((TR.pcaTurn || 25) * Math.PI / 180)) break;
          const ev = (sxx + syy) / 2, dd = Math.hypot((sxx - syy) / 2, sxy), el = (ev + dd) / Math.max(1e-6, ev - dd);
          if (el < (TR.pcaElong || 4)) break;
          vx = nvx; vy = nvy; const k2 = (sh.tip[0] - mx) * vx + (sh.tip[1] - my) * vy; ax = mx + vx * k2; ay = my + vy * k2; pca = { n: n0, el: +el.toFixed(1) }; }
        for (let pass = 0; pass < 2; pass++) { const rm = [], ed = []; let jxx = 0, jxy = 0, jyy = 0;
          for (let tm = (TR.ringFrom || 26); tm >= (TR.ringTo || 3); tm -= 0.5) { const t = -tm * pxS, bx0 = ax + vx * t, by0 = ay + vy * t; let lo = null, hi = null, k = 0;
            for (let o = -7 * pxS; o <= 7 * pxS; o += 0.5) { if (silver(bx0 - vy * o, by0 + vx * o)) { if (lo == null) lo = o; hi = o; k++; } }
            if (k >= 3 && hi - lo >= 3 * pxS && hi - lo <= 9 * pxS) { rm.push([bx0 - vy * (lo + hi) / 2, by0 + vx * (lo + hi) / 2, tm]); ed.push([bx0 - vy * lo, by0 + vx * lo], [bx0 - vy * hi, by0 + vx * hi]);
              // inside the barrel, the rings' stripes: light and dark bands across the barrel, so the brightness changes
              // along the barrel. Their gradients, added up, point along the dart: its angle.
              for (let o = lo + 1.5; o <= hi - 1.5; o += 0.5) { const x = bx0 - vy * o, y = by0 + vx * o, gx = (at(YC, x + 1, y) || 0) - (at(YC, x - 1, y) || 0), gy = (at(YC, x, y + 1) || 0) - (at(YC, x, y - 1) || 0); jxx += gx * gx; jxy += gx * gy; jyy += gy * gy; } } }
          if (rm.length < 2) break;
          const mx = rm.reduce((q, p) => q + p[0], 0) / rm.length, my = rm.reduce((q, p) => q + p[1], 0) / rm.length, span = Math.max(...rm.map(p => p[2])) - Math.min(...rm.map(p => p[2]));
          let nvx = vx, nvy = vy;
          const coh = (jxx + jyy) > 0 ? Math.hypot(jxx - jyy, 2 * jxy) / (jxx + jyy) : 0;
          if (TR.stripes && coh >= (TR.stripeCoh || 0.3)) { const th = 0.5 * Math.atan2(2 * jxy, jxx - jyy); nvx = Math.cos(th); nvy = Math.sin(th); if (nvx * ux + nvy * uy < 0) { nvx = -nvx; nvy = -nvy; }
            if (nvx * ux + nvy * uy < Math.cos((TR.ringTurn || 25) * Math.PI / 180)) { nvx = vx; nvy = vy; } }
          else if (!pca && span >= (TR.ringSpan || 3)) { let sxx = 0, sxy = 0, syy = 0; for (const [x, y] of rm) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
            const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); nvx = Math.cos(th); nvy = Math.sin(th); if (nvx * ux + nvy * uy < 0) { nvx = -nvx; nvy = -nvy; }
            if (nvx * ux + nvy * uy < Math.cos((TR.ringTurn || 20) * Math.PI / 180)) { nvx = vx; nvy = vy; } }
          const k2 = (sh.tip[0] - mx) * nvx + (sh.tip[1] - my) * nvy; ax = mx + nvx * k2; ay = my + nvy * k2; vx = nvx; vy = nvy; got = { rm, ed, span, coh: +coh.toFixed(2), pca }; }
        if (!got && pca) got = { rm: [], ed: [], pca, only: true };
        if (got) { const off = (ax - sh.tip[0]) * -uy + (ay - sh.tip[1]) * ux;
          if (Math.abs(off) <= (TR.ringMaxOff || 6) * pxS) { o0x = ax; o0y = ay; ux = vx; uy = vy; mids.length = 0; ringsUsed = got; } } }
      if (TR.dbgAxis) this._mids = mids.slice();
      if (mids.length >= 3) { // least-squares line through the middles
        const mx = mids.reduce((a, p) => a + p[0], 0) / mids.length, my = mids.reduce((a, p) => a + p[1], 0) / mids.length;
        let sxx = 0, sxy = 0, syy = 0; for (const [x, y] of mids) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); let vx = Math.cos(th), vy = Math.sin(th); if (vx * ux + vy * uy < 0) { vx = -vx; vy = -vy; }
        if (vx * ux + vy * uy > Math.cos(12 * Math.PI / 180)) { const k = (sh.tip[0] - mx) * vx + (sh.tip[1] - my) * vy; o0x = mx + vx * k; o0y = my + vy * k; ux = vx; uy = vy; } } }
    // The centre line as you'd draw it: across the barrel at several places, its two edges (where the dart starts and
    // stops differing from the board before), the middle between them; a straight line through those middles gives
    // both the angle and the place. Done twice, the second time across the line found the first time.
    let edgeMids = null;
    if (TR.axEdges) {
      const onDart = (x, y) => { if (chg(x, y) >= T) return true; const r0 = at(YR, x, y), c0 = at(YC, x, y); return r0 != null && c0 != null && Math.abs(c0 - r0) >= (TR.edgeD || 18); };
      for (let pass = 0; pass < 2; pass++) { const ms = [];
        for (let tm = (TR.edgeFrom || 20); tm >= (TR.edgeTo || 3); tm -= 0.75) { const t = -tm * pxS, cx0 = o0x + ux * t, cy0 = o0y + uy * t; if (cx0 < 2 || cy0 < 2 || cx0 > sz - 3 || cy0 > sz - 3) continue;
          const os = []; for (let o = -7 * pxS; o <= 7 * pxS + 0.001; o += 0.5) if (onDart(cx0 - uy * o, cy0 + ux * o)) os.push(o);
          if (os.length < 3) continue;
          // the block of dart around the line (gaps under 1.2 mm bridged: the dark barrel over black shows in parts)
          const blocks = []; let b0 = os[0], b1 = os[0]; for (let k = 1; k < os.length; k++) { if (os[k] - b1 <= 1.2 * pxS) b1 = os[k]; else { blocks.push([b0, b1]); b0 = b1 = os[k]; } } blocks.push([b0, b1]);
          let best = null; for (const [a, b] of blocks) { const wdt = (b - a) / pxS; if (wdt < 2.5 || wdt > 10) continue; const m = (a + b) / 2; if (!best || Math.abs(m) < Math.abs(best)) best = m; }
          if (best != null && Math.abs(best) <= 4 * pxS) ms.push([cx0 - uy * best, cy0 + ux * best]); }
        if (ms.length < 5) break;
        // a line through the middles, the ones far off it dropped once
        const fit = (P) => { const mx = P.reduce((a, p) => a + p[0], 0) / P.length, my = P.reduce((a, p) => a + p[1], 0) / P.length; let sxx = 0, sxy = 0, syy = 0;
          for (const [x, y] of P) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; } const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return [mx, my, Math.cos(th), Math.sin(th)]; };
        let [mx, my, vx, vy] = fit(ms); const keep = ms.filter(([x, y]) => Math.abs((x - mx) * -vy + (y - my) * vx) <= 0.8 * pxS);
        if (keep.length >= 5) [mx, my, vx, vy] = fit(keep);
        if (vx * ux + vy * uy < 0) { vx = -vx; vy = -vy; }
        if (vx * ux + vy * uy < Math.cos((TR.edgeMaxTurn || 15) * Math.PI / 180)) break;
        const k = (sh.tip[0] - mx) * vx + (sh.tip[1] - my) * vy; o0x = mx + vx * k; o0y = my + vy * k; ux = vx; uy = vy; edgeMids = keep.length >= 5 ? keep : ms; } }
    // Or the barrel's two edges as whole lines: new edges (in the picture with the dart, not before) running along the
    // dart, added up over the barrel's length so that even a faint edge over black counts. The best pair of parallel
    // edges a barrel's width apart; the centre line runs midway, at their angle.
    let edgePair = null;
    if (TR.axPair) {
      const g = (Y, x, y, wx, wy) => { const a = at(Y, x + wx * 0.75, y + wy * 0.75), b = at(Y, x - wx * 0.75, y - wy * 0.75); return a == null || b == null ? null : a - b; };
      const T0 = (TR.pairFrom || 18) * pxS, T1 = (TR.pairTo || 2) * pxS, OM = 8 * pxS; let bestAll = null;
      for (let dg = -(TR.pairTurn || 12); dg <= (TR.pairTurn || 12); dg += 1) { const c = Math.cos(dg * Math.PI / 180), s = Math.sin(dg * Math.PI / 180), vx = ux * c - uy * s, vy = ux * s + uy * c, wx = -vy, wy = vx;
        const prof = [];
        for (let o = -OM; o <= OM + 0.001; o += 0.5) { let sum = 0, k = 0, on = 0;
          for (let t = -T0; t <= -T1; t += 0.75) { const x = o0x + vx * t + wx * o, y = o0y + vy * t + wy * o, gc = g(YC, x, y, wx, wy), gr = g(YR, x, y, wx, wy); if (gc == null || gr == null) continue; const e = Math.max(0, Math.abs(gc) - Math.abs(gr) - 4); sum += e; if (e >= (TR.pairOn || 10)) on++; k++; }
          // an edge runs the whole way along the barrel: weight by how much of the length it covers
          prof.push([o, k >= 6 ? (sum / k) * (TR.pairNoCov ? 1 : on / k) : 0]); }
        const peaks = prof.filter((p, i) => i > 0 && i < prof.length - 1 && p[1] >= prof[i - 1][1] && p[1] >= prof[i + 1][1] && p[1] > (TR.pairPk || 1));
        for (let i = 0; i < peaks.length; i++) for (let j = i + 1; j < peaks.length; j++) { const wd = (peaks[j][0] - peaks[i][0]) / pxS; if (wd < (TR.pairMinW || 3.5) || wd > (TR.pairMaxW || 9)) continue;
          const sc = Math.min(peaks[i][1], peaks[j][1]); if (!bestAll || sc > bestAll.sc) bestAll = { sc, vx, vy, m: (peaks[i][0] + peaks[j][0]) / 2, a: peaks[i][0], b: peaks[j][0], dg }; } }
      if (bestAll && bestAll.sc >= (TR.pairMinSc || 2)) { const { vx, vy, m } = bestAll, wx = -vy, wy = vx; const bx0 = o0x + wx * m, by0 = o0y + wy * m;
        const k = (sh.tip[0] - bx0) * vx + (sh.tip[1] - by0) * vy; o0x = bx0 + vx * k; o0y = by0 + vy * k; ux = vx; uy = vy; edgePair = bestAll; } }
    if (TR.dbgAxis) this._ax = { o0: [o0x, o0y], u: [ux, uy], tip: sh.tip.slice(), pxS, edgeMids, edgePair, rings: ringsUsed };
    // E: walk along the dart's line through the tip; the last place with change before 1.2 mm of none
    // A clear change always counts. A faint one only over a dark field (a dark point over black hardly shows). Undisturbed
    // light or coloured field after the end: the point would show there, so the dart ends where that field starts.
    // The walk goes on past the first look's tip as long as the dart does: a barrel over black shows only in bands
    // (its dark parts are as dark as the board), so over a dark field a gap of several mm is still the same dart.
    const Ts = TR.sharpTs || 24, lightGap = (TR.sharpLightGap || 0.5) * pxS, reach = (!TR.noSharpLong ? (TR.sharpReach || 40) : 6) * pxS, darkGapPx = (TR.sharpDarkGap || 6) * pxS;
    const walk = (back) => { let lightRun = 0, allDark = true; lastHit = null;
    for (let t = -back * pxS; t <= reach; t += step) {
      if (o0x + ux * t < 1 || o0y + uy * t < 1 || o0x + ux * t > sz - 2 || o0y + uy * t > sz - 2) break;
      const ax = o0x + ux * t, ay = o0y + uy * t;
      let c = 0; for (const o of [-1.5, -0.75, 0, 0.75, 1.5]) c = Math.max(c, chg(ax - uy * o, ay + ux * o));
      if (!TR.noSharpExact) { // pixel for pixel (a sharp crop and its snapshot line up well): needs 2 of 5 places across the dart
        let k2 = 0; for (const o of [-1.5, -0.75, 0, 0.75, 1.5]) { let dmax = 0; for (let k = 0; k < 3; k++) { const a0 = at(RP[k], ax - uy * o, ay + ux * o), a1 = at(CP[k], ax - uy * o, ay + ux * o); if (a0 != null && a1 != null) dmax = Math.max(dmax, Math.abs(a1 - a0)); } if (dmax >= (TR.sharpExT || 45)) k2++; }
        if (k2 >= 2) c = Math.max(c, Ts); }
      const yr = at(YR, ax, ay), yc = at(YC, ax, ay);
      // the dark point over a lighter field, compared pixel for pixel (the edge-tolerant change can't see it right
      // at a border, where the 3x3 neighbourhood already holds the dark field)
      let dk = 0; for (const o of [-0.75, 0, 0.75]) { const r0 = at(YR, ax - uy * o, ay + ux * o), c0 = at(YC, ax - uy * o, ay + ux * o); if (r0 != null && c0 != null && c0 < (TR.sharpDarkC || 100)) dk = Math.max(dk, r0 - c0); }
      // over black a dark barrel matches the board's brightness, but not its speckled texture: the average pixel
      // difference across the dart, against the same measure on board beside the dart (the noise of the two pictures)
      let tex = false;
      if (!TR.noSharpLong && TR.sharpTex) { const mad = (cx, cy) => { let s2 = 0, k2 = 0; for (let a2 = -1; a2 <= 1; a2++) for (const o of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) {
            const qx = cx + ux * a2 * 0.5 - uy * o, qy = cy + uy * a2 * 0.5 + ux * o, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy); if (r0 != null && c0 != null) { s2 += Math.abs(c0 - r0); k2++; } } return k2 ? s2 / k2 : 0; };
        const side = 5 * pxS, nz = Math.max(3, Math.min(mad(ax - uy * side, ay + ux * side), mad(ax + uy * side, ay - ux * side)));
        tex = mad(ax, ay) >= Math.max(TR.sharpTexMin || 14, nz * (TR.sharpTexK || 3.5)); }
      if (c >= Ts || dk >= (TR.sharpDk || 35) || tex) { lastHit = t; lightRun = 0; allDark = true; }
      else if (!(yr != null && yr < 70)) allDark = false;
      if (TR.dbgWalk) console.log('W', (t / pxS).toFixed(2), Math.round(c), Math.round(dk), yr && Math.round(yr), yc && Math.round(yc));
      if (lastHit === t) continue;
      { if (TR.sharpLight && yr != null && yr >= 90 && c < Ts && dk < 15) lightRun += step; else lightRun = 0;
        if (lastHit != null && (t - lastHit > (allDark && !TR.noSharpLong ? darkGapPx : gapPx) || lightRun >= lightGap)) break; }
    }
    };
    walk(TR.sharpBack || 4);
    // nothing of the dart on that stretch: the first look ran well past the point (e.g. a point it lengthened over
    // black). Look further back.
    if (lastHit == null && !TR.noSharpRetry) walk(TR.sharpBack2 || 12);
    // The point as you'd see it: a thin dark line running on from the barrel, darker than the board just beside it,
    // which the board before didn't have there. Its end is the tip. Followed from a little behind the first look's tip
    // up to a short way past it; small breaks (a wire under the point) are bridged.
    if (TR.sharpRidge) {
      const side = (TR.ridgeSide || 1.4) * pxS, rid = (Yimg, x, y) => { let c0 = 255; for (const o of [-0.5, 0, 0.5]) { const v = at(Yimg, x - uy * o, y + ux * o); if (v != null) c0 = Math.min(c0, v); }
        const l = at(Yimg, x - uy * side, y + ux * side), r2 = at(Yimg, x + uy * side, y - ux * side); return l == null || r2 == null ? 0 : Math.min(l, r2) - c0; };
      let last = null; const RT = TR.ridgeT || 25, bridge = (TR.ridgeGap || 0.8) * pxS;
      for (let t = -(TR.ridgeBack || 6) * pxS; t <= (TR.ridgeReach || 8) * pxS; t += 0.5) {
        const ax = o0x + ux * t, ay = o0y + uy * t; if (ax < 2 || ay < 2 || ax > sz - 3 || ay > sz - 3) break;
        const rc = rid(YC, ax, ay), rr = rid(YR, ax, ay), yr0 = at(YR, ax, ay), yc0 = at(YC, ax, ay);
        const on = (rc - Math.max(0, rr) >= RT) || (yr0 != null && yc0 != null && yr0 - yc0 >= (TR.sharpDk || 35) && yc0 < 100);
        if (TR.dbgRidge) console.log('R', (t / pxS).toFixed(2), Math.round(rc), Math.round(rr), Math.round(yr0), Math.round(yc0), on);
        if (on) last = t; else if (last != null && t - last > bridge) break;
      }
      if (last != null) lastHit = last;
    }
    if (lastHit == null) return null;
    E = [o0x + ux * lastHit, o0y + uy * lastHit]; const out0 = {};
    // the end on the point's own middle: just behind the end, the middle of the dark run across the dart
    if (!TR.noSharpEndMid) { const tb = lastHit - 0.4 * pxS, bx0 = o0x + ux * tb, by0 = o0y + uy * tb, run = [];
      for (let o = -2.5 * pxS; o <= 2.5 * pxS + 0.001; o += 0.25) { const qx = bx0 - uy * o, qy = by0 + ux * o, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy);
        run.push([o, (r0 != null && c0 != null && c0 < (TR.sharpDarkC || 100) && r0 - c0 >= (TR.sharpDk || 35)) || (TR.sharpMidChg && chg(qx, qy) >= Ts)]); }
      let bestM = null; for (let i = 0; i < run.length; i++) if (run[i][1]) { let j = i; while (j + 1 < run.length && run[j + 1][1]) j++;
        const m = (run[i][0] + run[j][0]) / 2; if (bestM == null || Math.abs(m) < Math.abs(bestM)) bestM = m; i = j; }
      if (bestM != null && Math.abs(bestM) <= 2 * pxS) { E = [E[0] - uy * bestM, E[1] + ux * bestM]; if (TR.dbgSharp) console.log('SH end moved across', (bestM / pxS).toFixed(2), 'mm'); } }
    // The end we see is the barrel, not the point: the dart is as wide there as a barrel. The point goes on past it,
    // and since it doesn't show, it lies over a dark field: the first dark stretch along the dart's line past the barrel.
    let hidPt = null, wid = null;
    if (TR.hidPt) {
      const wAt = (t) => { let cnt = 0; for (let o = -5 * pxS; o <= 5 * pxS + 0.001; o += 0.5) { const qx = o0x + ux * t - uy * o, qy = o0y + uy * t + ux * o, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy);
        if (chg(qx, qy) >= Ts || (r0 != null && c0 != null && Math.abs(r0 - c0) >= 35)) cnt++; } return cnt * 0.5 / pxS; };
      const tEnd = (E[0] - o0x) * ux + (E[1] - o0y) * uy;
      wid = Math.max(wAt(tEnd - 0.8 * pxS), wAt(tEnd - 1.5 * pxS));
      if (wid >= (TR.barrelW || 3.5)) { let run = null;
        for (let d = 0.5; d <= (TR.hidReach || 8); d += 0.25) { const qx = E[0] + ux * d * pxS, qy = E[1] + uy * d * pxS, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy); if (r0 == null || c0 == null) break;
          if (r0 - c0 >= 35 && c0 < 100) { run = null; break; }            // a point is seen after all: no guess
          if (r0 < (TR.hidDark || 70)) { if (!run) run = { a: d, b: d }; else run.b = d; } else if (run || d > 2.5) break; }
        if (run) { const d = Math.min(run.b, run.a + 1.5); hidPt = [E[0] + ux * d * pxS, E[1] + uy * d * pxS]; out0.hid = { wid: +wid.toFixed(1), from: run.a, to: run.b, d }; E = hidPt; } }
      out0.wid = wid == null ? null : +wid.toFixed(1); }
    const bE = (() => { // E back on the board (inverse of map, by two Newton-free steps using the local scale)
      let b = [bF[0], bF[1]]; for (let k = 0; k < 3; k++) { const q = map(b[0], b[1]), qx = map(b[0] + 0.5, b[1]), qy = map(b[0], b[1] + 0.5);
        const a11 = (qx[0] - q[0]) * 2, a21 = (qx[1] - q[1]) * 2, a12 = (qy[0] - q[0]) * 2, a22 = (qy[1] - q[1]) * 2, det = a11 * a22 - a12 * a21; if (!det) break;
        const ex = E[0] - q[0], ey = E[1] - q[1]; b = [b[0] + (a22 * ex - a12 * ey) / det, b[1] + (-a21 * ex + a11 * ey) / det]; } return b; })();
    // wires near E: rings and segment wires within 3 mm
    const r = Math.hypot(bE[0], bE[1]), ang = Math.atan2(bE[1], bE[0]), cands = [];
    const br = this.bullR(), rings = br ? [br[0], br[1]].concat(RINGS.slice(2)) : RINGS;
    for (const q of rings) if (Math.abs(r - q) < (TR.sharpCand || 4)) cands.push({ type: 'ring', R: q, d: Math.abs(r - q) });
    if (r > 15.9 && r < 170) { const k = Math.round((ang * 180 / Math.PI - 9) / 18), tb = (9 + 18 * k) * Math.PI / 180, dd = Math.abs(r * Math.sin(ang - tb)); if (dd < (TR.sharpCand || 4)) cands.push({ type: 'rad', t: tb, d: dd }); }
    const out = Object.assign(out0, { E: bE, Epx: E, endMm: lastHit / pxS, wires: [] });
    // the dart clearly goes on (or stops) somewhere else than the first look's tip: score from where it really ends
    let X = bx, Y0 = by; if (hidPt) { [X, Y0] = stdBull(bE[0], bE[1], this.bullR()); out.moved = true; }
    if (!TR.noSharpLong && Math.abs(lastHit) > 2 * pxS) { [X, Y0] = stdBull(bE[0], bE[1], this.bullR()); out.moved = true; out.far = true; }
    // The point's end clearly seen well behind where the first look put the tip (it ran on over black): the end is the
    // tip, so start from there; the wire checks below still settle the side of any wire right next to it.
    if (!TR.noClearBack && lastHit < -2 * pxS) { const qx = E[0] - ux * 0.4 * pxS, qy = E[1] - uy * 0.4 * pxS, px2 = E[0] + ux * 0.6 * pxS, py2 = E[1] + uy * 0.6 * pxS;
      const yr1 = at(YR, qx, qy), yc1 = at(YC, qx, qy), yr2 = at(YR, px2, py2), yc2 = at(YC, px2, py2);
      if (yr1 != null && yc1 != null && yr2 != null && yc2 != null && yr1 > 90 && yr1 - yc1 >= 35 && Math.abs(yr2 - yc2) < 20) { [X, Y0] = stdBull(bE[0], bE[1], this.bullR()); out.moved = true; out.back = true; } } if (TR.dbgSharp) console.log("SH bF", bF.map(v=>v.toFixed(1)), "bE", bE.map(v=>v.toFixed(1)), "r", r.toFixed(1), "pxS", pxS.toFixed(2), "u", ux.toFixed(2), uy.toFixed(2), "E", E.map(v=>v.toFixed(0)), "tip", sh.tip.map(v=>v.toFixed(0)), "cands", cands.length);
    for (const c of cands.sort((p, q) => p.d - q.d)) {
      // the wire through the point of the wire nearest E, direction across ('+' = outwards / anticlockwise normal)
      let here, nrm, along;
      if (c.type === 'ring') { nrm = [Math.cos(ang), Math.sin(ang)]; here = [c.R * nrm[0], c.R * nrm[1]]; along = [-nrm[1], nrm[0]]; }
      else { along = [Math.cos(c.t), Math.sin(c.t)]; nrm = [-along[1], along[0]]; const L = bE[0] * along[0] + bE[1] * along[1]; here = [L * along[0], L * along[1]]; }
      const h0 = map(here[0], here[1]), h1 = map(here[0] + nrm[0], here[1] + nrm[1]); let nx = h1[0] - h0[0], ny = h1[1] - h0[1]; const nl = Math.hypot(nx, ny); nx /= nl; ny /= nl;
      // the real wire: a bright thin line in the board before the dart, searched across at points along the wire
      const found = [], fpts = [], wpx = 0.9 * pxS, win = 2.5 * pxS;
      const SPAN = TR.sharpSpan || 3;
      for (let s = -SPAN; s <= SPAN + 0.001; s += 0.5) {
        let px, py; if (c.type === 'ring') { const a2 = ang + s / c.R; [px, py] = map(c.R * Math.cos(a2), c.R * Math.sin(a2)); } else [px, py] = map(here[0] + along[0] * s, here[1] + along[1] * s);
        // a wire is a thin metal line: brighter than both sides and greyish (a coloured ring is bright too, but saturated)
        const sat = o => { let mx = 0, mn = 255; for (let k = 0; k < 3; k++) { const q = at(RP[k], px + nx * o, py + ny * o); if (q == null) return 255; mx = Math.max(mx, q); mn = Math.min(mn, q); } return mx - mn; };
        let best = 12, bo = null;
        for (let o = -win; o <= win; o += 0.5) { const m = at(YR, px + nx * o, py + ny * o), l = at(YR, px + nx * (o - wpx), py + ny * (o - wpx)), rr = at(YR, px + nx * (o + wpx), py + ny * (o + wpx));
          if (m == null || l == null || rr == null) continue; const v = m - Math.max(l, rr); if (v > best && (TR.noSharpGrey || sat(o) < (TR.sharpSat || 70))) { best = v; bo = o; } }
        // the middle of the wire, not one of its edges: the bright line's middle, or (a dark or worn wire) the middle of
        // the band where the colour changes from one field to the other, measured across a full wire width
        if (bo != null && !TR.noSharpMid) { const v0 = best; let lo = bo, hi = bo;
          const bl = o => { const m = at(YR, px + nx * o, py + ny * o), l = at(YR, px + nx * (o - wpx), py + ny * (o - wpx)), rr = at(YR, px + nx * (o + wpx), py + ny * (o + wpx)); return m == null || l == null || rr == null ? -1 : m - Math.max(l, rr); };
          const lim = 0.6 * pxS; while (lo - 0.25 > Math.max(-win, bo - lim) && bl(lo - 0.25) >= 0.8 * v0) lo -= 0.25; while (hi + 0.25 < Math.min(win, bo + lim) && bl(hi + 0.25) >= 0.8 * v0) hi += 0.25; bo = (lo + hi) / 2; }
        if (bo == null && !TR.noSharpEdge) {
          const hS = TR.noSharpMid ? 1 : Math.max(1, 0.8 * pxS), G = [];
          for (let o = -win + hS; o <= win - hS + 0.001; o += 0.25) { let gsum = 0, okk = true;
            for (let k = 0; k < 3; k++) { const a1 = at(RP[k], px + nx * (o + hS), py + ny * (o + hS)), a0 = at(RP[k], px + nx * (o - hS), py + ny * (o - hS)); if (a1 == null || a0 == null) { okk = false; break; } gsum += Math.abs(a1 - a0); }
            G.push([o, okk ? gsum : -1]); }
          let gi = -1, gb = 40; G.forEach(([o, v], i) => { if (v > gb) { gb = v; gi = i; } });
          if (gi >= 0) { let i0 = gi, i1 = gi; while (i0 > 0 && G[i0 - 1][1] >= 0.9 * gb) i0--; while (i1 < G.length - 1 && G[i1 + 1][1] >= 0.9 * gb) i1++;
            bo = TR.noSharpMid ? G[gi][0] : (G[i0][0] + G[i1][0]) / 2; } }
        if (bo != null && Math.abs(bo) < win - 0.6) { found.push(bo); fpts.push([px + nx * bo, py + ny * bo, bo]); if (TR.dbgSharpPts) (out.pts = out.pts || []).push([px + nx * bo, py + ny * bo]); }
      }
      if (TR.dbgSharp) console.log('SH wire', c.type, c.R || c.t, 'found', found.map(v => (v / pxS).toFixed(1)).join(' '));
      if (found.length < (TR.sharpMin || 5)) continue;
      const srt = found.slice().sort((p, q) => p - q), delta = srt[srt.length >> 1], agree = found.filter(v => Math.abs(v - delta) <= 0.5 * pxS).length;
      if (agree < Math.max(TR.sharpMin || 5, found.length * (TR.sharpAgree || 0.5))) continue;
      // The wire as found in the picture, not as the calibration draws it: a line through the found points (its
      // direction too), so a calibration that is a little off in place or angle doesn't tilt or shift the wire.
      let w0 = [h0[0] + nx * delta, h0[1] + ny * delta];
      if (TR.wireFit) { const P = fpts.filter(q => Math.abs(q[2] - delta) <= 0.5 * pxS);
        if (P.length >= 4) { const mx = P.reduce((a, q) => a + q[0], 0) / P.length, my = P.reduce((a, q) => a + q[1], 0) / P.length;
          let sxx = 0, sxy = 0, syy = 0; for (const q of P) { sxx += (q[0] - mx) ** 2; sxy += (q[0] - mx) * (q[1] - my); syy += (q[1] - my) ** 2; }
          const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(th), dy = Math.sin(th); let mnx = -dy, mny = dx; if (mnx * nx + mny * ny < 0) { mnx = -mnx; mny = -mny; }
          const spread = Math.sqrt(Math.max(sxx, syy) / P.length);
          if (spread >= 1.2 * pxS && mnx * nx + mny * ny > Math.cos((TR.wireFitMax || 35) * Math.PI / 180)) { nx = mnx; ny = mny; const k = (E[0] - mx) * dx + (E[1] - my) * dy; w0 = [mx + dx * k, my + dy * k]; } } }
      const dE = ((E[0] - w0[0]) * nx + (E[1] - w0[1]) * ny) / pxS;   // mm, + = '+' side
      const lo = TR.sharpLum || 2.2, lum = sd => at(YR, w0[0] + nx * sd * lo * pxS, w0[1] + ny * sd * lo * pxS), lp = lum(1), lm = lum(-1);
      let side = 0; let near = TR.sharpNear || 0.5;
      // the end of the point clearly seen (dark over a light field just before the end): no need to guess, the side
      // the end is on is the side, down to a fraction of a millimetre
      { const qx = E[0] - ux * 0.4 * pxS, qy = E[1] - uy * 0.4 * pxS, yr1 = at(YR, qx, qy), yc1 = at(YC, qx, qy);
        const px2 = E[0] + ux * 0.6 * pxS, py2 = E[1] + uy * 0.6 * pxS, yr2 = at(YR, px2, py2), yc2 = at(YC, px2, py2);
        const endsHere = lastHit < reach - 1 * pxS && yr2 != null && yc2 != null && Math.abs(yr2 - yc2) < 20;   // and really ends there
        if (!TR.noClearEnd && endsHere && yr1 != null && yc1 != null && yr1 > 90 && yr1 - yc1 >= 35) near = TR.sharpClearNear || 0.15; }
      if (dE >= near) side = 1; else if (dE <= -near) side = -1;
      else if (lp != null && lm != null) {
        // The dark side only when a dark point is seen running up to the wire over the light side: the dart came over
        // the light field (the point shows there) and the point stops at the wire, so it went on into the black. A dart
        // coming over the black whose point ends close to the wire on the light side shows its point there: no rule.
        const bx2 = E[0] - ux * 1.2 * pxS, by2 = E[1] - uy * 1.2 * pxS, sApp = Math.sign((bx2 - w0[0]) * nx + (by2 - w0[1]) * ny);
        const yrA = at(YR, bx2, by2), ycA = at(YC, bx2, by2), seenOverLight = yrA != null && ycA != null && yrA > 90 && yrA - ycA >= 35;
        const okP = TR.noSeenPoint || (seenOverLight && sApp === -1), okM = TR.noSeenPoint || (seenOverLight && sApp === 1);
        if (lp < 60 && lm > 1.8 * lp && okP) side = 1; else if (lm < 60 && lp > 1.8 * lm && okM) side = -1;
        // light or coloured on both sides: a dark point shows on either, so the end we see is the end. Take its side.
        else if (!TR.noSharpBothLight && lp > 90 && lm > 90 && Math.abs(dE) >= (TR.sharpMinSide || 0.15)) side = Math.sign(dE); }
      // Crossing a wire means the dart lies over it: where the dart's line meets the wire, the bright wire is hidden.
      // A wire still shining there, unbroken, means the point stopped at it on the side it came from.
      let wireSeen = null;
      if (side && !TR.noWireSeen && Math.abs(dE) < (TR.wireSeenMax || 1.0)) {
        const bx2 = E[0] - ux * 1.2 * pxS, by2 = E[1] - uy * 1.2 * pxS, sApp = Math.sign((bx2 - w0[0]) * nx + (by2 - w0[1]) * ny);
        const den = ux * nx + uy * ny;
        if (sApp && side !== sApp && Math.abs(den) > 0.25) {
          const tX = ((w0[0] - o0x) * nx + (w0[1] - o0y) * ny) / den, P = [o0x + ux * tX, o0y + uy * tX];
          const wpx2 = 1.2 * pxS; let drop = 0, con = 0, k3 = 0;
          for (const a of [-0.5, 0, 0.5]) { const qx = P[0] - ny * a, qy = P[1] + nx * a, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy);
            const s1 = at(YR, qx + nx * wpx2, qy + ny * wpx2), s2 = at(YR, qx - nx * wpx2, qy - ny * wpx2);
            if (r0 == null || c0 == null || s1 == null || s2 == null) continue; drop = Math.max(drop, r0 - c0); con += r0 - Math.max(s1, s2); k3++; }
          con = k3 ? con / k3 : 0;
          wireSeen = { drop: Math.round(drop), con: Math.round(con) };
          if (con >= (TR.wireSeenCon || 15) && drop < Math.min(25, Math.max(TR.wireSeenDrop || 14, 0.45 * con))) side = sApp; } }
      // ---- The rules, in order (replaces the decision above unless TR.oldSide):
      // 1. Where the point is seen to end is where it ends.
      // 2. A tip is past a wire only if the dart lies over that wire where it crosses: the wire's bright line is broken
      //    there. Unbroken, the tip stopped on the side the dart came from.
      // 3. A point running over the light field that breaks the wire and then can't be seen went on into the black.
      // 4. Nothing seen: no change here (the guess along the dart's own line is made elsewhere).
      let xs = null;
      if (!TR.oldSide) {
        // the side the dart comes from: its line meets the wire going from that side to the other
        const den = ux * nx + uy * ny, tE = (E[0] - o0x) * ux + (E[1] - o0y) * uy, sApp = Math.abs(den) > 0.25 ? -Math.sign(den) : 0;
        let state = 'none', drop = 0, con = 0, tP = null;
        if (sApp && Math.abs(den) > 0.25) {
          tP = ((w0[0] - o0x) * nx + (w0[1] - o0y) * ny) / den; const P = [o0x + ux * tP, o0y + uy * tP], wpx2 = 1.2 * pxS; let k3 = 0;
          for (const a of [-0.5, 0, 0.5]) { const qx = P[0] - ny * a, qy = P[1] + nx * a, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy);
            const s1 = at(YR, qx + nx * wpx2, qy + ny * wpx2), s2 = at(YR, qx - nx * wpx2, qy - ny * wpx2);
            if (r0 == null || c0 == null || s1 == null || s2 == null) continue; drop = Math.max(drop, r0 - c0); con += r0 - Math.max(s1, s2); k3++; }
          con = k3 ? con / k3 : 0;
          if (con >= (TR.xCon || 15)) {
            if (drop < Math.min(25, Math.max(TR.xIntact || 14, 0.45 * con))) state = 'intact';
            else if (drop >= Math.max(TR.xCover || 30, 0.6 * con) && tP <= tE + 0.3 * pxS) state = 'covered'; } }
        const far = -sApp, ad = Math.abs(dE);
        const qx = E[0] - ux * 0.4 * pxS, qy = E[1] - uy * 0.4 * pxS, yr1 = at(YR, qx, qy), yc1 = at(YC, qx, qy);
        const px2 = E[0] + ux * 0.6 * pxS, py2 = E[1] + uy * 0.6 * pxS, yr2 = at(YR, px2, py2), yc2 = at(YC, px2, py2);
        const clearEnd = lastHit < reach - 1 * pxS && yr1 != null && yc1 != null && yr2 != null && yc2 != null && yr1 > 90 && yr1 - yc1 >= 35 && Math.abs(yr2 - yc2) < 20;
        const lumF = far === 1 ? lp : lm;
        side = 0;
        // A light (or coloured) field on one side of the wire, dark on the other: the steel would show over the light
        // field. Nothing of the dart on the light field next to where it ends (a shadow darkens the field but keeps its
        // colour; the dart is grey) means the tip is on the dark side.
        let lightClear = false, lcInfo = null;
        if (!TR.noLightClear && lp != null && lm != null && ad < (TR.lcMax || 3) && ((lp > 90 && lm < 60) || (lm > 90 && lp < 60))) {
          const sL = lp > 90 ? 1 : -1, ax2 = -ny, ay2 = nx, sE = (E[0] - w0[0]) * ax2 + (E[1] - w0[1]) * ay2; let depth = 0, seen = 0, darkN = 0;
          // how far into the light field the dart shows: a point lying on the field runs into it; a shadow or the
          // barrel's edge only hugs the wire
          for (let s = sE - 2.5 * pxS; s <= sE + 2.5 * pxS + 0.001; s += 0.5) for (let o = 0.3 * pxS; o <= (TR.lcDeep || 4) * pxS + 0.001; o += 0.5) {
            const qx = w0[0] + ax2 * s + nx * sL * o, qy = w0[1] + ay2 * s + ny * sL * o, r0 = at(YR, qx, qy), c0 = at(YC, qx, qy); if (r0 == null || c0 == null || r0 < 90) continue; seen++;
            if (r0 - c0 >= (TR.lcD || 35) && c0 < (TR.lcC || 110)) { darkN++; depth = Math.max(depth, o / pxS); } }
          lcInfo = { depth: +depth.toFixed(2), dark: darkN, n: seen };
          lightClear = seen >= 8 && depth < (TR.lcDepth || 2.4) && state !== 'covered';
          if (lightClear) side = -sL; }
        if (lightClear) { /* decided: the dark side */ }
        else if (ad >= (TR.xFar || 1.5)) side = Math.sign(dE);                                   // the end is well clear of this wire
        else if (state === 'intact') side = sApp;                                           // rule 2: unbroken wire
        else if (state === 'covered') side = far;                                           // rules 2 and 3: the dart lies over it
        // rule 1 at the wire itself: the point is seen to end right at the wire, and the field across it is light too,
        // where the point would show: it stopped on the side it came from
        else if (!TR.noEndAtWire && clearEnd && sApp && ad < 0.5 && lumF != null && lumF > 90) side = sApp;
        else if (ad >= (clearEnd ? 0.15 : (TR.xNear || 0.5))) side = Math.sign(dE);                       // rule 1, wire not readable at the crossing
        else if (sApp && lumF != null && lumF < 60 && yr1 != null && yc1 != null && yr1 > 90 && yr1 - yc1 >= 35) side = far;   // rule 3 without a readable wire
        xs = { st: state, drop: Math.round(drop), con: Math.round(con), sApp, clear: clearEnd, lc: lightClear, lcI: lcInfo };
      }
      const cur = c.type === 'ring' ? Math.sign(Math.hypot(X, Y0) - c.R) : Math.sign(X * nrm[0] + Y0 * nrm[1]);
      if (xs) wireSeen = xs;
      out.wires.push({ w0: w0.map(v => +v.toFixed(1)), n: [nx, ny].map(v => +v.toFixed(3)), Epx: E.map(v => +v.toFixed(1)), type: c.type, dE: +dE.toFixed(2), lp: lp && Math.round(lp), lm: lm && Math.round(lm), side, cur, wireSeen });
      if (!side || side === cur) continue;
      if (c.type === 'ring') { const rr = c.R + side * 0.5, a2 = Math.atan2(Y0, X); X = rr * Math.cos(a2); Y0 = rr * Math.sin(a2); }
      else { const L = X * along[0] + Y0 * along[1]; X = L * along[0] + nrm[0] * side * 0.5; Y0 = L * along[1] + nrm[1] * side * 0.5; }
      out.moved = true;
    }
    // The coloured fields (double, treble): a grey or dark point on red or green stands out. If the score puts the tip
    // in a coloured ring but nothing of the dart shows on the colour where it ends (a shadow keeps the colour, only
    // darker), the tip is not in it: it goes to the side of the ring nearest where the dart ends.
    if (TR.colourField) { const sc = O.scoreAt(X, Y0), band = sc.mult === 3 ? [99, 107] : sc.mult === 2 && sc.seg !== 25 ? [162, 170] : null;
      if (band) { let col = 0, onCol = 0; const rad = (TR.cfR || 3) * pxS;
        for (let y = Math.max(1, Math.floor(E[1] - rad)); y <= Math.min(sz - 2, Math.ceil(E[1] + rad)); y++) for (let x = Math.max(1, Math.floor(E[0] - rad)); x <= Math.min(sz - 2, Math.ceil(E[0] + rad)); x++) {
          if ((x - E[0]) ** 2 + (y - E[1]) ** 2 > rad * rad) continue; const i = y * sz + x, rr = ratio(RP, i); if (rr < (TR.cfSat || 0.35) || YR[i] < 60) continue; col++;
          // a shadow keeps the colour in proportion to its brightness; the dart is grey: much less colour than that
          const chr = (PL) => Math.max(PL[0][i], PL[1][i], PL[2][i]) - Math.min(PL[0][i], PL[1][i], PL[2][i]);
          const expect = chr(RP) * Math.min(1, YC[i] / Math.max(1, YR[i])); if (YR[i] - YC[i] >= (TR.cfDrop || 20) && chr(CP) < (TR.cfGrey || 0.5) * expect) onCol++; }
        out.colour = { col, onCol };
        if (col >= (TR.cfMinCol || 12) && onCol <= (TR.cfMax || 2)) { const re = Math.hypot(bE[0], bE[1]), a2 = Math.atan2(Y0, X);
          const rr2 = Math.abs(re - band[0]) <= Math.abs(re - band[1]) ? band[0] - 0.5 : band[1] + 0.5; X = rr2 * Math.cos(a2); Y0 = rr2 * Math.sin(a2); out.moved = true; out.colour.out = true; } } }
    out.x = X; out.y = Y0; return out;
  };
  Vision.prototype.sharpCrops = function (p) {
    const sh = p.sharp, vw = this.video.videoWidth, g = this.geo; if (!sh || vw !== sh.vw || !this.lastFp) return;
    const S = sh.S, di = p.d.dimg || p.d.img, ix = di.x * this.W - g.roi.x, iy = di.y * this.H - g.roi.y;   // the tip, stabilised ROI px
    const [fx, fy] = this.toFrame(ix, iy);                                                      // where it is in this frame
    const a = O.apply(g.Hbi, p.d.x, p.d.y), b = O.apply(g.Hbi, p.d.x + 1, p.d.y), c2 = O.apply(g.Hbi, p.d.x, p.d.y + 1);
    const pxmm = (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c2[0] - a[0], c2[1] - a[1])) / 2 * S;   // full-size px per mm
    const sz = Math.max(96, Math.min(320, Math.round(28 * pxmm)));
    const cx = Math.round((sh.ox || 0) + fx * S - sz / 2), cy = Math.round((sh.oy || 0) + fy * S - sz / 2);
    const tmp = this.sharpTmp || (this.sharpTmp = document.createElement('canvas')); tmp.width = sz; tmp.height = sz;
    const tc = tmp.getContext('2d', { willReadFrequently: true });
    tc.drawImage(this.video, cx, cy, sz, sz, 0, 0, sz, sz);
    const cur = tc.getImageData(0, 0, sz, sz).data;
    const ref = sh.c.getContext('2d', { willReadFrequently: true }).getImageData(cx - sh.x0, cy - sh.y0, sz, sz).data;
    const rgb = (D) => { const o = new Uint8Array(sz * sz * 3), n = sz * sz; for (let i = 0; i < n; i++) { o[i] = D[i * 4]; o[n + i] = D[i * 4 + 1]; o[2 * n + i] = D[i * 4 + 2]; } return o; };
    const rec = (this.records || []).find(q => q.vid === p.vid);
    const out = { vw, vh: this.video.videoHeight, S, pxmm, x: cx, y: cy, sz, tip: [fx * S - cx, fy * S - cy],
      refShake: sh.shake, curShake: { dx: this.shake.dx || 0, dy: this.shake.dy || 0 }, refAge: Date.now() - sh.at, ref: b64r(rgb(ref)), cur: b64r(rgb(cur)) };
    if (rec) rec.sharp = out; else this.lastSharp = out;
    return out;
  };
  // Does the dart go on past the wire? Changes in the first few pixels beyond the crossing (x1,y1), along the line
  // from (x0,y0), within a dart's width either side.
  Vision.prototype.beyondWire = function (F, x0, y0, x1, y1) {
    const g = this.geo, R = this.ref, w = g.roi.w, h = g.roi.h;
    let L = Math.hypot(x1 - x0, y1 - y0); if (L < 0.5) return true; const ux = (x1 - x0) / L, uy = (y1 - y0) / L, sx = -uy, sy = ux;
    let hit = 0, tot = 0;
    for (let t = 1.5; t <= 7; t += 1) for (const o of [-3, -1.5, 0, 1.5, 3]) {
      const u = Math.round(x1 + ux * t + sx * o), v = Math.round(y1 + uy * t + sy * o); if (u < 0 || v < 0 || u >= w || v >= h) continue;
      if (u < 1 || v < 1 || u >= w - 1 || v >= h - 1) continue; tot++;
      let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const r = R[(v + j) * w + u + i]; if (r < mn) mn = r; if (r > mx) mx = r; }
      const f = F[v * w + u], d = mx - mn < 14 ? Math.abs(f - R[v * w + u]) : (f > mx ? f - mx : f < mn ? mn - f : 0);   // tolerant on edges
      if (d >= 6) hit++; }
    return tot > 0 && hit >= 4;
  };
  // Longest stretch (px) of light, unchanged board on the way from (x0,y0) to (x1,y1)
  Vision.prototype.lightGap = function (F, x0, y0, x1, y1) {
    const g = this.geo, R = this.ref, w = g.roi.w, h = g.roi.h, M = g.mask, n = w * h, vals = [];
    for (let i = 0; i < n; i += 13) if (M[i]) vals.push(R[i]);
    vals.sort((a, b) => a - b); const light = vals.length ? vals[Math.floor(vals.length * 0.9)] : 255;
    const L = Math.hypot(x1 - x0, y1 - y0); let run = 0, best = 0;
    for (let t = 0.5; t <= L; t += 0.5) {
      const u = Math.round(x0 + (x1 - x0) * t / L), v = Math.round(y0 + (y1 - y0) * t / L); if (u < 1 || v < 1 || u >= w - 1 || v >= h - 1) { run = 0; continue; }
      let mn = 255, mx = 0, sm = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const r = R[(v + j) * w + u + i]; sm += r; if (r < mn) mn = r; if (r > mx) mx = r; }
      const f = F[v * w + u], ch = f > mx ? f - mx : f < mn ? mn - f : 0;
      if (sm / 9 > light * 0.6 && ch < 10) { run += 0.5; if (run > best) best = run; } else run = 0;
    }
    return best;
  };
  Vision.prototype.darkRule = function (F, fx, fy, bx, by) {
    const g = this.geo, R = this.ref, w = g.roi.w, h = g.roi.h, M = g.mask, TR = this.trace || {}; if (!R || TR.noDarkRule) return null;
    const n = w * h, vals = []; for (let i = 0; i < n; i += 13) if (M[i]) vals.push(R[i]);
    vals.sort((a, b) => a - b); const light = vals.length ? vals[Math.floor(vals.length * 0.9)] : 255, darkLim = light * 0.45;
    const refAt = (u, v) => { u = Math.round(u); v = Math.round(v); let sm = 0, c = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = u + i, yy = v + j; if (xx >= 0 && yy >= 0 && xx < w && yy < h) { sm += R[yy * w + xx]; c++; } } return c ? sm / c : 255; };
    if (refAt(fx, fy) < darkLim * 1.4) return null;                        // not on a light spot
    // anything changed right there? then something is seen (keep it)
    const u0 = Math.round(fx), v0 = Math.round(fy); let ch = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = u0 + i, yy = v0 + j; if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) continue;
      let mn = 255, mx = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const r = R[(yy + b) * w + xx + a]; if (r < mn) mn = r; if (r > mx) mx = r; }
      const f = F[yy * w + xx]; ch = Math.max(ch, f > mx ? f - mx : f < mn ? mn - f : 0); }
    if (ch > 12) return null;
    // across the nearest wire (segment wire or ring, within 5 mm), if that side is dark
    const r = Math.hypot(bx, by), a = Math.atan2(by, bx), k = Math.round((a * 180 / Math.PI - 9) / 18), tb = (9 + 18 * k) * Math.PI / 180;
    const br = this.bullR(), rings = (br ? [br[0], br[1]] : RINGS.slice(0, 2)).concat(RINGS.slice(2));
    const cands = [];
    const dRad = r * Math.sin(a - tb); if (Math.abs(dRad) < 5 && r > 16) { const nr = [-Math.sin(tb), Math.cos(tb)], along = bx * Math.cos(tb) + by * Math.sin(tb), sd = -Math.sign(dRad) || 1;
      cands.push({ d: Math.abs(dRad), x: along * Math.cos(tb) + nr[0] * sd * 0.6, y: along * Math.sin(tb) + nr[1] * sd * 0.6 }); }
    for (const q of rings) if (Math.abs(r - q) < 5) { const rr = q + Math.sign(q - r) * 0.6; cands.push({ d: Math.abs(r - q), x: rr * Math.cos(a), y: rr * Math.sin(a) }); }
    cands.sort((p, q) => p.d - q.d);
    for (const c of cands) { const p = O.apply(g.Hbi, c.x, c.y); if (refAt(p[0] - g.roi.x, p[1] - g.roi.y) < darkLim) return { x: c.x, y: c.y }; }
    return null;
  };
  // Where does the dart visibly end along its line? Only counts on fields where a dart can't hide (light fields, the
  // red/green rings), never on pixels of darts already in the board. Returns a new tip only if that end lies clearly
  // beyond the tip found so far.
  Vision.prototype.visibleEnd = function (F, fin, tip, thr) {
    const g = this.geo, R = this.ref, w = g.roi.w, h = g.roi.h, n = w * h, M = g.mask, TR = this.trace || {};
    if (!R || R.length < 3 * n) return null;
    const far = fin.axisFar || tip.far; if (!far) return null;
    let ux = fin.x - far.x, uy = fin.y - far.y; const L = Math.hypot(ux, uy); if (L < 20) return null; ux /= L; uy /= L;
    // light level of this board (as the dark rule)
    if (this._litRef !== R) { const vals = []; for (let i = 0; i < n; i += 13) if (M[i]) vals.push(R[i]); vals.sort((a, b) => a - b);
      this._lit = vals.length ? vals[Math.floor(vals.length * 0.9)] * 0.45 * 1.4 : 255; this._litRef = R; }
    const lit = this._lit, prev = this.prevTurn, CH = TR.fieldChroma || 28;
    // px per mm around the tip
    const t0 = O.apply(g.Hib, fin.x + g.roi.x, fin.y + g.roi.y), t1 = O.apply(g.Hbi, t0[0] + 1, t0[1]);
    const pxmm = Math.max(0.5, Math.hypot(t1[0] - g.roi.x - fin.x, t1[1] - g.roi.y - fin.y));
    const back = Math.min(L * 0.5, 30 * pxmm), ahead = (TR.fieldAhead || 75) * pxmm;
    const vis = (u, v) => {
      if (u < 1 || v < 1 || u >= w - 1 || v >= h - 1) return false; const i = v * w + u; if (!M[i]) return false;
      if (prev) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) { const q = (v + j) * w + u + k; if (q >= 0 && q < n && prev[q]) return false; }
      return R[i] >= lit || Math.abs(R[n + i] - 128) + Math.abs(R[2 * n + i] - 128) >= CH;
    };
    const chg = (u, v) => {   // strongest edge-tolerant change over the three planes, across a 3 px band
      let best = 0;
      for (let q = -1; q <= 1; q++) { const x = Math.round(u - uy * q), y = Math.round(v + ux * q); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
        for (let pl = 0; pl < 3; pl++) { const o = pl * n; let mn = 255, mx = 0;
          for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const r = R[o + (y + b) * w + x + a]; if (r < mn) mn = r; if (r > mx) mx = r; }
          const f = F[o + y * w + x], d = (f > mx ? f - mx : f < mn ? mn - f : 0) * (pl ? 1.5 : 1); if (d > best) best = d; } }
      return best;
    };
    // fixed-ish levels: the detection threshold (the user's sensitivity) can be high, but a dark barrel over black or a
    // point on a ring still changes the picture by 20+ where a bare board changes by a few
    const strong = Math.min(TR.fieldStrong || 20, Math.max(12, thr)), quiet = Math.min(TR.fieldQuiet || 10, Math.max(5, thr * 0.4)), Q = TR.fieldQ || 6;
    const S = [];
    for (let t = -back; t <= ahead; t += 1) { const u = Math.round(fin.x + ux * t), v = Math.round(fin.y + uy * t); S.push({ t, u, v, c: chg(u, v), vis: vis(u, v) }); }
    if (TR.dbgLine) console.log('LINE pxmm', pxmm.toFixed(2), S.filter((_, i) => i % 3 === 0).map(q => (q.t / pxmm).toFixed(0) + (q.vis ? 'L' : 'd') + Math.round(q.c)).join(' '));
    // the first place along the line (from inside the dart outwards) where it was seen and then stays gone over
    // Q samples of field where it would show
    for (let k = 3; k < S.length - Q; k++) {
      if (S[k].c < quiet || !S[k].vis) continue;
      let seen = 0; for (let j = k; j > k - 4 && j >= 0; j--) if (S[j].c >= strong) seen++;
      if (seen < 2) continue;
      // gone right after (the first QV samples: field where it would show, no change), and nothing dart-like for Q samples.
      // (A narrow ring can end QV samples after the tip, with black beyond it: that is still a clear end.)
      const QV = TR.fieldQV || 1;
      let ok = true; for (let j = k + 1; j <= k + Q; j++) if ((j <= k + QV && !S[j].vis) || S[j].c >= quiet) { ok = false; break; }
      if (!ok) continue;
      // more dart further on (a run of strong change, e.g. a black barrel's grip rings after a white shaft): not the end yet
      let more = false; for (let j = k + Q + 1, run = 0; j < S.length && !more; j++) { run = S[j].c >= strong ? run + 1 : 0; if (run >= (TR.fieldRun || 3)) more = true; }
      if (more && !TR.fieldFirst) continue;
      const moved = S[k].t / pxmm;   // mm along the line, + = beyond the tip we had
      if (TR.dbgField) console.log('FIELD end', moved.toFixed(1), 'mm');
      if (moved > (TR.fieldMin || 3)) return { x: fin.x + ux * S[k].t, y: fin.y + uy * S[k].t, moved };
      return null;   // the dart visibly ends at (or before) the tip we have: nothing to add
    }
    return null;
  };
  // How far past (ex, ey) a tip may lie along -(ax, ay), at most `want` px: just before the first light board where
  // nothing changed (a dark point would show there). Board behind darts already in doesn't count. Same rule as in pointFix.
  Vision.prototype.tipLimit = function (F, ex, ey, ax, ay, want) {
    const g = this.geo, R = this.ref, w = g.roi.w, h = g.roi.h, n = w * h, M = g.mask, TR = this.trace || {}, prev = this.prevTurn;
    if (!F || !R) return want;
    if (this._limRef !== R) { const vals = []; for (let i = 0; i < n; i += 7) if (M[i]) vals.push(R[i]); vals.sort((a, b) => a - b);
      this._limLight = vals.length ? vals[Math.floor(vals.length * 0.9)] : 255; this._limRef = R; }
    const light = this._limLight, sx = -ay, sy = ax;
    const still = (u, v) => { for (const o of [-1, 0, 1]) { const xx = Math.round(u + sx * o), yy = Math.round(v + sy * o);
        if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) return false;
        if (R[yy * w + xx] < light * (TR.stopLight || 0.45)) return false;
        let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = R[(yy + j) * w + xx + i]; if (q < mn) mn = q; if (q > mx) mx = q; }
        const f = F[yy * w + xx]; if (Math.max(f - mx, mn - f, 0) > (TR.stopQuiet || 8)) return false; } return true; };
    const hidden = (u, v) => { if (!prev) return false; const xx = Math.round(u), yy = Math.round(v);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = (yy + j) * w + xx + i; if (q >= 0 && q < prev.length && prev[q]) return true; } return false; };
    let lastDark = 0;
    for (let k = 1; k <= Math.ceil(want) + 2; k++) {
      const u = ex - ax * k, v = ey - ay * k, xx = Math.round(u), yy = Math.round(v);
      if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) break;
      if (hidden(u, v)) continue;
      if (R[yy * w + xx] < light * 0.35) { lastDark = k; continue; }
      const darkAt = j => { const xx2 = Math.round(ex - ax * j), yy2 = Math.round(ey - ay * j); return xx2 >= 0 && yy2 >= 0 && xx2 < w && yy2 < h && R[yy2 * w + xx2] < light * 0.45; };
      if (still(u, v) && (still(ex - ax * (k + 1), ey - ay * (k + 1)) || (!TR.noNarrow && (darkAt(k + 1) || darkAt(k + 2))))) { const edge = lastDark > 0 ? Math.min(lastDark, k - 1.5) : Math.max(0, k - 1.5);
        return Math.min(want, Math.max(0, edge - (TR.limMargin == null ? 1.5 : TR.limMargin))); }
    }
    return want;
  };
  // brightness of the light fields (90th percentile of the board before), as used by the tip limit
  Vision.prototype.lightLevel = function () {
    const g = this.geo, R = this.ref, M = g.mask, n = g.roi.w * g.roi.h;
    if (this._limRef !== R) { const vals = []; for (let i = 0; i < n; i += 7) if (M[i]) vals.push(R[i]); vals.sort((a, b) => a - b);
      this._limLight = vals.length ? vals[Math.floor(vals.length * 0.9)] : 255; this._limRef = R; }
    return this._limLight;
  };
  Vision.prototype.bullR = function () { const c = this.cal, b = c && c.bullR; return b && b.length === 2 && b[0] > 3 && b[1] > b[0] ? b : null; };
  Vision.prototype.wireCheck = function (fx, fy, bx, by) {
    const g = this.geo, TR = this.trace || {}; if (!this.ref || TR.noWire) return null;
    const r = Math.hypot(bx, by); if (r > 175) return null;
    const lim = TR.wireMm || 6, a = Math.atan2(by, bx), k = Math.round((a * 180 / Math.PI - 9) / 18), tb = (9 + 18 * k) * Math.PI / 180;
    const cands = [];
    if (r > (this.bullR() || [0, 15.9])[1] && r < 170) cands.push({ type: 'rad', t: tb, d: Math.abs(r * Math.sin(a - tb)) });
    const br = this.bullR(), rings = br ? [br[0], br[1]].concat(RINGS.slice(2)) : RINGS;
    let R0 = rings[0]; for (const q of rings) if (Math.abs(r - q) < Math.abs(r - R0)) R0 = q;
    cands.push({ type: 'ring', R: R0, d: Math.abs(r - R0) });
    let X = bx, Y = by, flipped = false; const wires = [];
    for (const c of cands.filter(c => c.d < lim).sort((p, q) => p.d - q.d)) {
      const res = this.wireSide(c, fx, fy, X, Y); if (!res) continue;
      wires.push(res.draw);
      if (res.flip) { X = res.x; Y = res.y; flipped = true; }
    }
    return wires.length ? { x: X, y: Y, wires, flipped } : null;
  };
  Vision.prototype.wireSide = function (c, fx, fy, X, Y) {
    const g = this.geo, cam = g.cam, Rf = this.ref, w = g.roi.w, h = g.roi.h, ox = g.roi.x, oy = g.roi.y;
    const img = (x, y, z) => { if (z && cam) { const p = cam.project(x, y, z); return [p[0] - ox, p[1] - oy]; } const p = O.apply(g.Hbi, x, y); return [p[0] - ox, p[1] - oy]; };
    const r = Math.hypot(X, Y), a = Math.atan2(Y, X);
    // the wire near the tip, in board mm: points along it and the direction across it (towards the '+' side)
    let pts = [], nrm, here, sideCal;
    if (c.type === 'rad') {
      const ct = Math.cos(c.t), st = Math.sin(c.t); nrm = [-st, ct];
      for (let s = Math.max((this.bullR() || [0, 15.9])[1] + 0.6, r - 9); s <= Math.min(169.5, r + 9); s += 0.75) pts.push([s * ct, s * st]);
      here = [r * ct, r * st]; sideCal = Math.sign(X * nrm[0] + Y * nrm[1]);
    } else {
      const L = Math.min(9, c.R * 0.6), da = 0.75 / c.R;
      for (let t = -L / c.R; t <= L / c.R; t += da) pts.push([c.R * Math.cos(a + t), c.R * Math.sin(a + t)]);
      nrm = [Math.cos(a), Math.sin(a)]; here = [c.R * nrm[0], c.R * nrm[1]]; sideCal = Math.sign(r - c.R);
    }
    if (pts.length < 6 || !sideCal) return null;
    // find the wire across each point: every wire separates two colours (black/light, single/ring, bull rings), so look
    // for the sharpest change in brightness and colour; if the wire itself shows as a bright line there, use its middle
    const n = w * h, Ip = (off) => (x, y) => { const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return null;
      const ax = x - x0, ay = y - y0, i = off + y0 * w + x0; return (Rf[i] * (1 - ax) + Rf[i + 1] * ax) * (1 - ay) + (Rf[i + w] * (1 - ax) + Rf[i + w + 1] * ax) * ay; };
    const IY = Ip(0), IA = Ip(n), IB = Ip(2 * n);
    // search no further than about halfway to the next wire, so a narrow ring's other edge can't be taken for this one
    let win = 7;
    { const br = this.bullR(), rings = (br ? [br[0], br[1]] : RINGS.slice(0, 2)).concat(RINGS.slice(2));
      let gap = 8; if (c.type === 'ring') for (const q of rings) if (q !== c.R) gap = Math.min(gap, Math.abs(q - c.R));
      const p0 = img(here[0], here[1]), p1 = img(here[0] + nrm[0] * gap, here[1] + nrm[1] * gap), p2 = img(here[0] - nrm[0] * gap, here[1] - nrm[1] * gap);
      const px = Math.min(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), Math.hypot(p2[0] - p0[0], p2[1] - p0[1]));
      if (c.type === 'ring') win = Math.max(2, Math.min(7, px * 0.42)); }
    const found = [];
    for (const [px, py] of pts) {
      const p = img(px, py), q = img(px + nrm[0], py + nrm[1]); let nx = q[0] - p[0], ny = q[1] - p[1]; const nl = Math.hypot(nx, ny); if (!nl) continue; nx /= nl; ny /= nl;
      const at = (f, o) => f(p[0] + nx * o, p[1] + ny * o);
      const grad = (o) => { const y1 = at(IY, o + 1), y0 = at(IY, o - 1), a1 = at(IA, o + 1), a0 = at(IA, o - 1), b1 = at(IB, o + 1), b0 = at(IB, o - 1);
        return y1 == null || y0 == null || a1 == null || a0 == null || b1 == null || b0 == null ? -1 : (Math.abs(y1 - y0) + 2 * Math.abs(a1 - a0) + 2 * Math.abs(b1 - b0)) / 2; };
      let best = -1, bo = 0; for (let o = -win; o <= win + 0.001; o += 0.5) { const v = grad(o); if (v > best) { best = v; bo = o; } }
      if (Math.abs(bo) >= win - 0.01) continue;     // strongest change at the edge of the window: not this wire
      if (best < 20) continue;
      const g0 = grad(bo - 0.5), g2 = grad(bo + 0.5), den = g0 - 2 * best + g2;
      let pos = bo + (g0 > 0 && g2 > 0 && den < 0 ? 0.5 * 0.5 * (g0 - g2) / den : 0);
      // a bright wire line right there (brighter than both sides): its middle is the wire
      let rb = 6, ro = null;
      for (let o = bo - 2; o <= bo + 2.001; o += 0.25) { const m = at(IY, o), l = at(IY, o - 1.5), rr = at(IY, o + 1.5); if (m == null || l == null || rr == null) continue; const v = m - Math.max(l, rr); if (v > rb) { rb = v; ro = o; } }
      if (ro != null) pos = ro;
      found.push(pos);
    }
    if (found.length < 6) return null;
    // A wire can only run towards the centre (segment wires) or round it (rings), exactly as the calibration has it.
    // So keep the calibration's direction and let the picture say only how far off it the real wire is. The points along
    // the wire must agree on that distance; if they don't (another dart, a shadow), or it is large, don't trust it.
    const srt = found.slice().sort((p, q) => p - q), delta = srt[srt.length >> 1];
    const mad = found.map(v => Math.abs(v - delta)).sort((p, q) => p - q)[found.length >> 1];
    const agree = found.filter(v => Math.abs(v - delta) <= 1.2).length;
    if (mad > 1 || agree < Math.max(6, found.length * 0.6) || Math.abs(delta) > 4) return null;
    // the calibration's wire right beside the tip, its direction across ('+' side) and along, in the picture
    const h0 = img(here[0], here[1]), h1 = img(here[0] + nrm[0], here[1] + nrm[1]);
    let tx = c.type === 'rad' ? [Math.cos(c.t), Math.sin(c.t)] : [-nrm[1], nrm[0]];
    const t1 = img(here[0] + tx[0], here[1] + tx[1]); let ux = t1[0] - h0[0], uy = t1[1] - h0[1]; const ul = Math.hypot(ux, uy); if (!ul) return null; ux /= ul; uy /= ul;
    let nx0 = h1[0] - h0[0], ny0 = h1[1] - h0[1]; const nl0 = Math.hypot(nx0, ny0); nx0 /= nl0; ny0 /= nl0;
    let px0 = -uy, py0 = ux; if (px0 * nx0 + py0 * ny0 < 0) { px0 = -px0; py0 = -py0; }       // across the wire, towards '+'
    const cosN = px0 * nx0 + py0 * ny0;                                                        // offsets were measured along nx0
    const sCal = (fx - h0[0]) * px0 + (fy - h0[1]) * py0, sReal = sCal - delta * cosN;
    const m0 = [h0[0] + nx0 * delta, h0[1] + ny0 * delta];
    const draw = { real: [[m0[0] - ux * 18, m0[1] - uy * 18], [m0[0] + ux * 18, m0[1] + uy * 18]], cal: [[h0[0] - ux * 18, h0[1] - uy * 18], [h0[0] + ux * 18, h0[1] + uy * 18]], delta };
    // only a tip lying between the calibration's wire and the real wire changes side
    const tipSide = Math.abs(sReal) < 0.35 ? 0 : Math.sign(sReal);
    if ((this.trace || {}).dbgWS) console.log('WS', c.type, 'sCal', sCal.toFixed(2), 'sReal', sReal.toFixed(2), 'delta', delta.toFixed(2), 'sideCal', sideCal, 'pxmm', Math.hypot(h1[0] - h0[0], h1[1] - h0[1]).toFixed(2));
    // A seen end right at a wire (within about a millimetre: a pixel or so) with dark board beyond it and light board on
    // the dart's own side: a dark steel point would show over the light field but vanishes over black, so the end we see
    // is where the black starts and the tip itself is in the dark segment.
    if (!(this.trace || {}).noDarkEdge && this._wc && this._wc.body) {
      const pxmm = Math.hypot(h1[0] - h0[0], h1[1] - h0[1]), b = this._wc.body;
      const sB = (b[0] - m0[0]) * px0 + (b[1] - m0[1]) * py0;
      if (pxmm > 0 && Math.abs(sReal) <= ((this.trace || {}).edgeMm || 1) * pxmm && Math.abs(sB) > 2 * pxmm) {
        const t0 = (fx - m0[0]) * ux + (fy - m0[1]) * uy, cx = m0[0] + ux * t0, cy = m0[1] + uy * t0, far = -Math.sign(sB), o = 2.5 * pxmm;
        const lum = sd => IY(cx + px0 * sd * o, cy + py0 * sd * o), lf = lum(far), ln = lum(-far), light = this.lightLevel();
        if ((this.trace || {}).dbgWS) console.log('EDGE far', far, 'lum far', lf && lf.toFixed(0), 'near', ln && ln.toFixed(0), 'light', light);
        if (lf != null && ln != null && lf < light * 0.45 && ln > light * 0.6) {
          // only ever keeps a tip on the dark side; moving one into the dark on this alone scored worse (tested)
          if (far === sideCal) return { flip: false, draw, edge: true };
          if (Math.abs(sReal) <= ((this.trace || {}).edgeFlipMm || 0) * pxmm) {
            let nx, ny;
            if (c.type === 'rad') { const along = X * Math.cos(c.t) + Y * Math.sin(c.t); nx = along * Math.cos(c.t) + nrm[0] * far * 0.5; ny = along * Math.sin(c.t) + nrm[1] * far * 0.5; }
            else { const rr = c.R + far * 0.5; nx = rr * Math.cos(a); ny = rr * Math.sin(a); }
            return { flip: true, x: nx, y: ny, draw, edge: true };
          }
        }
      }
    }
    if (!tipSide || tipSide === Math.sign(sCal) || tipSide === sideCal) return { flip: false, draw };
    // Crossing the real wire needs the dart to be seen on the other side: changes just past where the dart's line
    // meets the wire. The other side looking like the empty board means the tip stops at the wire (stays this side).
    if (this._wc && this._wc.F && !(this.trace || {}).noWireEv) {
      const s0 = this._wc.seen, t0 = (fx - m0[0]) * ux + (fy - m0[1]) * uy, cx = m0[0] + ux * t0, cy = m0[1] + uy * t0;
      const back = [cx - px0 * sReal, cy - py0 * sReal];   // the side the dart comes from
      // the dart was seen ending on the tip's own side of the real wire: no crossing to prove (only the calibration's
      // line was on the wrong side of it)
      const sS0 = s0 ? (s0.x - m0[0]) * px0 + (s0.y - m0[1]) * py0 : 0;
      const seenThere = s0 && !(this.trace || {}).noSeenSide && Math.sign(sS0) === tipSide && Math.abs(sS0) >= 0.35;
      if ((this.trace || {}).dbgWS) console.log('GUARD sS0', sS0.toFixed(2), 'tipSide', tipSide, 'seenThere', !!seenThere);
      if (!seenThere && s0 && Math.hypot(s0.x - cx, s0.y - cy) > 0.5 && !this.beyondWire(this._wc.F, s0.x, s0.y, cx, cy)) return { flip: false, draw, held: true };
      if (!s0 && !this.beyondWire(this._wc.F, back[0], back[1], cx, cy)) return { flip: false, draw, held: true };
    }
    // the picture says the other side: put the tip just across the wire, keeping it as close as possible
    let nx, ny;
    if (c.type === 'rad') { const along = X * Math.cos(c.t) + Y * Math.sin(c.t); nx = along * Math.cos(c.t) + nrm[0] * tipSide * 0.5; ny = along * Math.sin(c.t) + nrm[1] * tipSide * 0.5; }
    else { const rr = c.R + tipSide * 0.5; nx = rr * Math.cos(a); ny = rr * Math.sin(a); }
    return { flip: true, x: nx, y: ny, draw };
  };
  // Keep the data behind the last detections (the board before, the frame after, around the dart) so that a wrong
  // score can be sent in and replayed exactly. Only kept in memory, only leaves the phone when the user saves it.
  const b64r = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return typeof btoa !== 'undefined' ? btoa(s) : Buffer.from(u8).toString('base64'); };
  Vision.prototype.record = function (F, px, d, thr, minPx, maxPx, W, H) {
    const g = this.geo, w = g.roi.w, h = g.roi.h, n = w * h;
    let x0 = w, y0 = h, x1 = 0, y1 = 0; for (const p of px) { const x = p % w, y = (p - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (d.img) { const di = d.dimg || d.img, tx = Math.round(di.x * this.W - g.roi.x), ty = Math.round(di.y * this.H - g.roi.y);   // the tip (also a guessed one)
      if (tx >= 0 && ty >= 0 && tx < w && ty < h) { x0 = Math.min(x0, tx); x1 = Math.max(x1, tx); y0 = Math.min(y0, ty); y1 = Math.max(y1, ty); } }
    const m = 60; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1, R = this.recRef || this.ref;
    const crop = (A, planes) => { const o = new Uint8Array(cw * ch * planes); for (let k = 0; k < planes; k++) for (let y = 0; y < ch; y++) o.set(A.subarray(k * n + (y + y0) * w + x0, k * n + (y + y0) * w + x0 + cw), k * cw * ch + y * cw); return o; };
    const rec = { at: Date.now(), label: O.label(d), how: d.how, wire: d.wire, x: d.x, y: d.y, crop: { x: x0, y: y0, w: cw, h: ch }, roi: g.roi, W: this.W, H: this.H,
      cal: this.cal && { pts: this.cal.pts, bullR: this.cal.bullR || null, landscape: this.cal.landscape, zoom: this.cal.zoom || null }, thr, minPx, maxPx, lens: this.lenSamples || [], refDarts: this.refDarts || [],
      ref: b64r(crop(R, 3)), cur: b64r(crop(F, 3)), turn: this.prevTurn ? b64r(crop(this.prevTurn, 1)) : null };
    if (!this.recheckOn) this._lastRec = rec;
    this.records = (this.records || []).concat([rec]).slice(this.keepAll ? -1000 : -9);
  };
  // Pixel position in the stabilised ROI -> position in the current camera frame (processing size)
  Vision.prototype.toFrame = function (x, y) {
    const F = this.lastFp, T = this.shake && this.shake.T;
    let u = x + F.ox, v = y + F.oy;
    if (T) [u, v] = affApply(T, u, v); else { u += this.shake.dx || 0; v += this.shake.dy || 0; }
    return [u + F.x0, v + F.y0];
  };
  // The visible part of a dart often stops before the board: the thin point and a silver barrel barely show.
  // 1) follow the dart's line further towards the board with a more sensitive test;
  // 2) if the dart still looks far too short and its far end is wide (a flight), place the tip one dart length from the flight.
  Vision.prototype.refineTip = function (F, tip, nd, thr, W, H, blob) {
    const pxPerMm = nd ? nd.len / 40 : 0;
    // The dart's centre line. In thin slices across the front half of the dart (barrel and shaft, not the flights),
    // take the middle of the dart's outline, and fit a straight line through those middles. A lit side, a missing dark
    // edge or a shadow then can't pull the line sideways, and the tip is put on the dart's real centre line.
    let dir = tip.dir;
    if (blob && dir && tip.len > 30 && !(this.trace || {}).noAxisFit) {
      // slices across the barrel and shaft: the dart's two edges are where its difference from the empty board drops to
      // half its peak (faint shadows and flight roots stay below that), and the middle between them is the centre
      const w = this.geo.roi.w, hh = this.geo.roi.h, sx = -dir.y, sy = dir.x, R = this.ref;
      const dv = (x, y) => { const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= hh - 1) return null;
        const ax = x - x0, ay = y - y0, i = y0 * w + x0; const f = (A) => (A[i] * (1 - ax) + A[i + 1] * ax) * (1 - ay) + (A[i + w] * (1 - ax) + A[i + w + 1] * ax) * ay; return Math.abs(f(F) - f(R)); };
      let P = [];
      for (let bb = 2; bb <= tip.len * 0.55; bb += 2) {
        const prof = []; let ok = true;
        for (let c = -14; c <= 14.001; c += 0.5) { let v = 0; for (const db of [-1, 0, 1]) { const q = dv(tip.x - dir.x * (bb + db) + sx * c, tip.y - dir.y * (bb + db) + sy * c); if (q == null) { ok = false; break; } v += q; } if (!ok) break; prof.push(v / 3); }
        if (!ok) continue;
        let k = 0; for (let i = 1; i < prof.length; i++) if (prof[i] > prof[k]) k = i;
        const pk = prof[k]; if (pk < 15) continue;
        const half = pk / 2; let l = k, r = k;
        while (l > 0 && prof[l - 1] >= half) l--; while (r < prof.length - 1 && prof[r + 1] >= half) r++;
        if (l === 0 || r === prof.length - 1) continue;
        const cl = -14 + 0.5 * (l - 1 + (prof[l - 1] < half ? (half - prof[l - 1]) / (prof[l] - prof[l - 1]) : 0));
        const cr = -14 + 0.5 * (r + (prof[r + 1] < half ? (prof[r] - half) / (prof[r] - prof[r + 1]) : 0));
        const wd = cr - cl; if (wd < 1.5 || wd > 16) continue;
        P.push([bb, (cl + cr) / 2, Math.min(pk, 120)]);
      }
      const fitL = (Q) => { let sw = 0, sb = 0, sc = 0, sbb = 0, sbc = 0; Q.forEach(([bb, c, n]) => { sw += n; sb += n * bb; sc += n * c; sbb += n * bb * bb; sbc += n * bb * c; });
        const den = sw * sbb - sb * sb; if (!den) return null; const a1 = (sw * sbc - sb * sc) / den; return { a1, a0: (sc - a1 * sb) / sw }; };
      let Lf = P.length >= 8 ? fitL(P) : null;
      for (let it = 0; Lf && it < 2; it++) { const keep = P.filter(([bb, c]) => Math.abs(c - (Lf.a0 + Lf.a1 * bb)) <= 1.2); if (keep.length < 8) { Lf = null; break; } P = keep; Lf = fitL(P); }
      const F2 = Lf;
      if (F2 && P.length >= 8 && Math.abs(F2.a0) <= 4 && Math.abs(F2.a1) <= Math.tan(10 * Math.PI / 180)) {
        let ux = dir.x - sx * F2.a1, uy = dir.y - sy * F2.a1; const ul = Math.hypot(ux, uy); ux /= ul; uy /= ul;
        dir = { x: ux, y: uy };
        const nx = tip.x + sx * F2.a0, ny = tip.y + sy * F2.a0;
        // the back of the dart on the same centre line (where the flights cross), level with the flights' end
        const bf = tip.far ? -((tip.far.x - nx) * ux + (tip.far.y - ny) * uy) : 0;
        tip = Object.assign({}, tip, { dir, x: nx, y: ny, far: tip.far && bf > 0 ? { x: nx - ux * bf, y: ny - uy * bf } : tip.far });
      }
    }
    const out = { axisFar: tip.far, x: tip.x, y: tip.y, how: 'seen', raw: { x: tip.x, y: tip.y } };
    if (!dir || !pxPerMm) return out;
    const TR = this.trace || {};
    if (blob && !TR.noPoint) { try { if (this.flightOnly(blob, tip)) { const h = this.hiddenTip(blob, tip); if (h) return Object.assign(out, h); } } catch (e) { /* go on as usual */ } }
    const low = Math.max(TR.lowMin || 6, Math.round(thr * (TR.lowK || 0.6))), gapMax = Math.max(TR.gapPx || 2, pxPerMm * (TR.gapMm || 1.5)), maxExt = Math.max(10, pxPerMm * 70);
    const px = -dir.y, py = dir.x, side = TR.side == null ? 1 : TR.side;   // across the dart
    let last = 0, run = 0, lastRun = 0;
    if (!TR.off) for (let t = 0.5; t <= maxExt && t - last <= gapMax; t += 0.5) {
      const cx = tip.x + dir.x * t, cy = tip.y + dir.y * t;
      if (cx < 2 || cy < 2 || cx >= W - 2 || cy >= H - 2) break;
      const hit = changedAt(F, this.ref, W, H, cx, cy, low) || (side && (changedAt(F, this.ref, W, H, cx + px * side, cy + py * side, low) || changedAt(F, this.ref, W, H, cx - px * side, cy - py * side, low)));
      if (hit) { run++; if (run >= 2) { last = t; lastRun = run; } } else run = 0;    // needs two hits in a row: a line, not specks
    }
    const back = TR.back == null ? 2 : TR.back;   // blur and the 1 px tolerance make the traced line about 2 px too long
    if (last > back) { last -= back; out.x = tip.x + dir.x * last; out.y = tip.y + dir.y * last; out.how = 'traced'; out.traced = last / pxPerMm; }
    // The steel point is thin and dark: on the black segments it often doesn't show at all, and the line stops at the
    // barrel. Find where the wide barrel starts; if less of the point is seen in front of it than a whole point,
    // put the tip one point length in front of the barrel, along the dart's line (worked out in 3D for this camera).
    if (blob && !TR.noPoint) { try {
      const p = this.pointFix(blob, tip, out);
      if (p && p.hidden) { const h = this.hiddenTip(blob, tip); if (h) Object.assign(out, h); }
      else if (p) Object.assign(out, p);
    } catch (e) { /* keep the traced tip */ } }
    // 3D check: the dart as a straight stick of length L (tip to the back of the flight). The flight end sits on the
    // camera ray through the far end of the dart in the picture; the tilt is the one whose projected line matches the
    // dart's angle in the picture. That gives where the stick enters the board, and how high up our lowest seen point is.
    const g = this.geo, cam = g && g.cam;
    if (cam && tip.far) {
      const toImg = (x, y) => [x + g.roi.x, y + g.roi.y];
      const [fu, fv] = toImg(tip.far.x, tip.far.y), C = cam.C, D = cam.ray(fu, fv), [su, sv] = toImg(out.x, out.y);
      const ox = -dir.x, oy = -dir.y;
      const model = (L) => {
        let best = null;
        for (let bd = -20; bd <= 50; bd += 1) {
          const b = bd * Math.PI / 180, d = [0, Math.sin(b), Math.cos(b)];
          const lam = (L * d[2] - C[2]) / D[2]; if (!(lam > 0)) continue;
          const Q = [C[0] + lam * D[0], C[1] + lam * D[1], L * d[2]], P = [Q[0] - L * d[0], Q[1] - L * d[1], 0];
          const pi = cam.project(P[0], P[1], 0), qi = cam.project(Q[0], Q[1], Q[2]);
          const vx = qi[0] - pi[0], vy = qi[1] - pi[1], vl = Math.hypot(vx, vy); if (vl < 1) continue;
          const err = Math.acos(Math.max(-1, Math.min(1, (vx * ox + vy * oy) / vl)));
          if (!best || err < best.err) best = { err, pi, qi, b: bd };
        }
        if (!best || best.err > 12 * Math.PI / 180) return null;
        const vx = best.qi[0] - best.pi[0], vy = best.qi[1] - best.pi[1];
        best.h = ((su - best.pi[0]) * vx + (sv - best.pi[1]) * vy) / (vx * vx + vy * vy) * L;   // height of the lowest seen point
        return best;
      };
      // Learn the dart length: the L at which the lowest seen point sits on the board (median over many darts)
      let lo = 70, hi = 230, mlo = model(lo), mhi = model(hi);
      if (mlo && mhi && mlo.h <= 0 && mhi.h >= 0) {
        for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2, mm = model(mid); if (!mm) break; if (mm.h > 0) hi = mid; else lo = mid; }
        const Lfit = (lo + hi) / 2;
        this.lenSamples = (this.lenSamples || []).concat([Math.round(Lfit)]).slice(-40);
        out.lenFit = Lfit; this.emit('len', this.lenSamples);
      }
      const Ls = (this.lenSamples || []).slice().sort((a, b) => a - b), L = Ls.length >= 5 ? Ls[Ls.length >> 1] : null;
      // learn how the player's darts sit in the board (3D direction), from darts whose tip we really saw
      if ((out.how === 'traced' || out.how === 'seen') && !TR.noLearn) { try {
        const Lu = L || 140, [tx, ty] = O.apply(g.Hib, out.x + g.roi.x, out.y + g.roi.y), T = [tx, ty, 0];
        const CT = [C[0] - T[0], C[1] - T[1], C[2]], a = D[0] * D[0] + D[1] * D[1] + D[2] * D[2], b = 2 * (D[0] * CT[0] + D[1] * CT[1] + D[2] * CT[2]), c = CT[0] * CT[0] + CT[1] * CT[1] + CT[2] * CT[2] - Lu * Lu, disc = b * b - 4 * a * c;
        if (disc > 0) {
          const cands = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)].map(mu => { const P3 = [C[0] + mu * D[0], C[1] + mu * D[1], C[2] + mu * D[2]]; return [(P3[0] - T[0]) / Lu, (P3[1] - T[1]) / Lu, P3[2] / Lu]; }).filter(v => v[2] > 0.6);
          if (cands.length) { const v = cands.sort((p, q) => q[2] - p[2])[0]; this.dirSamples = (this.dirSamples || []).concat([v]).slice(-20); }
        }
      } catch (e) { /* only learning */ } }
      if (L) {
        const m = model(L);
        if (m) { out.seenHeight = m.h; out.tilt = m.b;
          // only when the lowest seen point is clearly well above the board (barrel and point not seen)
          if (!TR.noModel && m.h > (TR.modelH || 45) && !out.barrel && out.how !== 'hidden') { out.x = m.pi[0] - g.roi.x; out.y = m.pi[1] - g.roi.y; out.how = 'model'; } }
      }
    }
    // A dart that disappears behind one already in the board: its tip is hidden. Use a dart we saw whole as a measuring
    // stick (same darts, thrown moments ago into nearly the same spot): one dart length from the back of the flights.
    if (out.how !== 'hidden' && !TR.noRefLen) { try { const o = this.behindTip(tip); if (o) return Object.assign(out, o); } catch (e) { /* keep */ } }
    // never put the tip further than barrel + point could reach beyond what is seen of the dart
    if (out.how !== 'hidden' && tip.far && !TR.noCap) {
      const sx0 = (tip.raw || tip).x, sy0 = (tip.raw || tip).y, vis = Math.hypot(tip.far.x - sx0, tip.far.y - sy0), ext = (out.x - sx0) * dir.x + (out.y - sy0) * dir.y;
      if (vis > 0 && ext > vis * 0.7) { out.x = sx0 + dir.x * vis * 0.7; out.y = sy0 + dir.y * vis * 0.7; out.capped = true; }
    }
    return out;
  };
  // Hidden behind an earlier dart? Then place the tip with the length of the nearest dart we saw whole.
  Vision.prototype.behindTip = function (tip) {
    const g = this.geo, prev = this.prevTurn, refs = this.refDarts || [];
    if ((this.trace || {}).dbgBehind) console.log('BT', !!g, !!prev, refs.length, !!tip.far);
    if (!g || !refs.length || !tip.far || (!prev && !(this.trace || {}).lenGate)) return null;
    const w = g.roi.w, h = g.roi.h, s0 = tip.raw || tip;
    let dx = s0.x - tip.far.x, dy = s0.y - tip.far.y; const vis = Math.hypot(dx, dy); if (vis < 10) return null; dx /= vis; dy /= vis;
    const cov = (t) => { const x = Math.round(s0.x + dx * t), y = Math.round(s0.y + dy * t); return !!prev && x >= 0 && y >= 0 && x < w && y < h && prev[y * w + x]; };
    let hit = 0; for (let t = 2; t <= 12; t++) if (cov(t)) hit++;
    const TRb = this.trace || {};
    // The earlier darts' outline can miss a white flight on a light field. A dart seen far shorter than the darts seen
    // whole nearby still ends behind something: go on along its own line by the missing length.
    if (hit < 5 && !TRb.lenGate) return null;                   // the line doesn't go into an earlier dart
    let tOcc = 2, gap = 0; for (let t = 2; t <= 200; t++) { if (cov(t)) { tOcc = t; gap = 0; } else if (++gap > 3) break; }
    // nearest dart seen whole, and the scale difference between the two spots
    const ox = g.roi.x, oy = g.roi.y, bAt = (x, y) => O.apply(g.Hib, x + ox, y + oy);
    const scale = (b) => { const p0 = O.apply(g.Hbi, b[0], b[1]), p1 = O.apply(g.Hbi, b[0] + 1, b[1]), p2 = O.apply(g.Hbi, b[0], b[1] + 1); return (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p0[0], p2[1] - p0[1])) / 2; };
    const here = bAt(s0.x, s0.y); let best = null;
    for (const r of refs) { const d = Math.hypot(r.b[0] - here[0], r.b[1] - here[1]); if (!best || d < best.d) best = { r, d }; }
    if (!best || best.d > 120) return null;
    const L = best.r.len * scale(here) / scale(best.r.b);
    if ((this.trace || {}).dbgBehind) console.log('BT2 vis', vis.toFixed(0), 'L', L.toFixed(0), 'hit', hit, 'd', best.d.toFixed(0));
    if (hit < 5) { if (vis >= (TRb.lenGateK || 0.6) * L) return null;   // seen nearly whole: it ends where it's seen
      // the stretch it would go on into must not be plain board: something there now that the board didn't have
      return { x: s0.x + dx * (L - vis), y: s0.y + dy * (L - vis), how: 'behind', refLen: L, byLen: true }; }
    let t = L - vis; if (t < 0) t = 0; t = Math.min(t, tOcc + 3);   // it has to stay where the earlier dart covers it
    return { x: s0.x + dx * t, y: s0.y + dy * t, how: 'behind', refLen: L };
  };
  // Where the barrel starts, and where the tip would be one point length in front of it.
  // px: the dart's changed pixels (ROI coordinates); tip: from tipOf; out: the traced tip so far.
  Vision.prototype.pointFix = function (px, tip, out) {
    const g = this.geo, cam = g && g.cam, dir = tip.dir;
    if (!cam || !dir || !(tip.elong > 2.5)) return null;
    const w = g.roi.w, ax = -dir.x, ay = -dir.y, sx = -ay, sy = ax;      // a: from the tip towards the flights
    const lo = new Map(), hi = new Map(); let span = 0;
    for (let i = 0; i < px.length; i++) {
      const x = px[i] % w, y = (px[i] - x) / w, b = (x - tip.x) * ax + (y - tip.y) * ay, s = (x - tip.x) * sx + (y - tip.y) * sy;
      const k = Math.round(b); if (k < 0) continue; if (k > span) span = k;
      if (!lo.has(k) || s < lo.get(k)) lo.set(k, s); if (!hi.has(k) || s > hi.get(k)) hi.set(k, s);
    }
    if (span < 12) return null;
    const width = (k) => lo.has(k) ? hi.get(k) - lo.get(k) + 1 : 0;
    const ws = []; for (let k = 0; k <= span * 0.45; k++) ws.push(width(k));
    const Wb = ws.slice().sort((a, b) => a - b)[Math.floor(ws.length * 0.7)];
    if (!(Wb >= ((this.trace || {}).minWb || 2.5))) return null;
    let sh = -1; for (let k = 0; k < span * 0.5; k++) if (width(k) >= 0.55 * Wb && width(k + 1) >= 0.55 * Wb) { sh = k; break; }
    if (sh < 0) return null;
    const ox = g.roi.x, oy = g.roi.y, B = [tip.x + ax * sh + ox, tip.y + ay * sh + oy];
    let seen = Math.hypot(out.x + ox - B[0], out.y + oy - B[1]);
    // the plane through the camera and the dart's line in the picture; the dart's direction is the board normal turned into it
    const D1 = cam.ray(B[0], B[1]), D2 = cam.ray(B[0] + ax * 20, B[1] + ay * 20);
    let n = [D1[1] * D2[2] - D1[2] * D2[1], D1[2] * D2[0] - D1[0] * D2[2], D1[0] * D2[1] - D1[1] * D2[0]]; const nl = Math.hypot(...n); if (!nl) return null; n = n.map(v => v / nl);
    // darts land with the flights a little higher than the point: start from the normal tipped up by that much
    const TR = this.trace || {}, up = (TR.tiltUp == null ? 15 : TR.tiltUp) * Math.PI / 180, z0 = [0, Math.sin(up), Math.cos(up)];
    const zn = z0[0] * n[0] + z0[1] * n[1] + z0[2] * n[2];
    let u = [z0[0] - zn * n[0], z0[1] - zn * n[1], z0[2] - zn * n[2]]; const ul = Math.hypot(...u); if (ul < 0.2) return null; u = u.map(v => v / ul);
    const C = cam.C, at = (P) => {
      const lam = (P * u[2] - C[2]) / D1[2]; if (!(lam > 0)) return null;
      const T = [C[0] + lam * D1[0] - P * u[0], C[1] + lam * D1[1] - P * u[1], C[2] + lam * D1[2] - P * u[2]];
      const t = cam.project(T[0], T[1], 0); return { u: t[0], v: t[1], len: Math.hypot(t[0] - B[0], t[1] - B[1]) };
    };
    // What shows of the point above the board: most of it is in the board, and how much varies with each throw.
    // A short fixed value (tested on real throws); learning it proved unreliable with dark barrels on black segments.
    const P = TR.pdef || 8;
    const e = at(P); if (!e || e.len < 3) return null;
    // the wide part must really be a barrel (~7 mm across at that distance), not just the base of the point
    // (happens when most of the barrel sticks out past the board edge, outside the watched area)
    const lamB = (P * u[2] - C[2]) / D1[2], wExp = cam.f * 6.5 / lamB;
    if (!(Wb >= ((this.trace || {}).wbRel || 0.35) * wExp)) return null;   // the barrel measures thin over black (its edges blend in)
    if (Wb > 2.4 * wExp) return { hidden: true };     // far wider than a barrel: we only see the flights
    // A dark barrel on a black segment barely differs from the board pixel by pixel, so the changed area can stop
    // part-way along the barrel. Averaged over the barrel's width it still stands out: follow it to its real front.
    if (!TR.noBarrelExt && this.cur) {
      // even a wholly hidden barrel is shorter than the flights and shaft seen behind it: stop runaway extensions (shadows)
      const farD = tip.far ? Math.hypot(tip.far.x - (B[0] - ox), tip.far.y - (B[1] - oy)) : 0;
      const bext = Math.min(this.barrelExt(B[0] - ox, B[1] - oy, ax, ay, Wb), farD ? farD * 0.6 : 40);
      if (bext >= seen + 3) { B[0] -= ax * bext; B[1] -= ay * bext; out.x = B[0] - ox; out.y = B[1] - oy; out.how = 'traced'; seen = 0; }
    }
    const far = tip.far ? (tip.far.x - tip.x) * ax + (tip.far.y - tip.y) * ay - sh : 0;   // barrel front to the flights' end, px
    const res = { barrel: { x: B[0] - ox, y: B[1] - oy }, pointPx: e.len, pointSeen: seen / e.len, restPx: far };
    // Is the board dark where the line stopped? On a light segment the point shows clearly, so the traced end is the tip.
    // On black (or a dark ring) the point fades into the board, so the line may stop short of the real tip.
    const R = this.ref, nR = w * g.roi.h, M = g.mask, vals = [];
    for (let i = 0; i < nR; i += 11) if (M[i]) vals.push(R[i]);
    vals.sort((a, b) => a - b); const light = vals.length ? vals[Math.floor(vals.length * 0.9)] : 255;
    // look just past where the line stopped (it often stops at a wire, right where a black segment begins)
    let dark = false;
    const ahead = Math.max(7, e.len * 0.35);
    for (let k = 2; k <= ahead && !dark; k++) {
      const ex = Math.round(out.x - ax * k), ey = Math.round(out.y - ay * k); let bg = 0, bc = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = ex + i, yy = ey + j; if (xx >= 0 && yy >= 0 && xx < w && yy < g.roi.h) { bg += R[yy * w + xx]; bc++; } }
      if (bc && bg / bc < light * 0.45) dark = true;
    }
    res.dark = dark;
    // A point that stands out strongly right up to where the line stops really ends there (a shiny point, or a lamp on it)
    const F = this.cur, thr = this.thrEff || this.thr || 14; let con = 0, cc = 0;
    if (F) for (let k = 1; k <= Math.min(5, seen - 3); k++) { const xx = Math.round(out.x + ax * k), yy = Math.round(out.y + ay * k); if (xx >= 1 && yy >= 1 && xx < w - 1 && yy < g.roi.h - 1) {
      let best = 255; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) best = Math.min(best, Math.abs(F[yy * w + xx] - R[(yy + j) * w + xx + i]));
      let m = best; for (const [di, dj] of [[sx, sy], [-sx, -sy]]) { const x2 = Math.round(xx + di), y2 = Math.round(yy + dj); let b2 = 255; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) b2 = Math.min(b2, Math.abs(F[y2 * w + x2] - R[(y2 + j) * w + x2 + i])); m = Math.max(m, b2); }
      con += m; cc++; } }
    con = cc ? con / cc : 0; res.contrast = Math.round(con);
    // only counts where the seen end itself lies on a dark part (else the contrast is the light segment's, not proof)
    let eb = 0, ec = 0; for (let k = 0; k <= 3; k++) { const xx = Math.round(out.x + ax * k), yy = Math.round(out.y + ay * k); if (xx >= 0 && yy >= 0 && xx < w && yy < g.roi.h) { eb += R[yy * w + xx]; ec++; } }
    const endDark = ec && eb / ec < light * 0.45;
    const strong = endDark && con > Math.max(40, thr * 3);
    // learn the point length from throws where the line ends on a light segment (the point shows clearly there)
    if (out.how === 'traced' && !dark && seen > 0.2 * e.len && seen < 3 * e.len) {
        let a = 2, b = 50; for (let k = 0; k < 16; k++) { const m = (a + b) / 2, r = at(m); if (!r || r.len > seen) b = m; else a = m; }
        const Pm = Math.round((a + b) / 2);
        if (Pm >= 3 && Pm < 40 && TR.learnP) { this.pointSamples = (this.pointSamples || []).concat([Pm]).slice(-30); res.pointMm = Pm; this.emit('point', this.pointSamples); }
    }
    if (TR.forcePoint) return Object.assign(res, { x: B[0] - ox - ax * e.len, y: B[1] - oy - ay * e.len, how: 'point' });
    if (strong) return res;
    if (TR.oldRule) return (seen >= e.len || (!dark && seen >= 0.9 * e.len)) ? res : Object.assign(res, { x: B[0] - ox - ax * e.len, y: B[1] - oy - ay * e.len, how: 'point' });
    // Look for a faint point beyond where the line stopped: average the change along the dart's line over a few pixels
    // and compare it with the board just beside the line. A real point leaves a weak but steady trail; plain board doesn't.
    // On a light segment the steel point shows clearly: where the line stops is the tip. Anything not seen is in the board.
    if (!dark && !TR.lightExtend) return res;
    let ext = 0;
    if (F && !TR.noFaint) {
      const Y = (x, y) => F[y * w + x], ev = (cx0, cy0) => {
        const xx = Math.round(cx0), yy = Math.round(cy0); if (xx < 2 || yy < 2 || xx >= w - 2 || yy >= g.roi.h - 2) return null;
        let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = R[(yy + j) * w + xx + i]; if (q < mn) mn = q; if (q > mx) mx = q; }
        const v = Y(xx, yy); return Math.max(v - mx, mn - v, 0); };
      const along = (t0, off) => { let sm = 0, n = 0;
        for (let t = t0; t < t0 + 6; t++) { let b = 0, ok = false;
          for (const o of [off - 1, off, off + 1]) { const r = ev(out.x - ax * t + sx * o, out.y - ay * t + sy * o); if (r != null) { b = Math.max(b, r); ok = true; } }
          if (ok) { sm += b; n++; } }
        return n ? sm / n : null; };
      const maxExt = Math.max(8, e.len * 1.3 - seen, e.len * 0.3); let miss = 0;
      for (let t = 1; t <= maxExt; t += 2) {
        const line = along(t, 0); if (line == null) break;
        let ctrl = 0; for (const o of [-6, -9, 6, 9]) { const c = along(t, o); if (c != null) ctrl = Math.max(ctrl, c); }
        if (line > 3 && line > ctrl * 1.6 + 2) { ext = t + (TR.extAdd == null ? 2 : TR.extAdd); miss = 0; } else if (++miss > 1) break;   // one miss allowed: crossing a wire
      }
    }
    if (ext < 3) ext = 0;
    res.faint = ext;
    const total = seen + ext;
    // ONE limit for every added point: from the visible end (ex, ey), walk along the line. A dark point over a light
    // field where nothing changed would show, so the tip can be at most just before the first such light board ("hi",
    // px from the visible end). Every estimate below is clamped to [0, hi]; on dark board nothing limits it.
    const still = (u, v) => {   // light board, unchanged (edge-tolerant, across a 3 px band)
      for (const o of [-1, 0, 1]) { const xx = Math.round(u + sx * o), yy = Math.round(v + sy * o);
        if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= g.roi.h - 1) return false;
        if (R[yy * w + xx] < light * (TR.stopLight || 0.45)) return false;
        let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = R[(yy + j) * w + xx + i]; if (q < mn) mn = q; if (q > mx) mx = q; }
        const f = F[yy * w + xx]; if (Math.max(f - mx, mn - f, 0) > (TR.stopQuiet || 8)) return false; }
      return true; };
    const prev = this.prevTurn;
    const hidden = (u, v) => { if (!prev) return false; const xx = Math.round(u), yy = Math.round(v);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = (yy + j) * w + xx + i; if (q >= 0 && q < prev.length && prev[q]) return true; } return false; };
    const clearAt = (u, v) => { const xx = Math.round(u), yy = Math.round(v); if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= g.roi.h - 1) return false;
      if (R[yy * w + xx] < light * (TR.stopLight || 0.45)) return false;
      let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = R[(yy + j) * w + xx + i]; if (q < mn) mn = q; if (q > mx) mx = q; }
      const f = F[yy * w + xx]; return Math.max(f - mx, mn - f, 0) <= (TR.stopQuiet || 8); };
    const darkPx = (u, v) => { const xx = Math.round(u), yy = Math.round(v); return xx >= 0 && yy >= 0 && xx < w && yy < g.roi.h && R[yy * w + xx] < light * 0.45; };
    const limit = (ex, ey, want) => {   // how far past (ex, ey) the point may go, at most `want`
      if (!F || TR.noLimit) return want;
      // the trace's end can sit a pixel or two past where the change really stops (blur). If it sits on light board
      // that is unchanged AND a wire/dark field follows right after, the dart ended on that light field just before the
      // wire: step back to the last changed pixel (it didn't cross the strip of light, which would show it)
      if (!TR.noBackoff && clearAt(ex, ey) && (darkPx(ex - ax, ey - ay) || darkPx(ex - ax * 2, ey - ay * 2))) {
        let k = 0; while (k > -4 && clearAt(ex - ax * (k - 1), ey - ay * (k - 1))) k--;
        if (TR.dbgPF) console.log('BACKOFF', k - 1); return Math.max(-4, k - 1); }
      let lastDark = 0;
      for (let k = 1; k <= Math.ceil(want) + 2; k++) {
        const u = ex - ax * k, v = ey - ay * k, xx = Math.round(u), yy = Math.round(v);
        if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= g.roi.h - 1) break;
        if (hidden(u, v)) continue;                       // behind a dart already in: can't tell, no limit from here
        if (R[yy * w + xx] < light * 0.35) { lastDark = k; continue; }
        // light board where nothing changed: two pixels of it, or one right before the wire/dark (a narrow strip of
        // light between the end and a wire still shows that the point didn't cross it)
        const darkAt = j => { const xx2 = Math.round(ex - ax * j), yy2 = Math.round(ey - ay * j); return xx2 >= 0 && yy2 >= 0 && xx2 < w && yy2 < g.roi.h && R[yy2 * w + xx2] < light * 0.45; };
        if (still(u, v) && (still(ex - ax * (k + 1), ey - ay * (k + 1)) || (!TR.noNarrow && (darkAt(k + 1) || darkAt(k + 2))))) {
          // the point didn't reach this light board: it ended in the dark before it, so keep a margin back from the
          // edge (right on the wire the side would be a coin toss)
          const edge = lastDark > 0 ? Math.min(lastDark, k - 1.5) : Math.max(0, k - 1.5);
          const hi = Math.max(0, edge - (TR.limMargin == null ? 1.5 : TR.limMargin));
          if (TR.dbgPF) console.log('LIMIT', hi, 'of', want.toFixed(1));
          return Math.min(want, hi);
        }
      }
      return want; };
    const place = (ex, ey, want, how) => { const t = limit(ex, ey, want);
      return Object.assign(res, { x: ex - ax * t, y: ey - ay * t, how: t < 0.5 ? 'traced' : how, limited: t < want - 0.5 || undefined }); };
    if (TR.dbgPF) console.log('PF', JSON.stringify({seen:+seen.toFixed(1), elen:+e.len.toFixed(1), dark, endDark, con:res.contrast, ext, how: out.how, light}));
    if (seen >= e.len) return ext > 0 ? Object.assign(res, { x: out.x - ax * ext, y: out.y - ay * ext, how: 'traced' }) : res;
    if (ext > 0) {
      // followed the point further on: that's the tip, unless it's still clearly short of a whole point
      // the point faded out: give it its full length only if it faded into a dark field (where it can hide). If the board
      // right past where it faded is light, a dark point would show there: it really ends where it faded.
      const fx = out.x - ax * (seen + ext), fy = out.y - ay * (seen + ext);
      let fb = 0, fc = 0; for (let k = 1; k <= 3; k++) { const xx = Math.round(fx - ax * k), yy = Math.round(fy - ay * k); if (xx >= 0 && yy >= 0 && xx < w && yy < g.roi.h) { fb += R[yy * w + xx]; fc++; } }
      // and what the faint point ran over: on a light (cream) field a point shows clearly to its very end, so where it
      // faded is its end; on a ring (green, red) or black it is harder to see and may go on unseen
      let tb = 0, tc = 0; for (let k = 0; k <= seen + ext; k++) { const xx = Math.round(out.x - ax * k), yy = Math.round(out.y - ay * k); if (xx >= 0 && yy >= 0 && xx < w && yy < g.roi.h) { tb += R[yy * w + xx]; tc++; } }
      const trailLight = tc && tb / tc >= light * (TR.trailLight || 0.75);
      const fadeDark = TR.fadeAny || ((!fc || fb / fc < light * 0.45) && !trailLight);
      if (TR.dbgPF) console.log('FADE', JSON.stringify({trail: tc && tb / tc, seen, ext, elen: e.len, fb: fc && fb / fc, light, fadeDark, ox: out.x, oy: out.y, fx, fy}));
      if (!TR.noFullDark && dark && fadeDark && total < e.len) return place(out.x - ax * ext, out.y - ay * ext, e.len - seen - ext, 'traced');
      if (total >= 0.6 * e.len) return Object.assign(res, { x: out.x - ax * ext, y: out.y - ay * ext, how: 'traced' });
    } else if (dark ? seen >= 0.75 * e.len : seen >= 0.9 * e.len) {
      // nothing more to see: most of the point is in view, so it really ends there (e.g. right at a wire)
      return res;
    }
    // the point is hidden: add the rest of a point from the visible end along the dart's line (keeps the sideways
    // position exact), within the limit (never across light board where nothing changed)
    if (!TR.oldTip) { const ex = out.x - ax * ext, ey = out.y - ay * ext;
      const want = Math.hypot(B[0] - ox - ax * e.len - ex, B[1] - oy - ay * e.len - ey);
      return place(ex, ey, want, 'point'); }
    return Object.assign(res, { x: B[0] - ox - ax * e.len, y: B[1] - oy - ay * e.len, how: 'point' });
  };
  // Only the flights are in view (the rest is behind another dart, or out of the picture). The flights' outline says
  // little about the dart's direction, so use how darts sit at that spot instead: tipped up a little from the board's
  // normal, one dart length (learned) from the back of the flights to the tip.
  // How far the barrel goes on past (bx, by) towards the tip (ROI px): compare the frame with the reference over the
  // barrel's width, against the board just beside it. Needs signal off the centre line too, so the thin point doesn't count.
  Vision.prototype.barrelExt = function (bx, by, ax, ay, Wb) {
    const g = this.geo, w = g.roi.w, h = g.roi.h, F = this.cur, R = this.ref, sx = -ay, sy = ax;
    const hw = Math.max(2, Math.round(Wb * 0.3)), side = Wb * 0.9 + 4;
    const band = (t, off) => { let sm = 0, n = 0;
      for (let q = -hw; q <= hw; q++) { const x = Math.round(bx - ax * t + sx * (off + q)), y = Math.round(by - ay * t + sy * (off + q));
        if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
        // tolerant: against the lightest and darkest of the 3x3 around it in the reference, so an edge between a
        // black and a light segment that is a fraction of a pixel off doesn't count as a dart
        let mn = 255, mx = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const r = R[(y + j) * w + x + i]; if (r < mn) mn = r; if (r > mx) mx = r; }
        // flat board (e.g. black under a black barrel): plain difference, so faint signal stays
        const f = F[y * w + x]; sm += (mx - mn < 14 && (this.trace || {}).plainBarrel) ? f - R[y * w + x] : (f > mx ? f - mx : f < mn ? f - mn : 0); n++; }
      return n ? sm / n : null; };
    // profile along the dart line from the end of the changed area, minus the board beside the line
    const N = 70, p = [], QN = (this.trace || {}).quietN || 8;
    for (let t = 1; t <= N; t++) { const m = band(t, 0); if (m == null) break; const c1 = band(t, side) || 0, c2 = band(t, -side) || 0; p.push(m - (c1 + c2) / 2); }
    if (p.length < 8) return 0;
    // skip the first few pixels (the edge of the changed area itself); the dart is lighter or darker than the board
    // darker than a light segment, lighter than a black one: a barrel crossing a wire flips sign, so use the size
    const q = p.map(v => Math.abs(v));
    // the barrel ends where the signal drops to the board's level and stays there, after a steady stretch of dart
    let bk = 0, run = 0, sum = 0;
    for (let t = 3; t < q.length - 2; t++) {
      // the end: the signal stays at the board's level for several pixels (a barrel crossing a wire dips only briefly)
      const quiet = t + QN <= q.length && q.slice(t, t + QN).every(v => v <= 3);
      if (run >= 3 && sum / run >= 3 && quiet) { bk = t; break; }
      sum += q[t]; run++;
      if (run >= 4 && sum / run < 2) break;             // no steady dart signal here
    }
    return bk;
  };
  // How darts sit in the board: the median of learned directions, or the normal tipped up 15 degrees
  Vision.prototype.dartDir = function () {
    const TR = this.trace || {}, Sm = this.dirSamples || [];
    if (Sm.length >= 3 && !TR.noDirLearn) { const m = [0, 1, 2].map(i => Sm.map(v => v[i]).sort((a, b) => a - b)[Sm.length >> 1]), l = Math.hypot(...m); if (l > 0.5) return m.map(v => v / l); }
    const up = (TR.tiltUp == null ? 15 : TR.tiltUp) * Math.PI / 180; return [0, Math.sin(up), Math.cos(up)];
  };
  // Is this blob just the flights? Much shorter than a whole dart would look here, and much wider than a barrel.
  Vision.prototype.flightOnly = function (blob, tip) {
    const g = this.geo, cam = g && g.cam; if (!cam || blob.length < 30) return false;
    // a long piece with one thin end (a barrel and point) and one wide end is a whole dart, just at an odd angle
    // (e.g. one that bounced off another dart and hangs): not flights only
    if (!(this.trace || {}).noThinEnd && tip.elong > 2.5 && tip.wTip && tip.wFar && tip.wTip < 0.35 * tip.wFar) return false;
    const w = g.roi.w, ox = g.roi.x, oy = g.roi.y, up = 15 * Math.PI / 180, u = [0, Math.sin(up), Math.cos(up)];
    const [bx, by] = O.apply(g.Hib, tip.x + ox, tip.y + oy), p0 = cam.project(bx, by, 0), p1 = cam.project(bx + u[0] * 140, by + u[1] * 140, u[2] * 140);
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const Lpx = Math.hypot(dx, dy); if (Lpx < 20 || !(p0[2] > 0)) return false; dx /= Lpx; dy /= Lpx;
    const T = [], S = []; for (let i = 0; i < blob.length; i += 2) { const x = blob[i] % w, y = (blob[i] - x) / w; T.push(x * dx + y * dy); S.push(-x * dy + y * dx); }
    T.sort((a, b) => a - b); S.sort((a, b) => a - b);
    const q = (A, f) => A[Math.min(A.length - 1, Math.floor(A.length * f))];
    const span = q(T, 0.97) - q(T, 0.03), width = q(S, 0.97) - q(S, 0.03), wExp = cam.f * 6.5 / p0[2];
    return span < 0.5 * Lpx && width > 2.4 * wExp;
  };
  // More of a dart whose flights alone were found: changed pixels in a narrow cone from the flights towards where its tip
  // must be (up to a bit past the guessed tip), not part of the flights or of this turn's earlier darts. The largest piece
  // there that lies along that line is the rest of the dart.
  Vision.prototype.linePast = function (blob, tip, F) {
    const g = this.geo, bin = this._bin, TR = this.trace || {}; if (!g || !bin || !tip.far) return null;
    const w = g.roi.w, hh = g.roi.h, s0 = tip.raw || tip, fx = tip.far.x, fy = tip.far.y; let vx = s0.x - fx, vy = s0.y - fy; const vis = Math.hypot(vx, vy); if (vis < 25) return null; vx /= vis; vy /= vis;
    const mine = new Uint8Array(w * hh); for (const p of blob) mine[p] = 1;
    const pv = this.prevTurn, M = new Uint8Array(w * hh), tEnd = vis * (TR.lpReach || 1.7);
    const ex = fx + vx * tEnd, ey = fy + vy * tEnd, pad = 8;
    const x0 = Math.max(0, Math.floor(Math.min(s0.x, ex) - pad)), x1 = Math.min(w - 1, Math.ceil(Math.max(s0.x, ex) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(s0.y, ey) - pad)), y1 = Math.min(hh - 1, Math.ceil(Math.max(s0.y, ey) + pad));
    let cnt = 0;
    const Rf = this.ref, lt = TR.lpThr || 22;   // the barrel over black differs from it only a little: a lower bar, on the line only
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * w + x; if (mine[i] || (pv && pv[i])) continue;
      if (!bin[i] && !(F && Rf && Math.abs(F[i] - Rf[i]) >= lt)) continue;
      const t = (x - fx) * vx + (y - fy) * vy, sd = Math.abs((x - fx) * vy - (y - fy) * vx);
      if (t > vis + 2 && t < tEnd && sd <= (TR.lpSd || 4)) { M[i] = 1; cnt++; } }
    if (TR.dbgLinePast) console.log('LP0 cnt', cnt, 'vis', vis.toFixed(0), 'tEnd', tEnd.toFixed(0), 's0', s0.x.toFixed(0), s0.y.toFixed(0), 'far', fx.toFixed(0), fy.toFixed(0));
    if (cnt < 6) return null;
    let best = null;
    for (const pc of blobs(M, w, hh, 6, g.mergePx)) {
      let sx = 0, sy = 0, tmin = Infinity, tmax = -Infinity; for (const p of pc) { const x = p % w, y = (p - x) / w; sx += x; sy += y; const t = (x - fx) * vx + (y - fy) * vy; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
      sx /= pc.length; sy /= pc.length; const sd = Math.abs((sx - fx) * vy - (sy - fy) * vx);
      // a piece of the same dart: on the line, and long along it (not a blob beside it)
      if (sd > (TR.lpSdC || 2.5) || tmax - tmin < (TR.lpLen || 6) || pc.length < 8) continue;
      // and it starts not far past where the dart was last seen: the gap is the earlier dart in front
      if (tmin - vis > (TR.lpGap || 0.45) * vis) continue;
      if (!best || tmax > best.tmax) best = Object.assign(pc, { tmax });
    }
    this._lpPiece = best; this._lpLine = { fx, fy, vx, vy, vis };
    if (TR.dbgLinePast) console.log('LP cnt', cnt, 'piece', best && best.length, 'vis', vis.toFixed(0));
    return best;
  };
  Vision.prototype.corridorPiece = function (blob, tip) {
    const g = this.geo, bin = this._bin, TR = this.trace || {}; if (!g || !bin) return null;
    this._corrProbe = true; let h; try { h = this.hiddenTip(blob, tip); } finally { this._corrProbe = false; } if (!h || !h.far) return null;
    const w = g.roi.w, hh = g.roi.h, fx = h.far.x, fy = h.far.y; let vx = h.x - fx, vy = h.y - fy; const L = Math.hypot(vx, vy); if (L < 10) return null; vx /= L; vy /= L;
    const mine = new Uint8Array(w * hh); for (const p of blob) mine[p] = 1;
    const pv = this.prevTurn, cone = Math.tan((TR.corrDeg || 18) * Math.PI / 180), M = new Uint8Array(w * hh);
    const ends = [[fx, fy], [fx + vx * L * 1.35, fy + vy * L * 1.35]], pad = L * 1.35 * cone + 8;
    const x0 = Math.max(0, Math.floor(Math.min(ends[0][0], ends[1][0]) - pad)), x1 = Math.min(w - 1, Math.ceil(Math.max(ends[0][0], ends[1][0]) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(ends[0][1], ends[1][1]) - pad)), y1 = Math.min(hh - 1, Math.ceil(Math.max(ends[0][1], ends[1][1]) + pad));
    let cnt = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * w + x; if (!bin[i] || mine[i] || (pv && pv[i])) continue;
      const t = (x - fx) * vx + (y - fy) * vy, sd = Math.abs((x - fx) * vy - (y - fy) * vx);
      if (t > L * 0.2 && t < L * 1.35 && sd <= Math.max(6, t * cone)) { M[i] = 1; cnt++; } }
    if (cnt < 6) return null;
    let best = null;
    for (const pc of blobs(M, w, hh, 6, g.mergePx)) {
      let sx = 0, sy = 0; for (const p of pc) { sx += p % w; sy += (p - p % w) / w; } sx /= pc.length; sy /= pc.length;
      const t = (sx - fx) * vx + (sy - fy) * vy, sd = Math.abs((sx - fx) * vy - (sy - fy) * vx);
      if (t < L * 0.3 || sd > Math.max(5, t * cone * 0.8) || pc.length < Math.max(8, blob.length * 0.03)) continue;
      if (!best || pc.length > best.length) best = pc;
    }
    if (TR.dbgCorr) console.log('CORR cnt', cnt, 'piece', best && best.length, 'L', L.toFixed(0));
    return best;
  };
  Vision.prototype.hiddenTip = function (blob, tip) {
    const g = this.geo, cam = g && g.cam; if (!cam) return null;
    const w = g.roi.w, ox = g.roi.x, oy = g.roi.y, u = this.dartDir();
    const Ls = (this.lenSamples || []).slice().sort((a, b) => a - b), L = Ls.length >= 5 ? Ls[Ls.length >> 1] : 145;
    // image direction of such a dart near here, pointing away from the board
    const [bx, by] = O.apply(g.Hib, tip.x + ox, tip.y + oy), p0 = cam.project(bx, by, 0), p1 = cam.project(bx + u[0] * 60, by + u[1] * 60, u[2] * 60);
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const dl = Math.hypot(dx, dy); if (dl < 1) return null; dx /= dl; dy /= dl;
    // back of the flights: the blob's farthest pixels in that direction
    let best = -Infinity, fx = 0, fy = 0, n = 0; const pr = [];
    for (let i = 0; i < blob.length; i++) { const x = blob[i] % w, y = (blob[i] - x) / w; pr.push(x * dx + y * dy); }
    const top = pr.slice().sort((a, b) => b - a)[Math.min(pr.length - 1, Math.max(2, Math.round(pr.length * 0.02)))];
    for (let i = 0; i < blob.length; i++) if (pr[i] >= top) { const x = blob[i] % w; fx += x; fy += (blob[i] - x) / w; n++; }
    if (!n) return null; fx /= n; fy /= n;
    const C = cam.C, D = cam.ray(fx + ox, fy + oy), lam = (L * u[2] - C[2]) / D[2]; if (!(lam > 0)) return null;
    const T = [C[0] + lam * D[0] - L * u[0], C[1] + lam * D[1] - L * u[1]], ti = cam.project(T[0], T[1], 0);
    let gx = ti[0] - ox, gy = ti[1] - oy;
    const TR0 = this.trace || {};
    // The seen part runs along the dart (flights and shaft in a line): the dart's own line beats the usual angle.
    // Same length from the flights, along that line.
    if (TR0.ownAxis) {
      let mx = 0, my = 0; for (const p of blob) { mx += p % w; my += (p - p % w) / w; } mx /= blob.length; my /= blob.length;
      let sxx = 0, sxy = 0, syy = 0; for (const p of blob) { const x = p % w - mx, y = (p - p % w) / w - my; sxx += x * x; sxy += x * y; syy += y * y; }
      const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
      const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); let ax = Math.cos(th), ay = Math.sin(th);
      const mvx = gx - fx, mvy = gy - fy, Lg = Math.hypot(mvx, mvy);
      if (TR0.dbgHide) console.log('HIDE axis elong', Math.sqrt(l1 / Math.max(1e-6, l2)).toFixed(2), 'angle', (Math.acos(Math.abs(ax * mvx + ay * mvy) / Math.max(1e-6, Lg)) * 180 / Math.PI).toFixed(1));
      // the shaft's end: the blob's pixels reaching furthest towards the tip; the line from the back of the flights
      // through there is the dart's line (wide flights make the blob's own long axis unreliable)
      let sxE = 0, syE = 0, nE = 0; { const pr2 = blob.map(p => (p % w - fx) * mvx + ((p - p % w) / w - fy) * mvy), th2 = pr2.slice().sort((a2, b2) => b2 - a2)[Math.min(pr2.length - 1, Math.max(2, Math.round(pr2.length * 0.02)))];
        blob.forEach((p, i) => { if (pr2[i] >= th2) { sxE += p % w; syE += (p - p % w) / w; nE++; } }); }
      if (nE && TR0.shaftLine) { sxE /= nE; syE /= nE; const vx2 = sxE - fx, vy2 = syE - fy, l3 = Math.hypot(vx2, vy2);
        const cosB = l3 > 0 ? (vx2 * mvx + vy2 * mvy) / (l3 * Lg) : 0;
        if (TR0.dbgHide) console.log('HIDE shaft line', l3.toFixed(1), 'px long', (Math.acos(Math.min(1, cosB)) * 180 / Math.PI).toFixed(1), 'deg from the usual angle');
        if (l3 > Lg * (TR0.shaftMin || 0.25) && cosB > Math.cos((TR0.ownAxisDeg || 30) * Math.PI / 180)) { gx = fx + vx2 / l3 * Lg; gy = fy + vy2 / l3 * Lg; } }
      else if (Lg > 10 && l2 > 0 && Math.sqrt(l1 / l2) >= (TR0.ownAxisElong || 2.2)) {
        if (ax * mvx + ay * mvy < 0) { ax = -ax; ay = -ay; }
        const cosA = (ax * mvx + ay * mvy) / Lg;
        if (cosA > Math.cos((TR0.ownAxisDeg || 40) * Math.PI / 180)) {
          // flights end on that line: the blob's extreme against the direction of the tip
          let mn = Infinity; for (const p of blob) { const t = (p % w - mx) * ax + ((p - p % w) / w - my) * ay; if (t < mn) mn = t; }
          const sx = mx + ax * mn, sy = my + ay * mn; gx = sx + ax * Lg; gy = sy + ay * Lg;
          if (TR0.dbgHide) console.log('HIDE own axis', (Math.acos(Math.min(1, cosA)) * 180 / Math.PI).toFixed(1), 'deg from the usual angle');
          fx = sx; fy = sy;
        }
      }
    }
    // A hidden tip can only be where something hides it: behind a dart already in this turn. If the guess lands on board
    // that is in plain view, the tip is not there: take the nearest hidden place along the dart's line instead.
    const pv = this.prevTurn, TR = this.trace || {};
    if (pv && !TR.noHideCheck && !this._corrProbe) {
      const hh = g.roi.h, cov = (x, y) => { for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const X = Math.round(x) + i, Y = Math.round(y) + j; if (X >= 0 && Y >= 0 && X < w && Y < hh && pv[Y * w + X]) return true; } return false; };
      if (!cov(gx, gy)) {
        let vx = gx - fx, vy = gy - fy; const Lg = Math.hypot(vx, vy);
        if (Lg > 10) { vx /= Lg; vy /= Lg; let bestT = null;
          for (let t = Lg * 0.45; t <= Lg * 1.4; t += 0.5) if (cov(fx + vx * t, fy + vy * t) && (bestT == null || Math.abs(t - Lg) < Math.abs(bestT - Lg))) bestT = t;
          if (TR.dbgHide) console.log('HIDE guess in view; nearest hidden place at', bestT && (bestT / Lg).toFixed(2), 'of the guessed length');
          if (bestT != null) { gx = fx + vx * bestT; gy = fy + vy * bestT; } } }
    }
    return { x: gx, y: gy, how: 'hidden', far: { x: fx, y: fy } };
  };
  // A small picture of each detection: what changed (blue), the dart's line, where the tip was put
  Vision.prototype.snapshot = function (px, tip, fin, d) {
    if (typeof document === 'undefined' || !this.canvas.getContext) return;
    const g = this.geo, w = g.roi.w, P = (x, y) => this.toFrame(x, y);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const farP = fin.far || fin.axisFar || tip.far;
    const pts = [farP, fin, tip.raw || tip].map(p => P(p.x, p.y));
    for (let k = 0; k < px.length; k += 3) { const [u, v] = P(px[k] % w, (px[k] - px[k] % w) / w); pts.push([u, v]); }
    pts.forEach(([u, v]) => { x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v); });
    const pad = 24, side = Math.max(90, x1 - x0 + pad * 2, y1 - y0 + pad * 2), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const sx = Math.max(0, cx - side / 2), sy = Math.max(0, cy - side / 2), k = 240 / side;
    const c = this.snapCanvas || (this.snapCanvas = document.createElement('canvas')); c.width = 240; c.height = 240;
    const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, 240, 240);
    x.drawImage(this.canvas, sx, sy, side, side, 0, 0, 240, 240);
    const S = (u, v) => [(u - sx) * k, (v - sy) * k];
    x.fillStyle = 'rgba(121,184,247,.45)';
    for (let i = 0; i < px.length; i += 2) { const [u, v] = S(...P(px[i] % w, (px[i] - px[i] % w) / w)); x.fillRect(u - 1, v - 1, 2, 2); }
    const [fa, fb] = S(...P(farP.x, farP.y)), [ta, tb] = S(...P(fin.x, fin.y)), [ra, rb] = S(...P(tip.x, tip.y));
    x.strokeStyle = 'rgba(242,245,249,.8)'; x.lineWidth = 1.5; x.setLineDash([4, 4]); x.beginPath(); x.moveTo(fa, fb); x.lineTo(ta, tb); x.stroke(); x.setLineDash([]);
    x.fillStyle = '#F7A14A'; x.beginPath(); x.arc(ra, rb, 3.5, 0, 7); x.fill();
    if (fin.barrel) { const [ba, bb] = S(...P(fin.barrel.x, fin.barrel.y)); x.fillStyle = '#F2F5F9'; x.strokeStyle = '#222222'; x.lineWidth = 1; x.beginPath(); x.arc(ba, bb, 3.5, 0, 7); x.fill(); x.stroke(); }
    // the wires checked: where the calibration puts them (dashed) and where they really are (solid)
    for (const wv of fin.wires || []) {
      const [c0, c1] = wv.cal.map(q => S(...P(q[0], q[1]))), [r0, r1] = wv.real.map(q => S(...P(q[0], q[1])));
      x.lineWidth = 1.2; x.strokeStyle = 'rgba(242,245,249,.7)'; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(...c0); x.lineTo(...c1); x.stroke(); x.setLineDash([]);
      x.lineWidth = 1.5; x.strokeStyle = '#79B8F7'; x.beginPath(); x.moveTo(...r0); x.lineTo(...r1); x.stroke();
    }
    x.strokeStyle = '#6CCF97'; x.lineWidth = 2.5; x.beginPath(); x.arc(ta, tb, 7, 0, 7); x.stroke();
    const snap = { url: c.toDataURL('image/jpeg', 0.8), label: O.label(d), how: fin.how, wire: d.wire, seenMm: fin.seenMm, at: Date.now() };
    this.snaps = [snap].concat(this.snaps || []).slice(0, 8);
    this.emit('snap', snap);
  };
  function blend(dst, src) { for (let i = 0; i < dst.length; i++) dst[i] = (dst[i] * 7 + src[i]) >> 3; }

  const api = { measureBull, stdBull, orangeSat, refineCal, fineTunePts, normalDir, camModel, dartMask, roiFor, maskFor, grey, diff, blobs, tipOf, makeRef, align, warpRoi, fitAffine, autoCalibrate, ringClass, diffTol, diffTol3, changedAt, planes, pickCorners, trackPatch, shiftInto, Vision };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OcheVision = api;
})(typeof window !== 'undefined' ? window : this);
