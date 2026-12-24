// Missions: real drone jobs, built from small objectives run in order (search, deliver, land...).
// A mission is a definition (DEFS below) - a list of objectives - not a class of its own.
(function () {
  'use strict';
  const { Lesson, Boat, glowMat, settledAt } = window.QLessons;
  const V3 = THREE.Vector3;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const tr = (key, params) => window.QI18n.t(key, params);
  const trn = (key, n, params) => window.QI18n.plural(key, n, params);
  const m0 = (v) => v.toFixed(0);

  /** One step of a mission. Everything that changes as it is flown lives in `this.s` (plain data),
   *  so a replay checkpoint is a copy of it; meshes are set from it in sync(). */
  class Objective {
    constructor(o) { this.o = o || {}; }
    /** Before the terrain is built: flatten / keep trees off the places it needs. */
    prepare(world) { }
    /** After the world is built: its meshes. */
    build(world, mission) { }
    reset() { this.s = {}; }
    /** Meshes from this.s (after reset or a replay restore). */
    sync() { }
    /** Every tick, also before and after its turn (a package hanging under the drone). */
    always(dt, d, mission) { }
    /** Its turn: {text, progress 0..1, done?, failed?}. */
    update(dt, d, mission) { return { text: '', progress: 0, done: true }; }
    /** Minimap markers while it is the current step: [[x, z, state]] (0 = target). */
    markers() { return []; }
  }

  /** A mission: its objectives in order; done when the last one is. Graded by time (the app). */
  class Mission extends Lesson {
    constructor(id, def) {
      super(id);
      this.steps = def.steps;
      this.props = def.props || []; // things in the world the steps need: {prepare?(world), build(world)}
      // failures struck on the way: {kind, v, at} (kind and v as drone.failure; at: this far from
      // home, in the air). Always the same place, so a replay strikes them where the flight did.
      this.faults = def.faults || [];
      if (def.spawn) this.spawn = def.spawn;
    }
    prepare(world) {
      for (const p of this.props) if (p.prepare) p.prepare(world);
      for (const s of this.steps) s.prepare(world);
    }
    build(world) {
      this.world = world;
      for (const p of this.props) p.build(world);
      for (const s of this.steps) s.build(world, this);
      this.reset();
    }
    reset() {
      super.reset();
      this.i = 0; this.time = 0; this.resultText = '';
      this.struck = this.faults.map(() => false);
      if (!this.world) return;
      for (const s of this.steps) { s.reset(); s.sync(); }
    }
    get current() { return this.steps[Math.min(this.i, this.steps.length - 1)]; }
    update(dt, d) {
      if (d.armed || this.time > 0) this.time += dt; // (animations: the hiker waves on this clock)
      for (const s of this.steps) s.always(dt, d, this);
      this.faults.forEach((f, k) => {
        if (this.struck[k]) {
          // (a replay seeking back clears the drone's failures and restores this: struck again, quietly)
          if (d.fail[f.kind] !== f.v) d.fail[f.kind] = f.v; // (a motor's 'none' is -1, not falsy)
        } else if (d.armed && !d.onGround && !this.done && Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z) >= f.at) {
          this.struck[k] = true;
          d.failure(f.kind, f.v);
        }
      });
      if (this.done) return { text: this.resultText, progress: 1 };
      const n = this.steps.length;
      const st = this.steps[this.i].update(dt, d, this);
      if (st.failed) return { text: st.text, progress: this.i / n, failed: true };
      if (!st.done) return { text: tr('missionStep', { i: this.i + 1, n, text: st.text }), progress: (this.i + clamp(st.progress || 0, 0, 0.99)) / n };
      if (++this.i < n) return { text: tr('missionStep', { i: this.i + 1, n, text: st.text }), progress: this.i / n };
      this.done = true;
      this.resultText = tr('missionDone');
      return { text: this.resultText, progress: 1, done: true };
    }
    markers() { return this.done ? [] : this.current.markers(); }
    /** The card picture: the first step's own view, if it has one. */
    shotView(world) { const v = this.steps[0].shotView && this.steps[0].shotView(world, this); return v || super.shotView(world); }
    snapshot() { return { i: this.i, time: this.time, done: this.done, text: this.resultText, last: this.lastProgress, struck: this.struck.slice(), s: this.steps.map((s) => JSON.parse(JSON.stringify(s.s))) }; }
    restore(x) {
      this.i = x.i; this.time = x.time; this.done = x.done; this.resultText = x.text; this.lastProgress = x.last;
      this.struck = (x.struck || this.faults.map(() => false)).slice();
      this.steps.forEach((s, k) => { s.s = JSON.parse(JSON.stringify(x.s[k])); s.sync(); });
    }
  }

  // ------------------------------------------------------------------------------------------
  // Objectives

  /** Land on the home pad and stay down for a moment. */
  class LandHome extends Objective {
    update(dt, d) {
      this.s.t = settledAt(d) ? (this.s.t || 0) + dt : 0;
      if (this.s.t > 1) return { text: tr('missionLanded'), progress: 1, done: true };
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      return { text: tr('missionLandHome', { d: m0(hd) }), progress: 1 - clamp(hd / 300, 0, 1) };
    }
    markers() { return [[0, 0, 0]]; }
  }

  /** Someone lost in an area: fly there, search it low enough to see under the trees, then hover
   *  over them for a moment (the position goes to the rescuers). Only the area is known (their
   *  phone's last rough fix); after o.smokeAfter s of searching in it they light an orange smoke
   *  signal, seen from afar. o: {area: [x, z], r, at: [x, z], smokeAfter}. */
  class Search extends Objective {
    prepare(world) {
      const [x, z] = this.o.at;
      world.terrain.reserve(x, z, Search.CLEARING); // a small clearing: seen from above once close
      world.terrain.addFlatten(x, z, 2.5, 6);         // level ground for the blanket
    }
    build(world) {
      const t = world.terrain, [ax, az] = this.o.area, [x, z] = this.o.at;
      // the search area: a faint wall around it, seen from far away
      const wall = new THREE.Mesh(new THREE.CylinderGeometry(this.o.r, this.o.r, 40, 64, 1, true), glowMat(0xffa030, 0.06));
      wall.position.set(ax, t.heightAt(ax, az) + 20, az);
      world.scene.add(wall);
      this.wall = wall;
      // the hiker: an orange jacket on a silver rescue blanket, waving
      const g = new THREE.Group(), y = t.heightAt(x, z);
      const jacket = new THREE.MeshStandardMaterial({ color: 0xff5a10, roughness: 0.6, emissive: 0x401000 });
      const dark = new THREE.MeshStandardMaterial({ color: 0x2a3340, roughness: 0.8 });
      const skin = new THREE.MeshStandardMaterial({ color: 0xe0b090, roughness: 0.7 });
      const blanket = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.03, 1.4), new THREE.MeshStandardMaterial({ color: 0xd8d8e0, metalness: 0.9, roughness: 0.25, emissive: 0x303030 }));
      blanket.position.set(1.2, 0.05, 0);
      const legs = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.85, 0.22), dark); legs.position.y = 0.43;
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.65, 0.28), jacket); body.position.y = 1.18;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 8), skin); head.position.y = 1.65;
      this.arm = new THREE.Group(); this.arm.position.set(0.25, 1.45, 0);
      const armMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.62, 0.1), jacket); armMesh.position.y = 0.28;
      this.arm.add(armMesh);
      for (const m of [legs, body, head, armMesh, blanket]) m.castShadow = true;
      g.add(blanket, legs, body, head, this.arm);
      g.position.set(x, y, z);
      world.scene.add(g);
      this.hiker = g;
      this.top = new V3(x, y + 1.7, z);
      // the smoke signal: a soft plume widening and paling as it rises, drifting a little (nested
      // faint cones: bright orange low down, a wide hazy top)
      const smoke = new THREE.Group();
      for (const [r0, r1, h, a, col] of [[0.9, 16, 58, 0.07, 0xd09060], [0.7, 9, 42, 0.11, 0xf08a40], [0.4, 3.5, 22, 0.22, 0xff7a20]]) {
        const c = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, 16, 1, true), glowMat(col, a));
        c.position.y = h / 2;
        smoke.add(c);
      }
      smoke.position.set(x + 2, y, z + 1);
      world.scene.add(smoke);
      this.smoke = smoke;
    }
    reset() { this.s = { found: false, hold: 0, sent: false, searched: 0, smoke: false }; }
    sync() {
      if (this.wall) this.wall.visible = !this.s.found;
      if (this.smoke) this.smoke.visible = this.s.smoke && !this.s.sent;
    }
    always(dt, d, m) {
      if (this.arm) this.arm.rotation.z = this.s.sent ? 0.2 : 0.4 + 0.5 * Math.sin(m.time * 5);
      if (this.smoke && this.smoke.visible) { this.smoke.rotation.z = 0.06 * Math.sin(m.time * 0.4); this.smoke.rotation.x = 0.05 * Math.sin(m.time * 0.3 + 1); }
    }
    update(dt, d) {
      const s = this.s, [ax, az] = this.o.area;
      const dh = Math.hypot(d.pos.x - this.top.x, d.pos.z - this.top.z), up = d.pos.y - this.top.y;
      if (!s.found) {
        const da = Math.hypot(d.pos.x - ax, d.pos.z - az);
        if (da > this.o.r) return { text: tr('rescueGoTo', { d: m0(da - this.o.r) }), progress: 0.1 };
        if (dh < Search.SPOT_R && up < Search.SPOT_H) { s.found = true; this.sync(); }
        else {
          s.searched += dt;
          if (!s.smoke && this.o.smokeAfter != null && s.searched >= this.o.smokeAfter) { s.smoke = true; this.sync(); }
          const key = d.agl > Search.SPOT_H ? 'rescueTooHigh' : s.smoke ? 'rescueSmoke' : 'rescueSearch';
          return { text: tr(key, { h: Search.SPOT_H }), progress: 0.3 };
        }
      }
      const over = dh < Search.MARK_R && up > Search.MARK_H[0] && up < Search.MARK_H[1] && !d.onGround;
      s.hold = over ? s.hold + dt : 0;
      if (s.hold >= Search.MARK_T) { s.sent = true; this.sync(); return { text: tr('rescueSent'), progress: 1, done: true }; }
      if (over) return { text: tr('rescueHold', { t: (Search.MARK_T - s.hold).toFixed(1) }), progress: 0.6 + 0.4 * s.hold / Search.MARK_T };
      return { text: tr('rescueFound', { min: Search.MARK_H[0], max: Search.MARK_H[1], d: m0(dh) }), progress: 0.6 };
    }
    markers() { return this.s.found ? [[this.top.x, this.top.z, 0]] : [[this.o.area[0], this.o.area[1], 0]]; }
    shotView(world, m) { const h = this.top; return m.shotAt(world, h.x, h.y - 1, h.z, 9, 5); }
  }
  Search.CLEARING = 5;      // trees kept this far from the hiker (m)
  Search.SPOT_R = 22;       // the camera makes them out this close (m, horizontally)...
  Search.SPOT_H = 35;       // ...and below this height above them (m): under the trees' cover
  Search.MARK_R = 6;        // hover within this of them (m)...
  Search.MARK_H = [5, 25];  // ...this high above them (m)...
  Search.MARK_T = 3;        // ...for this long (s)

  /** Carry a package to a pad and lower it there; it is released once the drone hovers low and
   *  steady over the pad, and falls the last metre or two. o: {at: [x, z], kg}. The package's
   *  weight is the drone's payload until then (drone.js: physics only). o.go: the text's key, for
   *  another load than the first-aid kit; clear: no trees this far round (m); shot: the card's
   *  camera [back, up] (m). */
  class Deliver extends Objective {
    prepare(world) {
      const [x, z] = this.o.at;
      world.terrain.addFlatten(x, z, 6, 16);
      world.terrain.reserve(x, z, this.o.clear || 13);
    }
    build(world) {
      const t = world.terrain, [x, z] = this.o.at;
      this.terrain = t;
      if (world.addPad) world.addPad(x, z, '#30b0ff', Deliver.PAD_R);
      this.ground = t.heightAt(x, z);
      // the hut the kit is for, beside the pad
      const hx = x + 7, hz = z, hy = t.heightAt(hx, hz);
      const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 0.9 });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x5a2c22, roughness: 0.8 });
      const hut = new THREE.Mesh(new THREE.BoxGeometry(4, 2.6, 3.4), wood);
      hut.position.set(hx, hy + 1.3, hz);
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 2.9, 1.6, 4, 1), roofMat);
      roof.rotation.y = Math.PI / 4; roof.scale.set(1.05, 1, 0.85); roof.position.set(hx, hy + 3.4, hz);
      for (const m of [hut, roof]) { m.castShadow = true; world.scene.add(m); }
      if (world.addCollider) world.addCollider(new V3(hx - 2, hy - 1, hz - 1.7), new V3(hx + 2, hy + 4.2, hz + 1.7), 'building');
      // the package: an orange box with a white cross
      const box = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.13, 0.17), new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.6 }));
      const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.135, 0.035), white), c2 = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.135, 0.11), white);
      box.add(body, c1, c2); body.castShadow = true;
      world.scene.add(box);
      this.box = box;
      this.top = new V3(x, this.ground, z);
    }
    reset() { this.s = { dropped: false, landed: false, hold: 0, stuck: 0, px: 0, py: 0, pz: 0, vy: 0 }; }
    sync() { if (this.box) this.box.position.set(this.s.px, this.s.py, this.s.pz); }
    always(dt, d) {
      const s = this.s;
      if (!s.dropped) {
        d.payload = this.o.kg;
        s.px = d.pos.x; s.py = d.pos.y - Deliver.HANG; s.pz = d.pos.z;
      } else if (!s.landed) {
        s.vy -= 9.81 * dt; s.py += s.vy * dt;
        const g = this.terrain.heightAt(s.px, s.pz) + 0.1;
        if (s.py <= g) { s.py = g; s.vy = 0; s.landed = true; }
      }
      this.sync();
    }
    update(dt, d) {
      const s = this.s, dh = Math.hypot(d.pos.x - this.top.x, d.pos.z - this.top.z), up = d.pos.y - this.top.y;
      if (s.dropped) {
        if (!s.landed) return { text: tr('deliverFalling'), progress: 0.95 };
        return { text: tr('deliverDone'), progress: 1, done: true };
      }
      // the motors near full for a while and still on the ground: the drone is too small for the
      // load (only armed and waiting, as GPS mode does with the throttle centred, is not that)
      const m = d.motor ? (d.motor[0] + d.motor[1] + d.motor[2] + d.motor[3]) / 4 : 0;
      s.stuck = d.armed && d.onGround && dh > 20 && m > 0.8 ? s.stuck + dt : 0;
      // told at once; still stuck a while later, it can't be done with this drone: the attempt fails
      // (as every other dead end does) instead of running the clock on forever
      if (s.stuck > Deliver.STUCK_T) return { text: tr('deliverTooHeavy', { kg: this.o.kg }), progress: 0, failed: s.stuck > 2 * Deliver.STUCK_T };
      const over = dh < Deliver.PAD_R && up < Deliver.DROP_H && d.vel.length() < 1.2;
      s.hold = over ? s.hold + dt : 0;
      if (s.hold >= Deliver.HOLD_T) {
        s.dropped = true; s.vy = Math.min(d.vel.y, 0); d.payload = 0;
        return { text: tr('deliverFalling'), progress: 0.95 };
      }
      if (over) return { text: tr('deliverHold'), progress: 0.85 };
      if (dh < 12) return { text: tr('deliverLower', { h: Deliver.DROP_H, d: dh.toFixed(1), up: Math.max(0, up).toFixed(1) }), progress: 0.8 };
      return { text: tr(this.o.go || 'deliverGo', { kg: this.o.kg, d: m0(dh), h: m0(this.top.y - d.home.y) }), progress: 0.7 * (1 - clamp(dh / this.far(d), 0, 1)) };
    }
    /** Home to the pad (m): for the progress bar. */
    far(d) { return (this._far ||= Math.hypot(this.top.x - d.home.x, this.top.z - d.home.z)); }
    markers() { return [[this.top.x, this.top.z, 0]]; }
    shotView(world, m) { const [back, up] = this.o.shot || [16, 4]; return m.shotAt(world, this.top.x + 3, this.top.y + 1.5, this.top.z, back, up); }
  }
  Deliver.PAD_R = 2.5;    // release over this pad (m)...
  Deliver.DROP_H = 3;     // ...lower than this above it (m)...
  Deliver.HOLD_T = 1;     // ...steady for this long (s)
  Deliver.HANG = 0.15;    // the package under the drone's centre (m)
  Deliver.STUCK_T = 4;    // motors near full and not lifting off for this long: too heavy (s)

  /** Where the drone's camera looks (world unit vector, into `out`): a gimbal stays level, pitched
   *  down by the camera-tilt setting; an FPV camera is fixed to the frame, tilted up (main.js). */
  const _q = new THREE.Quaternion(), _qt = new THREE.Quaternion(), _e = new THREE.Euler(), X_AXIS = new V3(1, 0, 0);
  function cameraDir(d, out) {
    const p = d.p || {}, set = d.cfg && d.cfg.camTilt != null ? d.cfg.camTilt : p.camTilt || 0, tilt = set * Math.PI / 180;
    if (p.gimbal) { _e.setFromQuaternion(d.q, 'YXZ'); _q.setFromEuler(_e.set(-tilt, _e.y, 0, 'YXZ')); }
    else _q.copy(d.q).multiply(_qt.setFromAxisAngle(X_AXIS, tilt));
    return out.set(0, 0, -1).applyQuaternion(_q);
  }

  /** Photographs of marked points, in any order: a photo is taken once a point is in the middle
   *  of the camera's view, from the right distance, with the drone steady for a moment - no
   *  shutter button, so it works the same on every controller. o: {points: [[x, y, z, nx, nz]]
   *  (y above the ground at x, z; n: the way the marker faces), min, max (m)}. */
  class Photos extends Objective {
    build(world) {
      const t = world.terrain;
      this.pts = this.o.points.map(([x, y, z, nx, nz]) => {
        const pos = new V3(x, t.heightAt(x, z) + y, z);
        const g = new THREE.Group();
        const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd020, side: THREE.DoubleSide });
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.5, 24), ringMat);
        const dot = new THREE.Mesh(new THREE.CircleGeometry(0.22, 16), new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.DoubleSide }));
        dot.position.z = -0.01;
        const glow = new THREE.Mesh(new THREE.SphereGeometry(1.2, 14, 10), glowMat(0xffd020, 0.22));
        g.add(ring, dot, glow);
        g.position.copy(pos);
        g.lookAt(pos.x + nx, pos.y, pos.z + nz);
        world.scene.add(g);
        return { pos, ringMat, glow };
      });
      this._v = new V3(); this._c = new V3();
    }
    reset() { this.s = { got: this.o.points.map(() => false), cur: -1, hold: 0, last: '' }; }
    sync() {
      if (!this.pts) return;
      this.pts.forEach((p, i) => { p.ringMat.color.setHex(this.s.got[i] ? 0x30e070 : 0xffd020); p.glow.visible = !this.s.got[i]; });
    }
    get count() { return this.s.got.filter(Boolean).length; }
    update(dt, d) {
      const s = this.s, n = this.pts.length, { min, max } = this.o;
      // the point being photographed: the nearest one still to do
      let best = -1, bd = Infinity;
      this.pts.forEach((p, i) => { if (!s.got[i]) { const r = d.pos.distanceTo(p.pos); if (r < bd) { bd = r; best = i; } } });
      if (best < 0) return { text: tr('photoAll'), progress: 1, done: true };
      if (best !== s.cur) { s.cur = best; s.hold = 0; }
      const base = (this.count + 0.5 * clamp(s.hold / Photos.HOLD_T, 0, 1)) / n;
      const pre = s.last ? s.last + '  ' : '';
      if (bd > max + 25) return { text: pre + trn('photoGo', n - this.count, { d: m0(bd) }), progress: base };
      if (bd > max) return { text: pre + tr('photoCloser', { d: m0(bd), min, max }), progress: base };
      if (bd < min) return { text: pre + tr('photoTooClose', { d: bd.toFixed(1), min }), progress: base };
      const to = this._v.copy(this.pts[best].pos).sub(d.pos).normalize(), cam = cameraDir(d, this._c);
      const off = Math.acos(clamp(to.dot(cam), -1, 1)) * 180 / Math.PI;
      if (off > Photos.AIM) {
        // mostly a matter of height (a level gimbal): say which way
        const vert = (Math.asin(clamp(to.y, -1, 1)) - Math.asin(clamp(cam.y, -1, 1))) * 180 / Math.PI;
        const key = Math.abs(vert) > off * 0.7 ? (vert > 0 ? 'photoAimUp' : 'photoAimDown') : 'photoAim';
        s.hold = 0;
        return { text: pre + tr(key, { deg: m0(off) }), progress: base };
      }
      if (d.vel.length() > Photos.STILL_V || d.w.length() > Photos.STILL_W) { s.hold = 0; return { text: pre + tr('photoSteady'), progress: base }; }
      s.hold += dt;
      if (s.hold < Photos.HOLD_T) return { text: tr('photoHold'), progress: base };
      s.got[best] = true; s.cur = -1; s.hold = 0;
      s.last = tr('photoTaken', { k: this.count, n });
      this.sync();
      if (this.count === n) return { text: tr('photoAll'), progress: 1, done: true };
      return { text: s.last, progress: this.count / n };
    }
    markers() { return this.pts.map((p, i) => [p.pos.x, p.pos.z, this.s.got[i] ? 2 : 0]); }
    shotView(world, m) { const b = this.pts[0].pos; return m.shotAt(world, b.x, b.y + 26, b.z, 62, 4); }
  }
  Photos.AIM = 12;       // the point within this of the middle of the picture (deg)...
  Photos.STILL_V = 1.0;  // ...the drone slower than this (m/s)...
  Photos.STILL_W = 0.5;  // ...turning slower than this (rad/s)...
  Photos.HOLD_T = 1.0;   // ...for this long (s)

  /** Map a field from the air: fly over it in passes, the camera straight down, so that every
   *  square of it is photographed. A square is taken once it is inside the picture: within
   *  FOOT x the height of the point under the drone (a higher pass sees a wider strip, but too high
   *  and the map is too coarse), the drone not too fast (a blurred photo). o: {at: [x, z] (the
   *  field's middle), cols, rows, cell (m), alt: [min, max] (m above the ground), vmax (m/s)}. */
  class Survey extends Objective {
    prepare(world) {
      const [x, z] = this.o.at, { cols, rows, cell } = this.o;
      world.terrain.reserve(x, z, Math.hypot(cols, rows) * cell / 2 + 4); // a field: no trees on it
    }
    build(world) {
      const t = world.terrain, [x0, z0] = this.o.at, { cols, rows, cell } = this.o;
      this.world = world;
      this.cells = [];
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const x = x0 + (i - (cols - 1) / 2) * cell, z = z0 + (j - (rows - 1) / 2) * cell;
        const mat = new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.32, depthWrite: false });
        // draped over the ground (the field rolls): a flat square sank into the slopes
        const geo = new THREE.PlaneGeometry(cell * 0.9, cell * 0.9, 6, 6);
        geo.rotateX(-Math.PI / 2);
        const pos = geo.attributes.position;
        for (let k = 0; k < pos.count; k++) pos.setY(k, t.heightAt(x + pos.getX(k), z + pos.getZ(k)) + 0.4);
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, 0, z);
        const y = t.heightAt(x, z);
        world.scene.add(m);
        this.cells.push({ x, z, y, mat });
      }
      // a faint wall round the field: seen from home
      const w = cols * cell, h = rows * cell, wall = new THREE.Mesh(new THREE.BoxGeometry(w, 30, h), glowMat(0xffb020, 0.05));
      wall.position.set(x0, t.heightAt(x0, z0) + 15, z0);
      world.scene.add(wall);
      this.wall = wall;
    }
    reset() { this.s = { got: this.o.cols ? new Array(this.o.cols * this.o.rows).fill(false) : [] }; }
    sync() {
      if (!this.cells) return;
      this.cells.forEach((c, i) => { c.mat.color.setHex(this.s.got[i] ? 0x30e070 : 0xffb020); c.mat.opacity = this.s.got[i] ? 0.22 : 0.32; });
      if (this.wall) this.wall.visible = this.count < this.cells.length;
    }
    get count() { return this.s.got.filter(Boolean).length; }
    update(dt, d) {
      const s = this.s, n = this.cells.length, [x0, z0] = this.o.at, { cols, rows, cell, alt, vmax } = this.o;
      const pre = trn('surveyLeft', n - this.count, { k: this.count, n }) + '  ';
      const dx = Math.max(0, Math.abs(d.pos.x - x0) - cols * cell / 2), dz = Math.max(0, Math.abs(d.pos.z - z0) - rows * cell / 2);
      const off = Math.hypot(dx, dz);
      if (off > 40) return { text: tr('surveyGo', { d: m0(off) }), progress: this.count / n };
      // the height above the ground right under the drone (the field rolls)
      const agl = d.pos.y - this.terrainY(d.pos.x, d.pos.z);
      if (agl < alt[0]) return { text: pre + tr('surveyLow', { min: alt[0], max: alt[1] }), progress: this.count / n };
      if (agl > alt[1]) return { text: pre + tr('surveyHigh', { min: alt[0], max: alt[1] }), progress: this.count / n };
      const v = Math.hypot(d.vel.x, d.vel.z);
      if (v > vmax || d.w.length() > Survey.STILL_W) return { text: pre + tr('surveyFast', { v: vmax }), progress: this.count / n };
      const r = agl * Survey.FOOT;
      let fresh = false;
      this.cells.forEach((c, i) => {
        if (!s.got[i] && Math.hypot(c.x - d.pos.x, c.z - d.pos.z) <= r) { s.got[i] = true; fresh = true; }
      });
      if (fresh) this.sync();
      if (this.count === n) return { text: tr('surveyDone'), progress: 1, done: true };
      return { text: pre + tr('surveyPass', { w: m0(2 * r) }), progress: this.count / n };
    }
    terrainY(x, z) { return this.world ? this.world.terrain.heightAt(x, z) : 0; }
    markers() { return this.cells.map((c, i) => [c.x, c.z, this.s.got[i] ? 2 : 0]); }
    shotView(world, m) { const [x, z] = this.o.at, y = world.terrain.heightAt(x, z); return m.shotAt(world, x, y, z, 120, 70); }
  }
  Survey.FOOT = 0.5;    // the picture's half width under the drone, per metre of height (a 90° lens)
  Survey.STILL_W = 1.2; // turning faster than this (rad/s) blurs the photos too

  /** Film a boat for a client: keep it in the picture, from the right distance, until there is
   *  enough footage. The boat sets off with the first take-off and sails round its circle.
   *  o: {circle: [cx, cz, R], speed (m/s), min, max (m), secs (s of footage)}. */
  class Film extends Objective {
    build(world, mission) {
      const [cx, cz, R] = this.o.circle;
      this.boat = new Boat(world, cx, cz, R, this.o.speed);
      world.custom.push(this.boat);
      this._v = new V3(); this._c = new V3(); this._b = new V3();
    }
    reset() { this.s = { th: Film.PHASE0, started: false, film: 0 }; }
    sync() { if (this.boat) { this.boat.setPhase(this.s.th); this.boat.setMoving(this.s.started); } }
    always(dt, d) {
      if (!this.boat) return;
      if (d.armed && !this.s.started) { this.s.started = true; this.boat.setMoving(true); }
      this.boat.advance(dt); // (sails on after the job: the drone flies home past it)
      this.s.th = this.boat.th;
    }
    update(dt, d) {
      const s = this.s, b = this.boat, { min, max, secs } = this.o;
      const tgt = this._b.set(b.x, b.top + 1, b.z), dist = d.pos.distanceTo(tgt);
      const pre = tr('filmGot', { t: m0(s.film), n: secs }) + '  ';
      if (s.film >= secs) return { text: tr('filmDone'), progress: 1, done: true };
      const p = s.film / secs;
      if (dist > max + 30) return { text: tr('filmGo', { d: m0(dist) }), progress: p };
      if (dist > max) return { text: pre + tr('filmCloser', { d: m0(dist), min, max }), progress: p };
      if (dist < min) return { text: pre + tr('filmTooClose', { d: dist.toFixed(1), min }), progress: p };
      const to = this._v.copy(tgt).sub(d.pos).normalize(), cam = cameraDir(d, this._c);
      const off = Math.acos(clamp(to.dot(cam), -1, 1)) * 180 / Math.PI;
      if (off > Film.AIM) {
        const vert = (Math.asin(clamp(to.y, -1, 1)) - Math.asin(clamp(cam.y, -1, 1))) * 180 / Math.PI;
        const key = Math.abs(vert) > off * 0.7 ? (vert > 0 ? 'filmAimUp' : 'filmAimDown') : 'filmAim';
        return { text: pre + tr(key, { deg: m0(off) }), progress: p };
      }
      if (d.w.length() > Film.SMOOTH_W) return { text: pre + tr('filmSmooth'), progress: p };
      s.film += dt;
      if (s.film >= secs) return { text: tr('filmDone'), progress: 1, done: true };
      return { text: tr('filmRolling', { t: m0(s.film), n: secs }), progress: s.film / secs };
    }
    markers() { return [[this.boat.x, this.boat.z, 0]]; }
    shotView(world, m) { const p = this.boat.group.position; return m.shotAt(world, p.x, p.y + 1, p.z, 22, 6); }
  }
  Film.PHASE0 = Math.PI;   // where the boat waits (rad on its circle): the side nearest home
  Film.AIM = 15;           // the boat within this of the middle of the picture (deg)...
  Film.SMOOTH_W = 1.0;     // ...the drone turning slower than this (rad/s): a smooth shot

  /** A wind turbine to inspect: tower, nacelle, a three-bladed rotor facing +x (standing still),
   *  solid (capsule colliders: a gentle touch bumps, a fast one crashes). */
  class Turbine {
    constructor(world, x, z) {
      const t = world.terrain, y = t.heightAt(x, z);
      const white = new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.5 });
      const H = Turbine.HUB_H, hub = new V3(x + 4.6, y + H, z);
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.4, H - 1, 20), white);
      tower.position.set(x, y + (H - 1) / 2, z);
      const nacelle = new THREE.Mesh(new THREE.BoxGeometry(8, 3, 3), white);
      nacelle.position.set(x + 0.6, y + H, z);
      const cone = new THREE.Mesh(new THREE.SphereGeometry(1.25, 16, 12), white);
      cone.position.copy(hub);
      const parts = [tower, nacelle, cone];
      this.caps = [[new V3(x, y, z), new V3(x, y + H - 1, z), 1.4], [new V3(x - 1.7, y + H, z), new V3(x + 4.6, y + H, z), 1.7]];
      for (const a of [90, 210, 330]) {
        const r = a * Math.PI / 180, dir = new V3(0, Math.cos(r), Math.sin(r));
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.4, Turbine.BLADE, 1.3), white);
        blade.position.copy(hub).addScaledVector(dir, Turbine.BLADE / 2 + 0.6);
        blade.rotation.x = r; // its length (local y) along dir
        parts.push(blade);
        this.caps.push([hub.clone(), hub.clone().addScaledVector(dir, Turbine.BLADE + 0.6), 0.75]);
      }
      for (const m of parts) { m.castShadow = true; world.scene.add(m); }
      this.base = new V3(x, y, z); this.hub = hub;
      world.custom.push(this);
      this._h = { kind: 'building', nx: 0, ny: 0, nz: 0, depth: 0 }; // reused: 500 Hz
    }
    /** On the front of a blade (at angle a, deg; 0 = straight up), `back` m in from its tip, for
     *  a turbine at (x, z): [x, y above the ground, z]. */
    static bladePoint(x, z, a, back) {
      const r = a * Math.PI / 180, L = Turbine.BLADE + 0.6 - back;
      return [x + 4.85, Turbine.HUB_H + Math.cos(r) * L, z + Math.sin(r) * L];
    }
    collide(p, r) {
      const b = this.base;
      if (Math.abs(p.x - b.x) > 30 || Math.abs(p.z - b.z) > 30 || p.y > b.y + Turbine.HUB_H + 25) return null;
      for (const [a, c, rad] of this.caps) {
        const abx = c.x - a.x, aby = c.y - a.y, abz = c.z - a.z;
        const k = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / (abx * abx + aby * aby + abz * abz), 0, 1);
        const dx = p.x - (a.x + abx * k), dy = p.y - (a.y + aby * k), dz = p.z - (a.z + abz * k);
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= rad + r) continue;
        const h = this._h;
        if (dist > 1e-9) { h.nx = dx / dist; h.ny = dy / dist; h.nz = dz / dist; } else { h.nx = 1; h.ny = 0; h.nz = 0; }
        h.depth = rad + r - dist;
        return h;
      }
      return null;
    }
  }
  Turbine.HUB_H = 50;   // hub height above the ground (m)
  Turbine.BLADE = 22;   // blade length (m)

  // ------------------------------------------------------------------------------------------
  // The missions. Each makes fresh objectives (a mission is built once per flight).
  // the wind farm on the ridge north-west of the pad (Green Hills): two turbines 190 m apart
  const TURBINES = [[-433, 250], [-442, 442]];
  const DEFS = {
    // a hiker lost somewhere in a 140 m circle of dense forest 600 m south-west; smoke after 2.5 min
    mission_rescue: () => ({ steps: [new Search({ area: [-420, -450], r: 140, at: [-352, -536], smokeAfter: 150 }), new LandHome()] }),
    // a 500 g first-aid kit for a mountain hut 950 m west, 70 m up, past a ridge 170 m above home
    mission_delivery: () => ({ steps: [new Deliver({ at: [-904, -294], kg: 0.5, clear: 30, shot: [24, 8] }), new LandHome()] }),
    // the wind farm: on each turbine three points (door or tower flange, the nacelle's back, a
    // blade tip), each photographed from 5-15 m
    mission_inspection: () => {
      const [[ax, az], [bx, bz]] = TURBINES;
      return {
        props: TURBINES.map(([x, z]) => ({ prepare: (w) => { w.terrain.addFlatten(x, z, 6, 14); w.terrain.reserve(x, z, 30); }, build: (w) => new Turbine(w, x, z) })),
        steps: [
          new Photos({
            min: 5, max: 15,
            points: [
              [ax + 1.5, 4, az, 1, 0], [ax - 3.45, Turbine.HUB_H, az, -1, 0], [...Turbine.bladePoint(ax, az, 210, 1.5), 1, 0],
              [bx - 1.2, 26, bz, -1, 0], [bx - 3.45, Turbine.HUB_H, bz, -1, 0], [...Turbine.bladePoint(bx, bz, 330, 1.5), 1, 0],
            ],
          }),
          new LandHome(),
        ],
      };
    },
    // map a 160 x 100 m field 450 m north-east, for a farmer: 40 squares, from 30-60 m up
    mission_survey: () => ({ steps: [new Survey({ at: [200, 400], cols: 8, rows: 5, cell: 20, alt: [30, 60], vmax: 10 }), new LandHome()] }),
    // film the boat on the lake for 30 s: from 8-25 m, the boat in the middle of the picture
    mission_film: () => ({ steps: [new Film({ circle: [80, -65, 42], speed: 3, min: 8, max: 25, secs: 30 }), new LandHome()] }),
    // medicine to a farm 500 m south, in the wind; the GPS is lost 220 m out (ATTI: by hand, there
    // and back)
    mission_courier: () => ({ faults: [{ kind: 'gps', v: true, at: 220 }], steps: [new Deliver({ at: [-100, -500], kg: 0.3, go: 'courierGo', clear: 32, shot: [26, 9] }), new LandHome()] }),
  };

  // (own keys only: an id like 'constructor' from the app must not reach Object.prototype)
  function create(id) { return Object.prototype.hasOwnProperty.call(DEFS, id) ? new Mission(id, DEFS[id]()) : null; }

  window.QMissions = { create, ids: Object.keys(DEFS), Mission, Objective, Search, Deliver, Photos, Survey, Film, Turbine, LandHome, cameraDir };
})();
