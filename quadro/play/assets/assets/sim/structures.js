// Man-made map content built from boxes: the city blocks, the indoor warehouse, the bando (an
// abandoned concrete frame). Each map's structure is one merged, vertex-coloured mesh (one draw
// call) plus box colliders, grouped by cluster with a bounding box so the 500 Hz collision test
// skips groups far from the drone.
(function () {
  'use strict';
  const { part, merge, M } = window.QWorld;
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
      const mesh = new THREE.Mesh(merge(this.parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 }));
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

  const BUILDERS = { city, warehouse, bando };

  /** Builds the map's structure (def.structures) into the world. */
  function build(world, kind) {
    const fn = BUILDERS[kind];
    if (!fn) return;
    const b = new Builder(world);
    fn(b, mulberry32(world.def.seed + 7));
    b.finish();
  }

  window.QStructures = { build, cityCell, CITY, HALL, RACK_X, RACK_Z, BANDO, BANDO_HOLES };
})();
