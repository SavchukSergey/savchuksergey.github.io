// Flight recording, playback and the "ghost" of the best run.
//
// A recording is a compact trajectory, not a list of inputs: replaying inputs would need a fully
// deterministic simulator and would break whenever the physics is tuned. Each sample stores, as
// integers, the time on the attempt clock (ms since arming), position (cm), attitude quaternion
// (x 1e4), the pilot's sticks (x 1000; throttle 0..1), the four motor speeds (x 100) and the
// drone's state flags (FLAG_*: on the ground, Return-to-Home phase, failsafe) that lessons read and
// a pose can't tell (a deck or a roof is ground too). Recordings without the flags (stride 16,
// older versions) still play: the replay then works them out from the pose.
(function () {
  const V3 = THREE.Vector3;
  const STRIDE = 17, STRIDE_NO_FLAGS = 16;
  const FLAG_GROUND = 1, FLAG_FAILSAFE = 8, RTH_SHIFT = 1; // bits 1-2: RTH phase (0 none, 1-3)
  // armed, and that the recording says so at all (FLAG_ARM_KNOWN): older recordings with flags
  // lack both, and their replays still guess it from the motors
  const FLAG_ARMED = 16, FLAG_ARM_KNOWN = 32;
  const RTH_PHASES = ['climb', 'return', 'land'];
  function flagsOf(d) {
    const rth = d.rth ? RTH_PHASES.indexOf(d.rth.phase) + 1 : 0;
    return (d.onGround ? FLAG_GROUND : 0) | (rth << RTH_SHIFT) | (d.failsafe ? FLAG_FAILSAFE : 0) | (d.armed ? FLAG_ARMED : 0) | FLAG_ARM_KNOWN;
  }
  const RATE = 20;                 // samples per second (at first: halved each time the recording fills up)
  const MAX_SAMPLES = 20 * 60 * 10; // 10 minutes at the full rate
  const JUMP_MS = 10;              // samples closer than this are the two ends of a jump (a respawn)
  const MAX_DURATION = 3 * 3600;   // s: longer than any attempt; guards against corrupt times
  const MAX_VALUE = 1e8;           // any stored number (cm, ms, 1e-4 units): guards against absurd ones

  class Recorder {
    constructor() { this.reset(); }
    reset() { this.data = []; this.next = 0; this.every = 1 / RATE; }
    get length() { return this.data.length / STRIDE; }

    /** Adds a sample if one is due at attempt time t (s). */
    sample(t, d, inp) { if (t >= this.next && this._push(t, d, inp)) this.next = t + this.every; }

    /** Forces a sample now (the moment a lesson is completed; both ends of a respawn). */
    finish(t, d, inp) { this._push(t, d, inp); }

    /** Times only rise (Track refuses anything else): a sample due at the end of a frame in which
     *  a respawn already wrote two (at t and t + 1 ms) is dropped, not stored 1 ms back in time.
     *  True if stored. */
    _push(t, d, inp) {
      const ms = Math.round(t * 1000), n = this.data.length;
      if (n && ms <= this.data[n - STRIDE]) return false;
      if (this.length >= MAX_SAMPLES) this._thin();
      const R = Math.round, q = d.q, m = d.motor;
      this.data.push(ms, R(d.pos.x * 100), R(d.pos.y * 100), R(d.pos.z * 100),
        R(q.x * 1e4), R(q.y * 1e4), R(q.z * 1e4), R(q.w * 1e4),
        R(inp.roll * 1000), R(inp.pitch * 1000), R(inp.yaw * 1000), R(inp.throttle * 1000),
        R(m[0] * 100), R(m[1] * 100), R(m[2] * 100), R(m[3] * 100), flagsOf(d));
      return true;
    }

    /** Full: drops every other sample and halves the rate from now on, so a long attempt is
     *  recorded to its end (the final sample matters: the finish, the ghost's last move). Both
     *  ends of a jump (a respawn: two samples 1 ms apart) stay together. */
    _thin() {
      const D = this.data, n = this.length, out = [];
      const t = (i) => D[i * STRIDE];
      for (let i = 0; i < n; i++) {
        const jump = (i > 0 && t(i) - t(i - 1) < JUMP_MS) || (i < n - 1 && t(i + 1) - t(i) < JUMP_MS);
        if (i % 2 === 0 || i === n - 1 || jump) for (let k = 0; k < STRIDE; k++) out.push(D[i * STRIDE + k]);
      }
      this.data = out;
      this.every *= 2;
    }

    toJSON() { return { v: 1, rate: Math.max(1, Math.round(1 / this.every)), stride: STRIDE, data: this.data }; }
  }

  /** Interpolating reader of a recording. */
  class Track {
    constructor(rec) {
      const data = rec && Array.isArray(rec.data) ? rec.data : [];
      const stride = rec && rec.stride ? rec.stride : STRIDE_NO_FLAGS;
      if (stride !== STRIDE && stride !== STRIDE_NO_FLAGS) throw new Error(window.QI18n.t('replayFormat'));
      // stored data: integers, times rising, at most the recorder's maximum length. A corrupt time
      // (e.g. 2^31 ms) would otherwise make a seek re-run the lesson for 1e8 ticks.
      const n = Math.floor(data.length / stride);
      if (n > MAX_SAMPLES + 1) throw new Error(window.QI18n.t('replayLong'));
      // (and within reason: positions are cm on maps a few km wide; 1e300 is an integer too, and
      // put the camera at 1e298)
      for (let i = 0; i < n * stride; i++) if (!Number.isInteger(data[i]) || Math.abs(data[i]) > MAX_VALUE) throw new Error(window.QI18n.t('replayCorrupt'));
      for (let i = 1; i < n; i++) if (data[i * stride] < data[(i - 1) * stride]) throw new Error(window.QI18n.t('replayCorrupt'));
      if (n && (data[0] < 0 || data[(n - 1) * stride] > MAX_DURATION * 1000)) throw new Error(window.QI18n.t('replayCorrupt'));
      this.data = data;
      this.n = n;
      this.stride = stride;
      this.duration = this.n ? data[(this.n - 1) * stride] / 1000 : 0;
      this._qa = new THREE.Quaternion(); this._qb = new THREE.Quaternion(); this._dq = new THREE.Quaternion();
    }

    /** Fills `out` ({pos, q, vel, inp[4], mot[4]}) with the state at time t (s), clamped to the track. */
    sample(t, out) {
      const D = this.data, n = this.n, STRIDE = this.stride;
      if (!n) return out;
      const ms = t * 1000;
      // binary search for the last sample at or before t
      let lo = 0, hi = n - 1;
      if (ms <= D[0]) hi = 0; else if (ms >= D[(n - 1) * STRIDE]) lo = hi = n - 1;
      else while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (D[mid * STRIDE] <= ms) lo = mid; else hi = mid; }
      const a = lo * STRIDE, b = hi * STRIDE;
      const ta = D[a], tb = D[b], f = tb > ta ? Math.min(1, Math.max(0, (ms - ta) / (tb - ta))) : 0;
      const L = (i, k) => (D[a + i] + (D[b + i] - D[a + i]) * f) / k;
      out.pos.set(L(1, 100), L(2, 100), L(3, 100));
      this._qa.set(D[a + 4], D[a + 5], D[a + 6], D[a + 7]).normalize();
      this._qb.set(D[b + 4], D[b + 5], D[b + 6], D[b + 7]).normalize();
      out.q.copy(this._qa).slerp(this._qb, f);
      for (let i = 0; i < 4; i++) { out.inp[i] = L(8 + i, 1000); out.mot[i] = L(12 + i, 100); }
      // the state at the sample at or before t (flags don't interpolate); -1: not recorded
      out.flags = STRIDE > 16 ? D[(ms >= tb ? b : a) + 16] : -1;
      // the two ends of a jump (a respawn, 1 ms apart) are no motion: the drone rests before and after
      const moving = tb - ta >= JUMP_MS;
      if (moving) out.vel.set((D[b + 1] - D[a + 1]) / (tb - ta) * 10, (D[b + 2] - D[a + 2]) / (tb - ta) * 10, (D[b + 3] - D[a + 3]) / (tb - ta) * 10);
      else out.vel.set(0, 0, 0);
      // body rates (rad/s, body frame) from the attitude change across the segment: lessons that
      // read them (flips, tricks, smoothness) see what they saw in the live run
      if (out.w) {
        const dq = this._dq.copy(this._qa).invert().multiply(this._qb);
        if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
        const s = Math.sqrt(dq.x * dq.x + dq.y * dq.y + dq.z * dq.z);
        if (moving && s > 1e-9) {
          const k = 2 * Math.atan2(s, dq.w) / s / ((tb - ta) / 1000);
          out.w.set(dq.x * k, dq.y * k, dq.z * k);
        } else out.w.set(0, 0, 0);
      }
      return out;
    }
  }

  function makeSample() { return { pos: new V3(), q: new THREE.Quaternion(), vel: new V3(), w: new V3(), inp: [0, 0, 0, 0], mot: [0, 0, 0, 0], flags: -1 }; }

  /** Whether recorded [flags] carry the armed state. */
  const armKnown = (flags) => flags >= 0 && (flags & FLAG_ARM_KNOWN) !== 0;

  /** Puts recorded flags (Track.sample's `flags`) back on a drone; false if there are none.
   *  (The armed state too where they carry it: armKnown.) */
  function applyFlags(d, flags) {
    if (!(flags >= 0)) return false;
    if (armKnown(flags)) d.armed = (flags & FLAG_ARMED) !== 0;
    d.onGround = (flags & FLAG_GROUND) !== 0;
    d.failsafe = (flags & FLAG_FAILSAFE) !== 0;
    const phase = RTH_PHASES[((flags >> RTH_SHIFT) & 3) - 1];
    if (!phase) d.rth = null;
    else if (d.rth) d.rth.phase = phase;
    else d.rth = { phase, alt: 0 };
    return true;
  }

  /** Spins the props of a model built by QDrone.buildDroneModel for the given motor speeds, by
   *  [dt] s (0: a still picture; it was a step a frame, so at 120 Hz they spun twice as fast and
   *  paused they jumped at each redraw, #490). */
  const PROP_SPIN = 180; // rad/s of the drawn blades at full speed (they blur into the disc above 0.15)
  function animateProps(model, motors, dt) {
    const props = model.userData.props;
    for (let i = 0; i < 4; i++) {
      const r = motors[i], pr = props[i];
      pr.blade.visible = r < 0.15;
      pr.disc.visible = r >= 0.08;
      pr.blade.rotation.y += pr.dir * r * PROP_SPIN * dt;
      pr.disc.material.opacity = 0.18 + 0.2 * Math.min(1, r * 2);
    }
    if (window.QDrone.levelGimbal) window.QDrone.levelGimbal(model);
  }

  /** A translucent copy of the drone that flies the recorded best run on the attempt clock. */
  class Ghost {
    constructor(scene, rec, buildModel) {
      this.track = new Track(rec);
      // an empty recording has no path: its ghost would sit at the world origin
      if (!this.track.n) throw new Error(window.QI18n.t('replayEmpty'));
      this.model = buildModel(rec.preset || 'fpv');
      const tint = new THREE.Color(0x7fe8ff);
      this.model.traverse((o) => {
        if (!o.isMesh) return;
        const m = o.material.clone();
        m.transparent = true; m.depthWrite = false;
        m.opacity = Math.min(m.opacity ?? 1, 0.6);
        if (m.color) m.color.lerp(tint, 0.6);
        if (m.emissive) m.emissive.copy(tint).multiplyScalar(0.55); // self-lit so it reads against bright sky
        o.material = m; o.castShadow = false;
      });
      this.s = makeSample();
      scene.add(this.model);
    }
    get duration() { return this.track.duration; }

    /** t = pilot's attempt time (s); the ghost waits at its start before the pilot arms. */
    update(t) {
      const s = this.track.sample(t, this.s);
      this.model.position.copy(s.pos); this.model.quaternion.copy(s.q);
      const dt = Math.max(0, Math.min(0.1, t - (this.lastT ?? t))); this.lastT = t;
      animateProps(this.model, t > this.track.duration ? [0, 0, 0, 0] : s.mot, dt);
    }

    dispose(scene) {
      scene.remove(this.model);
      this.model.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    }
  }

  window.QReplay = { Recorder, Track, Ghost, makeSample, animateProps, applyFlags, armKnown, flagsOf, STRIDE, RATE };
})();
