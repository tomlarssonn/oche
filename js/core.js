/* Oche core: board geometry, homography, game engines, stats.
   Pure logic, no DOM. Works in the browser (window.Oche) and in Node (module.exports). */
(function (root) {
  'use strict';

  /* ---------- Board geometry (millimetres, standard steel-tip board) ---------- */
  const R = { bull: 6.35, outer: 15.9, tripleIn: 99, tripleOut: 107, doubleIn: 162, doubleOut: 170, board: 225.5 };
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

  // Board coordinates: x to the right, y up, origin at the bull centre.
  function segAt(x, y) {
    const a = Math.atan2(y, x) * 180 / Math.PI;          // 0 = right (6), 90 = top (20)
    const cw = ((90 - a) + 9 + 720) % 360;               // clockwise from the top, shifted half a segment
    return ORDER[Math.floor(cw / 18) % 20];
  }
  function scoreAt(x, y) {
    const r = Math.hypot(x, y);
    if (r <= R.bull) return dart(25, 2);
    if (r <= R.outer) return dart(25, 1);
    if (r > R.doubleOut) return dart(0, 0);
    const s = segAt(x, y);
    if (r >= R.doubleIn) return dart(s, 2);
    if (r >= R.tripleIn && r <= R.tripleOut) return dart(s, 3);
    return dart(s, 1);
  }
  function dart(seg, mult) {
    return { seg, mult, value: seg * mult };
  }
  function label(d) {
    if (!d || d.mult === 0) return 'Miss';
    if (d.seg === 25) return d.mult === 2 ? 'Bull' : '25';
    return (d.mult === 3 ? 'T' : d.mult === 2 ? 'D' : 'S') + d.seg;
  }
  // Angle (degrees, board coords) of the centre of a segment number
  function segAngle(n) { const i = ORDER.indexOf(n); return 90 - i * 18; }
  // A representative board point for a dart typed in without a position (for drawing)
  function pointFor(d) {
    if (!d || d.mult === 0) return null;
    if (d.seg === 25) return d.mult === 2 ? { x: 0, y: 0 } : { x: 0, y: -11 };
    const r = d.mult === 3 ? 103 : d.mult === 2 ? 166 : 135;
    const a = segAngle(d.seg) * Math.PI / 180;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  }

  /* ---------- Homography ---------- */
  // Solve A x = b (n x n) with partial pivoting.
  function solve(A, b) {
    const n = b.length, M = A.map((row, i) => row.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((row, i) => row[n] / row[i]);
  }
  // 3x3 homography (row-major array of 9) mapping src[i] -> dst[i], 4 points.
  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return h ? h.concat([1]) : null;
  }
  function apply(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }
  function invert(H) {
    const [a, b, c, d, e, f, g, h, i] = H;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    const m = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
    return m.map(v => v / det);
  }
  // Calibration targets: outer edge of the double ring at the centre of 20, 6, 3 and 11.
  const CAL_TARGETS = [[0, 170], [170, 0], [0, -170], [-170, 0]];
  const CAL_NAMES = ['20', '6', '3', '11'];

  /* ---------- Checkout hints ---------- */
  const SINGLE_DARTS = (() => {
    const l = [];
    for (let n = 20; n >= 1; n--) l.push(dart(n, 3));
    l.push(dart(25, 2), dart(25, 1));
    for (let n = 20; n >= 1; n--) l.push(dart(n, 1));
    for (let n = 20; n >= 1; n--) l.push(dart(n, 2));
    return l;
  })();
  const DOUBLE_PREF = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1, 25].map(n => dart(n, 2));
  function setupDart(v) {            // best single dart to leave a finish: singles first, then bull, trebles, doubles
    if (v >= 1 && v <= 20) return dart(v, 1);
    if (v === 25) return dart(25, 1);
    if (v === 50) return dart(25, 2);
    for (const d of SINGLE_DARTS) if (d.value === v) return d;
    return null;
  }
  // Recommended route to finish from rem with the darts left: every combination of aimed darts is tried and the
  // easiest one wins: fewest darts, then a good finishing double (D20, D16 … bull last), then setup darts that are
  // big targets (singles before trebles, T20/T19 before small trebles, bull only when needed).
  const ALL_TARGETS = (() => { const l = []; for (let n = 1; n <= 20; n++) for (let m = 1; m <= 3; m++) l.push(dart(n, m)); l.push(dart(25, 1), dart(25, 2)); return l; })();
  const TREB_RANK = [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  function setupCost(d, last) {
    if (d.seg === 25) return d.mult === 2 ? 40 : 45;
    if (d.mult === 1) return last ? 0 : 2 + (20 - d.seg) * 0.05;     // a single: the big, easy part of the bed
    if (d.mult === 3) return 6 + TREB_RANK.indexOf(d.seg) * 2.5;
    return 30;                                                         // a double as a setup dart: avoid
  }
  function finishCost(d, doubleOut) {
    if (doubleOut) { const i = DOUBLE_PREF.findIndex(x => x.seg === d.seg && x.mult === d.mult); return i < 0 ? null : i * 2.5; }
    if (d.mult === 1) return d.seg === 25 ? 30 : 0;
    if (d.mult === 3) return 8 + TREB_RANK.indexOf(d.seg) * 1.5;
    return d.seg === 25 ? 40 : 12;
  }
  const coCache = {};
  function checkout(rem, darts, doubleOut) {
    if (rem < (doubleOut ? 2 : 1) || rem > 170 || darts < 1) return null;
    const key = rem + ':' + darts + ':' + (doubleOut ? 1 : 0);
    if (key in coCache) return coCache[key];
    let best = null, bestC = Infinity;
    const finals = ALL_TARGETS.map(d => [d, finishCost(d, doubleOut)]).filter(x => x[1] != null);
    const go = (left, route, cost) => {
      for (const [f, fc] of finals) if (f.value === left) { const c = route.length * 1000 + cost + fc; if (c < bestC) { bestC = c; best = route.concat([f]); } }
      if (route.length + 1 >= darts) return;
      for (const d of ALL_TARGETS) {
        const l2 = left - d.value; if (l2 < (doubleOut ? 2 : 1)) continue;
        if ((route.length + 1) * 1000 + cost >= bestC) continue;
        go(l2, route.concat([d]), cost + setupCost(d, false));
      }
    };
    go(rem, [], 0);
    // throw order: trebles first (big ones first), then the bull, then singles; the finishing dart stays last
    const ord = d => d.mult === 3 ? TREB_RANK.indexOf(d.seg) : d.seg === 25 ? 30 : 40 + (20 - d.seg);
    if (best && best.length > 1) best = best.slice(0, -1).sort((a, b) => ord(a) - ord(b)).concat(best.slice(-1));
    return (coCache[key] = best);
  }

  /* ---------- Game engines (state is derived by replaying the dart log) ---------- */
  // game = { id, type:'x01'|'atc'|'killer', opts, players:[{id,name}], order:[playerIndex...], darts:[{seg,mult,value,x?,y?,src}], turnEnds:[dartIndex...], numbers? }
  // turnEnds: indexes in the dart log after which a turn was ended early (e.g. a dart missed the board and the darts were pulled).

  function newPlayerStats() {
    return { darts: 0, points: 0, f9Points: 0, f9Darts: 0, n180: 0, n140: 0, n100: 0, coAttempts: 0, coHits: 0, highCo: 0, bestLeg: 0, legsWon: 0, setsWon: 0, visits: [], hits: 0, lifeTaken: 0 };
  }

  function replay(game) {
    const T = game.type;
    if (T === 'x01') return replayX01(game);
    if (T === 'atc') return replayATC(game);
    if (T === 'killer') return replayKiller(game);
    if (T === 'prec') return replayPrecision(game);
    throw new Error('Unknown game ' + T);
  }

  function turnBase(game) {
    const n = game.order.length;
    return {
      n, cur: 0, turn: [], turnStart: 0, over: false, winner: null, events: [],
      stats: game.order.map(() => newPlayerStats())
    };
  }
  const forcedEnd = (game, i) => (game.turnEnds || []).indexOf(i) !== -1;

  /* X01 */
  function replayX01(game) {
    const o = game.opts, S = turnBase(game), n = S.n;
    const start = o.start || 501;
    S.rem = Array(n).fill(start); S.opened = Array(n).fill(!o.doubleIn);
    S.legs = Array(n).fill(0); S.sets = Array(n).fill(0);
    S.legNo = 0; S.legDarts = Array(n).fill(0); S.legVisits = Array(n).fill(0);
    S.legStarter = 0; S.cur = 0; S.turnStart = start; S.legLog = [];
    let turnPts = 0;

    const endTurn = (bust) => {
      const p = S.cur, st = S.stats[p];
      const pts = bust ? 0 : turnPts;
      st.points += pts; st.visits.push(pts);
      if (S.legVisits[p] < 3) { st.f9Points += pts; st.f9Darts += S.turn.length; }
      S.legVisits[p]++;
      if (pts === 180) st.n180++; else if (pts >= 140) st.n140++; else if (pts >= 100) st.n100++;
      S.lastTurn = { player: p, darts: S.turn.slice(), total: pts, bust };
      S.turn = []; turnPts = 0;
      S.cur = (S.cur + 1) % n; S.turnStart = S.rem[S.cur];
    };

    game.darts.forEach((d, i) => {
      if (S.over) return;
      const p = S.cur, st = S.stats[p];
      S.turn.push(d); st.darts++; S.legDarts[p]++;
      let value = d.value;
      const isDbl = d.mult === 2;
      if (!S.opened[p]) { if (isDbl) S.opened[p] = true; else value = 0; }
      const before = S.rem[p];
      if (o.doubleOut && (before <= 40 && before % 2 === 0 || before === 50)) st.coAttempts++;
      const after = before - value;
      const bust = after < 0 || (o.doubleOut && after === 1) || (after === 0 && o.doubleOut && !isDbl);
      if (bust) {
        S.rem[p] = S.turnStart; S.events.push({ i, type: 'bust', player: p });
        turnPts = 0; endTurn(true); return;
      }
      S.rem[p] = after; turnPts += value;
      if (after === 0) {
        // Leg won
        const co = turnPts;
        if (o.doubleOut) st.coHits++;
        st.highCo = Math.max(st.highCo, co);
        st.bestLeg = st.bestLeg ? Math.min(st.bestLeg, S.legDarts[p]) : S.legDarts[p];
        st.legsWon++;
        S.legs[p]++;
        S.legLog.push({ leg: S.legNo, winner: p, darts: S.legDarts[p], checkout: co });
        let ev = { i, type: 'leg', player: p, checkout: co, darts: S.legDarts[p] };
        endTurn(false);
        if (S.legs[p] >= (o.legs || 1)) {
          if (o.sets) {
            S.sets[p]++; st.setsWon++; S.legs = Array(n).fill(0); ev.type = 'set';
            if (S.sets[p] >= o.sets) { S.over = true; S.winner = p; ev.type = 'match'; }
          } else { S.over = true; S.winner = p; ev.type = 'match'; }
        }
        S.events.push(ev);
        if (!S.over) {
          S.legNo++; S.rem = Array(n).fill(start); S.opened = Array(n).fill(!o.doubleIn);
          S.legDarts = Array(n).fill(0); S.legVisits = Array(n).fill(0);
          S.legStarter = S.legNo % n; S.cur = S.legStarter; S.turnStart = start;
        }
        return;
      }
      if (S.turn.length === 3 || forcedEnd(game, i)) endTurn(false);
    });
    S.hint = (!S.over && S.opened[S.cur]) ? checkout(S.rem[S.cur], 3 - S.turn.length, !!o.doubleOut) : null;
    return S;
  }

  /* Around the Clock: 1-20, then the bull if chosen */
  function replayATC(game) {
    const o = game.opts, S = turnBase(game), n = S.n;
    const seq = []; for (let k = 1; k <= 20; k++) seq.push(k); if (o.bull) seq.push(25);
    S.seq = seq; S.pos = Array(n).fill(0);
    game.darts.forEach((d, i) => {
      if (S.over) return;
      const p = S.cur, st = S.stats[p];
      S.turn.push(d); st.darts++;
      const target = seq[S.pos[p]];
      if (d.seg === target && d.mult > 0) {
        st.hits++;
        const step = (o.skip && target !== 25) ? d.mult : 1;
        S.pos[p] = Math.min(seq.length, S.pos[p] + step);
        if (S.pos[p] >= seq.length) { S.over = true; S.winner = p; S.events.push({ i, type: 'match', player: p }); }
      }
      if (S.over || S.turn.length === 3 || forcedEnd(game, i)) {
        S.lastTurn = { player: p, darts: S.turn.slice() }; S.turn = []; if (!S.over) S.cur = (S.cur + 1) % n;
      }
    });
    S.target = S.over ? null : seq[S.pos[S.cur]];
    return S;
  }

  /* Killer.
     Start rule (opts.start): 'double' = hit your own double once to become a killer;
                              'count'  = hit your own number to count up to your lives (single 1, double 2, treble 3).
     Taking lives (opts.hit):  'd' doubles only, 'dt' doubles and trebles (1 life each), 'any' any hit on the number
                              (single 1, double 2, treble 3). Older games stored opts.trebles instead of opts.hit. */
  function replayKiller(game) {
    const o = game.opts, S = turnBase(game), n = S.n;
    const lives = o.lives || 3, start = o.start || 'double', hit = o.hit || (o.trebles ? 'dt' : 'd');
    S.lives = Array(n).fill(lives); S.killer = Array(n).fill(false); S.out = Array(n).fill(false);
    S.progress = Array(n).fill(0); S.need = lives; S.startRule = start; S.hitRule = hit;
    S.numbers = game.numbers.slice();
    const takes = (d) => hit === 'any' ? d.mult >= 1 : hit === 'dt' ? d.mult >= 2 : d.mult === 2;
    const amount = (d) => hit === 'any' ? d.mult : 1;
    const alive = () => S.out.map((x, k) => x ? -1 : k).filter(k => k >= 0);
    const next = (from) => { for (let k = 1; k <= n; k++) { const q = (from + k) % n; if (!S.out[q]) return q; } return from; };
    game.darts.forEach((d, i) => {
      if (S.over) return;
      const p = S.cur, st = S.stats[p];
      S.turn.push(d); st.darts++;
      const owner = d.mult > 0 && d.seg !== 25 ? S.numbers.indexOf(d.seg) : -1;
      if (owner === p) {
        if (!S.killer[p]) {
          if (start === 'count') {
            S.progress[p] = Math.min(lives, S.progress[p] + d.mult); st.hits++;
            if (S.progress[p] >= lives) { S.killer[p] = true; S.events.push({ i, type: 'killer', player: p }); }
            else S.events.push({ i, type: 'progress', player: p, n: S.progress[p] });
          } else if (d.mult === 2) { S.killer[p] = true; S.progress[p] = lives; st.hits++; S.events.push({ i, type: 'killer', player: p }); }
        } else if (o.ownHurts && takes(d)) { S.lives[p] -= amount(d); S.events.push({ i, type: 'life', player: p, by: p }); }
      } else if (owner >= 0 && S.killer[p] && !S.out[owner] && takes(d)) {
        const a = Math.min(amount(d), Math.max(0, S.lives[owner]));
        S.lives[owner] -= amount(d); st.lifeTaken += a; st.hits++;
        S.events.push({ i, type: 'life', player: owner, by: p, n: amount(d) });
      }
      S.lives.forEach((l, k) => { if (l <= 0 && !S.out[k]) { S.out[k] = true; S.events.push({ i, type: 'out', player: k }); } });
      const al = alive();
      if (al.length <= 1 && !S.over) { S.over = true; S.winner = al.length ? al[0] : p; S.events.push({ i, type: 'match', player: S.winner }); }
      if (S.over || S.turn.length === 3 || forcedEnd(game, i) || S.out[p]) {
        S.lastTurn = { player: p, darts: S.turn.slice() }; S.turn = []; if (!S.over) S.cur = next(p);
      }
    });
    return S;
  }

  /* Killer numbers thrown with the other hand: each player throws until they hit a free number (1-20).
     throws: [{player, seg}] in order. Returns {done, numbers, thrower, last} */
  /* Precision: every round a random target (treble, double or the bull); each player throws 3 darts at it and the
     closest one counts: 0 mm if it is inside the target, otherwise the distance from the target's centre. A dart off
     the board (or a Miss) counts PREC_MISS mm. Lowest total after all rounds wins. opts.targets holds the targets. */
  const PREC_MISS = 100;
  function precTargets(kinds, n, rnd) {
    rnd = rnd || Math.random;
    if (!kinds || (!kinds.t && !kinds.d && !kinds.b)) kinds = { t: 1, d: 1, b: 1 };
    // weight the kinds evenly, whatever their number of targets
    const ks = ['t', 'd', 'b'].filter(k => kinds[k]); const out = [];
    for (let i = 0; i < n; i++) {
      let t; do {
        const k = ks[Math.floor(rnd() * ks.length)];
        t = k === 'b' ? dart(25, 2) : dart(1 + Math.floor(rnd() * 20), k === 't' ? 3 : 2);
      } while (out.length && label(out[out.length - 1]) === label(t) && !(ks.length === 1 && ks[0] === 'b'));   // no same target twice in a row (bull only: it has to repeat)
      out.push({ seg: t.seg, mult: t.mult });
    }
    return out;
  }
  function targetCentre(t) {
    if (t.seg === 25) return { x: 0, y: 0 };
    const r = t.mult === 3 ? (R.tripleIn + R.tripleOut) / 2 : (R.doubleIn + R.doubleOut) / 2, a = segAngle(t.seg) * Math.PI / 180;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  }
  function precDist(d, t) {
    // no position (the Miss button) or outside the board itself = PREC_MISS; a dart in the number ring outside the
    // doubles scores nothing in other games but is on the board, so it is measured
    if (!d || d.x == null || Math.hypot(d.x, d.y) > R.board) return { dist: PREC_MISS, hit: false };
    if (d.seg === t.seg && d.mult === t.mult) return { dist: 0, hit: true };
    const c = targetCentre(t);
    return { dist: Math.min(PREC_MISS, Math.hypot(d.x - c.x, d.y - c.y)), hit: false };
  }
  function replayPrecision(game) {
    const o = game.opts || {}, S = turnBase(game), n = S.n, T = o.targets || [];
    S.rounds = T.length; S.round = 0; S.total = Array(n).fill(0); S.hits = Array(n).fill(0);
    S.results = T.map(() => Array(n).fill(null));    // per round, per player: { dist, hit, dart }
    S.best = Array(n).fill(null); S.dartRes = [];   // per dart in the log: { dist, hit }
    let bestNow = null;
    const endTurn = (i) => {
      const p = S.cur, r = S.round, res = bestNow || { dist: PREC_MISS, hit: false, dart: -1 };
      S.results[r][p] = res; S.total[p] += res.dist; if (res.hit) S.hits[p]++;
      S.best[p] = S.best[p] == null ? res.dist : Math.min(S.best[p], res.dist);
      S.stats[p].visits.push(res.dist);
      S.events.push({ i, type: 'prec', player: p, round: r, dist: res.dist, hit: res.hit });
      S.lastTurn = { player: p, darts: S.turn.slice(), dist: res.dist, hit: res.hit };
      S.turn = []; bestNow = null;
      S.cur = (S.cur + 1) % n;
      if (S.cur === 0) {
        S.round++;
        if (S.round >= S.rounds) {
          S.over = true;
          // lowest total wins; a tie goes to more hits, then the better best round
          let w = 0; for (let k = 1; k < n; k++) {
            const a = S.total[k], b = S.total[w];
            if (a < b - 0.05 || (Math.abs(a - b) <= 0.05 && (S.hits[k] > S.hits[w] || (S.hits[k] === S.hits[w] && S.best[k] < S.best[w])))) w = k;
          }
          S.winner = w; S.events.push({ i, type: 'match', player: w });
        }
      }
    };
    game.darts.forEach((d, i) => {
      if (S.over || S.round >= S.rounds) return;
      const p = S.cur, st = S.stats[p], t = T[S.round];
      S.turn.push(d); st.darts++;
      const r = precDist(d, t); r.dart = S.turn.length - 1; S.dartRes[i] = r;
      if (!bestNow || r.dist < bestNow.dist) bestNow = r;
      // a hit is 0 mm and can't be beaten, so (in games made from 0.10.29 on) the turn ends there
      if (S.turn.length === 3 || (r.hit && o.hitEnds) || forcedEnd(game, i)) endTurn(i);
    });
    S.target = S.over ? null : T[S.round] || null;
    S.turnBest = bestNow;
    return S;
  }

  function numberThrow(nPlayers, throws) {
    const numbers = Array(nPlayers).fill(null); let k = 0, last = null;
    for (const t of throws) {
      if (k >= nPlayers) break;
      const ok = t.seg >= 1 && t.seg <= 20 && !numbers.includes(t.seg);
      last = { player: k, seg: t.seg, ok, reason: ok ? null : (t.seg >= 1 && t.seg <= 20 ? 'taken' : t.seg === 25 ? 'bull' : 'miss') };
      if (ok) { numbers[k] = t.seg; k++; }
    }
    return { done: k >= nPlayers, numbers, thrower: k < nPlayers ? k : null, last };
  }

  // Darts left in the current turn (the turn may have ended early on a bust or a forced end).
  function dartsLeft(S) { return S.over ? 0 : 3 - S.turn.length; }

  /* ---------- Bull-off ---------- */
  // throws: [{player, dist}], players: [index...]. Returns {done, next, order} where order is players sorted by distance.
  function bullOff(players, throws) {
    let round = players.slice(), done = [], idx = 0;
    const rounds = [];
    let cur = [];
    for (const t of throws) { cur.push(t); if (cur.length === round.length) { rounds.push(cur); cur = []; const r = rounds[rounds.length - 1];
        const best = Math.min(...r.map(x => x.dist));
        const tied = r.filter(x => Math.abs(x.dist - best) < 0.5);
        if (tied.length > 1) round = tied.map(x => x.player); else round = null;
        if (!round) break; } }
    const last = rounds[rounds.length - 1];
    if (rounds.length && !round) {
      // Order: winner first, then everyone else by their first-round distance
      const first = rounds[0].slice().sort((a, b) => a.dist - b.dist).map(x => x.player);
      const win = last.slice().sort((a, b) => a.dist - b.dist)[0].player;
      return { done: true, winner: win, order: [win].concat(first.filter(p => p !== win)), rounds };
    }
    idx = cur.length;
    return { done: false, thrower: round[idx], round, tie: rounds.length > 0, rounds, pending: cur };
  }

  /* ---------- Aggregate stats for a finished or running game ---------- */
  function summary(game, S) {
    S = S || replay(game);
    return game.order.map((pi, k) => {
      const st = S.stats[k], pl = game.players[pi];
      const o = { id: pl.id, name: pl.name, darts: st.darts, won: S.winner === k };
      if (game.type === 'x01') Object.assign(o, {
        avg: st.darts ? st.points / st.darts * 3 : 0, f9: st.f9Darts ? st.f9Points / st.f9Darts * 3 : 0,
        points: st.points, co: st.coAttempts ? st.coHits / st.coAttempts * 100 : null, coHits: st.coHits, coAttempts: st.coAttempts,
        highCo: st.highCo, n180: st.n180, n140: st.n140, n100: st.n100, bestLeg: st.bestLeg, legs: st.legsWon, sets: st.setsWon
      });
      if (game.type === 'atc') Object.assign(o, { hits: st.hits, rate: st.darts ? st.hits / st.darts * 100 : 0, pos: S.pos[k] });
      if (game.type === 'prec') Object.assign(o, { total: S.total[k], avg: S.stats[k].visits.length ? S.total[k] / S.stats[k].visits.length : 0, best: S.best[k], hits: S.hits[k], rounds: S.stats[k].visits.length });
      if (game.type === 'killer') Object.assign(o, { taken: st.lifeTaken, lives: S.lives[k], number: S.numbers[k], killer: S.killer[k] });
      return o;
    });
  }

  const api = { R, ORDER, segAt, scoreAt, dart, label, pointFor, segAngle, homography, apply, invert, solve, CAL_TARGETS, CAL_NAMES,
    checkout, replay, dartsLeft, bullOff, numberThrow, summary, precTargets, precDist, targetCentre, PREC_MISS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Oche = api;
})(typeof window !== 'undefined' ? window : this);
