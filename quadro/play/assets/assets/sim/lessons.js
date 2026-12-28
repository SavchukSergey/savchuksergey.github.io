// Training lessons: objectives, world markers and progress tracking.
(function () {
  'use strict';
  const V3 = THREE.Vector3;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const PAD_R = 2.2;    // landing pad radius (m; world.js draws it this size)
  const LOS_BACK = 6;   // the pilot stands this far behind the launch pad (m; the line-of-sight view)
  // the player's language (i18n.js), looked up when a text is made: the language is set at 'load'
  const tr = (key, params) => window.QI18n.t(key, params);
  const trn = (key, n, params) => window.QI18n.plural(key, n, params);
  // a prompt that says Space: with a controller flying, its arm button instead (key + 'Pad')
  const trArm = (key) => (window.QI18n.armButton ? tr(key + 'Pad', { button: window.QI18n.armButton }) : tr(key));

  /** Standing on the ground, not sliding, within r of (x, z): the home pad by default. */
  function settledAt(d, x = d.home.x, z = d.home.z, r = PAD_R) {
    return d.onGround && d.vel.length() < 0.3 && Math.hypot(d.pos.x - x, d.pos.z - z) < r;
  }

  function glowMat(color, opacity) {
    return new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity == null ? 0.35 : opacity, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  }

  class Beacon {
    constructor(scene, x, y, z, height) {
      this.group = new THREE.Group();
      this.group.position.set(x, y, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, height, 8), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
      pole.position.y = height / 2; pole.castShadow = true;
      this.ballMat = new THREE.MeshStandardMaterial({ color: 0x888888, emissive: 0x000000, roughness: 0.4 });
      this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 14), this.ballMat);
      this.ball.position.y = height;
      this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 120, 12, 1, true), glowMat(0x40ff80, 0.18));
      this.beam.position.y = height + 60;
      this.group.add(pole, this.ball, this.beam);
      scene.add(this.group);
      this.top = new V3(x, y + height, z);
      this.setState('idle');
    }
    setState(s) {
      this.state = s;
      const c = s === 'active' ? 0x30ff70 : s === 'done' ? 0x3080ff : 0x777777;
      this.ballMat.color.setHex(c);
      this.ballMat.emissive.setHex(s === 'idle' ? 0x000000 : c);
      this.ballMat.emissiveIntensity = s === 'active' ? 1.5 : 0.5;
      this.beam.visible = s === 'active';
    }
  }

  class Ring {
    constructor(world, center, normal, R) {
      this.c = center.clone(); this.n = normal.clone().normalize(); this.R = R; this.tube = 0.14;
      // (transparent from the start, opaque by its opacity: flipping .transparent later kept the
      // program compiled opaque (alpha forced to 1) - a passed ring never went see-through, #482)
      this.mat = new THREE.MeshStandardMaterial({ color: 0xff8a20, emissive: 0xff6a00, emissiveIntensity: 0.6, roughness: 0.4, transparent: true });
      this.mesh = new THREE.Mesh(new THREE.TorusGeometry(R, this.tube, 10, 48), this.mat);
      this.mesh.position.copy(center);
      this.mesh.lookAt(center.clone().add(this.n));
      this.mesh.castShadow = true;
      world.scene.add(this.mesh);
      // support post
      const groundY = world.terrain.heightAt(center.x, center.z);
      const postH = center.y - R - groundY;
      if (postH > 0.2) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, postH, 6), new THREE.MeshStandardMaterial({ color: 0x555555 }));
        post.position.set(center.x, groundY + postH / 2, center.z);
        world.scene.add(post);
        // (solid: it was drawn but flown through, #439)
        this.post = { x: center.x, z: center.z, y0: groundY, y1: center.y - R, r: 0.05 };
      }
      world.custom.push(this);
      this.setState('idle');
    }
    setState(s) {
      this.state = s;
      const c = s === 'next' ? 0x30ff70 : s === 'done' ? 0x4070ff : 0xff8a20;
      this.mat.color.setHex(c); this.mat.emissive.setHex(c);
      this.mat.emissiveIntensity = s === 'next' ? 1.2 : 0.35;
      this.mat.opacity = s === 'done' ? 0.45 : 1;
      this.mat.depthWrite = s !== 'done'; // (a passed ring doesn't hide the next one behind it)
    }
    /** A hit on the axis, [a] along it from the centre (a ring smaller than the drone). */
    _axisHit(a, r) {
      const h = this._hit || (this._hit = { kind: 'gate', nx: 0, ny: 0, nz: 0, depth: 0 });
      const s = a < 0 ? -1 : 1;
      h.nx = this.n.x * s; h.ny = this.n.y * s; h.nz = this.n.z * s;
      h.depth = this.tube + r - Math.hypot(a, this.R);
      return h;
    }
    side(p) { return (p.x - this.c.x) * this.n.x + (p.y - this.c.y) * this.n.y + (p.z - this.c.z) * this.n.z; }
    collide(p, r) {
      const po = this.post;
      if (po && p.y > po.y0 - r && p.y < po.y1 + r) {
        // the post: a vertical rod from the ground to the ring's bottom, pushed out sideways
        const dx = p.x - po.x, dz = p.z - po.z, d = Math.hypot(dx, dz);
        if (d < po.r + r) {
          const h = this._hit || (this._hit = { kind: 'gate', nx: 0, ny: 0, nz: 0, depth: 0 });
          if (d > 1e-9) { h.nx = dx / d; h.nz = dz / d; } else { h.nx = this.n.x; h.nz = this.n.z; }
          h.ny = 0; h.depth = po.r + r - d;
          return h;
        }
      }
      const lx = p.x - this.c.x, ly = p.y - this.c.y, lz = p.z - this.c.z;
      if (lx * lx + ly * ly + lz * lz > (this.R + 1) * (this.R + 1)) return null;
      const a = lx * this.n.x + ly * this.n.y + lz * this.n.z;
      const ix = lx - a * this.n.x, iy = ly - a * this.n.y, iz = lz - a * this.n.z;
      const rho = Math.hypot(ix, iy, iz);
      // (on the axis: every point of the circle is as far, sqrt(a^2 + R^2); it was taken as the centre)
      if (rho < 1e-9) return Math.hypot(a, this.R) >= this.tube + r ? null : this._axisHit(a, r);
      const cx = ix / rho * this.R, cy = iy / rho * this.R, cz = iz / rho * this.R;
      const dx = lx - cx, dy = ly - cy, dz = lz - cz;
      const d = Math.hypot(dx, dy, dz);
      if (d >= this.tube + r) return null;
      const h = this._hit || (this._hit = { kind: 'gate', nx: 0, ny: 0, nz: 0, depth: 0 }); // reused: 500 Hz
      // (exactly on the tube's centre circle: no direction from it, push out along the gate's axis)
      if (d > 1e-9) { h.nx = dx / d; h.ny = dy / d; h.nz = dz / d; } else { h.nx = this.n.x; h.ny = this.n.y; h.nz = this.n.z; }
      h.depth = this.tube + r - d;
      return h;
    }
  }

  // ------------------------------------------------------------------------------------------
  class Lesson {
    constructor(id) { this.id = id; this.spawn = { x: 0, z: 0, yaw: 0 }; }
    prepare(world) { }
    build(world) { this.reset(); }
    reset() { this.done = false; this.t = 0; this.lastProgress = 0; }
    /** Counts the time `ok` holds without a break (this.landT); true once it has lasted `secs`. */
    held(dt, ok, secs = 1) { this.landT = ok ? (this.landT || 0) + dt : 0; return this.landT > secs; }
    /** Called by the host every frame. A crashed drone can never satisfy an objective:
     *  until the pilot resets, the lesson reports a failure instead of evaluating `update`. */
    tick(dt, d) {
      if (d.crashed && !this.done) return { text: tr('crashed'), progress: this.lastProgress, failed: true };
      const st = this.update(dt, d);
      if (st) this.lastProgress = st.progress;
      return st;
    }
    /** Lesson-specific objective logic; returns {text, progress, done?, score?} or null. */
    update(dt, d) { return null; }
    markers() { return []; }
    /** The camera for the lesson's picture in the app (?shot=1): {from, at} ([x, y, z] each), or
     *  null for the map's own view from behind the pad. By default: 34 m short of the first
     *  objective, coming from the pad, 18 m up. */
    shotView(world) {
      const m = this.markers();
      if (!m.length) return null;
      const t = world.terrain, [x, z] = m[0], sx = this.spawn.x, sz = this.spawn.z;
      const L = Math.hypot(x - sx, z - sz);
      if (L < 15) return null;
      // high enough to look over the trees and barns near the camera
      const fx = x - (x - sx) / L * 34, fz = z - (z - sz) / L * 34, gy = t.heightAt(x, z);
      return { from: [fx, Math.max(t.heightAt(fx, fz), gy) + 18, fz], at: [x, gy + 4, z] };
    }
    /** A camera `back` m from (x, y, z) towards the lesson's pad, `up` m above it, looking at it. */
    shotAt(world, x, y, z, back, up, lookUp = 0) {
      const sx = this.spawn.x, sz = this.spawn.z, L = Math.hypot(x - sx, z - sz) || 1;
      const fx = x - (x - sx) / L * back, fz = z - (z - sz) / L * back;
      return { from: [fx, Math.max(y, world.terrain.heightAt(fx, fz) + 1.5) + up, fz], at: [x, y + lookUp, z] };
    }
  }

  class Hover extends Lesson {
    build(world) {
      const y = world.terrain.heightAt(0, 0);
      for (const h of [2, 5]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(6, 0.05, 6, 64), glowMat(0x40c0ff, 0.7));
        ring.rotation.x = Math.PI / 2; ring.position.set(0, y + h, 0);
        world.scene.add(ring);
      }
      const col = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 3, 48, 1, true), glowMat(0x40c0ff, 0.07));
      col.position.set(0, y + 3.5, 0); world.scene.add(col);
      this.reset();
    }
    reset() { super.reset(); this.acc = 0; }
    update(dt, d) {
      if (this.done) return { text: tr('hoverDone'), progress: 1 };
      if (!d.armed) return { text: trArm('hoverArm'), progress: this.acc / 10 };
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      const inBand = d.agl > 2 && d.agl < 5 && hd < 6;
      if (inBand) this.acc += dt;
      if (this.acc >= 10) { this.done = true; return { text: tr('hoverComplete'), progress: 1, done: true }; }
      let hint = tr(inBand ? 'hoverHold' : d.agl <= 2 ? 'hoverClimb' : d.agl >= 5 ? 'hoverHigh' : 'hoverDrift');
      return { text: tr('hoverProgress', { hint, t: this.acc.toFixed(1) }), progress: this.acc / 10 };
    }
    markers() { return this.done ? [] : [[0, 0, 0]]; }
  }

  class Waypoints extends Lesson {
    constructor(id) { super(id); this.pts = [[0, -45], [45, -45], [45, 15]]; }
    prepare(world) { for (const p of this.pts) world.terrain.reserve(p[0], p[1], 8); }
    build(world) {
      this.beacons = this.pts.map(p => new Beacon(world.scene, p[0], world.terrain.heightAt(p[0], p[1]), p[1], 6));
      this.reset();
    }
    reset() { super.reset(); this.i = 0; this.landT = 0; if (this.beacons) this.beacons.forEach((b, k) => b.setState(k === 0 ? 'active' : 'idle')); }
    update(dt, d) {
      const n = this.beacons.length;
      if (this.done) return { text: tr('wpDone'), progress: 1 };
      if (this.i < n) {
        const b = this.beacons[this.i];
        const dx = d.pos.x - b.top.x, dz = d.pos.z - b.top.z, dh = Math.hypot(dx, dz);
        if (dh < 4 && Math.abs(d.pos.y - b.top.y) < 4) {
          b.setState('done'); this.i++;
          if (this.i < n) this.beacons[this.i].setState('active');
        }
        // (the last one just reached: still 'n of n', not 'n + 1 of n', until the home leg's text)
        return { text: tr('wpBeacon', { i: Math.min(this.i + 1, n), n, d: dh.toFixed(0) }), progress: this.i / (n + 1) };
      }
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      if (this.held(dt, settledAt(d))) { this.done = true; return { text: tr('wpLanded'), progress: 1, done: true }; }
      return { text: tr('wpReturn', { d: hd.toFixed(0) }), progress: n / (n + 1) };
    }
    markers() {
      const m = this.beacons.map(b => [b.top.x, b.top.z, b.state === 'active' ? 0 : b.state === 'done' ? 2 : 1]);
      if (this.i >= this.beacons.length && !this.done) m.push([0, 0, 0]);
      return m;
    }
  }

  class Landing extends Lesson {
    constructor(id) { super(id); this.target = [-20, -70]; }
    prepare(world) { world.terrain.addFlatten(this.target[0], this.target[1], 5, 25); world.terrain.reserve(this.target[0], this.target[1], 12); }
    build(world) {
      world.addPad(this.target[0], this.target[1], '#30e0ff');
      this.beacon = new Beacon(world.scene, this.target[0] + 3.2, world.terrain.heightAt(this.target[0] + 3.2, this.target[1]), this.target[1], 2.2);
      this.beacon.setState('active');
      this.reset();
    }
    reset() { super.reset(); this.landT = 0; this.left = false; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const dx = d.pos.x - this.target[0], dz = d.pos.z - this.target[1], dh = Math.hypot(dx, dz);
      if (d.agl > 1.5) this.left = true;
      if (this.left && d.onGround && d.vel.length() < 0.25) {
        this.landT += dt;
        if (this.landT > 1.2) {
          if (dh < 2.2) {
            this.done = true;
            this.resultText = tr('landPerfect', { cm: (dh * 100).toFixed(0) });
            return { text: this.resultText, progress: 1, done: true, score: dh };
          }
          return { text: tr('landMissed', { d: dh.toFixed(1) }), progress: 0.5 };
        }
      } else this.landT = 0;
      return { text: tr('landFly', { d: dh.toFixed(0) }), progress: this.left ? 0.5 : 0.1 };
    }
    markers() { return [[this.target[0], this.target[1], this.done ? 2 : 0]]; }
  }

  // ------------------------------------------------------------------------------------------
  // Orientation: flying while seen from the ground, with the nose pointing at the pilot or along the
  // path. Both start in the line-of-sight view (the app sets it).
  const DEGR = 180 / Math.PI;
  /** Pilot's eye position (x, z): as the line-of-sight camera, LOS_BACK m behind the launch pad. */
  function pilotXZ(d) { const y = d.homeYaw || 0; return [d.home.x + Math.sin(y) * LOS_BACK, d.home.z + Math.cos(y) * LOS_BACK]; }
  /** Compass bearing (deg) from (x1, z1) towards (x2, z2). */
  function bearing(x1, z1, x2, z2) { return (Math.atan2(x2 - x1, -(z2 - z1)) * DEGR + 360) % 360; }
  function angleDiff(a, b) { return Math.abs(((a - b) % 360 + 540) % 360 - 180); }

  /** Nose-in hover: hold the drone in a sphere in front of the pilot, facing them, for 10 s. Every
   *  control feels mirrored: right stick right moves the drone to the pilot's left. */
  class NoseIn extends Lesson {
    build(world) {
      const y = world.terrain.heightAt(0, -12);
      this.target = new V3(0, y + 4, -12);
      this.sphereMat = glowMat(0xffd040, 0.18);
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(NoseIn.R, 24, 16), this.sphereMat);
      sphere.position.copy(this.target); world.scene.add(sphere);
      this.reset();
    }
    reset() { super.reset(); this.acc = 0; }
    markers() { return [[this.target.x, this.target.z, this.done ? 2 : 0]]; }
    update(dt, d) {
      if (this.done) return { text: tr('noseDone'), progress: 1 };
      const [px, pz] = pilotXZ(d);
      const off = angleDiff(d.heading, bearing(d.pos.x, d.pos.z, px, pz));
      const inside = d.pos.distanceTo(this.target) < NoseIn.R, facing = off < NoseIn.MAX_OFF;
      const ok = inside && facing && !d.onGround;
      this.sphereMat.color.setHex(ok ? 0x40ff70 : 0xffd040);
      if (ok) this.acc += dt;
      if (this.acc >= NoseIn.HOLD) { this.done = true; return { text: tr('noseComplete'), progress: 1, done: true }; }
      const hint = !d.armed ? tr('noseArm') : !inside ? tr('noseSphere', { d: d.pos.distanceTo(this.target).toFixed(0) }) :
        !facing ? tr('noseYaw', { deg: off.toFixed(0) }) : tr('noseHold');
      return { text: tr('noseProgress', { hint, t: this.acc.toFixed(1), total: NoseIn.HOLD }), progress: this.acc / NoseIn.HOLD };
    }
  }
  NoseIn.R = 2.5; NoseIn.MAX_OFF = 30; NoseIn.HOLD = 10;

  /** Box route: four beacons in a square in front of the pilot, flown with the nose pointing where
   *  the drone goes (one leg comes straight back towards the pilot), then land on the pad. Scored
   *  by how much of the time the nose was forward; under 70 % the route has to be flown again. */
  class OrientBox extends Lesson {
    constructor(id) { super(id); this.pts = [[-20, -15], [-20, -55], [20, -55], [20, -15]]; }
    prepare(world) { for (const p of this.pts) world.terrain.reserve(p[0], p[1], 6); }
    build(world) {
      this.beacons = this.pts.map(p => new Beacon(world.scene, p[0], world.terrain.heightAt(p[0], p[1]), p[1], 5));
      this.reset();
    }
    reset() {
      super.reset(); this.i = 0; this.landT = 0; this.fwdT = 0; this.moveT = 0; this.routeT = 0; this.lost = false;
      if (this.beacons) this.beacons.forEach((b, k) => b.setState(k === 0 ? 'active' : 'idle'));
    }
    /** Share of the route with the nose forward. Only time spent moving can show a direction, but
     *  at least half the route's time counts: creeping along below the speed that tells was a way
     *  to fly it nose-backwards with nothing counted. */
    get noseFwd() { const t = Math.max(this.moveT, 0.5 * this.routeT); return t > 0 ? this.fwdT / t : 1; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      if (this.lost) return { text: this.resultText, progress: 0.9, failed: true }; // until Reset
      const n = this.beacons.length;
      // nose forward: while moving (> 0.5 m/s) away from the pad, within 45 deg of the direction of travel
      const hs = Math.hypot(d.vel.x, d.vel.z);
      if (this.i >= 1 && this.i <= n && !d.onGround) this.routeT += dt;
      if (this.i >= 1 && this.i <= n && hs > OrientBox.MOVING && !d.onGround) {
        this.moveT += dt;
        if (angleDiff(d.heading, bearing(0, 0, d.vel.x, d.vel.z)) < 45) this.fwdT += dt;
      }
      const pct = tr('boxNoseFwd', { p: Math.round(this.noseFwd * 100) });
      if (this.i < n) {
        const b = this.beacons[this.i];
        const dh = Math.hypot(d.pos.x - b.top.x, d.pos.z - b.top.z);
        if (dh < 4 && Math.abs(d.pos.y - b.top.y) < 4) {
          b.setState('done'); this.i++;
          if (this.i < n) this.beacons[this.i].setState('active');
        }
        return { text: tr('boxBeacon', { i: Math.min(this.i + 1, n), n, d: dh.toFixed(0), extra: this.i ? pct : tr('boxTurnFirst') }), progress: this.i / (n + 1) };
      }
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      if (this.held(dt, settledAt(d))) {
        const p = Math.round(this.noseFwd * 100);
        if (this.noseFwd < OrientBox.PASS) {
          this.lost = true;
          this.resultText = tr('boxFailed', { p, need: OrientBox.PASS * 100 });
          return { text: this.resultText, progress: 0.9, failed: true };
        }
        this.done = true;
        this.resultText = tr('boxDone', { p });
        return { text: this.resultText, progress: 1, done: true, score: p };
      }
      return { text: tr('boxReturn', { d: hd.toFixed(0), pct }), progress: n / (n + 1) };
    }
    markers() {
      const m = this.beacons.map(b => [b.top.x, b.top.z, b.state === 'active' ? 0 : b.state === 'done' ? 2 : 1]);
      if (this.i >= this.beacons.length && !this.done) m.push([0, 0, 0]);
      return m;
    }
  }
  OrientBox.PASS = 0.7; OrientBox.MOVING = 0.5;

  // ------------------------------------------------------------------------------------------
  // Camera-drone (DJI-style) skills, in GPS mode.

  /** ALT is not ground clearance: climb to ALT 15 m over the pad, fly to a beacon on the nearest
   *  big hill (about 20 m higher than the pad on the hills map) - at ALT 15 m the slope comes up to
   *  meet the drone - then come back and land. GND (vision sensors) is the number that warns. */
  class TerrainLesson extends Lesson {
    /** The highest ground 80-200 m from the pad (the lesson map's hill). */
    static findHill(terrain) {
      let best = null;
      for (let r = 80; r <= 200; r += 10) for (let a = 0; a < 360; a += 5) {
        const x = Math.sin(a * Math.PI / 180) * r, z = -Math.cos(a * Math.PI / 180) * r, g = terrain.heightAt(x, z);
        if (!best || g > best.g) best = { x, z, g };
      }
      return best;
    }
    build(world) {
      const h = TerrainLesson.findHill(world.terrain);
      this.padY = world.terrain.heightAt(0, 0);
      this.beacon = new Beacon(world.scene, h.x, h.g, h.z, TerrainLesson.POLE);
      this.reset();
    }
    reset() { super.reset(); this.step = 0; this.landT = 0; this.warned = false; if (this.beacon) this.beacon.setState('idle'); }
    markers() { return this.step <= 1 ? [[this.beacon.top.x, this.beacon.top.z, this.step === 1 ? 0 : 1]] : [[0, 0, this.done ? 2 : 0]]; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const alt = d.pos.y - d.home.y, hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      const b = this.beacon.top, above = b.y - TerrainLesson.POLE - this.padY;
      if (this.step === 0) {
        if (alt >= TerrainLesson.ALT - 0.5) { this.step = 1; this.beacon.setState('active'); }
        else return { text: tr('terClimb', { alt: TerrainLesson.ALT, now: Math.max(0, alt).toFixed(0) }), progress: 0.1 };
      }
      if (this.step === 1) {
        const dist = Math.hypot(d.pos.x - b.x, d.pos.z - b.z);
        if (dist < 5 && Math.abs(d.pos.y - b.y) < 4) { this.step = 2; this.beacon.setState('done'); }
        else {
          const low = !d.onGround && d.agl < 8 && hd > 30;
          if (low) this.warned = true;
          const rise = alt - d.agl; // how much higher the ground is here than at the pad
          const text = low
            ? rise > 3
              ? tr('terLowRise', { gnd: d.agl.toFixed(0), alt: alt.toFixed(0), rise: rise.toFixed(0) })
              : tr('terLow', { gnd: d.agl.toFixed(0) })
            : tr('terFly', { d: dist.toFixed(0), above: above.toFixed(0) });
          return { text, progress: 0.2 + 0.5 * (1 - Math.min(1, dist / 200)) };
        }
      }
      if (this.held(dt, settledAt(d))) {
        this.done = true;
        this.resultText = this.warned
          ? tr('terDoneWarned')
          : tr('terDone');
        return { text: this.resultText, progress: 1, done: true };
      }
      return { text: tr('terHome', { alt: (b.y - d.home.y).toFixed(0), d: hd.toFixed(0) }), progress: 0.8 };
    }
  }
  TerrainLesson.ALT = 15; TerrainLesson.POLE = 5;

  /** Return-to-Home: fly out of sight to a beacon, start RTH, watch it climb and turn for home, then
   *  cancel it on the way and land on the pad yourself (the take-over is the part that matters). */
  class RthLesson extends Lesson {
    constructor(id) { super(id); this.far = [-140, -200]; }
    prepare(world) { world.terrain.reserve(this.far[0], this.far[1], 8); }
    build(world) {
      const [x, z] = this.far;
      this.beacon = new Beacon(world.scene, x, world.terrain.heightAt(x, z), z, 10);
      this.beacon.setState('active');
      this.reset();
    }
    reset() { super.reset(); this.step = 0; this.landT = 0; this.note = ''; this.lost = false; this.rthFlown = 0; this.lastHd = null; if (this.beacon) this.beacon.setState('active'); }
    markers() { return this.step === 0 ? [[this.far[0], this.far[1], 0]] : [[0, 0, this.done ? 2 : 0]]; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      const b = this.beacon.top;
      if (this.step === 0) {
        const dist = Math.hypot(d.pos.x - b.x, d.pos.z - b.z);
        if (dist < 8 && Math.abs(d.pos.y - b.y) < 8) { this.step = 1; this.beacon.setState('done'); }
        else return { text: tr('rthFlyOut', { d: dist.toFixed(0) }), progress: 0.1 };
      }
      if (this.step === 1) {
        if (d.rth) { this.step = 2; this.note = ''; }
        else return { text: this.note + tr(this.note ? 'rthPressAgain' : 'rthPress'), progress: 0.3 };
      }
      if (this.step === 2) {
        // how far RTH itself has brought the drone home (over every try of this attempt)
        if (d.rth && this.lastHd != null) this.rthFlown += Math.max(0, this.lastHd - hd);
        this.lastHd = d.rth ? hd : null;
        if ((d.rth && d.rth.phase === 'land') || this.lost) {
          this.lost = true; // stays failed: RTH landing and disarming must not count as the pilot's landing
          this.resultText = tr('rthLost');
          return { text: this.resultText, progress: 0.6, failed: true };
        }
        if (!d.rth) {
          if (hd <= RthLesson.TAKEOVER && this.rthFlown >= RthLesson.MIN_RTH) this.step = 3;
          else if (hd <= RthLesson.TAKEOVER) {
            // flown back by hand and RTH only switched on near home: that's not the exercise
            this.step = 1;
            this.note = tr('rthShort', { d: this.rthFlown.toFixed(0), past: RthLesson.TAKEOVER + RthLesson.MIN_RTH });
          } else { this.step = 1; this.note = tr('rthEarly', { d: hd.toFixed(0) }); }
        } else {
          const ph = d.rth.phase === 'climb' ? tr('rthClimb') : tr('rthHome', { d: hd.toFixed(0) });
          const now = hd <= RthLesson.TAKEOVER ? tr('rthCancelNow') : tr('rthCancelWithin', { d: RthLesson.TAKEOVER });
          return { text: tr('rthStatus', { phase: ph, now }), progress: 0.5 };
        }
        if (this.step === 1) return { text: this.note + tr('rthPressAgain'), progress: 0.3 };
      }
      // step 3: land on the pad by hand
      if (d.rth) { this.step = 2; return { text: tr('rthBackOn'), progress: 0.5 }; }
      if (this.held(dt, settledAt(d))) {
        this.done = true;
        this.resultText = tr('rthDone');
        return { text: this.resultText, progress: 1, done: true };
      }
      return { text: tr('rthControl', { d: hd.toFixed(0) }), progress: 0.8 };
    }
  }
  RthLesson.TAKEOVER = 80; // cancel RTH within this distance of home (m)
  RthLesson.MIN_RTH = 60;   // RTH itself must bring the drone at least this far (m)

  /** Orbit: circle a radio mast once with the camera on it (nose within 20 deg of the mast), at
   *  12-30 m from it and 6-35 m up. Scored by how steady the radius is. */
  class Orbit extends Lesson {
    constructor(id) { super(id); this.subject = [-70, -40]; }
    prepare(world) { world.terrain.reserve(this.subject[0], this.subject[1], 32); }
    build(world) {
      const [x, z] = this.subject, y = world.terrain.heightAt(x, z);
      this.base = y;
      const mat = new THREE.MeshStandardMaterial({ color: 0xd84a3a, roughness: 0.6 });
      const white = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 });
      for (let i = 0; i < 6; i++) {
        const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.45 - i * 0.05, 0.5 - i * 0.05, 3, 10), i % 2 ? white : mat);
        seg.position.set(x, y + 1.5 + i * 3, z); seg.castShadow = true; world.scene.add(seg);
      }
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff3020 }));
      lamp.position.set(x, y + 18.4, z); world.scene.add(lamp);
      if (world.addCollider) world.addCollider(new V3(x - 0.5, y - 1, z - 0.5), new V3(x + 0.5, y + 18.8, z + 0.5), 'building');
      this.reset();
    }
    // the radius kept as running sums (n, sum, sum of squares), not a list: 60 samples a second for as long as one circles
    reset() { super.reset(); this.swept = 0; this.lastA = null; this.bad = 0; this.rn = 0; this.rsum = 0; this.rsq = 0; }
    shotView(world) { const [x, z] = this.subject; return this.shotAt(world, x, this.base + 9, z, 26, 2); }
    markers() { return [[this.subject[0], this.subject[1], this.done ? 2 : 0]]; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const [sx, sz] = this.subject, dx = d.pos.x - sx, dz = d.pos.z - sz, r = Math.hypot(dx, dz), up = d.pos.y - this.base;
      const off = angleDiff(d.heading, bearing(d.pos.x, d.pos.z, sx, sz));
      const inR = r >= Orbit.R_MIN && r <= Orbit.R_MAX, inH = up >= 6 && up <= 35, aimed = off < Orbit.AIM;
      const a = Math.atan2(dz, dx);
      if (inR && inH && aimed && !d.onGround) {
        if (this.lastA != null) { let da = a - this.lastA; da -= 2 * Math.PI * Math.round(da / (2 * Math.PI)); this.swept += da; }
        this.lastA = a; this.bad = 0; this.rn++; this.rsum += r; this.rsq += r * r;
      } else if (this.lastA != null && (this.bad += dt) > 1) { this.swept = 0; this.lastA = null; this.rn = 0; this.rsum = 0; this.rsq = 0; } // broken off: start again
      const deg = Math.abs(this.swept) * DEGR;
      if (deg >= 360) {
        const mean = this.rsum / this.rn, sd = Math.sqrt(Math.max(0, this.rsq / this.rn - mean * mean));
        this.done = true;
        this.resultText = tr('orbitDone', { r: mean.toFixed(0), sd: sd.toFixed(1) });
        return { text: this.resultText, progress: 1, done: true, score: sd };
      }
      const hint = !inR ? (r < Orbit.R_MIN ? tr('orbitClose') : tr('orbitFly', { min: Orbit.R_MIN, max: Orbit.R_MAX, d: r.toFixed(0) })) :
        !inH ? tr('orbitHeight') : !aimed ? tr('orbitAim', { deg: off.toFixed(0) }) : tr('orbitGo');
      return { text: tr('orbitProgress', { hint, deg: deg.toFixed(0) }), progress: deg / 360 };
    }
  }
  Orbit.R_MIN = 12; Orbit.R_MAX = 30; Orbit.AIM = 20;

  /** Cinematic flyover: from beacon A to beacon B (120 m) without jerks: scored by how calm the
   *  drone's rotation was (RMS body rate) on the way, at a filming speed (2-10 m/s on average). */
  class Cine extends Lesson {
    constructor(id) { super(id); this.a = [100, -30]; this.b = [100, -150]; }
    prepare(world) { for (const p of [this.a, this.b]) world.terrain.reserve(p[0], p[1], 6); }
    build(world) {
      this.beacons = [this.a, this.b].map(([x, z]) => new Beacon(world.scene, x, world.terrain.heightAt(x, z), z, 8));
      this.reset();
    }
    reset() {
      super.reset(); this.phase = 0; this.rolling = false; this.t = 0; this.w2 = 0; this.n = 0; this.note = '';
      if (this.beacons) { this.beacons[0].setState('active'); this.beacons[1].setState('idle'); }
    }
    markers() { return this.beacons.map((b, k) => [b.top.x, b.top.z, k === this.phase && !this.done ? 0 : this.phase > k ? 2 : 1]); }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const tgt = this.beacons[Math.min(this.phase, 1)].top;
      const dist = Math.hypot(d.pos.x - tgt.x, d.pos.z - tgt.z);
      const at = dist < 6 && Math.abs(d.pos.y - tgt.y) < 8;
      if (this.phase === 0) {
        if (at) { this.phase = 1; this.t = 0; this.w2 = 0; this.n = 0; this.beacons[0].setState('done'); this.beacons[1].setState('active'); }
        return { text: tr('cineStart', { note: this.note, d: dist.toFixed(0) }), progress: 0.1 };
      }
      // the shot starts when the drone leaves A: a still hover there first would water the score down
      if (!this.rolling) {
        const a = this.beacons[0].top;
        if (Math.hypot(d.pos.x - a.x, d.pos.z - a.z) < 6) return { text: tr('cineAtA'), progress: 0.2 };
        this.rolling = true;
      }
      this.t += dt; this.w2 += d.w.lengthSq(); this.n++;
      if (at) {
        const rms = Math.sqrt(this.w2 / this.n), v = (Cine.LEN - 12) / this.t; // timed from leaving A to reaching B (6 m zones)
        if (v < 2 || v > 10) {
          const note = tr('cineSpeed', { v: v.toFixed(1) });
          this.reset(); this.note = note;
          return { text: this.note + tr('cineRetry'), progress: 0.1 };
        }
        const score = Math.round(100 * Math.exp(-rms / Cine.RMS_SCALE));
        this.done = true;
        this.resultText = tr('cineDone', { s: score, v: v.toFixed(1) });
        return { text: this.resultText, progress: 1, done: true, score };
      }
      const rmsNow = this.n ? Math.sqrt(this.w2 / this.n) : 0;
      return { text: tr('cineRolling', { s: Math.round(100 * Math.exp(-rmsNow / Cine.RMS_SCALE)), d: dist.toFixed(0) }), progress: 0.2 + 0.8 * (1 - dist / Cine.LEN) };
    }
  }
  Cine.LEN = 120;        // A to B (m)
  Cine.RMS_SCALE = 0.5;  // rad/s of RMS body rate that scores 37 %

  // ------------------------------------------------------------------------------------------
  // Failure drills: something goes wrong on the way out; get the drone home and down safely.

  /** Fly out to a beacon; the failure strikes there ([triggered]); then land on the home pad
   *  (within [pad] m). Landing anywhere else ends the drill. */
  class FailDrill extends Lesson {
    constructor(id, far, pad) { super(id); this.far = far; this.pad = pad; }
    prepare(world) { world.terrain.reserve(this.far[0], this.far[1], 8); }
    build(world) {
      const [x, z] = this.far;
      this.beacon = new Beacon(world.scene, x, world.terrain.heightAt(x, z), z, 10);
      this.reset();
    }
    reset() { super.reset(); this.step = 0; this.landT = 0; this.lost = false; this.failT = 0; if (this.beacon) this.beacon.setState('active'); }
    markers() { return this.step === 0 ? [[this.far[0], this.far[1], 0]] : [[0, 0, this.done ? 2 : 0]]; }
    /** Whether the failure strikes now (default: at the beacon). */
    triggered(d, hd) { const b = this.beacon.top; return Math.hypot(d.pos.x - b.x, d.pos.z - b.z) < 8 && Math.abs(d.pos.y - b.y) < 10; }
    strike(d) { }
    /** Extra pass condition at the landing: an error text, or null. */
    landingError(d) { return null; }
    score(d, hd) { return undefined; }
    hint(d, hd) { return tr('drillHome', { d: hd.toFixed(0) }); }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      if (this.lost) return { text: this.resultText, progress: 0.9, failed: true };
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      if (this.step === 0) {
        if (!this.triggered(d, hd)) {
          const b = this.beacon.top;
          return { text: tr('drillFlyOut', { d: Math.hypot(d.pos.x - b.x, d.pos.z - b.z).toFixed(0) }), progress: 0.1 };
        }
        this.step = 1; this.beacon.setState('done'); this.strike(d);
      }
      this.failT += dt;
      if (d.onGround && d.vel.length() < 0.3 && this.failT > 1) this.landT += dt; else this.landT = 0;
      if (this.landT > 1) {
        const err = hd > this.pad ? tr('drillOffPad', { d: hd.toFixed(0) }) : this.landingError(d);
        if (err) { this.lost = true; this.resultText = tr('drillRetry', { err }); return { text: this.resultText, progress: 0.9, failed: true }; }
        const score = this.score(d, hd);
        this.done = true;
        this.resultText = this.doneText(d, hd);
        return { text: this.resultText, progress: 1, done: true, score };
      }
      return { text: this.hint(d, hd), progress: 0.3 + 0.6 * clamp(1 - hd / 250, 0, 1) };
    }
  }

  /** GPS loss: ATTI mode, drifting in the wind; land on the pad by hand. Score: distance (m). */
  class GpsLossDrill extends FailDrill {
    constructor(id) { super(id, [-80, -110], 3); }
    strike(d) { d.failure('gps', true); }
    score(d, hd) { return +hd.toFixed(2); }
    hint(d, hd) { return tr('gpsHint', { d: hd.toFixed(0) }); }
    doneText(d, hd) { return tr('gpsDone', { d: hd.toFixed(1) }); }
  }

  /** Battery fault: the charge drops to 30 % and drains fast; home before the forced landing.
   *  Score: charge left (%). */
  class BatteryDrill extends FailDrill {
    constructor(id) { super(id, [-150, -180], 4); }
    strike(d) {
      d.mah = Math.max(d.mah, (1 - BatteryDrill.LEVEL) * d.p.capacity * 1000);
      d.failure('drain', BatteryDrill.DRAIN);
    }
    score(d) { return Math.round(d.soc * 100); }
    hint(d, hd) {
      return d.forceLand ? tr('batForced', { d: hd.toFixed(0) }) :
        tr('batFault', { p: Math.round(d.soc * 100), d: hd.toFixed(0) });
    }
    doneText(d) { return tr('batDone', { p: Math.round(d.soc * 100) }); }
  }
  BatteryDrill.LEVEL = 0.3; // charge after the fault
  BatteryDrill.DRAIN = 0.5; // extra drain (% of the pack per second)

  /** Signal loss: the link drops 150 m out; failsafe RTH flies the drone back; the link returns
   *  near home: take over and land by hand. */
  class LinkLossDrill extends FailDrill {
    constructor(id) { super(id, [-120, -200], 2.2); }
    triggered(d, hd) { return hd >= LinkLossDrill.AT && d.armed && !d.onGround; }
    strike(d) { d.failure('link', true); }
    update(dt, d) {
      if (this.step === 1 && d.fail.link && Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z) < LinkLossDrill.BACK) d.fail.link = false;
      if (this.step === 1 && !this.lost && !this.done && d.rth && d.rth.phase === 'land') {
        this.lost = true;
        this.resultText = tr('linkLost');
      }
      return super.update(dt, d);
    }
    hint(d, hd) {
      if (d.failsafe) return tr('linkFailsafe', { d: hd.toFixed(0) });
      if (d.rth) return tr('linkBack', { d: hd.toFixed(0) });
      return tr('linkControl', { d: hd.toFixed(0) });
    }
    doneText() { return tr('linkDone'); }
  }
  LinkLossDrill.AT = 150;  // the link drops this far from home (m)
  LinkLossDrill.BACK = 90; // and comes back this close

  /** Motor failure: a motor stops while hovering high; there is no saving a quad, so disarm at
   *  once (props stopped before they hit anything). Score: reaction time (s). */
  class MotorDrill extends Lesson {
    reset() { super.reset(); this.holdT = 0; this.failT = -1; this.lost = false; }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      if (this.lost) return { text: this.resultText, progress: 0.5, failed: true };
      if (this.failT < 0) {
        const agl = d.agl ?? (d.pos.y - d.home.y);
        if (d.armed && !d.onGround && agl > MotorDrill.ALT) this.holdT += dt; else this.holdT = 0;
        if (this.holdT < MotorDrill.WAIT) {
          return { text: agl > MotorDrill.ALT ? trArm('motorHover') :
            tr('motorClimb', { alt: MotorDrill.ALT, d: Math.max(0, agl).toFixed(0) }), progress: 0.2 };
        }
        this.failT = 0; d.failure('motor', 0);
      }
      this.failT += dt;
      if (!d.armed) {
        this.done = true;
        this.resultText = tr('motorDone', { t: this.failT.toFixed(2) });
        return { text: this.resultText, progress: 1, done: true, score: +this.failT.toFixed(2) };
      }
      if (this.failT > MotorDrill.LIMIT) {
        this.lost = true;
        this.resultText = tr('motorSlow');
        return { text: this.resultText, progress: 0.5, failed: true };
      }
      return { text: tr('motorNow'), progress: 0.6 };
    }
  }
  MotorDrill.ALT = 15;   // hover above this height (m)
  MotorDrill.WAIT = 3;   // for this long before the failure (s)
  MotorDrill.LIMIT = 2;  // disarm within this (s)

  /** Pinpoint landing: a small pad (1.2 m across), a soft touchdown and a crosswind (set by the
   *  app for this lesson). Touching down too hard, or off the pad, means take off and try again. */
  class Pinpoint extends Lesson {
    constructor(id) { super(id); this.target = [30, -35]; }
    prepare(world) { world.terrain.addFlatten(this.target[0], this.target[1], 3, 15); world.terrain.reserve(this.target[0], this.target[1], 8); }
    build(world) {
      world.addPad(this.target[0], this.target[1], '#ffb020', Pinpoint.PAD_R);
      this.beacon = new Beacon(world.scene, this.target[0] + 1.8, world.terrain.heightAt(this.target[0] + 1.8, this.target[1]), this.target[1], 1.6);
      this.beacon.setState('active');
      this.reset();
    }
    reset() { super.reset(); this.landT = 0; this.left = false; this.wasGround = true; this.lastVy = 0; this.touchV = 0; this.note = ''; }
    shotView(world) { const [x, z] = this.target; return this.shotAt(world, x, world.terrain.heightAt(x, z), z, 7, 3.5); }
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const dh = Math.hypot(d.pos.x - this.target[0], d.pos.z - this.target[1]);
      if (d.agl > 1) { this.left = true; this.touchV = 0; } // a new approach
      if (!d.onGround) this.lastVy = d.vel.y;
      // each contact: the speed just before it. The hardest of the approach counts - after a
      // bounce the second, gentle touch must not hide the hard first one
      else if (!this.wasGround) this.touchV = Math.max(this.touchV, -this.lastVy);
      this.wasGround = d.onGround;
      if (this.left && d.onGround && d.vel.length() < 0.25) {
        this.landT += dt;
        if (this.landT > 1.2) {
          this.left = false; this.landT = 0;
          if (dh < Pinpoint.PAD_R && this.touchV <= Pinpoint.MAX_TOUCH) {
            this.done = true;
            this.resultText = tr('pinDone', { cm: (dh * 100).toFixed(0), v: this.touchV.toFixed(1) });
            return { text: this.resultText, progress: 1, done: true, score: dh };
          }
          this.note = dh >= Pinpoint.PAD_R ? tr('pinOff', { d: dh.toFixed(1) }) :
            tr('pinHard', { v: this.touchV.toFixed(1), max: Pinpoint.MAX_TOUCH });
        }
      } else this.landT = 0;
      if (!this.left && this.note) return { text: this.note + tr('pinRetry'), progress: 0.5 };
      return { text: tr('pinFly', { max: Pinpoint.MAX_TOUCH, d: dh.toFixed(dh < 10 ? 1 : 0) }), progress: this.left ? 0.5 : 0.1 };
    }
    markers() { return [[this.target[0], this.target[1], this.done ? 2 : 0]]; }
  }
  Pinpoint.PAD_R = 0.6;     // pad radius (m)
  Pinpoint.MAX_TOUCH = 1.0; // highest touchdown sink rate that counts (m/s)

  /** A pontoon boat circling on a lake: a flat deck the drone can land on, which carries it along. */
  class Boat {
    constructor(world, cx, cz, radius, speed) {
      const t = world.terrain;
      this.cx = cx; this.cz = cz; this.R = radius; this.omega = speed / radius;
      this.spin = 0; // current angular speed (rad/s): 0 until the boat sets off
      this.top = t.water + 0.9; this.bottom = t.water - 0.6;
      this.hl = Boat.HALF_LEN; this.hw = Boat.HALF_WID;
      this.group = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(this.hw * 2, this.top - this.bottom, this.hl * 2), new THREE.MeshStandardMaterial({ color: 0xe8ecef, roughness: 0.6 }));
      hull.position.y = (this.top + this.bottom) / 2 - this.top; hull.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(this.hw * 2.02, 0.14, this.hl * 2.02), new THREE.MeshStandardMaterial({ color: 0x2a5fa8, roughness: 0.6 }));
      stripe.position.y = -0.3;
      const bow = new THREE.Mesh(new THREE.CylinderGeometry(this.hw, this.hw, this.top - this.bottom, 20, 1, false, -Math.PI / 2, Math.PI), hull.material);
      bow.position.set(0, hull.position.y, this.hl); bow.scale.z = 0.45; // short: the deck (collider) ends at the bow
      const pad = window.QWorld && window.QWorld.padMesh ? window.QWorld.padMesh('#30e0ff', 1.2) : null;
      this.group.add(hull, stripe, bow);
      if (pad) { pad.position.y = 0.01; this.group.add(pad); }
      world.scene.add(this.group);
      this._hit = { kind: 'boat', nx: 0, ny: 0, nz: 0, depth: 0, vx: 0, vz: 0 };
      this.setPhase(0);
    }
    /** Position on the circle (rad); the boat faces along its path. */
    setPhase(th) {
      this.th = th;
      this.x = this.cx + this.R * Math.cos(th); this.z = this.cz + this.R * Math.sin(th);
      this.psi = -th; // heading: local +z (bow) along the velocity (-sin th, cos th)
      this.cs = Math.cos(this.psi); this.sn = Math.sin(this.psi);
      this.group.position.set(this.x, this.top, this.z); this.group.rotation.y = this.psi;
    }
    setMoving(on) { this.spin = on ? this.omega : 0; }
    advance(dt) { if (this.spin) this.setPhase(this.th + this.spin * dt); }
    /** Velocity (m/s) of the deck point under (x, z): the boat turns about the circle's centre. */
    pointVel(x, z, out) { out.x = -this.spin * (z - this.cz); out.z = this.spin * (x - this.cx); return out; }
    _local(x, z) { const dx = x - this.x, dz = z - this.z; return [dx * this.cs - dz * this.sn, dx * this.sn + dz * this.cs]; }
    onDeck(x, z, margin = 0) { const [u, v] = this._local(x, z); return Math.abs(u) <= this.hw + margin && Math.abs(v) <= this.hl + margin; }
    surfaceAt(x, z) { return this.onDeck(x, z) ? this.top : null; }
    collide(pos, r) {
      if (pos.y > this.top + r || pos.y < this.bottom - r) return null;
      const [u, v] = this._local(pos.x, pos.z);
      if (Math.abs(u) > this.hw + r || Math.abs(v) > this.hl + r) return null;
      // push out along the axis of least penetration (local u = across, v = along, y = up)
      let depth = this.top + r - pos.y, nu = 0, ny = 1, nv = 0, q;
      if ((q = this.hw + r - u) < depth) { depth = q; nu = 1; ny = 0; nv = 0; }
      if ((q = u + this.hw + r) < depth) { depth = q; nu = -1; ny = 0; nv = 0; }
      if ((q = this.hl + r - v) < depth) { depth = q; nu = 0; ny = 0; nv = 1; }
      if ((q = v + this.hl + r) < depth) { depth = q; nu = 0; ny = 0; nv = -1; }
      const h = this._hit;
      h.nx = nu * this.cs + nv * this.sn; h.nz = -nu * this.sn + nv * this.cs; h.ny = ny; h.depth = depth;
      h.vx = -this.spin * (pos.z - this.cz); h.vz = this.spin * (pos.x - this.cx); // deck velocity there
      return h;
    }
  }
  Boat.HALF_LEN = 2.6; Boat.HALF_WID = 1.6;

  /** Land on a moving boat: match its speed, descend onto the deck, stay put on it. */
  class BoatLanding extends Lesson {
    constructor(id) { super(id); this.circle = [95, -45, 22]; this.speed = 2; }
    build(world) {
      const [cx, cz, R] = this.circle;
      this.boat = new Boat(world, cx, cz, R, this.speed);
      world.custom.push(this.boat);
      this._v = { x: 0, z: 0 };
      this.reset();
    }
    reset() {
      super.reset(); this.started = false; this.time = 0; this.landT = 0;
      if (this.boat) { this.boat.setPhase(BoatLanding.PHASE0); this.boat.setMoving(false); }
    }
    shotView(world) { const p = this.boat.group.position; return this.shotAt(world, p.x, p.y + 1, p.z, 16, 5); }
    snapshot() { return { k: [this.done, this.started, this.time, this.landT, this.boat.th, this.resultText] }; }
    restore(s) { [this.done, this.started, this.time, this.landT] = s.k; this.boat.setPhase(s.k[4]); this.boat.setMoving(this.started); this.resultText = s.k[5]; }
    update(dt, d) {
      // the boat waits until the first take-off, so a run (and its replay) doesn't depend on how
      // long the pilot sat on the pad
      if (d.armed && !this.started) { this.started = true; this.boat.setMoving(true); }
      this.boat.advance(dt); // keeps sailing after the landing: the drone rides along
      if (this.started && !this.done) this.time += dt;
      if (this.done) return { text: this.resultText, progress: 1 };
      const b = this.boat, v = b.pointVel(d.pos.x, d.pos.z, this._v);
      const dist = Math.hypot(d.pos.x - b.x, d.pos.z - b.z);
      const onDeck = d.onGround && b.onDeck(d.pos.x, d.pos.z, 0.2) && d.pos.y < b.top + 0.4;
      const rel = Math.hypot(d.vel.x - v.x, d.vel.z - v.z, d.vel.y);
      if (onDeck && rel < 0.3) this.landT += dt; else this.landT = 0;
      if (this.landT > 1.5) {
        this.done = true;
        this.resultText = tr('boatDone', { t: this.time.toFixed(1) });
        return { text: this.resultText, progress: 1, done: true, score: this.time };
      }
      if (onDeck) return { text: tr('boatDeck'), progress: 0.85 };
      const hint = tr(dist > 15 ? 'boatFly' : 'boatMatch');
      return { text: tr('boatProgress', { hint, d: dist.toFixed(0) }), progress: dist > 15 ? 0.1 : 0.5 };
    }
    markers() { return [[this.boat.x, this.boat.z, this.done ? 2 : 0]]; }
  }
  BoatLanding.PHASE0 = Math.PI * 0.75; // starts on the side of the circle nearest home

  class AngleHover extends Lesson {
    build(world) {
      const y = world.terrain.heightAt(0, -12);
      this.target = new V3(0, y + 3.5, -12);
      this.sphereMat = glowMat(0xffd040, 0.18);
      this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 16), this.sphereMat);
      this.sphere.position.copy(this.target);
      world.scene.add(this.sphere);
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), glowMat(0xffffff, 0.9));
      core.position.copy(this.target); world.scene.add(core);
      this.reset();
    }
    reset() { super.reset(); this.acc = 0; }
    markers() { return [[this.target.x, this.target.z, this.done ? 2 : 0]]; }
    update(dt, d) {
      if (this.done) return { text: tr('angleDone'), progress: 1 };
      const inside = d.pos.distanceTo(this.target) < 1.6;
      this.sphereMat.color.setHex(inside ? 0x40ff70 : 0xffd040);
      if (inside) this.acc += dt;
      if (this.acc >= 15) { this.done = true; return { text: tr('angleComplete'), progress: 1, done: true }; }
      const dist = d.pos.distanceTo(this.target);
      return { text: inside ? tr('angleHold', { t: this.acc.toFixed(1) }) : tr('angleFly', { d: dist.toFixed(1) }), progress: this.acc / 15 };
    }
  }

  // Ring course shapes: (i, n) -> {x, z, h: height above ground (m)}. 'loop' is the original circuit.
  const COURSES = {
    loop: (i, n) => {
      const a = (i / n) * Math.PI * 2, rr = 75 + 22 * Math.sin(a * 3 + 0.6);
      return { x: Math.sin(a) * rr * 1.25, z: -95 + Math.cos(a + Math.PI) * rr, h: 3.2 + 2.2 * ((i * 7) % 3) };
    },
    // straight down the field, alternating left / right: gentle turns, constant height
    slalom: (i) => ({ x: (i % 2 ? 7 : -7), z: -28 - i * 24, h: 3.5 }),
    // climbing spiral around a point: every ring a bit higher
    spiral: (i) => {
      const a = i * 0.95;
      return { x: Math.sin(a) * 30, z: -70 + Math.cos(a) * 30, h: 4 + i * 3.4 };
    },
    // a loop alternating high and low: dive to the low rings, climb to the high ones
    highlow: (i, n) => {
      const a = (i / n) * Math.PI * 2;
      return { x: 40 + Math.sin(a) * 80, z: -120 + Math.cos(a + Math.PI) * 70, h: i % 2 ? 4 : 18 };
    },
    // tight acro slalom: short gaps, alternating sides and heights
    acroslalom: (i) => ({ x: (i % 2 ? 9 : -9), z: -24 - i * 17, h: 3 + (i % 3) * 2.5 }),
    // the maps with structures: along the streets / aisles / bays, turning only at open spaces
    // (test/sim/maps.test.mjs flies every leg against the colliders)
    city: (i) => [[0, -40, 4], [0, -100, 5], [0, -160, 6], [0, -192, 5], [50, -192, 6], [128, -192, 5], [128, -140, 7], [128, -64, 5], [80, -64, 4], [0, -64, 4]].map(pt)[i],
    warehouse: (i) => [[0, -10, 2.5], [0, -35, 4], [-15, -35, 3], [-15, -50, 2.5], [-15, -64, 5], [15, -64, 3], [15, -50, 6], [15, -22, 2.5], [15, -4, 4]].map(pt)[i],
    bando: (i) => [[0, -28, 3], [-9, -45, 1.8], [-21, -45, 5.4], [9, -45, 5.4], [21, -45, 9], [21, -45, 12.6], [21, -45, 17], [0, -30, 17], [-12, -20, 4]].map(pt)[i],
    // a winding line of tree gaps (prepare() clears a corridor between the rings)
    forest: (i) => ({ x: 35 * Math.sin(i * 0.9), z: -35 - i * 22, h: 3 + (i % 2) }),
  };
  function pt([x, z, h]) { return { x, z, h }; }

  class Rings extends Lesson {
    constructor(id, count, radius, shape = 'loop') {
      super(id); this.count = count || 10; this.R = radius || 1.9; this.shape = shape;
    }
    _course(world, useRaw) {
      const pts = [];
      const t = world.terrain, f = COURSES[this.shape] || COURSES.loop;
      for (let i = 0; i < this.count; i++) {
        const c = f(i, this.count);
        const g = useRaw ? t.rawHeight(c.x, c.z) : t.heightAt(c.x, c.z);
        pts.push(new V3(c.x, Math.max(g, t.water + 1) + c.h, c.z));
      }
      return pts;
    }
    shotView() {
      if (!this.rings || this.rings.length < 3) return null;
      const a = this.rings[0].c, b = this.rings[1].c, c = this.rings[2].c;
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      return { from: [a.x - dx / L * 7, a.y + 1.2, a.z - dz / L * 7], at: [(b.x + c.x) / 2, (b.y + c.y) / 2, (b.z + c.z) / 2] };
    }
    /** The ring centres (for course checks). */
    coursePoints(world) { return this._course(world, false); }
    prepare(world) {
      const pts = this._course(world, true);
      for (const p of pts) world.terrain.reserve(p.x, p.z, 9);
      if (this.shape === 'forest') {
        // a narrow corridor between the rings: the trees stand close on both sides
        let a = { x: 0, z: 0 };
        for (const b of pts) {
          const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4);
          for (let k = 1; k < n; k++) world.terrain.reserve(a.x + (b.x - a.x) * k / n, a.z + (b.z - a.z) * k / n, 5.5);
          a = b;
        }
      }
    }
    build(world) {
      const pts = this._course(world, false);
      const loop = this.shape === 'loop' || this.shape === 'highlow';
      this.rings = pts.map((p, i) => {
        const n = pts.length;
        const prev = loop || i > 0 ? pts[(i - 1 + n) % n] : null, next = loop || i < n - 1 ? pts[(i + 1) % n] : null;
        let dir;
        if (this.shape === 'loop' && i === 0) {
          dir = new V3().subVectors(next, p).normalize().add(new V3().subVectors(p, new V3(0, p.y, 0)).normalize()).normalize();
        } else if (i === 0 && !loop) {
          // first ring of an open course: faces the way from the H pad to the second ring
          dir = new V3().subVectors(next, new V3(this.spawn.x, p.y, this.spawn.z)).normalize();
        } else {
          dir = new V3().subVectors(next || p, prev || p).normalize();
        }
        dir.y = 0; dir.normalize();
        return new Ring(world, p, dir, this.R);
      });
      this.reset();
    }
    reset() {
      super.reset(); this.i = 0; this.time = 0; this.started = false; this.prevSide = null;
      this.prevPos = new V3();
      if (this.rings) this.rings.forEach((r, k) => r.setState(k === 0 ? 'next' : 'idle'));
    }
    update(dt, d) {
      const n = this.rings.length;
      if (this.done) return { text: this.resultText, progress: 1 };
      if (this.started) this.time += dt;
      const r = this.rings[this.i];
      const s = r.side(d.pos);
      if (this.prevSide != null && this.prevSide < 0 && s >= 0) {
        // crossing: lateral distance from the centre where the path crosses the ring's plane,
        // interpolated between the last two positions. Measured at the current position instead,
        // a pass depended on the frame rate: at 20-30 FPS the drone moves a metre or more per
        // tick, so real passes near the rim were rejected and misses just outside accepted.
        const f = this.prevSide / (this.prevSide - s); // 0..1 along prev -> cur
        const px = this.prevPos.x + (d.pos.x - this.prevPos.x) * f;
        const py = this.prevPos.y + (d.pos.y - this.prevPos.y) * f;
        const pz = this.prevPos.z + (d.pos.z - this.prevPos.z) * f;
        const lat = Math.hypot(px - r.c.x, py - r.c.y, pz - r.c.z);
        if (lat < r.R) {
          r.setState('done'); this.i++; this.started = true;
          if (this.i >= n) {
            this.done = true;
            this.resultText = tr('ringsDone', { t: this.time.toFixed(2) });
            return { text: this.resultText, progress: 1, done: true, score: this.time };
          }
          this.rings[this.i].setState('next');
          this.prevSide = this.rings[this.i].side(d.pos);
          this.prevPos.copy(d.pos);
          return this._status(d);
        }
      }
      this.prevSide = s;
      this.prevPos.copy(d.pos);
      return this._status(d);
    }
    markers() { return this.rings.map((r, k) => [r.c.x, r.c.z, k === this.i && !this.done ? 0 : r.state === 'done' ? 2 : 1]); }
    _status(d) {
      const r = this.rings[this.i];
      const dist = d.pos.distanceTo(r.c);
      return { text: tr('ringsGate', { i: this.i + 1, n: this.rings.length, timer: this.started ? tr('ringsTime', { t: this.time.toFixed(1) }) : tr('ringsTimerHint'), d: dist.toFixed(0) }), progress: this.i / this.rings.length };
    }
  }

  class AcroFlip extends Lesson {
    reset() { super.reset(); this.roll = 0; this.pitch = 0; this.rollDone = false; this.pitchDone = false; this.calm = 0; this.landT = 0; }
    update(dt, d) {
      if (this.done) return { text: tr('flipDone'), progress: 1 };
      if (!this.rollDone || !this.pitchDone) {
        if (!d.armed) return { text: tr('flipArm', { alt: AcroFlip.MIN_ALT }), progress: 0 };
        const wmag = d.w.length();
        if (wmag < 2) { this.calm += dt; if (this.calm > 0.4) { this.roll = 0; this.pitch = 0; } } else this.calm = 0;
        // flips only count with a safe height margin, as the lesson asks
        if (d.agl < AcroFlip.MIN_ALT) { this.roll = 0; this.pitch = 0; }
        else { this.roll += d.w.z * dt; this.pitch += d.w.x * dt; }
        if (Math.abs(this.roll) > Math.PI * 2 * 0.95) { this.rollDone = true; this.roll = 0; }
        if (Math.abs(this.pitch) > Math.PI * 2 * 0.95) { this.pitchDone = true; this.pitch = 0; }
        const p = (this.rollDone ? 0.4 : 0) + (this.pitchDone ? 0.4 : 0);
        let t = d.agl < AcroFlip.MIN_ALT ? tr('flipLow', { alt: AcroFlip.MIN_ALT }) : '';
        t += tr('flipMarks', { roll: this.rollDone ? '✔' : '✘', pitch: this.pitchDone ? '✔' : '✘' });
        if (!this.rollDone) t += tr('flipRollHint');
        else if (!this.pitchDone) t += tr('flipPitchHint');
        return { text: t, progress: p };
      }
      if (this.held(dt, d.onGround && d.vel.length() < 0.3)) { this.done = true; return { text: tr('flipLanded'), progress: 1, done: true }; }
      return { text: tr('flipLand'), progress: 0.85 };
    }
  }

  AcroFlip.MIN_ALT = 10;

  // ------------------------------------------------------------------------------------------
  // Acro tricks, recognised from the drone's motion. A "manoeuvre" runs from the moment the drone
  // rotates fast (> 2.5 rad/s) until it has been calm (< 1.5 rad/s) for 0.4 s, not upside down;
  // then the body pitch and roll turned through, the height gained or lost and the change in
  // flight direction classify it. Calm upside down does not end it (a pilot pausing inverted
  // between the half roll and the pull of a Split-S is still flying one), unless it lasts.
  // (Calm and steeply tilted, as FPV pilots fly fast, ends it: then it ended tipped over.)
  //
  // Every check is kept with its value, so a manoeuvre plainly meant as a trick that missed comes
  // back as an attempt saying what was missing (`attempt`, set on the tick the manoeuvre ends).
  class TrickDetector {
    constructor() { this.reset(); this._up = new V3(); this._fw = new V3(); }
    reset() { this.m = null; this.dive = null; this.attempt = null; }
    /** Advances one tick; returns the trick just completed ('powerloop' | 'splits' | 'matty' | 'dive') or null.
     *  `attempt` is then { trick, ok, checks: [{ k, ok, v, need }] } for a manoeuvre that ended this
     *  tick and looked like a trick (recognised or not), else null. */
    update(dt, d) {
      const w = d.w, wm = w.length();
      const up = this._up.set(0, 1, 0).applyQuaternion(d.q), fw = this._fw.set(0, 0, -1).applyQuaternion(d.q);
      let trick = null;
      this.attempt = null;
      // ---- dive: nose well down, falling fast, then pulled out with height to spare
      // (the way down of a loop or a Split-S, nose down and fast, is part of that trick, not a dive)
      if (fw.y < -0.7 && d.vel.y < -8) { if (!this.dive) this.dive = { y0: d.pos.y, inTrick: !!this.m && (this.m.pitch > 1 || Math.abs(this.m.roll) > 1) }; }
      else if (this.dive && this.dive.inTrick && d.vel.y > -3) this.dive = null;
      // (a dive that ends in a crash: the crash says it; not a dive pulled out of, even up in a tree)
      else if (this.dive && d.crashed) this.dive = null;
      else if (this.dive && d.vel.y > -3) {
        const drop = this.dive.y0 - d.pos.y;
        const checks = [
          { k: 'diveDrop', ok: drop >= TrickDetector.DIVE_DROP, v: Math.round(drop), need: TrickDetector.DIVE_DROP },
          { k: 'diveLow', ok: d.agl >= 3, v: Math.round(d.agl), need: 3 },
          { k: 'upright', ok: up.y > 0.5 },
        ];
        const ok = checks.every(c => c.ok);
        if (ok) trick = 'dive';
        // (a steep descent of a few metres is no attempt at a dive)
        if (ok || drop >= 10) this.attempt = { trick: 'dive', ok, checks };
        this.dive = null;
      }
      // ---- rotating manoeuvres
      if (!this.m) {
        if (wm > TrickDetector.START_RATE) this.m = { pitch: 0, roll: 0, y0: d.pos.y, maxY: d.pos.y, vx: d.vel.x, vz: d.vel.z, calm: 0, still: 0, first: null, minUp: 1 };
      }
      if (this.m) {
        const m = this.m;
        m.pitch += w.x * dt; m.roll += w.z * dt; m.maxY = Math.max(m.maxY, d.pos.y); m.minUp = Math.min(m.minUp, up.y);
        // which axis turned first (a Split-S starts with the roll, a Matty flip with the pitch)
        if (!m.first) { if (Math.abs(m.roll) > 1) m.first = 'roll'; else if (Math.abs(m.pitch) > 1) m.first = 'pitch'; }
        const calm = wm < 1.5;
        const inverted = up.y < 0;
        m.calm = calm && !inverted ? m.calm + dt : 0;
        m.still = calm && inverted ? m.still + dt : 0; // calm upside down
        const paused = m.still >= TrickDetector.PAUSE;
        if (m.calm >= 0.4 || paused || d.crashed) {
          this.m = null;
          if (!d.crashed) {
            const a = this._assess(m, d, up, paused);
            if (a) { this.attempt = this.attempt || a; if (a.ok) trick = trick || a.trick; }
          }
        }
      }
      return trick;
    }
    /** The trick manoeuvre [m] was meant as, with every check; null for one that was no trick
     *  (a roll, a forward flip, a wobble). */
    _assess(m, d, up, paused) {
      const DEG = 180 / Math.PI, P = Math.abs(m.pitch) * DEG, R = Math.abs(m.roll) * DEG;
      const s0 = Math.hypot(m.vx, m.vz), s1 = Math.hypot(d.vel.x, d.vel.z);
      const turn = s1 < 2 || s0 < 0.5 ? 0 : Math.acos(clamp((m.vx * d.vel.x + m.vz * d.vel.z) / (s0 * s1), -1, 1)) * DEG;
      const dy = d.pos.y - m.y0, climb = m.maxY - m.y0, back = m.pitch > 0;
      // the trick it was meant as, from its shape
      // every trick goes upside down (over the top of a loop, a flip, a half roll): a banked turn
      // turns the body as much but doesn't, and is no attempt at one. (A Split-S rolled short,
      // ~110 deg, goes as far over as the steepest turn: that pull counts as one rolled short.)
      let trick = null;
      if (m.first === 'roll' && R >= 60 && P >= 90 && back && m.minUp < TrickDetector.ROLLED) trick = 'splits';
      else if (m.minUp > TrickDetector.INVERTED) return null;
      else if (m.first === 'pitch' && back && P >= 120) trick = R >= 90 ? 'matty' : P >= 250 || turn < 90 ? 'powerloop' : 'matty';
      else if (back && P >= 300 && R < 90) trick = 'powerloop';
      if (!trick) return null;
      const r = Math.round;
      // must start from real forward flight and end the right way up (FPV pilots exit tilted forward: up to ~63 deg)
      const checks = [{ k: 'speed', ok: s0 >= 5, v: r(s0 * 3.6), need: 18 }];
      if (trick === 'powerloop') checks.push(
        { k: 'pitch', ok: P >= 300, v: r(P), need: 300 },
        { k: 'level', ok: R < 90, v: r(R), need: 90 },
        { k: 'climb', ok: climb >= 4, v: r(climb), need: 4 },
        { k: 'sameWay', ok: turn < 60, v: r(turn), need: 60 });
      else if (trick === 'splits') checks.push(
        { k: 'roll', ok: R >= 150, v: r(R), need: 150 },
        { k: 'pitch', ok: P >= 150, v: r(P), need: 150 },
        { k: 'back', ok: turn >= 120, v: r(turn), need: 120 },
        { k: 'drop', ok: dy <= -4, v: r(Math.max(0, -dy)), need: 4 });
      else checks.push(
        { k: 'pitch', ok: P >= 150, v: r(P), need: 150 },
        { k: 'back', ok: turn >= 120, v: r(turn), need: 120 },
        { k: 'hold', ok: dy >= -1, v: r(Math.max(0, -dy)), need: 1 });
      checks.push(paused ? { k: 'pause', ok: false } : { k: 'upright', ok: up.y >= 0.45 });
      return { trick, ok: checks.every(c => c.ok), checks };
    }
  }
  TrickDetector.DIVE_DROP = 25; // m
  // rad/s that starts following a manoeuvre: a smooth power loop on a third of the stick turns at
  // ~2.3 (a 2.7 s loop: 2.5 missed it) (ends after 0.4 s turning slower than 1.5, the right way up)
  TrickDetector.START_RATE = 1.8;
  TrickDetector.INVERTED = -0.5; // up.y a loop or flip gets below (upside down, give or take 60 deg)
  TrickDetector.ROLLED = -0.2;   // up.y a Split-S's half roll gets below (past ~100 deg)
  TrickDetector.PAUSE = 4;      // s calm upside down that ends a manoeuvre all the same
  // the height to start each trick from (the explainer's step 1): the practice flight's "ready" check
  TrickDetector.START_ALT = { powerloop: 30, splits: 20, matty: 10, dive: 40 };

  /** What an attempt missed, in words: the trick's name and its first [max] failed checks. */
  function trickMissText(a, max = 2) {
    const failed = a.checks.filter(c => !c.ok).slice(0, max);
    return tr('trickMiss', { name: tr('trick_' + a.trick), why: failed.map(c => tr('chk_' + c.k, c)).join(' · ') });
  }

  class AcroTricks extends Lesson {
    reset() { super.reset(); this.det = new TrickDetector(); this.got = {}; this.landT = 0; this.last = ''; this.miss = ''; this.time = 0; }
    get countsTricks() { return true; } // (the free-flight trick toasts stay quiet: this lesson says it)
    update(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      const list = AcroTricks.TRICKS, n = list.length;
      if (d.armed) this.time += dt;
      const t = this.det.update(dt, d), a = this.det.attempt;
      if (t && !this.got[t]) { this.got[t] = true; this.last = t; }
      if (a) this.miss = a.ok ? '' : trickMissText(a) + '\n';
      const count = list.filter(x => this.got[x]).length;
      if (count >= n) {
        if (this.held(dt, d.onGround && d.vel.length() < 0.3)) {
          this.done = true;
          this.resultText = trn('tricksDone', n, { t: this.time.toFixed(0) });
          return { text: this.resultText, progress: 1, done: true };
        }
        return { text: tr('tricksLand'), progress: 0.9 };
      }
      const marks = list.map(x => `${tr('trick_' + x)} ${this.got[x] ? '✔' : '✘'}`).join('  ');
      const head = !d.armed ? tr('tricksArm') : this.miss ? this.miss : this.last ? tr('trickGot', { name: tr('trick_' + this.last) }) : '';
      return { text: head + marks, progress: 0.9 * count / n };
    }
  }

  // One trick, practised over and over (from the tricks explainer): no end, no score, an endless
  // battery (the app's config). It says what the trick needs before it is flown (speed, height),
  // live, and after each attempt what was missing.
  class TrickPractice extends Lesson {
    constructor(id, trick) { super(id); this.trick = trick; }
    // (the count stays through a crash and a reset: it is the practice's, not one flight's)
    reset() { super.reset(); this.det = new TrickDetector(); this.n = this.n || 0; this.result = ''; this.resultT = 0; }
    get countsTricks() { return true; }
    update(dt, d) {
      const k = this.trick, name = tr('trick_' + k);
      const t = this.det.update(dt, d), a = this.det.attempt;
      if (t === k) { this.n++; this.result = tr('practiceGot', { name }); this.resultT = TrickPractice.SHOW; }
      else if (t) { this.result = tr('practiceOther', { name: tr('trick_' + t), want: name }); this.resultT = TrickPractice.SHOW; }
      else if (a && !a.ok) { this.result = trickMissText(a, 3); this.resultT = TrickPractice.SHOW; }
      else this.resultT = Math.max(0, this.resultT - dt);
      let line;
      if (!d.armed) line = tr('tricksArm');
      else if (this.resultT > 0) line = this.result;
      else {
        // ready? the trick's start: real forward speed, and height
        const v = Math.hypot(d.vel.x, d.vel.z) * 3.6, h = d.agl, need = TrickDetector.START_ALT[k];
        const mark = (ok) => (ok ? '✔' : '✘');
        line = tr('practiceReady', { v: Math.round(v), vOk: mark(v >= 18), h: Math.round(h), hOk: mark(h >= need), need });
      }
      return { text: tr('practiceCount', { name, n: this.n }) + '\n' + line, progress: Math.min(1, this.n / TrickPractice.GOAL) };
    }
  }
  TrickPractice.SHOW = 6;  // s an attempt's result stays up
  TrickPractice.GOAL = 5;  // clean ones fill the bar (just a bar: practice never ends)
  AcroTricks.TRICKS = ['powerloop', 'splits', 'matty', 'dive']; // names: i18n.js trick_<id>

  // ------------------------------------------------------------------------------------------
  // Target hunt: find the crates (small groups, scattered over the map) and touch each one with
  // the drone (within HIT_R). Crates wander, and once they hear the drone they run from where it is
  // heading (5 km/h), scatter, dodge sideways when it is close and keep out of water and buildings.
  // Every hit or crash uses up a drone and the next one starts from the H pad.
  function rng32(a) {
    const f = function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.state = () => a; f.setState = (v) => { a = v; }; // for replay checkpoints
    return f;
  }

  class Hunt extends Lesson {
    constructor(id) {
      super(id);
      // [x, z, crates] group centres: spread out, so they must be searched for
      this.groups = [[-70, -120, 3], [110, -55, 2], [35, 125, 3]];
      this.spare = 3;                 // drones available = crates + spare
    }
    prepare(world) { for (const g of this.groups) world.terrain.reserve(g[0], g[1], 7); }
    build(world) {
      this.world = world;
      const t = world.terrain;
      // keep group centres on dry land (walk towards the origin if a centre is in the water)
      this.centres = this.groups.map(([x, z]) => {
        let k = 1;
        while (k > 0.2 && t.heightAt(x * k, z * k) < t.water + 1) k -= 0.05;
        return new V3(x * k, 0, z * k);
      });
      const wood = new THREE.MeshStandardMaterial({ color: 0xb07a3c, roughness: 0.85 });
      const band = new THREE.MeshStandardMaterial({ color: 0x5a3a1a, roughness: 0.9 });
      const boxG = new THREE.BoxGeometry(Hunt.SIZE, Hunt.SIZE, Hunt.SIZE);
      const bandG = new THREE.BoxGeometry(Hunt.SIZE * 1.02, Hunt.SIZE * 0.16, Hunt.SIZE * 1.02);
      const tagG = new THREE.ConeGeometry(0.35, 0.7, 4);
      const tagMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a, fog: false });
      this.targets = [];
      this.groups.forEach((g, gi) => {
        for (let i = 0; i < g[2]; i++) {
          const mesh = new THREE.Group();
          const box = new THREE.Mesh(boxG, wood); box.position.y = Hunt.SIZE / 2; box.castShadow = true;
          const b1 = new THREE.Mesh(bandG, band); b1.position.y = Hunt.SIZE * 0.25;
          const b2 = new THREE.Mesh(bandG, band); b2.position.y = Hunt.SIZE * 0.75;
          mesh.add(box, b1, b2);
          // floating red marker once spotted, so a found crate can be followed from far away
          const tag = new THREE.Mesh(tagG, tagMat); // solid: additive glow washes out to white against the sky
          tag.rotation.x = Math.PI; tag.position.y = 3.2; tag.visible = false;
          mesh.add(tag);
          world.scene.add(mesh);
          this.targets.push({ group: gi, mesh, tag, pos: new V3(), vel: new V3(), alive: true, spotted: false });
        }
      });
      this.puffMat = glowMat(0xffc060, 0.8);
      this.puff = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), this.puffMat);
      this.puff.visible = false; world.scene.add(this.puff);
      this._v = new V3(); this._p = new V3();
      this.reset();
    }
    get dronesTotal() { return this.targets.length + this.spare; }

    /** Complete lesson state, for replay checkpoints (seeking back re-runs from the nearest one). */
    snapshot() {
      const keys = ['done', 'used', 'hits', 'time', 'started', 'failedAll', 'respawnT', 'msg', 'msgT', 'puffT', 'flying', 'resultText'];
      return {
        k: keys.map((k) => this[k]), keys, puff: this.puff.visible, puffPos: this.puff.position.toArray(), rand: this.rand.state(),
        t: this.targets.map((tg) => [tg.pos.x, tg.pos.y, tg.pos.z, tg.vel.x, tg.vel.z, tg.alive, tg.spotted, tg.wander, tg.wanderT, tg.jink, tg.jinkT, tg.rand.state()]),
      };
    }
    restore(s) {
      s.keys.forEach((k, i) => { this[k] = s.k[i]; });
      this.puff.visible = s.puff; this.puff.position.fromArray(s.puffPos); this.rand.setState(s.rand);
      this.targets.forEach((tg, i) => {
        const a = s.t[i];
        tg.pos.set(a[0], a[1], a[2]); tg.vel.x = a[3]; tg.vel.z = a[4]; tg.alive = a[5]; tg.spotted = a[6];
        tg.wander = a[7]; tg.wanderT = a[8]; tg.jink = a[9]; tg.jinkT = a[10]; tg.rand.setState(a[11]);
        tg.mesh.visible = tg.alive; tg.mesh.position.copy(tg.pos); tg.tag.visible = tg.spotted;
      });
    }
    reset() {
      super.reset();
      this.rand = rng32(0x4d1e);
      this.used = 0; this.hits = 0; this.time = 0; this.started = false; this.failedAll = false;
      this.respawnT = 0; this.msg = ''; this.msgT = 0; this.puffT = 0; this.flying = false;
      if (!this.targets) return;
      const t = this.world.terrain;
      this.targets.forEach((tg, i) => {
        const c = this.centres[tg.group];
        tg.pos.set(c.x, 0, c.z);
        for (let k = 0; k < 12; k++) { // around the group centre, on dry land
          const a = i * 2.4 + this.rand() * 0.8 + k, r = 2 + this.rand() * 3;
          const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
          if (t.heightAt(x, z) >= t.water + 0.6) { tg.pos.set(x, 0, z); break; }
        }
        tg.pos.y = t.heightAt(tg.pos.x, tg.pos.z);
        tg.vel.set(0, 0, 0); tg.alive = true; tg.spotted = false;
        tg.wander = this.rand() * Math.PI * 2; tg.wanderT = 0; tg.jink = 1; tg.jinkT = 0;
        // each crate draws from its own stream, so one crate's reaction to the drone can't shift
        // every other crate's random walk (replays stay in step)
        tg.rand = rng32(0x9e37 + i * 7919);
        tg.mesh.visible = true; tg.tag.visible = false;
        tg.mesh.position.copy(tg.pos);
      });
      this.puff.visible = false;
    }
    /** Positions of the crates still to hit (tests / debugging). */
    alive() { return this.targets.filter(t => t.alive); }

    tick(dt, d) {
      if (this.done) return { text: this.resultText, progress: 1 };
      if (this.failedAll) return { text: this.resultText, progress: this.hits / this.targets.length, failed: true };
      if (d.armed) { this.started = true; this.flying = true; }
      // the crates stay put until the first take-off: the run (and its replay, which starts at
      // arming) doesn't depend on how long the pilot waited on the pad
      if (this.started) this._moveTargets(dt, d);
      this._animatePuff(dt);
      if (this.started) this.time += dt;
      if (this.msgT > 0) this.msgT -= dt;

      if (this.respawnT > 0) {
        this.respawnT -= dt;
        if (this.respawnT <= 0) return Object.assign(this._status(d), { respawn: true });
        return { text: this.msg, progress: this.hits / this.targets.length };
      }
      if (this.flying && (d.armed || d.crashed)) {
        const c = this._p;
        for (const tg of this.targets) {
          if (!tg.alive) continue;
          c.set(tg.pos.x, tg.pos.y + Hunt.SIZE / 2, tg.pos.z);
          if (d.pos.distanceTo(c) <= Hunt.HIT_R) return this._hit(tg, d);
        }
        if (d.crashed) return this._lost(tr('huntMiss', { n: this.used + 1, reason: d.crashReason || tr('huntCrash') }), 1.8);
      }
      return this._status(d);
    }

    _hit(tg, d) {
      tg.alive = false; tg.mesh.visible = false; this.hits++;
      this.puff.position.set(tg.pos.x, tg.pos.y + Hunt.SIZE / 2, tg.pos.z); this.puff.visible = true; this.puffT = 0;
      if (this.hits >= this.targets.length) {
        this.used++; this.done = true;
        this.resultText = tr('huntDone', { hits: this.hits, t: this.time.toFixed(1), used: this.used, total: this.dronesTotal });
        return { text: this.resultText, progress: 1, done: true, score: this.time };
      }
      // the drone is spent on the hit: the next one starts from the pad straight away
      const left = this.targets.length - this.hits;
      const st = this._lost(trn('huntHit', left), 0);
      return Object.assign(st, { respawn: true });
    }
    _lost(msg, delay) {
      this.used++; this.flying = false;
      if (this.used >= this.dronesTotal) {
        this.failedAll = true;
        this.resultText = tr('huntOut', { hits: this.hits, total: this.targets.length });
        return { text: this.resultText, progress: this.hits / this.targets.length, failed: true };
      }
      this.msg = tr(delay > 0 ? 'huntNextSoon' : 'huntNextReady', { msg }); this.msgT = 3;
      this.respawnT = delay;
      return { text: this.msg, progress: this.hits / this.targets.length };
    }
    _status(d) {
      const left = this.dronesTotal - this.used;
      let near = Infinity;
      for (const tg of this.targets) if (tg.alive && tg.spotted) near = Math.min(near, Math.hypot(tg.pos.x - d.pos.x, tg.pos.z - d.pos.z));
      const where = near < Infinity ? tr('huntNearest', { d: near.toFixed(0) }) : tr('huntSearch');
      const head = this.msgT > 0 ? this.msg + '  ' : !d.armed && !this.started ? tr('huntGo') : '';
      return { text: tr('huntStatus', { head, hits: this.hits, total: this.targets.length, left, where }), progress: this.hits / this.targets.length };
    }

    _moveTargets(dt, d) {
      const t = this.world.terrain, v = this._v, p = this._p;
      for (const tg of this.targets) {
        if (!tg.alive) continue;
        const dx = tg.pos.x - d.pos.x, dz = tg.pos.z - d.pos.z, dist = Math.hypot(dx, dz);
        if (dist < Hunt.SPOT_R) tg.spotted = true;
        const heard = (d.armed || d.motor[0] > 0.1) && dist < Hunt.HEAR_R + d.agl * 0.5;
        let vx, vz, speed;
        if (heard) {
          // run from where the drone is going to be, not from where it is
          const lx = tg.pos.x - (d.pos.x + d.vel.x * 1.2), lz = tg.pos.z - (d.pos.z + d.vel.z * 1.2);
          const l = Math.hypot(lx, lz) || 1;
          vx = lx / l; vz = lz / l; speed = Hunt.SPEED;
          // close: dodge sideways, switching direction at random moments
          if (dist < 18) {
            tg.jinkT -= dt;
            if (tg.jinkT <= 0) { tg.jink = tg.rand() < 0.5 ? -1 : 1; tg.jinkT = 0.7 + tg.rand() * 1.1; }
            const k = 1.4 * (1 - dist / 18);
            const ox = vx; // perpendicular sidestep: both from the flee direction before the update
            vx += -vz * tg.jink * k; vz += ox * tg.jink * k;
          }
        } else {
          tg.wanderT -= dt;
          if (tg.wanderT <= 0) { tg.wander += (tg.rand() - 0.5) * 2.2; tg.wanderT = 2 + tg.rand() * 3; }
          vx = Math.cos(tg.wander); vz = Math.sin(tg.wander); speed = Hunt.SPEED * 0.3;
        }
        // stay near the group's area, keep apart from other crates (a group scatters)
        const c = this.centres[tg.group], hx = c.x - tg.pos.x, hz = c.z - tg.pos.z, hd = Math.hypot(hx, hz);
        if (hd > Hunt.LEASH) { const k = (hd - Hunt.LEASH) / 10; vx += hx / hd * k; vz += hz / hd * k; }
        for (const o of this.targets) {
          if (o === tg || !o.alive) continue;
          const ox = tg.pos.x - o.pos.x, oz = tg.pos.z - o.pos.z, od = Math.hypot(ox, oz);
          if (od < 3 && od > 1e-3) { vx += ox / od * (3 - od) * 0.5; vz += oz / od * (3 - od) * 0.5; }
        }
        let n = Math.hypot(vx, vz) || 1;
        vx /= n; vz /= n;
        // obstacle / water avoidance: probe ahead, try turning left/right if blocked
        for (const turn of [0, 0.7, -0.7, 1.5, -1.5, 2.6, -2.6]) {
          const cs = Math.cos(turn), sn = Math.sin(turn);
          const ax = vx * cs - vz * sn, az = vx * sn + vz * cs;
          p.set(tg.pos.x + ax * 2, 0, tg.pos.z + az * 2);
          const gy = t.heightAt(p.x, p.z);
          p.y = gy + Hunt.SIZE / 2;
          const wet = gy < (t.waterAt ? t.waterAt(p.x, p.z) : t.water) + 0.4, steep = Math.abs(gy - tg.pos.y) > 1.2;
          if (!wet && !steep && !this.world.collide(p, Hunt.SIZE * 0.6)) { vx = ax; vz = az; break; }
          if (turn === -2.6) speed = 0; // boxed in: wait
        }
        v.set(vx * speed, 0, vz * speed);
        tg.vel.x += (v.x - tg.vel.x) * Math.min(1, dt * 3);
        tg.vel.z += (v.z - tg.vel.z) * Math.min(1, dt * 3);
        tg.pos.x += tg.vel.x * dt; tg.pos.z += tg.vel.z * dt;
        tg.pos.y = t.heightAt(tg.pos.x, tg.pos.z);
        const sp = Math.hypot(tg.vel.x, tg.vel.z);
        tg.mesh.position.set(tg.pos.x, tg.pos.y + Math.abs(Math.sin(this.time * 9 + tg.group)) * 0.05 * sp, tg.pos.z);
        if (sp > 0.05) tg.mesh.rotation.y = Math.atan2(tg.vel.x, tg.vel.z);
        tg.tag.visible = tg.spotted;
        tg.tag.position.y = 3.2 + Math.sin(this.time * 3) * 0.25;
      }
    }
    _animatePuff(dt) {
      if (!this.puff.visible) return;
      this.puffT += dt;
      const k = this.puffT / 0.7;
      this.puff.scale.setScalar(0.5 + k * 2.5);
      this.puffMat.opacity = 0.8 * (1 - k);
      if (k >= 1) this.puff.visible = false;
    }
    markers() {
      // only crates that have been spotted are on the map: the rest must be found
      return this.targets.filter(t => t.alive && t.spotted).map(t => [t.pos.x, t.pos.z, 0]);
    }
  }
  Hunt.SIZE = 0.8;      // crate edge (m)
  Hunt.HIT_R = 1.0;     // drone centre within this distance of the crate centre = hit
  Hunt.SPEED = 5 / 3.6; // 5 km/h
  Hunt.HEAR_R = 45;     // crates hear the drone this far away (further when it is high)
  Hunt.SPOT_R = 80;     // and are marked (map + red tag) once the drone has been this close
  Hunt.LEASH = 45;      // crates don't run further than this from their group's area

  class Free extends Lesson {
    // the map's own heading at the start (def.heading: compass degrees; a real map: its sight)
    prepare(world) { if (world.def && world.def.heading) this.spawn.yaw = -world.def.heading * Math.PI / 180; }
    tick(dt, d) { return null; }
  }

  function createLesson(id) {
    switch (id) {
      case 'hover': return new Hover(id);
      case 'waypoints': return new Waypoints(id);
      case 'landing': return new Landing(id);
      case 'nose_in': return new NoseIn(id);
      case 'orient_box': return new OrientBox(id);
      case 'fail_gps': return new GpsLossDrill(id);
      case 'fail_battery': return new BatteryDrill(id);
      case 'fail_link': return new LinkLossDrill(id);
      case 'fail_motor': return new MotorDrill(id);
      case 'dji_rth': return new RthLesson(id);
      case 'dji_orbit': return new Orbit(id);
      case 'dji_cine': return new Cine(id);
      case 'dji_terrain': return new TerrainLesson(id);
      case 'landing_pinpoint': return new Pinpoint(id);
      case 'landing_boat': return new BoatLanding(id);
      case 'angle_hover': return new AngleHover(id);
      case 'rings': return new Rings(id, 10, 2.0);
      case 'rings_acro': return new Rings(id, 12, 1.6);
      case 'rings_slalom': return new Rings(id, 8, 2.6, 'slalom');
      case 'rings_city': return new Rings(id, 10, 2.4, 'city');
      case 'rings_warehouse': return new Rings(id, 9, 1.4, 'warehouse');
      case 'rings_bando': return new Rings(id, 9, 1.1, 'bando');
      case 'rings_forest': return new Rings(id, 10, 2.0, 'forest');
      case 'rings_spiral': return new Rings(id, 10, 2.2, 'spiral');
      case 'rings_highlow': return new Rings(id, 10, 2.0, 'highlow');
      case 'rings_acro_slalom': return new Rings(id, 12, 1.5, 'acroslalom');
      case 'acro_flip': return new AcroFlip(id);
      case 'acro_tricks': return new AcroTricks(id);
      case 'practice_powerloop': return new TrickPractice(id, 'powerloop'); // (from the tricks explainer)
      case 'practice_splits': return new TrickPractice(id, 'splits'); // (from the tricks explainer)
      case 'practice_matty': return new TrickPractice(id, 'matty'); // (from the tricks explainer)
      case 'practice_dive': return new TrickPractice(id, 'dive'); // (from the tricks explainer)
      case 'hunt': return new Hunt(id);
      // missions (missions.js) are lessons built from objectives
      default: return (window.QMissions && window.QMissions.create(id)) || new Free('free');
    }
  }

  window.QLessons = { createLesson, Lesson, Beacon, Hunt, Rings, Ring, Boat, TrickDetector, TrickPractice, trickMissText, Cine, COURSES, LOS_BACK, PAD_R, pilotXZ, glowMat, settledAt, bearing, angleDiff };
})();
