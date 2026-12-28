// Procedural maps: height functions, surface colouring, vegetation placement and terrain meshes.
(function () {
  'use strict';
  const { Noise, smoothstep, lerp, clamp, mulberry32 } = window.QNoise;

  // sRGB hex -> linear rgb array
  function lin(hex) {
    const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    return [Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2)];
  }
  function mix3(a, b, t, out) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
    return out;
  }

  const C = {
    grass1: lin(0x5f7f34), grass2: lin(0x7c8f3c), grass3: lin(0x4a6b2a), dryGrass: lin(0x9b9a5a),
    dirt: lin(0x7a6447), rock: lin(0x77736b), rockDark: lin(0x5a5650), sand: lin(0xc8b68a),
    snow: lin(0xf2f5f8), alpineGrass: lin(0x6c8a45), scree: lin(0x8f8a82),
    desert1: lin(0xd2a56d), desert2: lin(0xc48a52), red1: lin(0xa5532f), red2: lin(0xb86b3c),
    red3: lin(0x8c4529), pale: lin(0xd9b98c), mud: lin(0x6b5a3e),
    gravel: lin(0x9a907c), meadow: lin(0x5c8a30),
  };

  /** Smooth minimum: min(a, b) with the corner rounded over about k. */
  const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

  // City street grid (structures.js builds the blocks): streets every 64 m, 16 m wide, along x and
  // z through the origin; the four blocks around the H pad (an intersection) are a park.
  const CITY = { pitch: 64, street: 8, blocks: 3 };
  /** Distance (m) from (x, z) to the nearest street centre line; inside the city; in the park. */
  function cityCell(x, z) {
    const P = CITY.pitch;
    const dx = Math.abs(x - P * Math.round(x / P)), dz = Math.abs(z - P * Math.round(z / P));
    const bi = Math.floor(x / P), bj = Math.floor(z / P);
    const inside = Math.abs(x) < P * CITY.blocks + CITY.street && Math.abs(z) < P * CITY.blocks + CITY.street;
    return { street: Math.min(dx, dz), inside, park: (bi === -1 || bi === 0) && (bj === -1 || bj === 0) };
  }
  // far surroundings of the flat maps: fields rising to low hills
  const farHills = (N, x, z, r0) => {
    const r = Math.hypot(x, z);
    return 2 * N.fbm(x / 200, z / 200, 3) * smoothstep(r0 - 40, r0 + 60, r) + 70 * smoothstep(r0 + 150, r0 + 800, r) * (0.55 + 0.45 * N.fbm(x / 500, z / 500, 4));
  };
  const fieldColor = (N, x, z, out) => {
    const n1 = N.n2(x / 180, z / 180), n2 = N.n2(x / 35 + 40, z / 35);
    mix3(C.grass1, C.grass2, clamp(0.5 + 0.6 * n1, 0, 1), out);
    mix3(out, C.dryGrass, clamp(n1 * n2 * 1.5 + 0.1, 0, 0.6), out);
  };

  // A real place's data (Terrain.setReal: its far ground, its photos, its forest): sampled bilinearly.
  // Photos are { w, data (RGBA bytes, north up), x0, z0, size (m) }, their colours linear.
  const SRGB = new Float32Array(256).map((_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
  /** The photo's colour at (x, z) into out (linear); false outside it. */
  function photoAt(P, x, z, out) {
    const fx = (x - P.x0) / P.size * P.w - 0.5, fz = (z - P.z0) / P.size * P.w - 0.5;
    if (!(fx >= 0 && fz >= 0 && fx < P.w - 1 && fz < P.w - 1)) return false;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, d = P.data, w4 = P.w * 4;
    for (let c = 0; c < 3; c++) {
      const k = j * w4 + i * 4 + c;
      out[c] = (SRGB[d[k]] * (1 - u) + SRGB[d[k + 4]] * u) * (1 - v) + (SRGB[d[k + w4]] * (1 - u) + SRGB[d[k + w4 + 4]] * u) * v;
    }
    return true;
  }
  /** A square grid ({ n, size, a: values, row 0 north }) at (x, z), bilinear, edges clamped. */
  function gridAt(G, x, z) {
    const s = (G.n - 1) / G.size, fx = clamp((x + G.size / 2) * s, 0, G.n - 1.0001), fz = clamp((z + G.size / 2) * s, 0, G.n - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, a = G.a, k = j * G.n + i;
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + G.n] * (1 - u) + a[k + G.n + 1] * u) * v;
  }

  /** A real place's map: its ground the measured one (swissALTI3D: the saved grid, the far ground
   *  with it), its colours the aerial photo (SWISSIMAGE), its trees where swissTLM3D has forest,
   *  its buildings and power lines (structures.js real); tools/make-real-map.mjs makes its data
   *  (maps/<id>.js, maps/<id>-photos.js). The pad at LV95 (E, N); [o]: the rest (the sun the
   *  photo's, the air; heading: the way the drone faces at the start, compass degrees, at the
   *  place's sight). Without its data (tests, an old browser) the land is flat. */
  function realMap(name, E, N, o = {}) {
    return Object.assign({
      name, real: { E, N },
      seed: 1000,
      water: -1000,
      erosion: 0, smooth: true, // (measured: no rain on it, but the smooth surface between vertices)
      detail: 0.5, rockDetail: 0.8, texture: 0.45, // (the photo has its own detail: the close-up's only a touch)
      // the photos' sun (tools/real-maps/sun.py: each map's own, from its buildings' shadows;
      // swisstopo flies on summer mornings): this one if a map has none
      sun: [0.6, 0.7, 0.37],
      skyTop: 0x2f6fd6, skyHorizon: 0xc6daf0, fog: 0xc9d9ea, fogDensity: 0.00018,
      sunColor: 0xfff6ea, cloudCover: 0.3,
      raw(N, x, z, T) { return T.far ? gridAt(T.far, x, z) : 0; },
      color(N, x, z, h, slope, out, T) {
        if (T && T.photos && (photoAt(T.photos.near, x, z, out) || photoAt(T.photos.far, x, z, out))) return out;
        return mix3(C.grass3, C.rock, smoothstep(0.35, 0.6, slope), out);
      },
      vegetation(N, x, z, h, slope, rnd, T) {
        if (!T || !T.trees || slope > 0.6) return null;
        const p = gridAt(T.trees, x, z) / 255;
        return rnd < p * 0.9 ? (N.n2(x / 60, z / 60) > -0.6 ? 'pine' : 'broad') : null; // (spruce, a few broadleaves)
      },
      buildings: 0,
    }, o);
  }

  const MAPS = {
    hills: {
      name: 'Green Hills',
      seed: 1337,
      water: -9,
      sun: [0.45, 0.62, 0.35],
      skyTop: 0x3f7fd0, skyHorizon: 0xbcd6ee, fog: 0xc4d7e8, fogDensity: 0.00055,
      sunColor: 0xfff1dc, cloudCover: 0.45,
      // A lake district: a river comes down from the mountains in the north-east into the lake
      // north-east of the pad, and a slow river drains the lakes east of the pad to the south-east.
      rivers: [
        { pts: [[5200, -3700], [3100, -2400], [1800, -1400], [1100, -950], [650, -680], [390, -540]], width: 16, top: 34, meander: 55, reach: 320 },
        { pts: [[330, -470], [370, -300], [400, -110], [380, 110], [500, 280], [760, 300], [1100, 520], [2000, 1000], [4000, 1800], [7500, 2900]], width: 20, meander: 35, plain: 60, reach: 320 },
      ],
      raw(N, x, z) {
        const r = Math.hypot(x, z);
        let h = 30 * N.fbm(x / 520, z / 520, 5) + 7 * N.fbm(x / 130 + 7, z / 130, 4) + 1.0 * N.fbm(x / 22, z / 22, 3);
        // the ranges start at an irregular distance, not on a circle around the pad (skipped near
        // it, where they can't reach: the noise is most of the map's generation time)
        if (r > 460) {
          const k = smoothstep(650, 1150, r + 180 * N.fbm(x / 900 + 20, z / 900, 2));
          if (k > 0) h += 170 * k * N.ridged(x / 700 + 3, z / 700, 5);
        }
        return h;
      },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 180, z / 180), n2 = N.n2(x / 35 + 40, z / 35);
        mix3(C.grass1, C.grass2, clamp(0.5 + 0.6 * n1, 0, 1), out);
        mix3(out, C.grass3, clamp(0.4 * n2 + 0.1, 0, 1), out);
        mix3(out, C.dryGrass, clamp(n1 * n2 * 1.5, 0, 0.6), out);
        mix3(out, C.dirt, smoothstep(0.28, 0.45, slope + 0.05 * n2), out);
        mix3(out, C.rock, smoothstep(0.42, 0.6, slope + 0.05 * n2), out);
        mix3(out, C.snow, smoothstep(150, 175, h + 12 * n1) * (1 - smoothstep(0.55, 0.75, slope)), out);
        // a narrow beach at the waterline (the floodplains of the rivers lie just above it: grass)
        mix3(out, C.sand, 1 - smoothstep(this.water + 0.45, this.water + 1.1 + 0.4 * n2, h), out);
        mix3(out, C.mud, 1 - smoothstep(this.water - 2, this.water + 0.2, h), out);
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (h < this.water + 1.5 || slope > 0.45 || h > 120) return null;
        const f = N.fbm(x / 300 + 50, z / 300, 4);
        const p = smoothstep(0.02, 0.28, f) * 0.9 + 0.015;
        if (rnd > p) return null;
        return N.n2(x / 160, z / 160 + 20) > -0.1 ? 'broad' : 'pine';
      },
      buildings: 7,
    },
    city: {
      name: 'City Blocks',
      erosion: 0,
      detail: 0.35, // (paved: little of the soil's close-up detail)
      seed: 2025,
      water: -1000,
      sun: [0.4, 0.66, 0.3],
      skyTop: 0x4a80c8, skyHorizon: 0xc8d6e2, fog: 0xc6d0da, fogDensity: 0.0008,
      sunColor: 0xfff0dc, cloudCover: 0.4,
      structures: 'city',
      raw(N, x, z) { return cityCell(x, z).inside ? 0 : farHills(N, x, z, 230); },
      color(N, x, z, h, slope, out) {
        const c = cityCell(x, z);
        if (!c.inside) return fieldColor(N, x, z, out);
        if (c.street < CITY.street) { out[0] = 0.046; out[1] = 0.048; out[2] = 0.053; return out; } // asphalt
        if (c.park && c.street > CITY.street + 3) {
          mix3(C.grass1, C.grass2, clamp(0.5 + 0.5 * N.n2(x / 40, z / 40), 0, 1), out); return out;
        }
        const p = lin(0x9c9890), q = lin(0x8a8680); // pavement, paving
        return mix3(p, q, smoothstep(CITY.street + 2, CITY.street + 3, c.street) * (0.6 + 0.4 * N.n2(x / 9, z / 9)), out);
      },
      vegetation(N, x, z, h, slope, rnd) {
        const c = cityCell(x, z);
        if (c.inside) return c.park && c.street > CITY.street + 6 && rnd < 0.35 ? 'broad' : null;
        return rnd < 0.12 + 0.25 * smoothstep(0, 0.4, N.n2(x / 150, z / 150)) ? (N.n2(x / 90, z / 90) > 0 ? 'broad' : 'pine') : null;
      },
      buildings: 0,
    },
    warehouse: {
      name: 'Warehouse',
      erosion: 0,
      detail: 0.35, // (paved: little of the soil's close-up detail)
      seed: 3131,
      water: -1000,
      sun: [0.5, 0.6, 0.3],
      skyTop: 0x4a80c8, skyHorizon: 0xc8d6e2, fog: 0xc6d0da, fogDensity: 0.0006,
      sunColor: 0xfff0dc, cloudCover: 0.4,
      structures: 'warehouse',
      indoor: true,
      raw(N, x, z) { return Math.abs(x) < 120 && Math.abs(z) < 120 ? 0 : farHills(N, x, z, 160); },
      color(N, x, z, h, slope, out) {
        if (Math.abs(x) < 120 && Math.abs(z) < 120) {
          const yard = !(x > -30 && x < 30 && z > -70 && z < 8);
          return mix3(lin(yard ? 0x55575a : 0xa8a49c), lin(yard ? 0x4a4c4f : 0x9a968e), 0.5 + 0.5 * N.n2(x / 6, z / 6), out);
        }
        return fieldColor(N, x, z, out);
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (Math.abs(x) < 130 && Math.abs(z) < 130) return null;
        return rnd < 0.15 ? 'broad' : null;
      },
      buildings: 0,
    },
    bando: {
      name: 'Bando',
      erosion: 0,
      detail: 0.35, // (paved: little of the soil's close-up detail)
      seed: 6161,
      water: -1000,
      sun: [-0.45, 0.55, 0.4],
      skyTop: 0x5582bd, skyHorizon: 0xcfd4d6, fog: 0xc8ccce, fogDensity: 0.0007,
      sunColor: 0xfff0e0, cloudCover: 0.55,
      structures: 'bando',
      raw(N, x, z) {
        const site = Math.abs(x) < 60 && z > -90 && z < 20;
        return site ? 0 : 1.2 * N.fbm(x / 60, z / 60, 3) * smoothstep(0, 40, Math.hypot(x, z + 35) - 50) + farHills(N, x, z, 300);
      },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 25, z / 25), n2 = N.n2(x / 7 + 4, z / 7);
        mix3(C.dirt, C.mud, clamp(0.5 + 0.5 * n1, 0, 1), out);
        mix3(out, C.dryGrass, smoothstep(0.1, 0.6, n2) * 0.7, out);
        mix3(out, lin(0x7c7a74), smoothstep(0.3, 0.6, -n1) * 0.6 * (1 - smoothstep(60, 90, Math.hypot(x, z + 40))), out); // old concrete
        return out;
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (Math.abs(x) < 45 && z > -75 && z < 12) return null;
        const p = 0.05 + 0.35 * smoothstep(80, 200, Math.hypot(x, z));
        return rnd < p ? (rnd < p * 0.4 ? 'shrub' : 'broad') : null;
      },
      buildings: 0,
    },
    forest: {
      name: 'Dense Forest',
      seed: 9090,
      water: -1000,
      sun: [0.3, 0.7, 0.45],
      skyTop: 0x3f7fd0, skyHorizon: 0xbcd6ee, fog: 0xbcd0c4, fogDensity: 0.0009,
      sunColor: 0xfff1dc, cloudCover: 0.5,
      // a creek runs north to south through the forest, east of the ring course
      rivers: [{ pts: [[260, -7000], [240, -2600], [190, -1300], [180, -600], [210, -100], [160, 500], [260, 1500], [200, 7000]], width: 16, depth: 2, top: 9, end: -14, meander: 45, wavelength: 200, plain: 22, bank: 4, reach: 260 }],
      riparian: 'broad',
      // flat around the pad (the courses), rolling forested hills beyond, mountains at the edge
      raw(N, x, z, T) {
        const r = Math.hypot(x, z), q = T && T.riverNear(x, z);
        // (the hills ease off towards the creek: its valley floor stays low and its banks dry)
        const hills = 26 * smoothstep(260, 520, r) * (q ? smoothstep(60, 260, q.d) : 1);
        return 12 * N.fbm(x / 400, z / 400, 4) + 3 * N.fbm(x / 70, z / 70, 3) + hills * N.fbm(x / 300 + 11, z / 300 - 4, 4) + 120 * smoothstep(800, 1150, r) * N.ridged(x / 600, z / 600, 4);
      },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 60, z / 60), n2 = N.n2(x / 12 + 3, z / 12);
        mix3(C.grass3, lin(0x3e5a26), clamp(0.5 + 0.5 * n1, 0, 1), out);
        mix3(out, lin(0x5a4a32), smoothstep(0.2, 0.7, n2) * 0.5, out); // needles and soil
        mix3(out, C.rock, smoothstep(0.4, 0.6, slope), out);
        return out;
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (slope > 0.5) return null;
        // dense near the pad, and in the old forest to the south-west (the rescue's search area)
        const dense = Math.max(1 - smoothstep(450, 650, Math.hypot(x, z)), 1 - smoothstep(170, 260, Math.hypot(x + 420, z + 450)));
        const p = 0.25 + 0.6 * dense;
        if (rnd > p) return null;
        return N.n2(x / 70, z / 70 + 5) > -0.25 ? 'pine' : 'broad';
      },
      buildings: 0,
    },
    alpine: {
      name: 'Alpine Valley',
      seed: 4242,
      water: 3,
      sun: [-0.35, 0.55, 0.5],
      skyTop: 0x2f6fd6, skyHorizon: 0xc6daf0, fog: 0xc9d9ea, fogDensity: 0.00032,
      sunColor: 0xfff6ea, cloudCover: 0.35,
      talus: { deg: 40, passes: 12 },
      // A glacial valley: its river comes down from the west into the lake around the pad and
      // leaves it to the east; the valley floor climbs with the river towards its source.
      rivers: [
        { pts: [[-6500, 400], [-4200, -200], [-2600, 250], [-1500, -80], [-800, 90], [-420, 30], [-250, 15]], width: 14, top: 150, meander: 45, reach: 450, shape: 900, plain: 30 },
        { pts: [[150, 40], [420, 130], [900, -60], [1700, 140], [3000, -120], [5000, 150], [7500, 0]], width: 18, meander: 40, reach: 450, shape: 900, plain: 50 },
      ],
      raw(N, x, z, T) {
        const r = Math.hypot(x, z * 1.4);
        const q = T && T.riverNear(x, z);
        const valley = smoothstep(90, 850, q ? Math.min(r, 110 + 1.4 * q.d) : r);
        // The mountains: broad ridges, four octaves (six at 800 m made needles, a third of the
        // slopes over 60 degrees; the talus below takes off what is still steeper than rock
        // stands). Down on the valley floor the old shape, where they are a metre or two: the
        // shores, the river's banks and the lessons' sites as they were.
        let h = 14 * N.fbm(x / 300, z / 300, 4) + 2.5 * N.fbm(x / 40, z / 40, 3);
        if (valley > 0) {
          const up = smoothstep(0.05, 0.3, valley);
          const old = up < 1 ? 420 * Math.pow(N.ridged(x / 800, z / 800, 6, 2.0, 0.5), 1.5) : 0;
          const ridges = up > 0 ? 400 * Math.pow(N.ridged(x / 1300, z / 1300, 4, 2.0, 0.45), 1.1) : 0;
          h += valley * (old + (ridges - old) * up + 90 * N.fbm(x / 400 + 9, z / 400, 4));
        }
        // up in the mountains the land never dips to the lake level (no lakes sitting in holes
        // hundreds of metres below the peaks around them)
        const floor = this.water + 2 + valley * (70 + 35 * N.fbm(x / 260 + 4, z / 260, 3));
        h += (-smin(-h, -floor, 10) - h) * smoothstep(0.15, 0.4, valley);
        if (q) h += Math.max(0, q.sl - this.water) * (1 - smoothstep(450, 900, q.d));
        return h;
      },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 150, z / 150), n2 = N.n2(x / 30 + 11, z / 30);
        mix3(C.grass3, C.alpineGrass, clamp(0.5 + 0.5 * n1, 0, 1), out);
        mix3(out, C.dryGrass, smoothstep(120, 220, h + 30 * n2) * 0.6, out);
        mix3(out, C.scree, smoothstep(170, 240, h + 25 * n1), out);
        mix3(out, C.rock, smoothstep(0.32, 0.5, slope + 0.06 * n2), out);
        mix3(out, C.rockDark, smoothstep(0.6, 0.85, slope) * 0.7, out);
        const snow = smoothstep(205, 245, h + 35 * n1) * (1 - smoothstep(0.55, 0.8, slope - 0.1 * n2));
        mix3(out, C.snow, snow, out);
        mix3(out, C.scree, 1 - smoothstep(this.water + 0.5, this.water + 2.0, h), out);
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (h < this.water + 1.2 || slope > 0.55) return null;
        const line = 210 + 30 * N.n2(x / 200, z / 200);
        if (h > line) return null;
        const f = N.fbm(x / 260 + 90, z / 260, 4);
        const p = (smoothstep(-0.25, 0.15, f) * 0.85 + 0.02) * (1 - smoothstep(line - 50, line, h) * 0.8);
        return rnd < p ? 'pine' : null;
      },
      buildings: 3,
    },
    // Real places (swisstopo's free geodata: realMap, tools/real-maps): the pad's spot in LV95
    // metres; the sun the photo's (its shadows). (Places whose far ground, 7 km round, stays in
    // Switzerland: swisstopo's data ends at the border.)
    // Lauterbrunnen, Bernese Oberland: the meadows of the valley floor between the cliffs, 805 m
    // above the sea; the photo's mid-morning sun from the east-south-east (tools/real-maps/sun.py:
    // the buildings' shadows).
    lauterbrunnen: realMap('Lauterbrunnen', 2636240, 1158760, { seed: 4646, sun: [0.61, 0.70, 0.37] }),
    // Kleine Scheidegg (2030 m): the Eiger's north face 2 km away, the Jungfrau railway's station.
    eiger: realMap('Eiger', 2640184, 1159576, { seed: 3967, sun: [0.60, 0.71, 0.37], fogDensity: 0.00012, heading: 106 }),
    // The Aletsch Glacier at Konkordiaplatz (2670 m): on the ice where its streams meet.
    aletsch: realMap('Aletsch Glacier', 2645238, 1150173, { seed: 2670, sun: [0.13, 0.84, 0.52], fogDensity: 0.00012, heading: 160 }),
    // Gruyères (Fribourg): a field below the hill of the medieval town and its castle.
    gruyeres: realMap('Gruyères', 2572918, 1158815, { seed: 1663, sun: [0.50, 0.75, 0.42], heading: 350 }),
    // Schwägalp (1310 m): the pasture under Säntis's north face, its cable car's valley station.
    saentis: realMap('Säntis', 2741804, 1235317, { seed: 2502, sun: [0.66, 0.67, 0.34], heading: 101 }),
    // Creux du Van (Jura): the pasture 60 m from the rim of the rock amphitheatre, 1440 m.
    creuxduvan: realMap('Creux du Van', 2545867, 1198006, { seed: 1463, sun: [0.61, 0.70, 0.37], heading: 350 }),
    canyon: {
      name: 'Desert Canyon',
      detail: 0.5, rockDetail: 1.5, // (sand: smooth; the walls: layered rock)
      seed: 777,
      water: -1000,
      sun: [0.55, 0.5, -0.4],
      skyTop: 0x3c78c8, skyHorizon: 0xe6d2b4, fog: 0xe2cfb0, fogDensity: 0.00045,
      sunColor: 0xffe7c4, cloudCover: 0.15,
      // the river that cut the canyon winds across the map south of the pad; the floor and the
      // terraces follow it
      rivers: [{ pts: [[-7000, 1600], [-3500, 900], [-1700, 650], [-800, 420], [-250, 330], [300, 420], [900, 250], [1700, 520], [3200, 300], [7000, 1000]], width: 18, depth: 2, top: 6, end: -10, meander: 60, wavelength: 320, plain: 30, reach: 600 }],
      riparian: 'broad',
      raw(N, x, z, T) {
        const q = T && T.riverNear(x, z);
        const near = q ? 1 - smoothstep(60, 450, q.d) : 0;
        const v = N.fbm(x / 450, z / 450, 5) + 0.22 * N.fbm(x / 90, z / 90, 3) - 0.3 * near;
        let h = 0;
        h += 45 * smoothstep(0.06, 0.12, v);
        h += 32 * smoothstep(0.30, 0.355, v);
        h += 26 * smoothstep(0.52, 0.57, v);
        h += (2.5 * N.fbm(x / 45, z / 45, 4) + 7 * N.fbm(x / 220, z / 220, 3)) * (1 - 0.7 * near);
        const floor = 1 - smoothstep(0.0, 0.1, v);
        h += floor * 2.5 * (0.5 + 0.5 * Math.sin(x / 16 + z / 40 + 4 * N.fbm(x / 130, z / 130, 2)));
        return h;
      },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 140, z / 140), n2 = N.n2(x / 25, z / 25 + 5);
        mix3(C.desert1, C.desert2, clamp(0.5 + 0.5 * n1, 0, 1), out);
        // sedimentary bands on cliffs
        const band = 0.5 + 0.5 * Math.sin(h * 0.9 + 2 * n1);
        const band2 = 0.5 + 0.5 * Math.sin(h * 0.27 + 1.3);
        const cliff = smoothstep(0.25, 0.45, slope + 0.05 * n2);
        const strata = mix3(C.red1, C.red2, band, [0, 0, 0]);
        mix3(strata, C.red3, band2 * 0.6, strata);
        mix3(strata, C.pale, smoothstep(0.85, 1.0, band) * 0.5, strata);
        mix3(out, strata, cliff, out);
        mix3(out, C.pale, smoothstep(0.5, 1, n2) * 0.25 * (1 - cliff), out);
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (slope > 0.25) return null;
        const p = 0.04 + 0.05 * smoothstep(0, 0.6, N.n2(x / 120, z / 120));
        if (rnd > p) return null;
        return rnd < p * 0.25 ? 'cactus' : 'shrub';
      },
      buildings: 0,
    },
  };

  // ---------------------------------------------------------------------------------------------
  // Rivers. A map lists each as control points from source to mouth; the river follows a smooth
  // curve through them plus a noise wiggle (meanders), and the terrain is carved along it: a
  // channel, low banks, a flat floodplain, then valley walls that are steeper the higher the land
  // beside them (a broad valley through hills, a V-shaped gorge through mountains). A river with a
  // `top` falls from that surface height at its source to `end` (the map's water level by default)
  // and is drawn as its own water surface; one without flows at the water level, and the map's
  // water plane fills its channel.
  const RIVER_CELL = 64, RIVER_STEP = 12, RIVER_CHUNK = 8;
  /** Distance from (px, pz) to the segment (ax, az)-(bx, bz). */
  function segDist(px, pz, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az;
    let t = ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - px, ez = az + dz * t - pz;
    return Math.sqrt(ex * ex + ez * ez);
  }
  // river search cells cover the world (FAR_SIZE / 2 = 7 km) plus the farthest reach
  const RIVER_OFF = Math.ceil(8200 / RIVER_CELL), RIVER_GRID = 2 * RIVER_OFF;
  /** Index of the search cell holding (x, z), or -1 outside the grid. */
  let cellX = NaN, cellZ = NaN, cellI = -1; // the last lookup: every river asks for the same point
  function cellAt(x, z) {
    if (x === cellX && z === cellZ) return cellI;
    const i = Math.floor(x / RIVER_CELL) + RIVER_OFF, j = Math.floor(z / RIVER_CELL) + RIVER_OFF;
    cellX = x; cellZ = z;
    return (cellI = i < 0 || j < 0 || i >= RIVER_GRID || j >= RIVER_GRID ? -1 : j * RIVER_GRID + i);
  }

  class River {
    constructor(N, def, water, salt) {
      this.w = def.width / 2;               // channel half width (m)
      this.depth = def.depth || 2.5;        // channel depth below the surface at its centre
      this.bank = def.bank || 6;            // width of the slope from the water up to the bank top
      this.lift = def.lift || 0.9;          // bank top above the water
      this.plain = def.plain != null ? def.plain : 40; // floodplain width beyond the bank
      this.reach = def.reach || 450;        // the carving fades out by this distance
      this.range = Math.max(this.reach, def.shape || 0); // nearCoarse measures this far (map shapes)
      this.water = water;
      const end = def.end != null ? def.end : water, top = def.top != null ? def.top : end;
      this.flat = top === end && end === water;
      // smooth curve through the control points (Catmull-Rom), every few metres
      const P = def.pts, c = [];
      const cr = (a, b, d, e, t) => 0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t);
      for (let k = 0; k < P.length - 1; k++) {
        const p0 = P[Math.max(0, k - 1)], p1 = P[k], p2 = P[k + 1], p3 = P[Math.min(P.length - 1, k + 2)];
        const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 4));
        for (let i = 0; i < n; i++) c.push([cr(p0[0], p1[0], p2[0], p3[0], i / n), cr(p0[1], p1[1], p2[1], p3[1], i / n)]);
      }
      c.push(P[P.length - 1].slice());
      const arc = [0];
      for (let i = 1; i < c.length; i++) arc.push(arc[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
      // meanders: a sideways shift by noise along the length, none at the two ends (the source and
      // the mouth stay where the map put them)
      const L0 = arc[arc.length - 1], amp = def.meander != null ? def.meander : 40, wl = def.wavelength || 280;
      const m = c.map((p, i) => {
        const a = c[Math.max(0, i - 1)], b = c[Math.min(c.length - 1, i + 1)];
        const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
        const o = amp * N.fbm(arc[i] / wl + salt * 13.1, salt * 7.7, 3) * smoothstep(0, 250, arc[i]) * smoothstep(0, 250, L0 - arc[i]);
        return [p[0] - tz / tl * o, p[1] + tx / tl * o];
      });
      // resample evenly
      const X = [m[0][0]], Z = [m[0][1]];
      let carry = 0;
      for (let i = 1; i < m.length; i++) {
        const ax = m[i - 1][0], az = m[i - 1][1], l = Math.hypot(m[i][0] - ax, m[i][1] - az);
        let t = RIVER_STEP - carry;
        while (t <= l) { X.push(ax + (m[i][0] - ax) * t / l); Z.push(az + (m[i][1] - az) * t / l); t += RIVER_STEP; }
        carry = l - (t - RIVER_STEP);
      }
      X.push(m[m.length - 1][0]); Z.push(m[m.length - 1][1]);
      this.x = Float64Array.from(X); this.z = Float64Array.from(Z);
      // the surface falls faster near the source, as real long profiles do
      const n = X.length, S = new Float64Array(n);
      let len = 0; const sl = [0];
      for (let i = 1; i < n; i++) { len += Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]); sl.push(len); }
      for (let i = 0; i < n; i++) S[i] = end + (top - end) * Math.pow(1 - sl[i] / len, 1.6);
      this.s = S; this.length = len;
      // Nearest-point search, coarse to fine: the centre line in chunks of RIVER_CHUNK segments,
      // each with its chord and how far the line strays from that chord (dev), listed by the grid
      // cells within reach. A query measures the chords of its cell's chunks, then only the fine
      // segments of the chunks that could hold the nearest point.
      const C = Math.ceil((n - 1) / RIVER_CHUNK);
      this.chunkDev = new Float64Array(C);
      for (let c = 0; c < C; c++) {
        const k0 = c * RIVER_CHUNK, k1 = Math.min(n - 1, k0 + RIVER_CHUNK);
        let dev = 0;
        for (let k = k0 + 1; k < k1; k++) dev = Math.max(dev, segDist(X[k], Z[k], X[k0], Z[k0], X[k1], Z[k1]));
        this.chunkDev[c] = dev + 1e-6;
      }
      this.cells = new Array(RIVER_GRID * RIVER_GRID).fill(null);
      const R = this.range, half = RIVER_CELL * Math.SQRT1_2;
      for (let c = 0; c < C; c++) {
        const k0 = c * RIVER_CHUNK, k1 = Math.min(n - 1, k0 + RIVER_CHUNK), pad = R + this.chunkDev[c] + half;
        const i0 = Math.floor((Math.min(X[k0], X[k1]) - pad) / RIVER_CELL), i1 = Math.floor((Math.max(X[k0], X[k1]) + pad) / RIVER_CELL);
        const j0 = Math.floor((Math.min(Z[k0], Z[k1]) - pad) / RIVER_CELL), j1 = Math.floor((Math.max(Z[k0], Z[k1]) + pad) / RIVER_CELL);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
          // only cells whose centre is within reach of the chunk (plus the cell's own half-diagonal)
          const dc = segDist((i + 0.5) * RIVER_CELL, (j + 0.5) * RIVER_CELL, X[k0], Z[k0], X[k1], Z[k1]);
          if (dc > pad) continue;
          if (i + RIVER_OFF < 0 || j + RIVER_OFF < 0 || i + RIVER_OFF >= RIVER_GRID || j + RIVER_OFF >= RIVER_GRID) continue;
          const key = (j + RIVER_OFF) * RIVER_GRID + i + RIVER_OFF;
          let cell = this.cells[key];
          if (!cell) this.cells[key] = cell = { lb: Infinity, list: [] };
          cell.list.push(c);
          // no point of the cell is nearer to the river than this
          cell.lb = Math.min(cell.lb, dc - this.chunkDev[c] - half);
        }
      }
      this._lb = new Float64Array(C);
      this.minS = Math.min(top, end);
      this.maxDev = this.chunkDev.reduce((a, b) => Math.max(a, b), 0);
      // beyond this distance from the centre line the river doesn't tint the ground (see colorAt)
      this.colorReach = this.w + this.bank * 2.5 + this.plain * 1.1;
      this._q = { d: 0, sl: 0, k: 0, t: 0 }; this._qx = NaN; this._qz = NaN; this._qr = null;
    }

    /** Nearest point of the centre line within reach: { d (m), sl (surface height there), k, t }
     *  (one object, reused), or null. */
    near(x, z) {
      if (x === this._qx && z === this._qz) return this._qr;
      this._qx = x; this._qz = z; this._qr = null;
      const ci = cellAt(x, z), cell = ci < 0 ? null : this.cells[ci];
      if (!cell) return null;
      const list = cell.list;
      const X = this.x, Z = this.z, last = X.length - 1, dev = this.chunkDev, lb = this._lb;
      // an upper bound from the chords, then the fine segments of every chunk that can beat it
      let ub = Infinity;
      for (let i = 0; i < list.length; i++) {
        const c = list[i], k0 = c * RIVER_CHUNK, k1 = Math.min(last, k0 + RIVER_CHUNK);
        const dc = segDist(x, z, X[k0], Z[k0], X[k1], Z[k1]);
        lb[c] = dc - dev[c];
        if (dc + dev[c] < ub) ub = dc + dev[c];
      }
      let best = Infinity, bk = 0, bt = 0;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (lb[c] > ub) continue;
        const k0 = c * RIVER_CHUNK, k1 = Math.min(last, k0 + RIVER_CHUNK);
        for (let k = k0; k < k1; k++) {
          const ax = X[k], az = Z[k], dx = X[k + 1] - ax, dz = Z[k + 1] - az;
          let t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1);
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = ax + dx * t - x, ez = az + dz * t - z, d2 = ex * ex + ez * ez;
          if (d2 < best) { best = d2; bk = k; bt = t; }
        }
      }
      const d = Math.sqrt(best);
      if (d > this.reach) return null;
      const q = this._q;
      q.d = d; q.k = bk; q.t = bt; q.sl = this.s[bk] + (this.s[bk + 1] - this.s[bk]) * bt;
      return (this._qr = q);
    }

    /** Distance to the river and its surface height there, smoothly interpolated between the
     *  corners of the search grid (measured to the chunk chords, each corner once): for map shapes
     *  that follow the river at large scale (valley sides, canyon floors), not for its banks. The
     *  distance is capped at twice the reach. One object, reused. */
    nearCoarse(x, z) {
      if (x === this._ncx && z === this._ncz) return this._c;
      this._ncx = x; this._ncz = z;
      const gx = x / RIVER_CELL + RIVER_OFF, gz = z / RIVER_CELL + RIVER_OFF;
      const i = Math.floor(gx), j = Math.floor(gz);
      if (!this._c) this._corner(0, 0, 0);
      if (i < 0 || j < 0 || i >= RIVER_GRID || j >= RIVER_GRID) { this._c.d = 2 * this.range; this._c.sl = this.minS; return this._c; }
      const u = gx - i, v = gz - j, G = RIVER_GRID + 1, k = j * G + i;
      const a = this._corner(k, i, j), b = this._corner(k + 1, i + 1, j), c = this._corner(k + G, i, j + 1), d = this._corner(k + G + 1, i + 1, j + 1);
      const D = this._cd, S = this._cs, q = this._c;
      q.d = (D[a] * (1 - u) + D[b] * u) * (1 - v) + (D[c] * (1 - u) + D[d] * u) * v;
      q.sl = (S[a] * (1 - u) + S[b] * u) * (1 - v) + (S[c] * (1 - u) + S[d] * u) * v;
      return q;
    }

    _corner(k, i, j) {
      if (!this._cd) {
        const n = (RIVER_GRID + 1) * (RIVER_GRID + 1);
        this._cd = new Float32Array(n).fill(-1); this._cs = new Float32Array(n); this._c = { d: 0, sl: 0 };
      }
      if (this._cd[k] >= 0) return k;
      const x = (i - RIVER_OFF) * RIVER_CELL, z = (j - RIVER_OFF) * RIVER_CELL;
      const cell = i < RIVER_GRID && j < RIVER_GRID ? this.cells[j * RIVER_GRID + i] : null;
      let best = Infinity, bs = this.minS;
      if (cell) {
        const X = this.x, Z = this.z, S = this.s, last = X.length - 1;
        for (const c of cell.list) {
          const k0 = c * RIVER_CHUNK, k1 = Math.min(last, k0 + RIVER_CHUNK);
          const ax = X[k0], az = Z[k0], dx = X[k1] - ax, dz = Z[k1] - az;
          let t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1);
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = ax + dx * t - x, ez = az + dz * t - z, d2 = ex * ex + ez * ez;
          if (d2 < best) { best = d2; bs = S[k0] + (S[k1] - S[k0]) * t; }
        }
      }
      this._cd[k] = Math.min(Math.sqrt(best), 2 * this.range); this._cs[k] = bs;
      return k;
    }

    /** Lower bound of the distance from (x, z) to the river (Infinity: out of range): the
     *  interpolated chord distance, less what interpolation (half a cell diagonal: the distance
     *  changes by at most 1 m per m) and the chords (the line strays up to maxDev from them) can
     *  hide. */
    lowerBound(x, z) {
      const ci = cellAt(x, z), cell = ci < 0 ? null : this.cells[ci];
      if (!cell) return Infinity;
      return Math.max(cell.lb, this.nearCoarse(x, z).d - RIVER_CELL * Math.SQRT1_2 - this.maxDev);
    }

    /** Height h of the land at (x, z) once this river has cut its valley. */
    carve(h, x, z) {
      // too far for the valley wall to come down below this land (or for the banks to be filled)?
      const lb = this.lowerBound(x, z);
      if (lb === Infinity) return h;
      const e0 = this.w + this.bank + this.plain, dh = Math.max(0, h - this.minS);
      if (lb > Math.max(e0 + (dh + 5) / (0.12 + 0.005 * dh), this.flat ? 0 : e0 + this.plain)) return h;
      const q = this.near(x, z);
      if (!q) return h;
      const d = q.d, s = q.sl, w = this.w, b = this.bank;
      let p;
      if (d < w) p = s - this.depth * (1 - (d / w) * (d / w));
      else if (d < w + b) p = s + this.lift * smoothstep(w, w + b, d);
      else {
        const e = d - w - b;
        p = s + this.lift + 0.02 * Math.min(e, this.plain) + Math.max(0, e - this.plain) * (0.12 + 0.005 * Math.max(0, h - s));
      }
      let out = smin(h, p, 0.4 + 4 * smoothstep(w, w + b + this.plain, d));
      // a river above the map's water level runs on dry land: hollows right beside it are filled up
      // to its banks (otherwise it would flow along the top of an embankment, or leave a dry hole)
      if (!this.flat && d >= w) {
        const bankTop = s + this.lift * smoothstep(w, w + b, d);
        if (out < bankTop) out += (bankTop - out) * (1 - smoothstep(w + b + this.plain * 0.5, w + b + this.plain * 1.5, d));
      }
      return h + (out - h) * (1 - smoothstep(this.reach * 0.7, this.reach, d));
    }

    /** Half width of the drawn water strip: the channel and the lower part of the bank slope. */
    ribbonHalfWidth() { return this.w + this.bank * 0.45; }
  }

  // ---------------------------------------------------------------------------------------------
  // Coarse terrain ring drawn around the detailed map out to the horizon.
  // Minimum height of flattened sites (pads, buildings) above the water surface (m).
  const FLATTEN_DRY_MARGIN = 1.0;
  /** What each graphics quality draws: the one place to tune a tier or add one. (The land
   *  itself, heightAt, is the same on every quality.)
   *  dprCap: the most device pixels per CSS pixel drawn (dynamic resolution scales below it);
   *  antialias (MSAA); shadows: null or 'pcf' (three.js has since removed PCFSoft, falling back to
   *  PCF: high used it), and the shadow map's size; logDepth:
   *  logarithmic depth (desktop GPUs only, see main.js tiledGpu); meshStride: the terrain mesh
   *  drawn with every nth vertex; lowShader: the ground's cheaper shader (one sample each, no
   *  bump); fineGrid: the smooth ground's grid near the drone (cells a side); grass: tufts'
   *  radius (m; 0: none); treeSpacing (m), treeDist (the farthest drawn as trees, m) and treeEdge (past it, every other one as a few triangles, to there; 0: none); treeDetail: the near trees branch by branch (world.js TREE_GEO_DETAIL); minimap (px); groundTex: the ground's photo textures' size (px; 0: none); photo: a real map's
   *  aerial photo's (px, at most); post: the post-processing chain (post.js); rain: streaks in a
   *  downpour (scaled by its strength); feedTaps: the FPV feed's exposure samples (feed.js; 0: no feed pass); mirror: the
   *  lake's reflection's resolution, of the screen's (#451; 0: none, the sky and skyline only). */
  const QUALITY = {
    low:    { photo: 1024, dprCap: 1,   antialias: false, shadows: null,      shadowMap: 0,    logDepth: false, meshStride: 2, lowShader: true,  fineGrid: 64,  grass: 0,  treeSpacing: 13,  treeDist: 600,  treeEdge: 0,    treeDetail: false, minimap: 512, groundTex: 0   , post: false, rain: 900, feedTaps: 0, mirror: 0 },
    medium: { photo: 2048, dprCap: 1.5, antialias: true,  shadows: 'pcf',     shadowMap: 1024, logDepth: false, meshStride: 1, lowShader: false, fineGrid: 96,  grass: 22, treeSpacing: 10,  treeDist: 900,  treeEdge: 1500, treeDetail: false, minimap: 768, groundTex: 512 , post: false, rain: 2200, feedTaps: 3, mirror: 0 },
    high:   { photo: 4096, dprCap: 2,   antialias: true,  shadows: 'pcf',     shadowMap: 2048, logDepth: true,  meshStride: 1, lowShader: false, fineGrid: 128, grass: 30, treeSpacing: 8.5, treeDist: 1100, treeEdge: 2600, treeDetail: true, minimap: 768, groundTex: 1024, post: false, rain: 4500, feedTaps: 4, mirror: 0.5 },
  };
  // ultra (#424): high, with farther trees, a sharper shadow map, and the post chain (post.js:
  // bloom, automatic exposure, a grade; its own multisampling, so none on the canvas). For desktops.
  QUALITY.ultra = Object.assign({}, QUALITY.high, { antialias: false, shadowMap: 4096, treeDist: 1400, treeEdge: 3200, post: true, feedTaps: 6 });
  /** A quality's settings (an unknown one: high's, as the page defaults to). */
  const qualityOf = (q) => QUALITY[q] || QUALITY.high;

  const FAR_SIZE = 14000, FAR_SEGS = 175;
  // the detailed grid's tiles: their triangles' detail by distance from the camera (from: metres
  // to the tile's box). Out there a cell is a few pixels across; every 4th vertex still makes it
  // 1/7 of the far mesh's.
  const TILE_LOD = [{ stride: 1, from: 0 }, { stride: 2, from: 350 }, { stride: 4, from: 800 }];
  // (updateTileLod switches a tile 15 m either side of its level's distance: the ground has
  // turned into the coarser level's shape by then, TILE_MORPH)
  const TILE_HYST = 15;
  /** Where the ground eases into the next coarser level's shape (World's terrain shader, by each
   *  vertex's distance from the camera): [start, end] before level 1, before level 2. Done 5 m
   *  before the nearest a tile can switch (TILE_HYST): the switch then changes nothing seen
   *  (a lake's shore, the hills' outline: no jump). */
  const TILE_MORPH = [TILE_LOD[1].from - TILE_HYST - 105, TILE_LOD[1].from - TILE_HYST - 5, TILE_LOD[2].from - TILE_HYST - 125, TILE_LOD[2].from - TILE_HYST - 5];

  /** Where tile [t] of [tiles] starts (cells): on a multiple of the coarsest stride (the last
   *  one ends at the grid's edge). */
  function tileEdge(t, segs, tiles) {
    const S = TILE_LOD[TILE_LOD.length - 1].stride;
    return t >= tiles ? segs : Math.min(segs, Math.round(t * segs / tiles / S) * S);
  }

  /** Each grid vertex's height on the next two coarser levels' triangles (the shapes the
   *  shader eases into: TILE_MORPH), from the levels' own index lists: [h on level 1, h on
   *  level 2] per vertex (its own height where a level keeps it). [own]: optional, each level's
   *  heights of its own vertices instead of the grid's ([level 1's, level 2's]: riverBeds). */
  function morphHeights(pos, n, tiles, own = null) {
    const out = new Float32Array((pos.length / 3) * 2);
    for (let k = 0; k < out.length / 2; k++) {
      out[k * 2] = own ? own[0][k] : pos[k * 3 + 1];
      out[k * 2 + 1] = own ? own[1][k] : pos[k * 3 + 1];
    }
    for (const levels of tiles) {
      for (let L = 1; L <= 2; L++) {
        const idx = levels[L], src = own ? own[L - 1] : null;
        for (let t = 0; t < idx.length; t += 3) {
          const A = idx[t], B = idx[t + 1], C = idx[t + 2];
          const ax = A % n, az = (A - ax) / n, bx = B % n, bz = (B - bx) / n, cx = C % n, cz = (C - cx) / n;
          const ha = src ? src[A] : pos[A * 3 + 1], hb = src ? src[B] : pos[B * 3 + 1], hc = src ? src[C] : pos[C * 3 + 1];
          const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
          if (!det) continue;
          const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), z0 = Math.min(az, bz, cz), z1 = Math.max(az, bz, cz);
          for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
            const wa = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
            const wb = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
            const wc = 1 - wa - wb;
            if (wa < -1e-9 || wb < -1e-9 || wc < -1e-9) continue;
            out[(z * n + x) * 2 + L - 1] = wa * ha + wb * hb + wc * hc;
          }
        }
      }
    }
    return out;
  }

  /** A tile's triangles (grid of [n] vertices a side, cells i0..i1 x j0..j1) using every
   *  [stride]th vertex: a plain lattice of stride-sized cells from (i0, j0) (a multiple of the
   *  stride: World's tiles start on multiples of the coarsest), and where the tile's size isn't a
   *  multiple of it (the map's last row and column on low), the next finer level's cells there. Each
   *  level's triangles are the next finer level's put together (the diagonals all one way), so
   *  the ground eased into the coarser shape is it exactly (morphHeights); and tiles at different
   *  levels meet without cracks, as their shared edge is eased by then (TILE_MORPH). Wound as the
   *  full grid (a, c, b: facing up). */
  function tileIndices(n, i0, i1, j0, j1, stride) {
    const out = [];
    const id = (i, j) => j * n + i;
    const quad = (i, j, s) => { const a = id(i, j), b = id(i + s, j), c = id(i, j + s), d = id(i + s, j + s); out.push(a, c, b, b, c, d); };
    const s = i0 % stride || j0 % stride ? 1 : stride;
    const ie = i0 + Math.floor((i1 - i0) / s) * s, je = j0 + Math.floor((j1 - j0) / s) * s;
    for (let j = j0; j < je; j += s) for (let i = i0; i < ie; i += s) quad(i, j, s);
    // the rest (narrower than a cell): as the next finer level has it there
    if (s > 1) {
      if (ie < i1 && je > j0) for (const v of tileIndices(n, ie, i1, j0, je, s / 2)) out.push(v);
      if (je < j1) for (const v of tileIndices(n, i0, i1, je, j1, s / 2)) out.push(v);
    }
    return out;
  }

  const Erosion = { LIMIT: 10 };
  /** The grid's outer band (vertices) that eases into the far mesh. */
  const Seam = { BAND: 24 };

  const Smooth = { BEND0: 0.4, BEND1: 1.5 }; // (m: second difference over one cell) curve full..none

  /** Rock and scree sliding down: [passes] times over the grid H (n x n, [step] m apart) each
   *  vertex steeper than [deg] to a neighbour (diagonals too) gives it a quarter of the excess,
   *  as far as the mask (0..1, both ends) lets it. Real slopes seldom stand steeper than 40 or so
   *  degrees: the peaks lose their needles, the cliffs their sheer drops, the mass stays. */
  function talus(H, mask, n, step, deg, passes) {
    const lim = Math.tan(deg * Math.PI / 180) * step, diag = lim * Math.SQRT2;
    const di = [1, -1, 0, 0, 1, -1, 1, -1], dj = [0, 0, 1, -1, 1, -1, -1, 1];
    for (let p = 0; p < passes; p++) {
      for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
        const k = j * n + i, m = mask[k];
        if (m <= 0) continue;
        let h = H[k];
        for (let e = 0; e < 8; e++) {
          const q = k + dj[e] * n + di[e], over = h - H[q] - (e < 4 ? lim : diag);
          if (over > 0 && mask[q] > 0) { const t = over * 0.25 * Math.min(m, mask[q]); h -= t; H[q] += t; }
        }
        H[k] = h;
      }
    }
  }

  /** `count` drops of rain over the grid H (n x n vertices, `step` m apart): see Terrain._erodeSteps.
   *  (A plain function: the loop runs many times faster than inside the generator.) */
  function rainDrops(H, E, mask, n, step, rand, count) {
    const INERTIA = 0.05, CAPACITY = 3, MIN_SLOPE = 0.01, DEPOSIT = 0.3, ERODE = 0.2, EVAPORATE = 0.03, GRAVITY = 4, STEPS = 32;
    const LIMIT = Erosion.LIMIT; // no vertex cut or filled more than this (m): gullies, not pits
    const inv = 1 / step; // (the drop's physics in cells: heights / step)
    for (let drop = 0; drop < count; drop++) {
      let px = 1 + rand() * (n - 3), pz = 1 + rand() * (n - 3), dx = 0, dz = 0, speed = 1, water = 1, sed = 0;
      for (let t = 0; t < STEPS; t++) {
        const i = px | 0, j = pz | 0, u = px - i, v = pz - j, k = j * n + i;
        const a = H[k] * inv, b = H[k + 1] * inv, c = H[k + n] * inv, d = H[k + n + 1] * inv;
        const gx = (b - a) * (1 - v) + (d - c) * v, gz = (c - a) * (1 - u) + (d - b) * u;
        const h0 = a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
        dx = dx * INERTIA - gx * (1 - INERTIA); dz = dz * INERTIA - gz * (1 - INERTIA);
        const len = Math.sqrt(dx * dx + dz * dz);
        if (len < 1e-9) break;
        dx /= len; dz /= len;
        const nx = px + dx, nz = pz + dz;
        if (nx < 1 || nz < 1 || nx >= n - 2 || nz >= n - 2) break;
        const i2 = nx | 0, j2 = nz | 0, u2 = nx - i2, v2 = nz - j2, k2 = j2 * n + i2;
        const h1 = (H[k2] * (1 - u2) * (1 - v2) + H[k2 + 1] * u2 * (1 - v2) + H[k2 + n] * (1 - u2) * v2 + H[k2 + n + 1] * u2 * v2) * inv;
        const dh = h1 - h0;
        const cap = Math.max(-dh, MIN_SLOPE) * speed * water * CAPACITY;
        // uphill: fill the hollow behind (no more than it carries); slowing: drop some; else take
        const amt = sed > cap || dh > 0 ? (dh > 0 ? Math.min(dh, sed) : (sed - cap) * DEPOSIT) : -Math.min((cap - sed) * ERODE, -dh);
        // shared by the 4 corners of the cell it left, as far as the mask (and the limit) let it
        let moved = 0;
        for (let q = 0; q < 4; q++) {
          const kk = q === 0 ? k : q === 1 ? k + 1 : q === 2 ? k + n : k + n + 1;
          const m = mask[kk];
          if (m === 0) continue;
          const w = q === 0 ? (1 - u) * (1 - v) : q === 1 ? u * (1 - v) : q === 2 ? (1 - u) * v : u * v;
          let dm = amt * w * m * step;
          const e = E[kk] + dm;
          if (e > LIMIT) dm = LIMIT - E[kk]; else if (e < -LIMIT) dm = -LIMIT - E[kk];
          H[kk] += dm; E[kk] += dm; moved += dm * inv;
        }
        sed -= moved;
        px = nx; pz = nz;
        speed = Math.sqrt(Math.max(0, speed * speed + dh * GRAVITY));
        water *= 1 - EVAPORATE;
      }
    }
  }

  const clampN = (x, a, b) => (x < a ? a : x > b ? b : x);
  // a height in whole cm as the grid stores it (Float32): a levelled spot's height is then
  // exactly its ground's
  const cmF = (h) => Math.fround(Math.round(h * 100) / 100);

  class Terrain {
    constructor(mapId, quality) {
      this.extent = FAR_SIZE / 2; // the world (far mesh) ends this far from the centre
      this.id = Object.prototype.hasOwnProperty.call(MAPS, mapId) ? mapId : 'hills';
      this.def = MAPS[this.id];
      this.N = new Noise(this.def.seed);
      this.size = 2400;
      this.half = this.size / 2;
      // The land is the same on every quality (heightAt, the erosion, where a course's rings
      // stand: a lesson checked on one is right on all; the grids differed by up to 31 m).
      // Low draws it coarser only: every 2nd vertex (the detailed ground near the drone, and
      // the physics, still use them all). 420: the apps' default (medium), as it was; 520 for
      // all took low's load from 1.8 to 5 s (the noise), for detail the near ground draws anyway.
      this.segs = 420;
      this.meshStride = qualityOf(quality).meshStride;
      this.water = this.def.water;
      const N = this.N;
      this.rivers = (this.def.rivers || []).map((r, i) => new River(N, r, this.water, i + 1));
      // pad elevation & flatten
      this.padH = cmF(Math.max(this.baseHeight(0, 0), this.water + 2.5));
      this.flatten = [{ x: 0, z: 0, r0: 22, r1: 75, h: this.padH }];
    }

    /** The map's land with its river valleys cut in (no pads or building sites levelled yet). */
    baseHeight(x, z) {
      let h = this.def.raw(this.N, x, z, this);
      for (let i = 0; i < this.rivers.length; i++) h = this.rivers[i].carve(h, x, z);
      return h;
    }

    /** Nearest river point to (x, z) over all rivers, smoothly approximated ({ d, sl } or null):
     *  for map shapes that follow the rivers (valleys, canyon floors). */
    riverNear(x, z) {
      let best = null;
      for (let i = 0; i < this.rivers.length; i++) {
        const q = this.rivers[i].nearCoarse(x, z);
        if (!best || q.d < best.d) best = q;
      }
      return best && best.d < 2 * this.rivers[0].range ? best : null;
    }

    /** Distance (m) from (x, z) to the nearest river's channel edge (negative in the channel). */
    riverDist(x, z) {
      let best = Infinity;
      for (let i = 0; i < this.rivers.length; i++) {
        const r = this.rivers[i];
        if (r.lowerBound(x, z) - r.w >= best) continue;
        const q = r.near(x, z);
        if (q) best = Math.min(best, q.d - r.w);
      }
      return best;
    }

    /** Height of the water surface at (x, z): a river's own surface where one runs above the
     *  map's water level, otherwise the water level (-1000 on maps without water). */
    waterAt(x, z) {
      let w = this.water;
      for (let i = 0; i < this.rivers.length; i++) {
        const r = this.rivers[i];
        if (r.flat) continue;
        const q = r.near(x, z);
        if (q && q.d < r.ribbonHalfWidth() && q.sl > w) w = q.sl;
      }
      return w;
    }

    /** Surface colour of the land (the map's colouring, then gravel banks and greener floodplains
     *  along the rivers). */
    colorAt(x, z, h, slope, out, e = 0) {
      this.def.color(this.N, x, z, h, slope, out, this);
      // (rain's work: gullies darker and damper, the debris at their feet paler)
      if (e < -0.05) { const k = Math.min(0.22, -e * 0.09); out[0] *= 1 - k; out[1] *= 1 - k * 0.8; out[2] *= 1 - k * 0.7; }
      else if (e > 0.05) mix3(out, C.scree, Math.min(0.35, e * 0.12), out);
      for (let i = 0; i < this.rivers.length; i++) {
        const r = this.rivers[i];
        if (r.lowerBound(x, z) > r.colorReach) continue;
        const q = r.near(x, z);
        if (!q) continue;
        const e = q.d - r.w;
        if (e < r.bank * 1.3) mix3(out, h < q.sl + 0.15 ? C.mud : C.gravel, 1 - smoothstep(r.bank * 0.6, r.bank * 1.3, e), out);
        else if (slope < 0.3) mix3(out, C.meadow, 0.75 * (1 - smoothstep(r.plain * 0.3, r.plain * 1.1, e - r.bank)), out);
      }
      return out;
    }

    rawHeight(x, z) { return this._flattened(x, z, this.baseHeight(x, z)); }

    /** Ground of height [h] at (x, z) with the levelled spots eased in. */
    _flattened(x, z, h) {
      for (const f of this.flatten) {
        const d = Math.hypot(x - f.x, z - f.z);
        if (d < f.r1) h = lerp(f.h, h, smoothstep(f.r0, f.r1, d));
      }
      return h;
    }

    /** Level the ground around (x, z) for a pad / building. Never below the water line: a site in
     *  a hollow becomes a small dry plateau instead of a pad lying under the lake surface. */
    addFlatten(x, z, r0, r1) {
      const h = cmF(Math.max(this.rawHeight(x, z), this.water + FLATTEN_DRY_MARGIN));
      this.flatten.push({ x, z, r0, r1, h });
      return h;
    }

    /** A real map's data (world.js, from its saved file and photos): the far ground ({ n, size,
     *  a }: metres above the pad), the photos (photoAt's) and where trees grow ({ n, size, a }:
     *  0..255). Before it the land is flat (raw: 0), the pad's height the same either way. */
    setReal({ far = null, photos = null, trees = null }) {
      if (far) { this.far = far; this._farCache = null; }
      if (photos) this.photos = photos;
      if (trees) this.trees = trees;
    }

    generateHeights(baked, measured) { drain(this.generateHeightsSteps(baked, measured)); }

    /** generateHeights in slices of rows (a generator), so the loader can keep the page responsive.
     *  The grid is the map's own (the land, eroded, with the pad and building sites levelled: the
     *  flattens before this.baseFlattens), from [baked] (tools/bake-maps.mjs: the same numbers,
     *  saved) or worked out here; then the lesson's levelled spots (the flattens after) on top.
     *  Heights in whole centimetres either way (the saved grid's precision): the same ground
     *  baked or not, so a replay flies on what it was recorded on. */
    *generateHeightsSteps(baked, measured = null) {
      // ([measured]: the grid's heights as surveyed, a real map's (tools/bake-real-map.mjs), in
      // place of the map's own shape; levelled, eroded and eased into the far ground the same)
      const n = this.segs + 1, step = this.size / this.segs;
      this.step = step; this.n = n;
      const extra = this.flatten.splice(this.baseFlattens ?? this.flatten.length);
      this.baked = !!(baked && this._fromBaked(baked)); // (whether it was: the performance readout)
      if (!this.baked) {
        const H = new Float32Array(n * n);
        for (let j = 0; j < n; j++) {
          const z = -this.half + j * step;
          for (let i = 0; i < n; i++) {
            const x = -this.half + i * step;
            H[j * n + i] = measured ? this._flattened(x, z, measured[j * n + i]) : this.rawHeight(x, z);
          }
          if (j % 16 === 15) yield;
        }
        this.H = H;
        yield* this._erodeSteps();
        yield* this._meetFar();
        this._quantize();
      }
      this.flatten.push(...extra);
      this._levelSpots(extra);
      this._smoothWeights();
    }

    /** The grid's numbers as saved: heights in whole cm, erosion in cm, the mask in 1/255ths. */
    _quantize() {
      const H = this.H, E = this.E, M = this.M;
      for (let k = 0; k < H.length; k++) { H[k] = Math.round(H[k] * 100) / 100; E[k] = Math.round(E[k] * 100) / 100; M[k] = Math.round(M[k] * 255) / 255; }
    }

    /** What the saved grid was made from (the map, the grid, its levelled spots): a grid saved
     *  for other spots (the building sites' rules changed) isn't used. */
    bakeKey() {
      const f = this.flatten.slice(0, this.baseFlattens ?? this.flatten.length).map((q) => [q.x, q.z, q.r0, q.r1, q.h].map((v) => Math.round(v * 100)).join(','));
      return [this.id, this.segs, this.size, f.join(';')].join('|');
    }

    /** The grid from a saved one (Terrain.decodeBaked's arrays); false if it isn't this map's. */
    _fromBaked(b) {
      if (b.key !== this.bakeKey() || b.H.length !== this.n * this.n) return false;
      this.H = b.H; this.E = b.E; this.M = b.M;
      return true;
    }

    /** The lesson's levelled spots on the map's grid: the ground eased to each spot's height
     *  inside it, and left as it is there (no erosion colours, no smooth curve: this.M), as the
     *  map's own spots are. */
    _levelSpots(spots) {
      const n = this.n, H = this.H, E = this.E, M = this.M, step = this.step;
      for (const f of spots) {
        const r = f.r1 + 25, i0 = Math.max(0, Math.floor((f.x - r + this.half) / step)), i1 = Math.min(n - 1, Math.ceil((f.x + r + this.half) / step));
        const j0 = Math.max(0, Math.floor((f.z - r + this.half) / step)), j1 = Math.min(n - 1, Math.ceil((f.z + r + this.half) / step));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const k = j * n + i, d = Math.hypot(-this.half + i * step - f.x, -this.half + j * step - f.z);
          if (d < f.r1) H[k] = Math.round(lerp(f.h, H[k], smoothstep(f.r0, f.r1, d)) * 100) / 100;
          const m = smoothstep(f.r1, f.r1 + 25, d);
          M[k] *= m; E[k] *= m;
        }
      }
    }

    /** The grid's outer band eased into the far mesh's surface, so the grid ends exactly on it:
     *  the far mesh (80 m triangles) misses the detail, and the ground stepped by up to 130 m at
     *  the seam, which a drone crossing it hit as a wall of terrain (and its contacts as a spring
     *  130 m deep). Erosion leaves this band alone (Terrain.M fades out over it). The rivers keep
   *  their channels through it, to the seam. */
    *_meetFar() {
      const n = this.n, H = this.H, step = this.step, W = Seam.BAND, last = n - 1;
      for (let j = 0; j < n; j++) {
        const dj = Math.min(j, last - j), z = -this.half + j * step;
        for (let i = 0; i < n; i++) {
          const d = Math.min(i, last - i, dj);
          if (d >= W) { if (dj >= W) i = Math.max(i, last - W); continue; }
          const x = -this.half + i * step, k = j * n + i, t = smoothstep(0, W, d);
          // (the far mesh's 80 m triangles lose the rivers: their channels carved into it again)
          let far = this._farHeight(x, z);
          // (and not below their banks: the coarse triangles sag towards a channel sampled at a vertex)
          for (let r = 0; r < this.rivers.length; r++) {
            const rv = this.rivers[r], q = rv.lowerBound(x, z) < rv.w + rv.bank + rv.plain * 1.5 ? rv.near(x, z) : null;
            if (q) far = Math.max(far, q.sl + rv.lift * (1 - smoothstep(rv.w + rv.bank + rv.plain * 0.5, rv.w + rv.bank + rv.plain * 1.5, q.d)));
            far = rv.carve(far, x, z);
          }
          H[k] = far + (H[k] - far) * t;
        }
        if (j % 32 === 31) yield;
      }
    }

    /** this.S (0..1 per vertex): how far heightAt (and the fine mesh) follow a smooth curve
     *  through the vertices rather than the triangles. None where the ground is kept as it was
     *  (this.M: pads, sites, rivers, shores, paved maps) and none on sharp breaks (cliff tops and
     *  feet): a curve there swings metres past the vertices. */
    _smoothWeights() {
      const n = this.n, H = this.H, M = this.M, S = this.S = new Float32Array(n * n);
      for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
        const k = j * n + i;
        if (!M || M[k] === 0) continue;
        const h2 = 2 * H[k], bend = Math.max(Math.abs(H[k - 1] + H[k + 1] - h2), Math.abs(H[k - n] + H[k + n] - h2),
          Math.abs(H[k - n - 1] + H[k + n + 1] - h2) / 2, Math.abs(H[k - n + 1] + H[k + n - 1] - h2) / 2);
        S[k] = M[k] * (1 - smoothstep(Smooth.BEND0, Smooth.BEND1, bend));
      }
    }

    /** Rain wearing the land down: drops run downhill over the detailed grid, picking up soil
     *  where they speed up and leaving it where they slow (Sebastian Lague's droplet erosion),
     *  which cuts gullies into the slopes and lays fans at their feet. Seeded, so the same
     *  ground every time (replays). Left alone: pads and building sites (flattened), rivers,
     *  lakes and the grid's edge (where it meets the far mesh). this.E: how much each vertex
     *  was cut (-) or filled (+), for the colours. The map's `erosion` sets how much rain. */
    *_erodeSteps() {
      const amount = this.def.erosion ?? 1;
      const n = this.n, H = this.H, step = this.step, E = this.E = new Float32Array(n * n);
      // where it may change the ground (0..1); kept as this.M: the smooth surface (heightAt, the
      // fine mesh near the drone) stays off the same places
      const mask = this.M = new Float32Array(n * n);
      for (let j = 0; j < n; j++) {
        const z = -this.half + j * step;
        for (let i = 0; i < n; i++) {
          const x = -this.half + i * step, k = j * n + i;
          let m = Math.min(1, Math.min(i, j, n - 1 - i, n - 1 - j) / 24); // the edge
          if (m > 0 && H[k] < this.water + 2) m *= smoothstep(this.water, this.water + 2, H[k]);
          for (const f of this.flatten) if (m > 0) m *= smoothstep(f.r1, f.r1 + 25, Math.hypot(x - f.x, z - f.z));
          for (const rv of this.rivers) if (m > 0 && rv.lowerBound(x, z) < rv.colorReach + 20) {
            const q = rv.near(x, z);
            if (q) m *= smoothstep(rv.w + rv.bank * 2, rv.w + rv.bank * 2 + 40, q.d);
          }
          mask[k] = m;
        }
        if (j % 32 === 31) yield;
      }
      if (this.def.talus) talus(H, mask, n, step, this.def.talus.deg, this.def.talus.passes);
      if (!(amount > 0)) { if (this.def.erosion === 0 && !this.def.smooth) mask.fill(0); return; } // (paved: no curves either)
      const rand = window.QNoise.mulberry32((this.def.seed || 1) * 7919 + 13);
      const drops = Math.round(n * n * 0.3 * amount);
      for (let done = 0; done < drops; done += 8000) {
        rainDrops(H, E, mask, n, step, rand, Math.min(8000, drops - done));
        yield;
      }
    }

    /** The ground's height: a smooth surface through the grid's vertices (Catmull-Rom), as the
     *  fine mesh near the camera draws it (world.js, the same sum on the GPU); farther off, the
     *  coarser triangles drawn there differ from it by centimetres. Where the ground is kept as
     *  it was (pads and sites, rivers, shores, paved maps) and on sharp breaks it is the
     *  triangles (this.S): a curve through a pad's edge would dip below the pad. */
    heightAt(x, z) {
      const fx = (x + this.half) / this.step, fz = (z + this.half) / this.step;
      const i = Math.floor(fx), j = Math.floor(fz);
      if (i < 0 || j < 0 || i >= this.segs || j >= this.segs) return this._farHeight(x, z);
      if (i < 1 || j < 1 || i >= this.segs - 1 || j >= this.segs - 1) {
        // the outermost cell eases into the far mesh's surface (the grid's vertices are on it
        // there, but its 80 m triangles bend between them): no step at the seam
        const e = Math.min(fx, fz, this.segs - fx, this.segs - fz);
        const tri = this.triangleHeight(x, z);
        if (e >= 1) return tri;
        const far = this._farHeight(x, z);
        return far + (tri - far) * e;
      }
      const u = fx - i, v = fz - j, n = this.n, H = this.H;
      const u2 = u * u, u3 = u2 * u, v2 = v * v, v3 = v2 * v;
      const a0 = (-u + 2 * u2 - u3) / 2, a1 = (2 - 5 * u2 + 3 * u3) / 2, a2 = (u + 4 * u2 - 3 * u3) / 2, a3 = (u3 - u2) / 2;
      const b0 = (-v + 2 * v2 - v3) / 2, b1 = (2 - 5 * v2 + 3 * v3) / 2, b2 = (v + 4 * v2 - 3 * v3) / 2, b3 = (v3 - v2) / 2;
      let h = 0, k = (j - 1) * n + i - 1;
      for (let q = 0; q < 4; q++, k += n) {
        const row = a0 * H[k] + a1 * H[k + 1] + a2 * H[k + 2] + a3 * H[k + 3];
        h += (q === 0 ? b0 : q === 1 ? b1 : q === 2 ? b2 : b3) * row;
      }
      const M = this.S;
      if (!M) return h;
      // how smooth here: the mask, blended across the cell (continuous: no step at its edges)
      const c = j * n + i, m = (M[c] * (1 - u) + M[c + 1] * u) * (1 - v) + (M[c + n] * (1 - u) + M[c + n + 1] * u) * v;
      return m >= 1 ? h : this.triangleHeight(x, z) * (1 - m) + h * m;
    }

    /** Height of the detailed grid's triangles (as drawn beyond the fine mesh). */
    triangleHeight(x, z) {
      const fx = (x + this.half) / this.step, fz = (z + this.half) / this.step;
      const i = Math.floor(fx), j = Math.floor(fz);
      if (i < 0 || j < 0 || i >= this.segs || j >= this.segs) return this._farHeight(x, z);
      const u = fx - i, v = fz - j, n = this.n, H = this.H;
      const a = H[j * n + i], b = H[j * n + i + 1], c = H[(j + 1) * n + i], d = H[(j + 1) * n + i + 1];
      if (u + v <= 1) return a + (b - a) * u + (c - a) * v;
      return d + (c - d) * (1 - u) + (b - d) * (1 - v);
    }

    // Outside the detailed grid: exact height of the coarse far mesh (same vertices and triangle
    // split as buildMeshes), with vertex heights memoised - full fbm noise per query was expensive.
    _farHeight(x, z) {
      const segs = FAR_SEGS, step = FAR_SIZE / segs, half = FAR_SIZE / 2;
      const fx = clampN((x + half) / step, 0, segs - 1e-6), fz = clampN((z + half) / step, 0, segs - 1e-6);
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
      const a = this._farVertex(i, j), b = this._farVertex(i + 1, j), c = this._farVertex(i, j + 1), d = this._farVertex(i + 1, j + 1);
      if (u + v <= 1) return a + (b - a) * u + (c - a) * v;
      return d + (c - d) * (1 - u) + (b - d) * (1 - v);
    }

    _farVertex(i, j) {
      const cache = this._farCache || (this._farCache = new Map());
      const key = j * (FAR_SEGS + 1) + i;
      let h = cache.get(key);
      if (h === undefined) {
        const step = FAR_SIZE / FAR_SEGS, half = FAR_SIZE / 2;
        h = this._farBase(-half + i * step, -half + j * step) - 1.5;
        cache.set(key, h);
      }
      return h;
    }

    // Height of the coarse far mesh: the full detail where it meets the detailed grid (no cracks at
    // the seam), and further out only the octaves its 80 m vertex spacing can show - finer ones
    // alias into diagonal stripes along the triangles.
    _farBase(x, z) {
      const k = smoothstep(1800, 2800, Math.hypot(x, z));
      const full = k < 1 ? this.baseHeight(x, z) : 0;
      if (k <= 0) return full;
      this.N.maxOct = 3;
      const coarse = this.baseHeight(x, z);
      this.N.maxOct = Infinity;
      return full + (coarse - full) * k;
    }

    normalAt(x, z, out) {
      const e = 0.5;
      const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
      const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
      out.set(-dx / (2 * e), 1, -dz / (2 * e)).normalize();
      return out;
    }

    /** A grid's geometry in slices of rows (a generator returning it). [noIndex]: vertices only
     *  (the detailed grid is drawn as tiles with indices of their own). */
    *_buildGrid(size, segs, heightFn, skip, offsetY, noIndex = false, E = null) {
      const n = segs + 1, step = size / segs, half = size / 2;
      const pos = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3);
      const hs = new Float32Array(n * n);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) hs[j * n + i] = heightFn(i, j, -half + i * step, -half + j * step);
        if (j % 64 === 63) yield;
      }
      const out = [0, 0, 0];
      for (let j = 0; j < n; j++) {
        if (j % 16 === 15) yield;
        for (let i = 0; i < n; i++) {
          const k = j * n + i, x = -half + i * step, z = -half + j * step, h = hs[k];
          const hl = hs[j * n + Math.max(0, i - 1)], hr = hs[j * n + Math.min(n - 1, i + 1)];
          const hu = hs[Math.max(0, j - 1) * n + i], hd = hs[Math.min(n - 1, j + 1) * n + i];
          let nx = -(hr - hl) / (2 * step), nz = -(hd - hu) / (2 * step), ny = 1;
          const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
          pos[k * 3] = x; pos[k * 3 + 1] = h + offsetY; pos[k * 3 + 2] = z;
          nor[k * 3] = nx; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = nz;
          this.colorAt(x, z, h, 1 - ny, out, E ? E[k] : 0);
          col[k * 3] = out[0]; col[k * 3 + 1] = out[1]; col[k * 3 + 2] = out[2];
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      if (noIndex) return g;
      const idx = [];
      for (let j = 0; j < segs; j++) {
        if (j % 64 === 63) yield;
        for (let i = 0; i < segs; i++) {
          if (skip && skip(-half + i * step, -half + j * step, step)) continue;
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      g.computeBoundingSphere();
      return g;
    }

    buildMeshes(material) { return drain(this.buildMeshesSteps(material)); }

    /** buildMeshes in slices (a generator returning [tiles, far mesh]). */
    *buildMeshesSteps(material) {
      const n = this.n, H = this.H, st = this.meshStride, segs = this.segs / st, m = segs + 1;
      let E = this.E;
      if (E && st > 1) {
        E = new Float32Array(m * m);
        for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) E[j * m + i] = this.E[j * st * n + i * st];
      }
      const inner = yield* this._buildGrid(this.size, segs, (i, j) => H[j * st * n + i * st], null, 0, true, E);
      const tiles = this._tiles(inner, material, segs);
      const farSize = FAR_SIZE, farSegs = FAR_SEGS;
      const lim = this.half - 1;
      const far = yield* this._buildGrid(farSize, farSegs,
        (i, j, x, z) => this._farBase(x, z),
        (x, z, s) => x >= -lim && x + s <= lim && z >= -lim && z + s <= lim, -1.5);
      { // (the same material as the tiles: its heights eased into are its own)
        const p = far.attributes.position.array, mh = new Float32Array((p.length / 3) * 2);
        for (let k = 0; k < mh.length / 2; k++) mh[k * 2] = mh[k * 2 + 1] = p[k * 3 + 1];
        far.setAttribute('qMorph', new THREE.BufferAttribute(mh, 2));
      }
      const m2 = new THREE.Mesh(far, material);
      return [tiles, m2];
    }

    // The detailed grid as TILES x TILES meshes sharing its vertex buffers (uploaded once), each
    // with its own index range and bounding sphere, so three.js skips the tiles outside the view:
    // drawn as one mesh, the whole grid (180k-350k triangles) went to the GPU every frame.
    // Each tile has its triangles at three levels of detail in one index buffer (every vertex,
    // every 2nd, every 4th: TILE_LOD), one after the other; updateTileLod picks one by distance
    // with the draw range. The coarser levels keep the tile's rim at every vertex, stitched to
    // their inner lattice, so tiles at different levels meet without cracks.
    _tiles(grid, material, segs = this.segs) {
      const TILES = 8, n = segs + 1;
      const pos = grid.attributes.position.array;
      const group = new THREE.Group(), all = [];
      for (let tj = 0; tj < TILES; tj++) for (let ti = 0; ti < TILES; ti++) {
        const i0 = tileEdge(ti, segs, TILES), i1 = tileEdge(ti + 1, segs, TILES);
        const j0 = tileEdge(tj, segs, TILES), j1 = tileEdge(tj + 1, segs, TILES);
        all.push(TILE_LOD.map((L) => tileIndices(n, i0, i1, j0, j1, L.stride)));
      }
      grid.setAttribute('qMorph', new THREE.BufferAttribute(morphHeights(pos, n, all, this._riverBeds(pos)), 2));
      for (let tj = 0; tj < TILES; tj++) {
        for (let ti = 0; ti < TILES; ti++) {
          const i0 = tileEdge(ti, segs, TILES), i1 = tileEdge(ti + 1, segs, TILES);
          const j0 = tileEdge(tj, segs, TILES), j1 = tileEdge(tj + 1, segs, TILES);
          const levels = all[tj * TILES + ti];
          const idx = new Uint32Array(levels.reduce((t, l) => t + l.length, 0));
          const lod = [];
          let at = 0;
          for (const l of levels) { idx.set(l, at); lod.push({ start: at, count: l.length }); at += l.length; }
          const g = new THREE.BufferGeometry();
          for (const name of ['position', 'normal', 'color', 'qMorph']) g.setAttribute(name, grid.attributes[name]);
          g.setIndex(new THREE.BufferAttribute(idx, 1));
          g.setDrawRange(lod[0].start, lod[0].count);
          // bounding sphere of this tile only (computeBoundingSphere would cover every vertex)
          let lo = Infinity, hi = -Infinity;
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const y = pos[(j * n + i) * 3 + 1]; if (y < lo) lo = y; if (y > hi) hi = y; }
          const a = (j0 * n + i0) * 3, b = (j1 * n + i1) * 3;
          const ctr = new THREE.Vector3((pos[a] + pos[b]) / 2, (lo + hi) / 2, (pos[a + 2] + pos[b + 2]) / 2);
          const r = Math.hypot((pos[b] - pos[a]) / 2, (hi - lo) / 2, (pos[b + 2] - pos[a + 2]) / 2);
          g.boundingSphere = new THREE.Sphere(ctr, r);
          g.boundingBox = new THREE.Box3(new THREE.Vector3(pos[a], lo, pos[a + 2]), new THREE.Vector3(pos[b], hi, pos[b + 2]));
          const m = new THREE.Mesh(g, material);
          m.receiveShadow = true;
          m.userData.lod = { levels: lod, level: 0 };
          group.add(m);
        }
      }
      return group;
    }

    /** The coarser levels' own heights of the grid's vertices (morphHeights), lowered under the
     *  water at a river: their cells (11 and 23 m) are wider than a channel (16-20 m), so far off
     *  its banks' vertices joined over it and the river showed as pieces between dry ground. A
     *  level's vertex within its cell size of a river's middle (a channel crosses every cell) is
     *  put 0.4 m under its surface (beside a river above the map's water level, whose own strip
     *  is narrower, that leaves a dip of a pixel or two that far off). The physics and the near
     *  ground keep the true heights; null with no rivers. */
    _riverBeds(pos) {
      const rivers = this.rivers || [];
      if (!rivers.length) return null;
      const count = pos.length / 3, step = Math.abs(pos[3] - pos[0]) || this.step;
      const own = TILE_LOD.slice(1, 3).map(() => new Float32Array(count));
      for (let k = 0; k < count; k++) own[0][k] = own[1][k] = pos[k * 3 + 1];
      for (const r of rivers) {
        for (let L = 1; L <= 2; L++) {
          const reach = TILE_LOD[L].stride * step * 0.75, dst = own[L - 1];
          for (let k = 0; k < count; k++) {
            const x = pos[k * 3], z = pos[k * 3 + 2];
            if (r.lowerBound(x, z) > reach) continue;
            const q = r.near(x, z);
            if (!q || q.d > reach) continue;
            const top = (r.flat ? this.water : Math.max(q.sl, this.water)) - 0.4;
            if (dst[k] > top) dst[k] = top;
          }
        }
      }
      return own;
    }

    /** Each tile at the detail its distance from [cam] calls for (TILE_LOD; a few metres of
     *  hysteresis, so one on a boundary doesn't flicker between two). */
    updateTileLod(group, cam) {
      for (const m of group.children) {
        const L = m.userData.lod;
        if (!L) continue;
        const bb = m.geometry.boundingBox;
        const dx = Math.max(bb.min.x - cam.x, 0, cam.x - bb.max.x), dz = Math.max(bb.min.z - cam.z, 0, cam.z - bb.max.z);
        const dy = Math.max(bb.min.y - cam.y, 0, cam.y - bb.max.y);
        const d = Math.hypot(dx, dy, dz);
        let k = L.level;
        while (k + 1 < TILE_LOD.length && d > TILE_LOD[k + 1].from + TILE_HYST) k++;
        while (k > 0 && d < TILE_LOD[k].from - TILE_HYST) k--;
        if (k !== L.level) { L.level = k; m.geometry.setDrawRange(L.levels[k].start, L.levels[k].count); }
      }
    }

    // Vegetation instances: [{type,x,y,z,s,rot}]
    generateVegetation(quality) { return drain(this.generateVegetationSteps(quality)); }

    /** [generateVegetation] in slices: yields after each row of candidate spots (a real map's
     *  77k of them, five heights each: 0.4-0.5 s on a desktop, far more on a tablet, all at once
     *  froze the loading screen). Its value: the list. */
    *generateVegetationSteps(quality) {
      const rnd = mulberry32(this.def.seed * 7 + 3);
      const list = [];
      const spacing = qualityOf(quality).treeSpacing;
      const lim = this.half - 20;
      for (let z = -lim; z < lim; z += spacing) {
        for (let x = -lim; x < lim; x += spacing) {
          const px = x + (rnd() - 0.5) * spacing * 0.9, pz = z + (rnd() - 0.5) * spacing * 0.9;
          if (Math.hypot(px, pz) < 35) { rnd(); continue; }
          const h = this.heightAt(px, pz);
          const e = 2;
          const sx = (this.heightAt(px + e, pz) - this.heightAt(px - e, pz)) / (2 * e);
          const sz = (this.heightAt(px, pz + e) - this.heightAt(px, pz - e)) / (2 * e);
          const slope = 1 - 1 / Math.sqrt(1 + sx * sx + sz * sz);
          let type = this.def.vegetation(this.N, px, pz, h, slope, rnd(), this);
          // nothing in or on the banks of a river; trees line its floodplain
          const rd = this.rivers.length ? this.riverDist(px, pz) : Infinity;
          if (rd < Infinity) {
            const r = this.rivers[0];
            if (rd < r.bank + 2 || h < this.waterAt(px, pz) + 0.5) type = null;
            else if (!type && slope < 0.3 && rd < r.bank + r.plain * 0.9 && rnd() < 0.3) type = this.def.riparian || 'broad';
          }
          if (!type) continue;
          if (this._blocked(px, pz)) continue;
          list.push({ type, x: px, y: h - 0.2, z: pz, s: 0.65 + rnd() * 0.75, rot: rnd() * Math.PI * 2, c: rnd() });
        }
        yield;
      }
      return list;
    }

    _blocked(x, z) {
      if (!this.reserved) return false;
      for (const r of this.reserved) if (Math.hypot(x - r.x, z - r.z) < r.r) return true;
      return false;
    }

    reserve(x, z, r) { (this.reserved = this.reserved || []).push({ x, z, r }); }
  }

  /** Runs a generator to its end and returns its value (the synchronous form of a sliced job). */
  function drain(it) {
    for (;;) { const r = it.next(); if (r.done) return r.value; }
  }

  // A saved grid (tools/bake-maps.mjs; assets/sim/maps/<id>.js): heights as whole cm, each the
  // step from its left neighbour (a row's first from the row above: small numbers on smooth
  // ground, which pack well) in an Int16Array; erosion in cm (Int16); the mask in 1/255ths
  // (Uint8). Each array deflated, then base64. The first height is the step from [base] (cm; 0 but
  // on real maps, whose corner can be hundreds of metres above the pad).
  /** The three arrays to save, from a generated Terrain (quantized), and the base. */
  function encodeBaked(T) {
    const n = T.n, N = n * n, h = new Int16Array(N), e = new Int16Array(N), m = new Uint8Array(N);
    const cm = (k) => Math.round(T.H[k] * 100), base = Math.abs(cm(0)) > 32767 ? cm(0) : 0;
    for (let k = 0; k < N; k++) {
      const d = cm(k) - (k % n ? cm(k - 1) : k ? cm(k - n) : base);
      if (d > 32767 || d < -32768) throw new Error('height step too big to save');
      h[k] = d; e[k] = Math.round(T.E[k] * 100); m[k] = Math.round(T.M[k] * 255);
    }
    return { h, e, m, base };
  }
  /** The grid from the saved arrays' bytes (inflated): { key, H, E, M }. */
  function decodeBaked(key, n, hb, eb, mb, base = 0) {
    const N = n * n, h = new Int16Array(hb.buffer, hb.byteOffset, N), e = new Int16Array(eb.buffer, eb.byteOffset, N);
    const H = new Float32Array(N), E = new Float32Array(N), M = new Float32Array(N);
    let rowStart = base, prev = 0;
    for (let k = 0; k < N; k++) {
      if (k % n === 0) { rowStart += h[k]; prev = rowStart; } else prev += h[k];
      H[k] = prev / 100; E[k] = e[k] / 100; M[k] = mb[k] / 255;
    }
    return { key, H, E, M };
  }

  /** A real map's far ground from its saved bytes (inflated: whole decimetres, each the step from
   *  its left neighbour, a row's first from the row above; tools/bake-real-map.mjs): { n, size, a }. */
  function decodeFar(n, size, bytes) {
    const d = new Int16Array(bytes.buffer, bytes.byteOffset, n * n), a = new Float32Array(n * n);
    let row = 0, prev = 0;
    for (let k = 0; k < n * n; k++) {
      if (k % n === 0) { row += d[k]; prev = row; } else prev += d[k];
      a[k] = prev / 10;
    }
    return { n, size, a };
  }

  /** A saved map file's object (window.QBakedMaps[id]: tools/bake-maps.mjs, bake-real-map.mjs)
   *  decoded: decodeBaked's grid, and a real map's far ground, forest, buildings and power lines.
   *  [inflate]: a base64 deflate-raw field to its bytes (the page: DecompressionStream; Node: zlib). */
  async function decodeMapFile(b, inflate) {
    const bb = b.buildings;
    const [h, e, m, fh, tm, bv, bt, bn, bc] = await Promise.all([inflate(b.h), inflate(b.e), inflate(b.m), b.far && inflate(b.far.h), b.trees && inflate(b.trees.m),
      bb && inflate(bb.v), bb && inflate(bb.t), bb && inflate(bb.n), bb && inflate(bb.c)]);
    const out = decodeBaked(b.key, b.n, h, e, m, b.base || 0);
    // a real map's far ground and its forest (tools/bake-real-map.mjs)
    if (fh) out.far = decodeFar(b.far.n, b.far.size, fh);
    if (tm) out.trees = { n: b.trees.n, size: b.trees.size, a: tm };
    // its buildings and power lines (structures.js real)
    const view = (A, u) => new A(u.buffer, u.byteOffset, u.byteLength / A.BYTES_PER_ELEMENT);
    if (bb) out.buildings = { count: bb.count, kinds: bb.kinds, v: view(Int16Array, bv), t: view(Uint16Array, bt), n: view(Uint16Array, bn), c: bc };
    if (b.power) out.power = b.power;
    return out;
  }

  window.QTerrain = { Terrain, River, MAPS, photoAt, gridAt, lin, CITY, cityCell, drain, tileIndices, tileEdge, TILE_LOD, TILE_HYST, TILE_MORPH, morphHeights, QUALITY, qualityOf, encodeBaked, decodeBaked, decodeFar, decodeMapFile };
})();
