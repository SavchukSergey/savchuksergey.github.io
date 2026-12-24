// Trick demonstrations for the tricks explainer: each trick is a short script of stick inputs,
// flown by the real 5" quad's physics (drone.js, Acro mode, calm air, high over flat ground) and
// recorded like any flight (replay.js), so the picture moves as a real drone does and the sticks
// shown are the ones that fly it. Every demo is checked to be recognised as its trick by the same
// detector that names the tricks in flight (lessons.js TrickDetector; test/sim/tricks.test.mjs).
//
// DEMOS[id].phases: [{ s: seconds, step: the explanation's step (0-based), roll, pitch, yaw
//   (-1..1; pitch > 0 = nose down), thr (0..1) }]. A phase's sticks are reached over its first
//   RAMP s from the last phase's, as a thumb moves them, not in a jump.
// fly(id) -> { rec, steps: [{ from, to }] (s, per step), keys: [s] (poses to draw along the path),
//   duration } or null for an unknown id.
(function () {
  'use strict';
  const RAMP = 0.08, H = 1 / 500, SAMPLE = 1 / 60;
  const RATES = { center: 200, max: 670, expo: 0 }; // the trainer's "freestyle" feel: 670 deg/s at full stick
  const ALT = 60; // m: where every demo starts (the dive needs the room)

  // (found by search: each is the cleanest script the detector accepts; see test/sim/tricks.test.mjs)
  const RUNUP = [{ s: 0.18, step: 0, pitch: 0.6, thr: 0.5 }, { s: 1.6, step: 0, thr: 0.45 }]; // ~45 deg nose down, 15 m/s
  const DEMOS = {
    powerloop: {
      phases: [
        ...RUNUP,
        { s: 1.1, step: 1, pitch: -0.45, thr: 1 },    // pull back and full throttle: the nose comes up
        { s: 1.1, step: 2, pitch: -0.45, thr: 1 },    // keep pulling over the top, upside down (an 18 m loop)
        { s: 1.4, step: 3, thr: 0.4 },                // the horizon is back: let go, fly on
      ],
    },
    splits: {
      phases: [
        ...RUNUP,
        { s: 0.29, step: 1, roll: 1, thr: 0.25 },     // half a roll: upside down
        { s: 1.2, step: 2, pitch: -0.35, thr: 0.5 },  // pull back gently: half a loop down
        { s: 1.4, step: 3, thr: 0.4 },               // out the other way, lower
      ],
    },
    matty: {
      phases: [
        { s: 0.18, step: 0, pitch: 0.6, thr: 0.5 }, { s: 0.9, step: 0, thr: 0.45 },
        { s: 0.21, step: 1, pitch: -1, thr: 0.6 },    // flip back until the belly faces the way you fly
        { s: 0.25, step: 2, thr: 1 },                 // punch: the drone stops and flies back
        { s: 0.22, step: 3, pitch: -1, thr: 0.5 },    // flip on until upside down
        { s: 0.29, step: 4, roll: 1, thr: 0.6 },      // half a roll: upright, facing back
        { s: 1.4, step: 4, thr: 0.4 },
      ],
    },
    dive: {
      phases: [
        { s: 0.18, step: 0, pitch: 0.6, thr: 0.5 }, { s: 1.0, step: 0, thr: 0.45 },
        { s: 0.1, step: 1, pitch: 0.8, thr: 0.1 },    // tip the nose straight down
        { s: 2.6, step: 2, thr: 0.25 },               // fall: 25 m and more (some throttle holds the nose)
        { s: 0.12, step: 3, pitch: -1, thr: 1 },       // pull out with full throttle, high above the ground
        { s: 0.5, step: 3, thr: 0.9 },
        { s: 1.2, step: 3, thr: 0.45 },
      ],
    },
  };

  /** Flat ground at y = 0 and nothing to hit: the demo is about the drone, not the place. */
  function sky() {
    return {
      terrain: { water: -1e4, heightAt: () => 0, rawHeight: () => 0, normalAt: (x, z, out) => out.set(0, 1, 0) },
      collide: () => null, custom: [], scene: new THREE.Scene(),
    };
  }

  const cache = {};
  /** (phases: another script for id, for tuning: not cached) */
  function fly(id, phases) {
    if (!Object.prototype.hasOwnProperty.call(DEMOS, id)) return null;
    if (!phases && cache[id]) return cache[id];
    const def = phases ? { phases } : DEMOS[id];
    const d = new window.QDrone.Drone(sky(), { preset: 'fpv', mode: 'acro', wind: 0, turbulence: 0, rates: RATES, sound: false });
    d.pos.set(0, ALT, 0); d.onGround = false; d.armed = true; d.airmode = true;
    const rec = new window.QReplay.Recorder();
    rec.every = SAMPLE;
    const inp = { roll: 0, pitch: 0, yaw: 0, throttle: 0.4 };
    const steps = [], keys = [], got = [], attempts = [];
    const det = new window.QLessons.TrickDetector();
    let t = 0, tick = 0, minY = ALT, prev = { roll: 0, pitch: 0, yaw: 0, throttle: 0.4 };
    rec.finish(0, d, inp);
    for (const ph of def.phases) {
      const to = { roll: ph.roll || 0, pitch: ph.pitch || 0, yaw: ph.yaw || 0, throttle: ph.thr };
      const st = steps[ph.step] || (steps[ph.step] = { from: t, to: t });
      const n = Math.round(ph.s / H);
      for (let i = 0; i < n; i++) {
        const k = Math.min(1, (i * H) / RAMP);
        for (const a of ['roll', 'pitch', 'yaw', 'throttle']) inp[a] = prev[a] + (to[a] - prev[a]) * k;
        d.step(H, inp);
        t += H;
        rec.sample(t, d, inp);
        minY = Math.min(minY, d.pos.y);
        if ((tick += H) >= SAMPLE - 1e-9) { tick -= SAMPLE; const k2 = det.update(SAMPLE, d); if (k2) got.push(k2); if (det.attempt) attempts.push(det.attempt); }
      }
      st.to = t;
      prev = to;
    }
    rec.finish(t + 0.001, d, inp);
    // poses to draw along the path: through the trick itself (not the run-up), ~4 a second
    const t0 = steps[1] ? steps[1].from : 0, t1 = steps[steps.length - 1].from + 0.4;
    for (let k = t0; k <= t1 + 1e-9; k += 0.25) keys.push(+k.toFixed(3));
    const out = { rec: rec.toJSON(), steps, keys, duration: t, crashed: d.crashed, recognised: got, attempts, minY, upEnd: new THREE.Vector3(0, 1, 0).applyQuaternion(d.q).y };
    if (!phases) cache[id] = out;
    return out;
  }

  window.QTricks = { DEMOS, fly, ids: Object.keys(DEMOS), ALT };
})();
