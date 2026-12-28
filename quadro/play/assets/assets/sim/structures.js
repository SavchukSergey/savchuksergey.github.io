// Man-made map content built from boxes: the city blocks, the indoor warehouse, the bando (an
// abandoned concrete frame). Each map's structure is one merged, vertex-coloured mesh (one draw
// call) plus box colliders, grouped by cluster with a bounding box so the 500 Hz collision test
// skips groups far from the drone.
(function () {
  'use strict';
  const { part, merge, M, surfaceDetail } = window.QWorld;
  const { mulberry32 } = window.QNoise;
  const V = THREE.Vector3;

  class Builder {
    constructor(world) {
      this.world = world;
      this.parts = [];
      this.footprints = []; // for the minimap: {x, z, w, d, color}
      this.group = null;
      this.groups = world.colliderGroups;
    }
    /** A box standing on y (centre x, z; size sx * sy * sz). o.solid = false: no collider;
     *  o.map: CSS colour to draw its footprint on the minimap. */
    box(x, y, z, sx, sy, sz, color, o = {}) {
      this.parts.push(part(new THREE.BoxGeometry(sx, sy, sz), color, M(x, y + sy / 2, z)));
      if (o.solid !== false) {
        const c = { min: new V(x - sx / 2, y, z - sz / 2), max: new V(x + sx / 2, y + sy, z + sz / 2), kind: o.kind || 'building' };
        if (this.group) {
          this.group.list.push(c); this.group.min.min(c.min); this.group.max.max(c.max);
        } else this.world.colliders.push(c);
      }
      if (o.map) this.footprints.push({ x, z, w: sx, d: sz, color: o.map });
    }
    begin() { this.group = { min: new V(Infinity, Infinity, Infinity), max: new V(-Infinity, -Infinity, -Infinity), list: [] }; }
    end() { if (this.group && this.group.list.length) this.groups.push(this.group); this.group = null; }
    finish() {
      if (!this.parts.length) return;
      const mesh = new THREE.Mesh(merge(this.parts), surfaceDetail(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 }), this.world.quality));
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.world.scene.add(mesh);
      this.world.footprints.push(...this.footprints);
    }
  }

  // ------------------------------------------------------------------------------------- city
  // A street grid: streets every 64 m (16 m wide) along x and z, through the origin; the four
  // blocks around the H pad (an intersection) are a park.
  const { CITY, cityCell } = window.QTerrain;

  function city(b, rnd) {
    const { pitch: P, street: S, blocks: K } = CITY;
    const greys = [0xb8b2a6, 0xa9a49c, 0xc7bba4, 0x9aa1a8, 0xd0c6b6, 0x8f8a84, 0xb59a84];
    // roads (crisp edges; the intersections are left to the terrain's asphalt colour, under the pad)
    for (let k = -K; k <= K; k++) {
      for (let s = -K; s < K; s++) {
        const a = s * P + S, len = P - 2 * S, mid = a + len / 2;
        b.box(k * P, 0, mid, 2 * S, 0.03, len, 0x3b3d41, { solid: false });
        b.box(mid, 0, k * P, len, 0.025, 2 * S, 0x3b3d41, { solid: false });
        b.box(k * P, 0.03, mid, 0.2, 0.01, len, 0xd8c060, { solid: false });
        b.box(mid, 0.025, k * P, len, 0.01, 0.2, 0xd8c060, { solid: false });
      }
    }
    for (let bi = -K; bi < K; bi++) {
      for (let bj = -K; bj < K; bj++) {
        const x0 = bi * P + S, z0 = bj * P + S, inner = P - 2 * S;
        if (cityCell(x0 + 1, z0 + 1).park) continue;
        b.begin();
        // 2 x 2 lots, 2.5 m back from the pavement edge
        for (let li = 0; li < 2; li++) for (let lj = 0; lj < 2; lj++) {
          const lot = inner / 2, cx = x0 + lot * (li + 0.5), cz = z0 + lot * (lj + 0.5);
          if (rnd() < 0.15) {
            // car park
            for (let c = 0; c < 5; c++) if (rnd() < 0.6) car(b, cx - 8 + c * 4, cz, rnd, true);
            continue;
          }
          const w = 13 + rnd() * 5, d = 13 + rnd() * 5;
          const centre = Math.hypot(cx, cz) < 150;
          const h = 7 + rnd() * 14 + (centre ? 32 * Math.pow(rnd(), 3) : 0);
          building(b, cx, cz, w, d, h, greys[Math.floor(rnd() * greys.length)]);
        }
        b.end();
      }
    }
    // street lamps and parked cars along every street, clear of the intersections: one collider
    // group per street, so a step tests only the streets the drone is over
    for (const along of ['x', 'z']) {
      for (let k = -K; k <= K; k++) {
        b.begin();
        const at = (off, t) => (along === 'x' ? [k * P + off, t] : [t, k * P + off]);
        for (let t = -K * P + 16; t < K * P - 8; t += 32) {
          if (Math.abs(t - P * Math.round(t / P)) < 12) continue;
          for (const side of [-1, 1]) lamp(b, ...at(side * 9.4, t), side, along);
        }
        for (let t = -K * P + 12; t < K * P - 12; t += 7) {
          if (Math.abs(t - P * Math.round(t / P)) < 14) continue;
          for (const side of [-1, 1]) if (rnd() < 0.13) car(b, ...at(side * 5.8, t), rnd, along === 'z');
        }
        b.end();
      }
    }
  }

  function building(b, x, z, w, d, h, color) {
    b.box(x, 0, z, w, h, d, color, { map: '#cfc8ba' });
    b.box(x, h, z, w + 0.4, 0.5, d + 0.4, 0x6e6a64, { solid: false }); // parapet
    // window bands: a dark strip per floor on each face (no colliders; flush with the walls)
    for (let y = 2.2; y < h - 1; y += 3.3) {
      b.box(x, y, z + d / 2 + 0.03, w - 1.2, 1.3, 0.06, 0x2c3a48, { solid: false });
      b.box(x, y, z - d / 2 - 0.03, w - 1.2, 1.3, 0.06, 0x2c3a48, { solid: false });
      b.box(x + w / 2 + 0.03, y, z, 0.06, 1.3, d - 1.2, 0x2c3a48, { solid: false });
      b.box(x - w / 2 - 0.03, y, z, 0.06, 1.3, d - 1.2, 0x2c3a48, { solid: false });
    }
  }

  const CAR_COLORS = [0xb02a2a, 0x2a4fb0, 0xdedede, 0x222326, 0x7a7f86, 0x2f6b3a, 0xd9a030];
  function car(b, x, z, rnd, alongX) {
    const c = CAR_COLORS[Math.floor(rnd() * CAR_COLORS.length)];
    const [sx, sz, cx, cz] = alongX ? [4.3, 1.8, 2.2, 1.6] : [1.8, 4.3, 1.6, 2.2];
    b.box(x, 0.3, z, sx, 0.75, sz, c);
    b.box(x, 1.05, z, cx, 0.6, cz, 0x2a3440, { solid: false });
    b.box(x, 0, z, sx * 0.8, 0.3, sz * 0.8, 0x151515, { solid: false });
  }

  function lamp(b, x, z, side, along) {
    b.box(x, 0, z, 0.22, 6.6, 0.22, 0x55595e, { kind: 'pole' });
    // the arm reaches over the road
    const ax = along === 'x' ? -side * 0.8 : 0, az = along === 'z' ? -side * 0.8 : 0;
    b.box(x + ax, 6.5, z + az, along === 'x' ? 1.6 : 0.14, 0.14, along === 'z' ? 1.6 : 0.14, 0x55595e, { solid: false });
    b.box(x + 2 * ax, 6.3, z + 2 * az, 0.5, 0.2, 0.5, 0xfff2c0, { solid: false });
  }

  // -------------------------------------------------------------------------------- warehouse
  // A hall 60 x 78 m, 11 m high, around the H pad; a big door in the south wall; rack rows with a
  // cross aisle, ducts below the roof.
  const HALL = { x0: -30, x1: 30, z0: -70, z1: 8, h: 11 };
  const RACK_X = [-20, -10, 10, 20], RACK_Z = [[-58, -40], [-30, -12]];

  function warehouse(b, rnd) {
    const { x0, x1, z0, z1, h } = HALL, t = 0.5, W = x1 - x0, D = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const wall = 0x9aa0a6, steel = 0x4f6f8f;
    b.begin();
    b.box(cx, 0, z0, W, h, t, wall, { map: '#8a9098' });
    b.box(x0, 0, cz, t, h, D, wall, { map: '#8a9098' });
    b.box(x1, 0, cz, t, h, D, wall, { map: '#8a9098' });
    // south wall with the door (8 m wide, 6 m high)
    b.box((x0 - 4) / 2, 0, z1, -4 - x0, h, t, wall, { map: '#8a9098' });
    b.box((x1 + 4) / 2, 0, z1, x1 - 4, h, t, wall, { map: '#8a9098' });
    b.box(0, 6, z1, 8, h - 6, t, wall);
    b.box(cx, h, cz, W + 1, 0.4, D + 1, 0x6b7076); // roof
    // roof beams and ducts: the low ceiling
    for (let z = z0 + 8; z < z1 - 2; z += 13) b.box(cx, h - 0.8, z, W, 0.8, 0.4, steel);
    b.box(-6, h - 2.4, cz, 1.2, 1.0, D - 4, 0xa0a4a8);
    // lamps (glowing, no colliders)
    for (let z = z0 + 8; z < z1; z += 13) for (const x of [-15, 0, 15]) b.box(x, h - 1.1, z + 6, 1.6, 0.15, 0.6, 0xfff6d8, { solid: false });
    b.end();
    const cargo = [0xc08a48, 0xa97a40, 0x3d6fb0, 0xd0d0c8, 0x8a4a32, 0x4f8a4a];
    for (const rx of RACK_X) {
      for (const [za, zb] of RACK_Z) {
        b.begin();
        const len = zb - za, mid = (za + zb) / 2, deep = 2.4, top = 7;
        // one solid collider for the whole rack (its shelves can't be flown through)
        b.box(rx, 0, mid, deep, top, len, 0, { solid: true, map: '#c06a30' });
        b.parts.pop(); // (collider only: the visible rack is built from its parts below)
        for (let z = za; z <= zb + 0.01; z += len / 6) for (const s of [-1, 1]) b.box(rx + s * (deep / 2 - 0.06), 0, z, 0.12, top, 0.12, 0xd06a20, { solid: false });
        for (const y of [0.15, 2.4, 4.7, 6.9]) {
          b.box(rx, y, mid, deep, 0.1, len, 0xe08a30, { solid: false });
          if (y > 6) continue;
          for (let z = za + 1.2; z < zb - 1; z += 2.2) {
            if (rnd() < 0.25) continue;
            const bh = 0.8 + rnd() * 1.1;
            b.box(rx, y + 0.1, z, deep - 0.3, bh, 1.8, cargo[Math.floor(rnd() * cargo.length)], { solid: false });
          }
        }
        b.end();
      }
    }
    // outside: a lorry by the door
    b.begin();
    b.box(24, 0.6, 30, 2.5, 3.6, 10, 0xe8e8e8, { map: '#e8e8e8' });
    b.box(24, 0.6, 22.6, 2.5, 2.6, 2.6, 0x2a5fa0);
    b.end();
  }

  // ------------------------------------------------------------------------------------ bando
  // An abandoned concrete frame north of the pad: 48 x 24 m, four floors of 3.6 m, pillars every
  // 6 m, floors with holes (some kept open for the ring course), broken walls with windows on the
  // north, east and west sides; the south side is open.
  const BANDO = { x0: -24, x1: 24, z0: -60, z1: -36, floor: 3.6, floors: 4, bay: 6 };
  // floor holes the ring course climbs through: [floor index (1 = the slab at 3.6 m), bay x0, bay z0]
  const BANDO_HOLES = [[1, -18, -48], [2, 12, -48], [3, 18, -48], [4, 18, -48]];

  function bando(b, rnd) {
    const { x0, x1, z0, z1, floor: F, floors: n, bay } = BANDO;
    const conc = 0x8e8b86, concDark = 0x6f6c68;
    // pillars
    b.begin();
    for (let x = x0; x <= x1; x += bay) for (let z = z0; z <= z1; z += bay) b.box(x, 0, z, 0.6, F * n, 0.6, conc, { map: '#7a7672' });
    b.end();
    // slabs, bay by bay, with holes
    for (let f = 1; f <= n; f++) {
      b.begin();
      for (let x = x0; x < x1; x += bay) for (let z = z0; z < z1; z += bay) {
        const forced = BANDO_HOLES.some(([ff, hx, hz]) => ff === f && hx === x && hz === z);
        if (forced || rnd() < 0.18) continue;
        b.box(x + bay / 2, f * F - 0.35, z + bay / 2, bay, 0.35, bay, f % 2 ? conc : concDark, { map: '#9a958e' });
      }
      b.end();
    }
    // walls: a panel per bay and floor, with a window (some panels missing)
    const panel = (px, pz, alongX, y) => {
      if (rnd() < 0.2) return;
      const L = bay - 0.6, th = 0.25, c = rnd() < 0.3 ? 0xa59a8a : 0x9a968f;
      const seg = (off, len, yy, hh) => alongX ? b.box(px + off, yy, pz, len, hh, th, c) : b.box(px, yy, pz + off, th, hh, len, c);
      seg(0, L, y, 0.9);                    // below the window
      seg(0, L, y + 2.4, F - 0.35 - 2.4);   // above it
      seg(-L / 2 + 0.6, 1.2, y + 0.9, 1.5); // jambs
      seg(L / 2 - 0.6, 1.2, y + 0.9, 1.5);
    };
    for (let f = 0; f < n; f++) { // a collider group per floor
      b.begin();
      const y = f * F;
      for (let x = x0; x < x1; x += bay) panel(x + bay / 2, z0, true, y);
      for (let z = z0; z < z1; z += bay) { panel(x0, z + bay / 2, false, y); panel(x1, z + bay / 2, false, y); }
      b.end();
    }
    // rubble and concrete blocks around it
    b.begin();
    for (let i = 0; i < 26; i++) {
      const x = x0 - 10 + rnd() * (x1 - x0 + 20), z = z1 + 3 + rnd() * 10;
      if (Math.hypot(x, z) < 14) continue;
      const s = 0.4 + rnd() * 1.2;
      b.box(x, 0, z, s * 1.4, s * 0.6, s, rnd() < 0.5 ? concDark : 0x7d6e5c);
    }
    for (const [x, z] of [[-34, -30], [-36, -48], [34, -26], [30, -66]]) b.box(x, 0, z, 3, 1.4, 1.5, conc, { map: '#7a7672' });
    b.end();
  }

  // -------------------------------------------------------------------------------- real maps
  // A real map's buildings (swissBUILDINGS3D: tools/real-maps/swiss.py, tools/bake-real-map.mjs)
  // and power lines (the register of aviation obstacles): a mesh each, and colliders that test
  // the real shapes (triangles, wires), bucketed on a grid so the 500 Hz test looks only at the
  // few near the drone.

  /** Items (each with a box: [x0, z0, x1, z1] from box(k, out)) bucketed in CELL m squares. */
  class Buckets {
    constructor(count, box, cell) {
      const b = new Float32Array(4);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let k = 0; k < count; k++) { box(k, b); x0 = Math.min(x0, b[0]); z0 = Math.min(z0, b[1]); x1 = Math.max(x1, b[2]); z1 = Math.max(z1, b[3]); }
      this.cell = cell; this.x0 = x0; this.z0 = z0; this.x1 = x1; this.z1 = z1;
      const nx = this.nx = Math.max(1, Math.ceil((x1 - x0) / cell)), nz = this.nz = Math.max(1, Math.ceil((z1 - z0) / cell));
      const start = this.start = new Uint32Array(nx * nz + 1);
      const each = (k, f) => {
        box(k, b);
        const i0 = this._i(b[0]), i1 = this._i(b[2]), j0 = this._j(b[1]), j1 = this._j(b[3]);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(j * nx + i);
      };
      for (let k = 0; k < count; k++) each(k, (c) => start[c + 1]++);
      for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
      const fill = start.slice(0, nx * nz), list = this.list = new Uint32Array(start[nx * nz]);
      for (let k = 0; k < count; k++) each(k, (c) => { list[fill[c]++] = k; });
    }
    _i(x) { return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.cell))); }
    _j(z) { return Math.min(this.nz - 1, Math.max(0, Math.floor((z - this.z0) / this.cell))); }
    /** Calls f(k) for the items in the cells the square (x, z) +- r touches (an item may come more than once). */
    near(x, z, r, f) {
      if (x + r < this.x0 || x - r > this.x1 || z + r < this.z0 || z - r > this.z1) return;
      const i0 = this._i(x - r), i1 = this._i(x + r), j0 = this._j(z - r), j1 = this._j(z + r);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const c = j * this.nx + i;
        for (let q = this.start[c]; q < this.start[c + 1]; q++) f(this.list[q]);
      }
    }
  }

  /** The point of triangle (a, b, c) (arrays P at offsets) nearest p, into q (Ericson, 5.1.5). */
  function closestOnTri(px, py, pz, P, ia, ib, ic, q) {
    const ax = P[ia], ay = P[ia + 1], az = P[ia + 2];
    const abx = P[ib] - ax, aby = P[ib + 1] - ay, abz = P[ib + 2] - az, acx = P[ic] - ax, acy = P[ic + 1] - ay, acz = P[ic + 2] - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    const set = (u, v) => { q[0] = ax + abx * u + acx * v; q[1] = ay + aby * u + acy * v; q[2] = az + abz * u + acz * v; };
    if (d1 <= 0 && d2 <= 0) return set(0, 0);
    const bpx = px - P[ib], bpy = py - P[ib + 1], bpz = pz - P[ib + 2];
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return set(1, 0);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return set(d1 / (d1 - d3), 0);
    const cpx = px - P[ic], cpy = py - P[ic + 1], cpz = pz - P[ic + 2];
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return set(0, 1);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return set(0, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return set(1 - w, w); }
    const den = 1 / (va + vb + vc);
    return set(vb * den, vc * den);
  }

  /** Collides with triangle meshes (P: corners x, y, z; I: triangles; their faces outward: the
   *  upward ones are what the drone lands on, surfaceAt). */
  class TriCollider {
    constructor(P, I, kind, hit) {
      this.solidTop = kind === 'building'; // (its roofs hold the drone's feet: World.solidTopAt)
      const n = I.length / 3, N = this.N = new Float32Array(n * 3), Y = this.Y = new Float32Array(n * 2);
      for (let t = 0; t < n; t++) {
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        N[t * 3] = nx / l; N[t * 3 + 1] = ny / l; N[t * 3 + 2] = nz / l;
        Y[t * 2] = Math.min(P[a + 1], P[b + 1], P[c + 1]); Y[t * 2 + 1] = Math.max(P[a + 1], P[b + 1], P[c + 1]);
      }
      this.P = P; this.I = I; this.kind = kind; this.hit = hit; this.q = new Float64Array(3); this.seen = new Uint32Array(n); this.stamp = 0;
      this.grid = new Buckets(n, (t, o) => {
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        o[0] = Math.min(P[a], P[b], P[c]); o[1] = Math.min(P[a + 2], P[b + 2], P[c + 2]);
        o[2] = Math.max(P[a], P[b], P[c]); o[3] = Math.max(P[a + 2], P[b + 2], P[c + 2]);
      }, 4);
      this._visit = (t) => this._test(t);
    }
    _test(t) {
      if (this.seen[t] === this.stamp) return;
      this.seen[t] = this.stamp;
      const p = this._p, r = this._r;
      if (p.y - r > this.Y[t * 2 + 1] || p.y + r < this.Y[t * 2]) return;
      const I = this.I, q = this.q;
      closestOnTri(p.x, p.y, p.z, this.P, I[t * 3] * 3, I[t * 3 + 1] * 3, I[t * 3 + 2] * 3, q);
      const dx = p.x - q[0], dy = p.y - q[1], dz = p.z - q[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r || (this._best >= 0 && d2 >= this._d2)) return;
      this._best = t; this._d2 = d2; this._qx = q[0]; this._qy = q[1]; this._qz = q[2];
    }
    collide(pos, radius) {
      this._p = pos; this._r = radius; this._best = -1; this._d2 = Infinity;
      if (++this.stamp === 0xffffffff) { this.seen.fill(0); this.stamp = 1; }
      this.grid.near(pos.x, pos.z, radius, this._visit);
      const t = this._best;
      if (t < 0) return null;
      const h = this.hit, d = Math.sqrt(this._d2);
      // pushed away from the nearest face, on whichever side of it the drone is: the models'
      // faces are walls both ways (some have holes, a wall or two missing: met from inside, a
      // wall still holds the drone off; a roof's top and its overhang's underside are one plane)
      h.kind = this.kind; h.depth = radius - d;
      if (d > 1e-5) { h.nx = (pos.x - this._qx) / d; h.ny = (pos.y - this._qy) / d; h.nz = (pos.z - this._qz) / d; } else { h.nx = this.N[t * 3]; h.ny = this.N[t * 3 + 1]; h.nz = this.N[t * 3 + 2]; }
      return h;
    }
    /** The highest upward face at (x, z) no higher than y (+5 cm): a roof under the drone; null if none. */
    surfaceAt(x, z, y = Infinity) {
      let top = null;
      const P = this.P, I = this.I, N = this.N;
      this.grid.near(x, z, 0, (t) => {
        if (N[t * 3 + 1] < 0.05) return;
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const x1 = P[b] - P[a], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], z2 = P[c + 2] - P[a + 2], px = x - P[a], pz = z - P[a + 2];
        const det = x1 * z2 - x2 * z1;
        if (Math.abs(det) < 1e-9) return;
        const u = (px * z2 - x2 * pz) / det, v = (x1 * pz - px * z1) / det;
        if (u < 0 || v < 0 || u + v > 1) return;
        const h = P[a + 1] + (P[b + 1] - P[a + 1]) * u + (P[c + 1] - P[a + 1]) * v;
        if (h <= y + 0.05 && (top === null || h > top)) top = h;
      });
      return top;
    }
  }

  /** Collides with thick segments (S: x, y, z of both ends; R: radii; K: kinds). */
  class SegCollider {
    constructor(S, R, K, hit) {
      this.S = S; this.R = R; this.K = K; this.hit = hit;
      const n = R.length;
      let rmax = 0;
      for (let k = 0; k < n; k++) rmax = Math.max(rmax, R[k]);
      this.grid = new Buckets(n, (k, o) => {
        o[0] = Math.min(S[k * 6], S[k * 6 + 3]) - rmax; o[1] = Math.min(S[k * 6 + 2], S[k * 6 + 5]) - rmax;
        o[2] = Math.max(S[k * 6], S[k * 6 + 3]) + rmax; o[3] = Math.max(S[k * 6 + 2], S[k * 6 + 5]) + rmax;
      }, 8);
      this._visit = (k) => {
        const S = this.S, p = this._p, o = k * 6;
        const ux = S[o + 3] - S[o], uy = S[o + 4] - S[o + 1], uz = S[o + 5] - S[o + 2];
        const L2 = ux * ux + uy * uy + uz * uz;
        let t = L2 > 0 ? ((p.x - S[o]) * ux + (p.y - S[o + 1]) * uy + (p.z - S[o + 2]) * uz) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const dx = p.x - (S[o] + ux * t), dy = p.y - (S[o + 1] + uy * t), dz = p.z - (S[o + 2] + uz * t);
        const d = Math.hypot(dx, dy, dz), reach = this._r + this.R[k];
        if (d < reach && reach - d > this._depth) { this._k = k; this._depth = reach - d; this._d = d; this._dx = dx; this._dy = dy; this._dz = dz; }
      };
    }
    collide(pos, radius) {
      this._p = pos; this._r = radius; this._k = -1; this._depth = 0;
      this.grid.near(pos.x, pos.z, radius, this._visit);
      if (this._k < 0) return null;
      const h = this.hit, d = this._d;
      h.kind = this.K[this._k];
      if (d > 1e-5) { h.nx = this._dx / d; h.ny = this._dy / d; h.nz = this._dz / d; } else { h.nx = 1; h.ny = 0; h.nz = 0; }
      h.depth = this._depth;
      return h;
    }
  }

  const BUILDING_TILE = 300; // m: the buildings' meshes, a tile each (culled apart: out of view, out of the shadow's box)

  /** A house's windows, drawn on its walls (qWin: the height above the building's foot, the
   *  distance along the wall from the building's middle, 1 on a house's wall): a window 1.3 m tall every 2.6 m, a floor every 2.8 m from a sill 0.95 m up,
   *  in a light frame. Smoothed over a pixel, and faded out where a window is a few pixels big
   *  (no shimmer far off). */
  function windowsShader(sh) {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 qWin;\nvarying vec3 vWin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWin = qWin;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWin;
        // 1 inside [a, b] (smoothed over w), else 0
        float qBand(float f, float a, float b, float w) { return smoothstep(a - w, a + w, f) * (1.0 - smoothstep(b - w, b + w, f)); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vWin.z > 0.5) {
          vec2 q = vec2(vWin.y / 2.6, (vWin.x - 0.95) / 2.8), f = fract(q), w = max(fwidth(q), 1e-4);
          float on = step(0.0, q.y) * (1.0 - smoothstep(0.2, 0.45, max(w.x, w.y)));
          float frame = qBand(f.x, 0.27, 0.73, w.x) * qBand(f.y, 0.0, 0.5, w.y) * on;
          float glass = qBand(f.x, 0.31, 0.69, w.x) * qBand(f.y, 0.03, 0.47, w.y) * on;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.6, 0.56), frame - glass);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.045, 0.06), glass);
        }`);
  }

  /** The buildings: flat faces (roofs the photo's colour, walls darker at the foot, a house's
   *  with windows), one mesh a BUILDING_TILE square (by each building's middle), and a
   *  TriCollider for all. */
  function realBuildings(world, B) {
    const P = new Float32Array(B.v.length);
    for (let k = 0; k < B.v.length; k++) P[k] = B.v[k] / 10;
    const I = new Uint32Array(B.t.length);
    const pos = new Float32Array(B.t.length * 3), nor = new Float32Array(B.t.length * 3), col = new Float32Array(B.t.length * 3), win = new Float32Array(B.t.length * 3);
    const roof = new THREE.Color(), wall = new THREE.Color(), c = new THREE.Color();
    let v0 = 0, t0 = 0, o = 0;
    const tiles = new Map(); // tile -> [[from, to] of pos, per building]
    for (let k = 0; k < B.count; k++) {
      const nv = B.n[k * 2], nt = B.n[k * 2 + 1], from = o;
      roof.setRGB(B.c[k * 6] / 255, B.c[k * 6 + 1] / 255, B.c[k * 6 + 2] / 255, THREE.SRGBColorSpace).multiplyScalar(1.15);
      wall.setRGB(B.c[k * 6 + 3] / 255, B.c[k * 6 + 4] / 255, B.c[k * 6 + 5] / 255, THREE.SRGBColorSpace);
      let base = Infinity;
      for (let i = 0; i < nv; i++) base = Math.min(base, P[(v0 + i) * 3 + 1]);
      const house = !B.kinds || B.kinds[k] === 'h';
      let mx = 0, mz = 0;
      for (let i = 0; i < nv; i++) { mx += P[(v0 + i) * 3] / nv; mz += P[(v0 + i) * 3 + 2] / nv; }
      for (let t = 0; t < nt; t++) {
        const a = (v0 + B.t[(t0 + t) * 3]) * 3, b = (v0 + B.t[(t0 + t) * 3 + 1]) * 3, d = (v0 + B.t[(t0 + t) * 3 + 2]) * 3;
        I[(t0 + t) * 3] = a / 3; I[(t0 + t) * 3 + 1] = b / 3; I[(t0 + t) * 3 + 2] = d / 3;
        const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        for (const q of [a, b, d]) {
          pos[o] = P[q]; pos[o + 1] = P[q + 1]; pos[o + 2] = P[q + 2];
          nor[o] = nx; nor[o + 1] = ny; nor[o + 2] = nz;
          if (ny > 0.3) c.copy(roof);
          else c.copy(wall).multiplyScalar((ny < -0.3 ? 0.6 : 1) * (0.72 + 0.28 * Math.min(1, (P[q + 1] - base) / 2.5)));
          col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
          // along the wall from the building's middle, the same way however the triangle winds
          // (measured from farther off, a wall's triangles' small tilts apart shift their windows)
          let tx = -nz, tz = nx;
          if (tx < -1e-3 || (Math.abs(tx) <= 1e-3 && tz < 0)) { tx = -tx; tz = -tz; }
          const tl = Math.hypot(tx, tz) || 1;
          win[o] = P[q + 1] - base; win[o + 1] = ((P[q] - mx) * tx + (P[q + 2] - mz) * tz) / tl; win[o + 2] = house && Math.abs(ny) < 0.3 ? 1 : 0;
          o += 3;
        }
      }
      let cx = 0, cz = 0;
      for (let i = 0; i < nv; i++) { cx += P[(v0 + i) * 3]; cz += P[(v0 + i) * 3 + 2]; }
      const key = Math.floor(cx / nv / BUILDING_TILE) * 1000 + Math.floor(cz / nv / BUILDING_TILE);
      if (!tiles.has(key)) tiles.set(key, []);
      tiles.get(key).push([from, o]);
      v0 += nv; t0 += nt;
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    mat.onBeforeCompile = windowsShader;
    surfaceDetail(mat, world.quality);
    for (const ranges of tiles.values()) {
      let n = 0;
      for (const [a, b] of ranges) n += b - a;
      const tp = new Float32Array(n), tn = new Float32Array(n), tc = new Float32Array(n), tw = new Float32Array(n);
      let at = 0;
      for (const [a, b] of ranges) {
        tp.set(pos.subarray(a, b), at); tn.set(nor.subarray(a, b), at); tc.set(col.subarray(a, b), at);
        tw.set(win.subarray(a, b), at);
        at += b - a;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(tp, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(tn, 3));
      g.setAttribute('color', new THREE.BufferAttribute(tc, 3));
      g.setAttribute('qWin', new THREE.BufferAttribute(tw, 3));
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = 'buildings';
      mesh.castShadow = true; mesh.receiveShadow = true;
      world.scene.add(mesh);
    }
    world.custom.push(new TriCollider(P, I, 'building', world._hit));
  }

  const WIRE_SAG = 0.016, WIRE_PIECES = 16, ARM = 1.35, TOWER = 30;
  // a pylon's wires: [left, top, right] (a pole), then [left, right] of the upper arm (a tower);
  // left and right swapped when the arms of a span's two pylons point opposite ways
  const SWAP = [2, 1, 0, 4, 3];

  const WIRE_WIDTH = 0.03, WIRE_MIN_PX = 2; // m thick; drawn no thinner than this (CSS px) far off

  /** The wires (pairs of points in [lines]) as flat ribbons turned to the camera: their real
   *  thickness up close, at least WIRE_MIN_PX on screen far off. As 1 px lines a 3 cm cable all
   *  but vanished at 30 m, and any touch of one is a crash. */
  function wireRibbons(lines) {
    const n = lines.length / 6, pos = new Float32Array(n * 12), other = new Float32Array(n * 12), side = new Float32Array(n * 4), idx = new Uint32Array(n * 6);
    for (let k = 0; k < n; k++) {
      const a = lines.slice(k * 6, k * 6 + 3), b = lines.slice(k * 6 + 3, k * 6 + 6);
      // each end twice (its two edges): its own point, the other end's (the direction on screen)
      [[a, b, -1], [a, b, 1], [b, a, 1], [b, a, -1]].forEach(([p, q, sd], i) => {
        pos.set(p, (k * 4 + i) * 3); other.set(q, (k * 4 + i) * 3); side[k * 4 + i] = sd;
      });
      idx.set([k * 4, k * 4 + 1, k * 4 + 3, k * 4, k * 4 + 3, k * 4 + 2], k * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('other', new THREE.BufferAttribute(other, 3));
    g.setAttribute('side', new THREE.BufferAttribute(side, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const mat = new THREE.ShaderMaterial({
      fog: true, side: THREE.DoubleSide, // (which way a ribbon winds depends on the view)
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        color: { value: new THREE.Color(0x2b2b2b) }, res: { value: new THREE.Vector2(1, 1) }, width: { value: WIRE_WIDTH }, minPx: { value: WIRE_MIN_PX },
      }]),
      vertexShader: `
        #include <common>
        #include <fog_pars_vertex>
        #include <logdepthbuf_pars_vertex>
        attribute vec3 other; attribute float side;
        uniform vec2 res; uniform float width, minPx;
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0), mo = modelViewMatrix * vec4(other, 1.0);
          // (an end behind the camera: moved along the wire to just in front of it)
          const float NEAR = -0.05;
          if (mvPosition.z > NEAR && mo.z < NEAR) mvPosition = mo + (mvPosition - mo) * ((NEAR - mo.z) / (mvPosition.z - mo.z));
          else if (mo.z > NEAR && mvPosition.z < NEAR) mo = mvPosition + (mo - mvPosition) * ((NEAR - mvPosition.z) / (mo.z - mvPosition.z));
          vec4 a = projectionMatrix * mvPosition, b = projectionMatrix * mo;
          vec2 d = (b.xy / b.w - a.xy / a.w) * res;
          vec2 across = length(d) > 1e-6 ? normalize(vec2(-d.y, d.x)) : vec2(0.0, 1.0);
          // its width on screen (px): the real one, or the least
          float px = max(minPx, width * projectionMatrix[1][1] * 0.5 * res.y / a.w);
          a.xy += across * side * 0.5 * px / res * 2.0 * a.w;
          gl_Position = a;
          #include <logdepthbuf_vertex>
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform vec3 color;
        #include <common>
        #include <fog_pars_fragment>
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          gl_FragColor = vec4(color, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'wires';
    // (the size of what is drawn into, in its pixels, and the least width in them: the lake
    // mirror's target is half the screen - sized as the screen, its wires came out twice as
    // thick, #484)
    const size = new THREE.Vector2();
    mesh.onBeforeRender = (renderer) => {
      renderer.getDrawingBufferSize(size);
      const rt = renderer.getRenderTarget(), k = rt && size.x > 0 ? rt.width / size.x : 1;
      if (rt) size.set(rt.width, rt.height);
      mat.uniforms.res.value.copy(size);
      mat.uniforms.minPx.value = WIRE_MIN_PX * renderer.getPixelRatio() * k;
    };
    return mesh;
  }

  /** A beam from a to b ([x, y, z]), r thick. */
  function beam(a, b, r, color) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L = d.length();
    const m = new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.divideScalar(L || 1)), new THREE.Vector3(1, 1, 1));
    return part(new THREE.CylinderGeometry(r, r, L, 4, 1), color, m);
  }

  /** The power lines: pylons (up to TOWER m a pole with a cross-arm across the line; taller, a
   *  steel lattice tower with two arms), sagging wires a span (drawn as lines: as thin as they
   *  look), and colliders for both. */
  function realPower(world, D) {
    const poles = D.poles.map(([x, z, foot, h]) => ({ x: x / 10, z: z / 10, y: foot / 10, h: h / 10, sxx: 0, sxz: 0, szz: 0 }));
    for (const [a, b] of D.spans) {
      const A = poles[a], Bp = poles[b], L = Math.hypot(Bp.x - A.x, Bp.z - A.z) || 1, ux = (Bp.x - A.x) / L, uz = (Bp.z - A.z) / L;
      for (const p of [A, Bp]) { p.sxx += ux * ux; p.sxz += ux * uz; p.szz += uz * uz; }
    }
    const parts = [], S = [], R = [], K = [];
    const seg = (ax, ay, az, bx, by, bz, r, kind) => { S.push(ax, ay, az, bx, by, bz); R.push(r); K.push(kind); };
    for (const p of poles) {
      // the line's direction here (its spans', either way along it), the arm across it
      const along = 0.5 * Math.atan2(2 * p.sxz, p.sxx - p.szz);
      p.ax = -Math.sin(along); p.az = Math.cos(along);
      const top = p.y + p.h;
      if (p.h <= TOWER) {
        const armY = top - 0.7, rot = Math.atan2(p.ax, p.az) - Math.PI / 2;
        parts.push(part(new THREE.CylinderGeometry(0.13, 0.2, p.h + 0.5, 8), 0x8c8f8f, M(p.x, p.y + (p.h - 0.5) / 2, p.z)));
        parts.push(part(new THREE.BoxGeometry(2 * ARM + 0.3, 0.14, 0.14), 0x6c6f70, M(p.x, armY, p.z, 1, 1, 1, rot)));
        for (const s of [-ARM, ARM]) parts.push(part(new THREE.CylinderGeometry(0.06, 0.08, 0.35, 6), 0x5b4a3a, M(p.x + p.ax * s, armY + 0.25, p.z + p.az * s)));
        parts.push(part(new THREE.CylinderGeometry(0.06, 0.08, 0.35, 6), 0x5b4a3a, M(p.x, top + 0.2, p.z)));
        p.att = [[p.x - p.ax * ARM, armY + 0.42, p.z - p.az * ARM], [p.x, top + 0.37, p.z], [p.x + p.ax * ARM, armY + 0.42, p.z + p.az * ARM]];
        seg(p.x, p.y - 0.5, p.z, p.x, top + 0.4, p.z, 0.2, 'pylon');
        seg(p.x - p.ax * ARM, armY, p.z - p.az * ARM, p.x + p.ax * ARM, armY, p.z + p.az * ARM, 0.1, 'pylon');
        continue;
      }
      // a lattice tower: four legs narrowing upwards, rings and cross braces between levels, two arms
      const ux = p.ax, uz = p.az, vx = uz, vz = -ux, steel = 0x8f9496;
      const bw = 0.09 * p.h, tw = 0.025 * p.h, half = (y) => bw + (tw - bw) * (y - p.y) / p.h;
      const at = (y, su, sv) => { const w = half(y); return [p.x + (ux * su + vx * sv) * w, y, p.z + (uz * su + vz * sv) * w]; };
      const add = (a, b, r, kind = 'pylon') => { parts.push(beam(a, b, r, steel)); seg(a[0], a[1], a[2], b[0], b[1], b[2], r, kind); };
      const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
      for (const [su, sv] of corners) add(at(p.y - 0.5, su, sv), at(top, su, sv), 0.22);
      const levels = [0, 0.3, 0.55, 0.78, 0.9, 1].map((f) => p.y + f * p.h);
      for (let k = 0; k < levels.length; k++) for (let c = 0; c < 4; c++) {
        const [a1, b1] = corners[c], [a2, b2] = corners[(c + 1) % 4];
        if (k) add(at(levels[k], a1, b1), at(levels[k], a2, b2), 0.1);
        if (k) { add(at(levels[k - 1], a1, b1), at(levels[k], a2, b2), 0.06); add(at(levels[k - 1], a2, b2), at(levels[k], a1, b1), 0.06); }
      }
      const arm = (y, A) => {
        add([p.x - ux * A, y, p.z - uz * A], [p.x + ux * A, y, p.z + uz * A], 0.2);
        const out = [];
        for (const s of [-1, 1]) {
          const e = [p.x + ux * A * s, y, p.z + uz * A * s], low = [e[0], y - 2.2, e[2]];
          parts.push(beam(e, low, 0.12, 0x5b4a3a)); seg(e[0], e[1], e[2], low[0], low[1], low[2], 0.12, 'pylon');
          out.push(low);
        }
        return out;
      };
      const [l1, r1] = arm(levels[3], 0.11 * p.h), [l2, r2] = arm(levels[4], 0.085 * p.h);
      p.att = [l1, [p.x, top + 0.2, p.z], r1, l2, r2];
    }
    const lines = [];
    for (const [a, b] of D.spans) {
      const A = poles[a], Bp = poles[b];
      const flip = A.ax * Bp.ax + A.az * Bp.az < 0; // (the arms' ends matched side to side)
      const L = Math.hypot(Bp.x - A.x, Bp.z - A.z), sag = WIRE_SAG * L;
      for (let w = 0; w < Math.min(A.att.length, Bp.att.length); w++) {
        const p0 = A.att[w], p1 = Bp.att[flip ? SWAP[w] : w];
        let prev = null;
        for (let i = 0; i <= WIRE_PIECES; i++) {
          const t = i / WIRE_PIECES, x = p0[0] + (p1[0] - p0[0]) * t, z = p0[2] + (p1[2] - p0[2]) * t;
          const y = p0[1] + (p1[1] - p0[1]) * t - 4 * sag * t * (1 - t);
          if (prev) { lines.push(...prev, x, y, z); seg(prev[0], prev[1], prev[2], x, y, z, 0.03, 'wire'); }
          prev = [x, y, z];
        }
      }
    }
    if (parts.length) {
      const mesh = new THREE.Mesh(merge(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.castShadow = true;
      world.scene.add(mesh);
    }
    if (lines.length) world.scene.add(wireRibbons(lines));
    if (R.length) world.custom.push(new SegCollider(new Float32Array(S), new Float32Array(R), K, world._hit));
  }

  /** A real map's objects (World.realObjects: its saved file's buildings and power lines). */
  function real(world, data) {
    if (data.buildings && data.buildings.count) realBuildings(world, data.buildings);
    if (data.power && data.power.poles.length) realPower(world, data.power);
  }

  const BUILDERS = { city, warehouse, bando };

  /** Builds the map's structure (def.structures) into the world. */
  function build(world, kind) {
    const fn = BUILDERS[kind];
    if (!fn) return;
    const b = new Builder(world);
    fn(b, mulberry32(world.def.seed + 7));
    b.finish();
  }

  window.QStructures = { build, real, TriCollider, SegCollider, cityCell, CITY, HALL, RACK_X, RACK_Z, BANDO, BANDO_HOLES, wireRibbons, WIRE_MIN_PX };
})();
