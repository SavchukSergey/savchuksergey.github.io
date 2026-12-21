// Training lessons: objectives, world markers and progress tracking.
(function () {
  'use strict';
  const V3 = THREE.Vector3;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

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
      this.mat = new THREE.MeshStandardMaterial({ color: 0xff8a20, emissive: 0xff6a00, emissiveIntensity: 0.6, roughness: 0.4 });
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
      }
      world.custom.push(this);
      this.setState('idle');
    }
    setState(s) {
      this.state = s;
      const c = s === 'next' ? 0x30ff70 : s === 'done' ? 0x4070ff : 0xff8a20;
      this.mat.color.setHex(c); this.mat.emissive.setHex(c);
      this.mat.emissiveIntensity = s === 'next' ? 1.2 : 0.35;
      this.mat.transparent = s === 'done'; this.mat.opacity = s === 'done' ? 0.45 : 1;
    }
    side(p) { return (p.x - this.c.x) * this.n.x + (p.y - this.c.y) * this.n.y + (p.z - this.c.z) * this.n.z; }
    collide(p, r) {
      const lx = p.x - this.c.x, ly = p.y - this.c.y, lz = p.z - this.c.z;
      if (lx * lx + ly * ly + lz * lz > (this.R + 1) * (this.R + 1)) return null;
      const a = lx * this.n.x + ly * this.n.y + lz * this.n.z;
      const ix = lx - a * this.n.x, iy = ly - a * this.n.y, iz = lz - a * this.n.z;
      const rho = Math.hypot(ix, iy, iz) || 1e-6;
      const cx = ix / rho * this.R, cy = iy / rho * this.R, cz = iz / rho * this.R;
      const dx = lx - cx, dy = ly - cy, dz = lz - cz;
      const d = Math.hypot(dx, dy, dz);
      if (d >= this.tube + r) return null;
      const h = this._hit || (this._hit = { kind: 'gate', nx: 0, ny: 0, nz: 0, depth: 0 }); // reused: 500 Hz
      h.nx = dx / d; h.ny = dy / d; h.nz = dz / d; h.depth = this.tube + r - d;
      return h;
    }
  }

  // ------------------------------------------------------------------------------------------
  class Lesson {
    constructor(id) { this.id = id; this.spawn = { x: 0, z: 0, yaw: 0 }; }
    prepare(world) { }
    build(world) { this.reset(); }
    reset() { this.done = false; this.t = 0; this.lastProgress = 0; }
    /** Called by the host every frame. A crashed drone can never satisfy an objective:
     *  until the pilot resets, the lesson reports a failure instead of evaluating `update`. */
    tick(dt, d) {
      if (d.crashed && !this.done) return { text: 'Crashed! Press Reset to try again.', progress: this.lastProgress, failed: true };
      const st = this.update(dt, d);
      if (st) this.lastProgress = st.progress;
      return st;
    }
    /** Lesson-specific objective logic; returns {text, progress, done?, score?} or null. */
    update(dt, d) { return null; }
    markers() { return []; }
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
      if (this.done) return { text: 'Great hover! Now land gently on the pad.', progress: 1 };
      if (!d.armed) return { text: 'Press ARM (or Space), then raise the throttle to take off', progress: this.acc / 10 };
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      const inBand = d.agl > 2 && d.agl < 5 && hd < 6;
      if (inBand) this.acc += dt;
      if (this.acc >= 10) { this.done = true; return { text: 'Hover complete!', progress: 1, done: true }; }
      let hint = inBand ? 'Hold it steady inside the blue band…' : d.agl <= 2 ? 'Climb into the blue band (2–5 m)' : d.agl >= 5 ? 'Too high: descend into the band' : 'Drifted away: steer back over the pad';
      return { text: `${hint}  ${this.acc.toFixed(1)} / 10 s`, progress: this.acc / 10 };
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
      if (this.done) return { text: 'Course complete!', progress: 1 };
      if (this.i < n) {
        const b = this.beacons[this.i];
        const dx = d.pos.x - b.top.x, dz = d.pos.z - b.top.z, dh = Math.hypot(dx, dz);
        if (dh < 4 && Math.abs(d.pos.y - b.top.y) < 4) {
          b.setState('done'); this.i++;
          if (this.i < n) this.beacons[this.i].setState('active');
        }
        return { text: `Fly to the green beacon ${this.i + 1}/${n}  (${dh.toFixed(0)} m)`, progress: this.i / (n + 1) };
      }
      const hd = Math.hypot(d.pos.x - d.home.x, d.pos.z - d.home.z);
      if (d.onGround && hd < 2.2 && d.vel.length() < 0.3) this.landT += dt; else this.landT = 0;
      if (this.landT > 1) { this.done = true; return { text: 'Landed on the pad. Course complete!', progress: 1, done: true }; }
      return { text: `Return home and land on the H pad  (${hd.toFixed(0)} m)`, progress: n / (n + 1) };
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
            this.resultText = `Perfect landing! ${(dh * 100).toFixed(0)} cm from the centre`;
            return { text: this.resultText, progress: 1, done: true, score: dh };
          }
          return { text: `Landed ${dh.toFixed(1)} m away. Take off and land ON the blue pad`, progress: 0.5 };
        }
      } else this.landT = 0;
      return { text: `Fly to the blue pad and land softly on it  (${dh.toFixed(0)} m)`, progress: this.left ? 0.5 : 0.1 };
    }
    markers() { return [[this.target[0], this.target[1], this.done ? 2 : 0]]; }
  }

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
      if (this.done) return { text: 'Excellent control! Land when ready.', progress: 1 };
      const inside = d.pos.distanceTo(this.target) < 1.6;
      this.sphereMat.color.setHex(inside ? 0x40ff70 : 0xffd040);
      if (inside) this.acc += dt;
      if (this.acc >= 15) { this.done = true; return { text: 'Hold complete!', progress: 1, done: true }; }
      const dist = d.pos.distanceTo(this.target);
      return { text: inside ? `Hold position inside the sphere…  ${this.acc.toFixed(1)} / 15 s` : `Fly into the yellow sphere (${dist.toFixed(1)} m). No GPS help: correct the drift yourself!`, progress: this.acc / 15 };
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
  };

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
    /** The ring centres (for course checks). */
    coursePoints(world) { return this._course(world, false); }
    prepare(world) { for (const p of this._course(world, true)) world.terrain.reserve(p.x, p.z, 9); }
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
            this.resultText = `Course finished in ${this.time.toFixed(2)} s`;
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
      return { text: `Gate ${this.i + 1}/${this.rings.length}   ${this.started ? this.time.toFixed(1) + ' s' : 'timer starts at gate 1'}   (${dist.toFixed(0)} m)`, progress: this.i / this.rings.length };
    }
  }

  class AcroFlip extends Lesson {
    reset() { super.reset(); this.roll = 0; this.pitch = 0; this.rollDone = false; this.pitchDone = false; this.calm = 0; this.landT = 0; }
    update(dt, d) {
      if (this.done) return { text: 'You are an acro pilot!', progress: 1 };
      if (!this.rollDone || !this.pitchDone) {
        if (!d.armed) return { text: 'ARM, climb above 10 m, then flip with a quick full stick roll and pitch', progress: 0 };
        const wmag = d.w.length();
        if (wmag < 2) { this.calm += dt; if (this.calm > 0.4) { this.roll = 0; this.pitch = 0; } } else this.calm = 0;
        // flips only count with a safe height margin, as the lesson asks
        if (d.agl < AcroFlip.MIN_ALT) { this.roll = 0; this.pitch = 0; }
        else { this.roll += d.w.z * dt; this.pitch += d.w.x * dt; }
        if (Math.abs(this.roll) > Math.PI * 2 * 0.95) { this.rollDone = true; this.roll = 0; }
        if (Math.abs(this.pitch) > Math.PI * 2 * 0.95) { this.pitchDone = true; this.pitch = 0; }
        const p = (this.rollDone ? 0.4 : 0) + (this.pitchDone ? 0.4 : 0);
        let t = d.agl < AcroFlip.MIN_ALT ? `Climb higher than ${AcroFlip.MIN_ALT} m first (flips below don't count). ` : '';
        t += `Roll flip ${this.rollDone ? '✔' : '✘'}   Pitch flip ${this.pitchDone ? '✔' : '✘'}`;
        if (!this.rollDone) t += '  → flick the right stick fully sideways, release, add throttle';
        else if (!this.pitchDone) t += '  → flick the right stick fully back, release, add throttle';
        return { text: t, progress: p };
      }
      if (d.onGround && d.vel.length() < 0.3) this.landT += dt; else this.landT = 0;
      if (this.landT > 1) { this.done = true; return { text: 'Both flips done and landed safely!', progress: 1, done: true }; }
      return { text: 'Both flips done! Now land safely.', progress: 0.85 };
    }
  }

  AcroFlip.MIN_ALT = 10;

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
        if (d.crashed) return this._lost(`Miss: drone ${this.used + 1} crashed (${d.crashReason || 'crash'})`, 1.8);
      }
      return this._status(d);
    }

    _hit(tg, d) {
      tg.alive = false; tg.mesh.visible = false; this.hits++;
      this.puff.position.set(tg.pos.x, tg.pos.y + Hunt.SIZE / 2, tg.pos.z); this.puff.visible = true; this.puffT = 0;
      if (this.hits >= this.targets.length) {
        this.used++; this.done = true;
        this.resultText = `All ${this.hits} crates hit in ${this.time.toFixed(1)} s with ${this.used}/${this.dronesTotal} drones!`;
        return { text: this.resultText, progress: 1, done: true, score: this.time };
      }
      // the drone is spent on the hit: the next one starts from the pad straight away
      const left = this.targets.length - this.hits;
      const st = this._lost(`HIT! ${left} crate${left === 1 ? '' : 's'} left`, 0);
      return Object.assign(st, { respawn: true });
    }
    _lost(msg, delay) {
      this.used++; this.flying = false;
      if (this.used >= this.dronesTotal) {
        this.failedAll = true;
        this.resultText = `Out of drones: ${this.hits}/${this.targets.length} crates hit. Press Reset to try again.`;
        return { text: this.resultText, progress: this.hits / this.targets.length, failed: true };
      }
      this.msg = delay > 0 ? `${msg}. Next drone to the H pad…` : `${msg}. Next drone is ready on the H pad`; this.msgT = 3;
      this.respawnT = delay;
      return { text: this.msg, progress: this.hits / this.targets.length };
    }
    _status(d) {
      const left = this.dronesTotal - this.used;
      let near = Infinity;
      for (const tg of this.targets) if (tg.alive && tg.spotted) near = Math.min(near, Math.hypot(tg.pos.x - d.pos.x, tg.pos.z - d.pos.z));
      const where = near < Infinity ? `nearest spotted crate ${near.toFixed(0)} m` : 'search the map: crates show up within 80 m';
      const head = this.msgT > 0 ? this.msg + '  ' : !d.armed && !this.started ? 'ARM and go hunting!  ' : '';
      return { text: `${head}Crates ${this.hits}/${this.targets.length}  ·  drones left ${left}  ·  ${where}`, progress: this.hits / this.targets.length };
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
          const wet = gy < t.water + 0.4, steep = Math.abs(gy - tg.pos.y) > 1.2;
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
    tick(dt, d) { return null; }
  }

  function createLesson(id) {
    switch (id) {
      case 'hover': return new Hover(id);
      case 'waypoints': return new Waypoints(id);
      case 'landing': return new Landing(id);
      case 'angle_hover': return new AngleHover(id);
      case 'rings': return new Rings(id, 10, 2.0);
      case 'rings_acro': return new Rings(id, 12, 1.6);
      case 'rings_slalom': return new Rings(id, 8, 2.6, 'slalom');
      case 'rings_spiral': return new Rings(id, 10, 2.2, 'spiral');
      case 'rings_highlow': return new Rings(id, 10, 2.0, 'highlow');
      case 'rings_acro_slalom': return new Rings(id, 12, 1.5, 'acroslalom');
      case 'acro_flip': return new AcroFlip(id);
      case 'hunt': return new Hunt(id);
      default: return new Free('free');
    }
  }

  window.QLessons = { createLesson, Lesson, Hunt, Rings };
})();
