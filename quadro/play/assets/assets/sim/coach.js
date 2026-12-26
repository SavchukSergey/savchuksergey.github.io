// The flight coach: reads the recording of a flight (replay.js) once it ends - a crash, a
// landing, a lesson completed - and says what to fly better, with what it measured. Rules, not
// guesses: each finding names a habit a flight instructor would point at (rocking the sticks,
// losing height in turns, jabbing the throttle, hard or sliding touchdowns) and the numbers
// behind it, and what the pilot was doing just before a crash.
//
// analyze(rec, ctx) -> [{id, at, n?, params}], at most MAX_TIPS, the most useful first.
//   rec: a Recorder's toJSON() (or {data, stride});
//   ctx: { from (s, attempt clock: the part of the flight to read), mode, lesson, end ('crash' |
//          'land' | 'done'), crashKind, power ('flat': the battery ran out, 'critical': it was
//          landing itself on a critical battery, 'motor': a motor failed; at the crash) }
// text(finding) -> the advice in the simulator's language (i18n.js, keys coach_*).
(function () {
  'use strict';
  const MAX_TIPS = 3;
  const DEG = 180 / Math.PI;

  // thresholds (sticks: -1..1, throttle 0..1; speeds m/s; times s)
  // (an episode: `flips` reversals in a row, each within `gap` of the last; it lasts while they go on)
  const WOBBLE = { side: 0.25, gap: 0.45, flips: 3, report: 2 };
  const PUMP = { step: 0.1, gap: 0.5, flips: 3, report: 2 };
  const SINK = { tilt: 25, minDur: 0.8, loss: 1.5, rate: 0.8, minThr: 0.15, report: 2, worst: 3 };
  const TOUCH = { hard: 1.2, drift: 1.0, minAir: 1 };
  const CRASH = { fall: 2.5, lowThr: 0.2, lowFast: 4, fast: 5, steer: 0.1, steerSpeed: 2 };
  const CLEAN_AIR = 15;
  // lessons whose point is what the rules would call mistakes (flips are a tilt and a sink)
  const TRICKS = ['acro_flip', 'acro_tricks'];

  /** The recording as per-sample arrays from time `from` (s) on. */
  function samples(rec, from) {
    const D = rec && Array.isArray(rec.data) ? rec.data : [];
    const S = rec && rec.stride ? rec.stride : 16;
    // (stored times are whole ms: the boundary is too, so float dust in `from` can't move it)
    const n = Math.floor(D.length / S), ms = Math.round((from || 0) * 1000);
    const out = { n: 0, t: [], x: [], y: [], z: [], tilt: [], roll: [], pitch: [], yaw: [], thr: [], ground: [], auto: [], vx: [], vy: [], vz: [] };
    for (let i = 0; i < n; i++) {
      const b = i * S;
      if (D[b] < ms) continue;
      const qx = D[b + 4] / 1e4, qy = D[b + 5] / 1e4, qz = D[b + 6] / 1e4, qw = D[b + 7] / 1e4;
      const norm = qx * qx + qy * qy + qz * qz + qw * qw || 1;
      const upY = 1 - 2 * (qx * qx + qz * qz) / norm; // the body's up axis, its vertical part
      const flags = S > 16 ? D[b + 16] : -1;
      out.t.push(D[b] / 1000); out.x.push(D[b + 1] / 100); out.y.push(D[b + 2] / 100); out.z.push(D[b + 3] / 100);
      out.tilt.push(Math.acos(Math.max(-1, Math.min(1, upY))) * DEG);
      out.roll.push(D[b + 8] / 1000); out.pitch.push(D[b + 9] / 1000); out.yaw.push(D[b + 10] / 1000); out.thr.push(D[b + 11] / 1000);
      out.ground.push(flags >= 0 ? (flags & 1) !== 0 : false);
      // the autopilot flying (Return-to-Home, failsafe): what it does is not the pilot's doing
      out.auto.push(flags >= 0 ? (((flags >> 1) & 3) !== 0 || (flags & 8) !== 0) : false);
    }
    out.n = out.t.length;
    // velocity over the segment ending at each sample (a respawn's jump, 1 ms: no motion)
    for (let i = 0; i < out.n; i++) {
      const j = i > 0 ? i - 1 : i, dt = out.t[i] - out.t[j];
      const ok = dt >= 0.01;
      out.vx.push(ok ? (out.x[i] - out.x[j]) / dt : 0);
      out.vy.push(ok ? (out.y[i] - out.y[j]) / dt : 0);
      out.vz.push(ok ? (out.z[i] - out.z[j]) / dt : 0);
    }
    return out;
  }

  /** Time spent off the ground in the samples. */
  function airTime(s) {
    let a = 0;
    for (let i = 1; i < s.n; i++) if (!s.ground[i] && !s.ground[i - 1]) a += s.t[i] - s.t[i - 1];
    return a;
  }

  /** Counts episodes of quick reversals: at(t) for each reversal; eps: when each episode began. */
  function flipper(k) {
    let last = -1e9, run = 0, on = false;
    const eps = [];
    return {
      eps,
      at(t) {
        if (t - last < k.gap) run++; else { run = 1; on = false; }
        last = t;
        if (run >= k.flips && !on) { on = true; eps.push(t); }
      },
      stop() { run = 0; on = false; last = -1e9; },
    };
  }

  /** Quick back-and-forth swings of a stick (over-correcting): episodes of `flips` reversals,
   *  each within `gap` of the last, from one side past the centre to the other. */
  function wobbles(s, axis) {
    const v = s[axis];
    let side = 0;
    const flip = flipper(WOBBLE), eps = flip.eps;
    for (let i = 0; i < s.n; i++) {
      if (s.ground[i] || s.auto[i]) { side = 0; flip.stop(); continue; }
      const now = v[i] > WOBBLE.side ? 1 : v[i] < -WOBBLE.side ? -1 : side;
      if (side !== 0 && now !== side) {
        flip.at(s.t[i]);
      }
      side = now;
    }
    return eps;
  }

  /** The throttle jabbed up and down: reversals of at least `step` within `gap` of each other. */
  function pumps(s) {
    // a zigzag: dir is the way the stick is going (0: not yet), ext the furthest it went that way
    let dir = 0, ext = s.n ? s.thr[0] : 0;
    const flip = flipper(PUMP), eps = flip.eps;
    for (let i = 0; i < s.n; i++) {
      const v = s.thr[i];
      if (s.ground[i] || s.auto[i]) { dir = 0; flip.stop(); ext = v; continue; }
      if (dir === 0) {
        if (Math.abs(v - ext) >= PUMP.step) { dir = Math.sign(v - ext); ext = v; }
        continue;
      }
      if ((v - ext) * dir > 0) { ext = v; continue; } // further the same way
      if (Math.abs(v - ext) < PUMP.step) continue;
      // turned back
      flip.at(s.t[i]);
      dir = -dir; ext = v;
    }
    return eps;
  }

  /** Height lost while banked (a tilted drone lifts less): [{at, loss}] per stretch of tilt. */
  function sinks(s) {
    const out = [];
    let a = -1;
    const close = (end) => {
      const dur = s.t[end] - s.t[a];
      let lo = s.y[a], thr = 0;
      for (let k = a; k <= end; k++) { lo = Math.min(lo, s.y[k]); thr += s.thr[k]; }
      thr /= end - a + 1;
      const loss = s.y[a] - lo;
      if (dur >= SINK.minDur && loss >= SINK.loss && loss / dur >= SINK.rate && thr >= SINK.minThr) out.push({ at: s.t[a], loss });
    };
    for (let i = 0; i < s.n; i++) {
      const tilted = s.tilt[i] > SINK.tilt && !s.ground[i] && !s.auto[i];
      if (tilted && a < 0) a = i;
      else if (!tilted && a >= 0) { close(i - 1); a = -1; }
    }
    if (a >= 0 && s.n - 1 > a) close(s.n - 1);
    return out;
  }

  /** Touchdowns after a flight: [{at, vy, hs}] (the speeds just before the contact). */
  function touchdowns(s, end) {
    const out = [];
    let air = 0;
    for (let i = 1; i < s.n; i++) {
      if (!s.ground[i]) { if (!s.ground[i - 1]) air += s.t[i] - s.t[i - 1]; continue; }
      if (s.ground[i - 1]) continue;
      // contact: the speed the drone came in with, before the ground stopped it
      const j = i - 1;
      // a jump (a respawn: the hit pose, then the fresh drone on the pad 1 ms later) is no touchdown
      if (s.t[i] - s.t[j] < 0.01) { air = 0; continue; }
      const auto = s.auto[j];
      const last = end === 'crash' && s.t[s.n - 1] - s.t[i] < 0.3; // the crash itself (rated below)
      if (air >= TOUCH.minAir && !auto && !last) out.push({ at: s.t[i], vy: -s.vy[j], hs: Math.hypot(s.vx[j], s.vz[j]) });
      air = 0;
    }
    return out;
  }

  const GROUND_HITS = ['crashHit_ground', 'crashHit_deck', 'crashHit_roof', 'crashWater', 'crashFlipped', 'crashSkid'];
  const OBSTACLES = ['crashTree', 'crashBuilding', 'crashGate', 'crashHit_gate', 'crashSlope', 'crashTreeTop', 'crashWire', 'crashPylon', 'crashScrape'];

  /** What the pilot did in the last moments before a crash. */
  function crashCause(s, ctx) {
    if (s.n < 3) return [];
    const i = s.n - 1, at = s.t[i];
    // no power, or the drone landing itself: the sticks could not have saved it, the battery was the mistake
    if (ctx.power === 'flat') return [{ id: 'crashBattery', at, params: {} }];
    if (ctx.power === 'critical') return [{ id: 'crashBatteryLand', at, params: {} }];
    if (ctx.power === 'motor') return [];
    // the autopilot was flying in the last second: the pilot did not lead it there
    for (let k = i; k >= 0 && at - s.t[k] <= 1; k--) if (s.auto[k]) return [];
    // the speed coming in: the fastest of the last 0.3 s (the final sample is the stop itself)
    let vy = 0, hs = 0, v = 0;
    for (let k = i; k >= 0 && at - s.t[k] <= 0.3; k--) {
      vy = Math.min(vy, s.vy[k]);
      const h = Math.hypot(s.vx[k], s.vz[k]);
      hs = Math.max(hs, h); v = Math.max(v, Math.hypot(h, s.vy[k]));
    }
    // the sticks over the last second
    let thr = 0, m = 0, lo = [1, 1, 1], hi = [-1, -1, -1];
    for (let k = i; k >= 0 && at - s.t[k] <= 1; k--) {
      thr += s.thr[k]; m++;
      [s.roll[k], s.pitch[k], s.yaw[k]].forEach((x, a) => { lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); });
    }
    thr /= m;
    const kind = ctx.crashKind || '';
    const f = (x) => +x.toFixed(1);
    if (GROUND_HITS.includes(kind) && -vy >= CRASH.fall) {
      if (thr < CRASH.lowThr && ctx.mode !== 'beginner') return [{ id: 'crashFall', at, params: { v: f(-vy) } }];
      if (hs >= CRASH.lowFast) return [{ id: 'crashLowFast', at, params: { v: f(hs) } }];
      return [{ id: 'crashSink', at, params: { v: f(-vy) } }];
    }
    if (OBSTACLES.includes(kind)) {
      const still = hi.every((h, a) => h - lo[a] < CRASH.steer);
      if (still && v >= CRASH.steerSpeed && m >= 10) return [{ id: 'crashNoSteer', at, params: { v: f(v) } }];
      if (v >= CRASH.fast) return [{ id: 'crashFast', at, params: { v: f(v) } }];
    }
    return [];
  }

  function analyze(rec, ctx = {}) {
    const s = samples(rec, ctx.from);
    if (s.n < 2) return [];
    const mode = ctx.mode || 'angle', tricks = TRICKS.includes(ctx.lesson) || /^practice_/.test(ctx.lesson || '');
    const found = [];
    if (ctx.end === 'crash') for (const c of crashCause(s, ctx)) found.push(Object.assign(c, { w: 10 }));

    // landings
    const td = touchdowns(s, ctx.end);
    const hard = td.filter((x) => x.vy > TOUCH.hard), drift = td.filter((x) => x.vy <= TOUCH.hard && x.hs > TOUCH.drift);
    if (hard.length) {
      const worst = hard.reduce((a, b) => (b.vy > a.vy ? b : a));
      found.push({ id: 'hardLanding', at: worst.at, params: { v: +worst.vy.toFixed(1) }, w: 3 + hard.length });
    }
    if (drift.length) {
      const worst = drift.reduce((a, b) => (b.hs > a.hs ? b : a));
      found.push({ id: 'driftLanding', at: worst.at, params: { v: +worst.hs.toFixed(1) }, w: 2 + drift.length });
    }

    if (!tricks) {
      // over-correcting: the axis it happened on most
      const r = wobbles(s, 'roll'), p = wobbles(s, 'pitch');
      const eps = r.length >= p.length ? r : p;
      if (eps.length >= WOBBLE.report) {
        found.push({ id: 'overcorrect', at: eps[0], n: eps.length, params: { axis: window.QI18n.t(eps === r ? 'coach_axisRoll' : 'coach_axisPitch') }, w: 2 + eps.length * 0.5 });
      }
      // height lost in turns: GPS mode holds the height itself
      if (mode !== 'beginner') {
        const sk = sinks(s), worst = sk.reduce((a, b) => (!a || b.loss > a.loss ? b : a), null);
        if (worst && (sk.length >= SINK.report || worst.loss >= SINK.worst)) {
          found.push({ id: 'turnSink', at: worst.at, n: sk.length, params: { h: +worst.loss.toFixed(1) }, w: 2 + sk.length * 0.5 });
        }
      }
    }
    // the throttle stick is a climb rate in GPS mode, held at the centre: no jabs to speak of
    if (mode !== 'beginner') {
      const pm = pumps(s);
      if (pm.length >= PUMP.report) found.push({ id: 'throttlePump', at: pm[0], n: pm.length, params: {}, w: 1 + pm.length * 0.5 });
    }

    found.sort((a, b) => b.w - a.w);
    const tips = found.slice(0, MAX_TIPS).map(({ w, ...f }) => f);
    // nothing to say after a good flight: say that
    // (not after a crash, nor a run that lost a drone on the way: target hunt flies on after one)
    if (!tips.length && ctx.end !== 'crash' && !ctx.crashed && airTime(s) >= CLEAN_AIR) tips.push({ id: 'clean', at: s.t[s.n - 1], params: {} });
    return tips;
  }

  /** The advice in the simulator's language. */
  function text(f) {
    const I = window.QI18n, key = 'coach_' + f.id;
    return f.n != null ? I.plural(key, f.n, f.params) : I.t(key, f.params);
  }

  window.QCoach = { analyze, text, samples, MAX_TIPS };
})();
