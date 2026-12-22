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
  };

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

  const MAPS = {
    hills: {
      name: 'Green Hills',
      seed: 1337,
      water: -9,
      sun: [0.45, 0.62, 0.35],
      skyTop: 0x3f7fd0, skyHorizon: 0xbcd6ee, fog: 0xc4d7e8, fogDensity: 0.00055,
      sunColor: 0xfff1dc, cloudCover: 0.45,
      raw(N, x, z) {
        const r = Math.hypot(x, z);
        let h = 30 * N.fbm(x / 520, z / 520, 5) + 7 * N.fbm(x / 130 + 7, z / 130, 4) + 1.0 * N.fbm(x / 22, z / 22, 3);
        h += 170 * smoothstep(650, 1150, r) * N.ridged(x / 700 + 3, z / 700, 5);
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
        mix3(out, C.sand, 1 - smoothstep(this.water + 0.8, this.water + 2.5, h), out);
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
      raw(N, x, z) { return 12 * N.fbm(x / 400, z / 400, 4) + 3 * N.fbm(x / 70, z / 70, 3) + 120 * smoothstep(800, 1150, Math.hypot(x, z)) * N.ridged(x / 600, z / 600, 4); },
      color(N, x, z, h, slope, out) {
        const n1 = N.n2(x / 60, z / 60), n2 = N.n2(x / 12 + 3, z / 12);
        mix3(C.grass3, lin(0x3e5a26), clamp(0.5 + 0.5 * n1, 0, 1), out);
        mix3(out, lin(0x5a4a32), smoothstep(0.2, 0.7, n2) * 0.5, out); // needles and soil
        mix3(out, C.rock, smoothstep(0.4, 0.6, slope), out);
        return out;
      },
      vegetation(N, x, z, h, slope, rnd) {
        if (slope > 0.5) return null;
        const dense = 1 - smoothstep(450, 650, Math.hypot(x, z));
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
      raw(N, x, z) {
        const r = Math.hypot(x, z * 1.4);
        const valley = smoothstep(90, 850, r);
        const m = N.ridged(x / 800, z / 800, 6, 2.0, 0.5);
        let h = 14 * N.fbm(x / 300, z / 300, 4) + 2.5 * N.fbm(x / 40, z / 40, 3);
        h += valley * (420 * Math.pow(m, 1.5) + 90 * N.fbm(x / 400 + 9, z / 400, 4));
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
    canyon: {
      name: 'Desert Canyon',
      seed: 777,
      water: -1000,
      sun: [0.55, 0.5, -0.4],
      skyTop: 0x3c78c8, skyHorizon: 0xe6d2b4, fog: 0xe2cfb0, fogDensity: 0.00045,
      sunColor: 0xffe7c4, cloudCover: 0.15,
      raw(N, x, z) {
        const v = N.fbm(x / 450, z / 450, 5) + 0.22 * N.fbm(x / 90, z / 90, 3);
        let h = 0;
        h += 45 * smoothstep(0.06, 0.12, v);
        h += 32 * smoothstep(0.30, 0.355, v);
        h += 26 * smoothstep(0.52, 0.57, v);
        h += 2.5 * N.fbm(x / 45, z / 45, 4) + 7 * N.fbm(x / 220, z / 220, 3);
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
  // Coarse terrain ring drawn around the detailed map out to the horizon.
  // Minimum height of flattened sites (pads, buildings) above the water surface (m).
  const FLATTEN_DRY_MARGIN = 1.0;
  const FAR_SIZE = 14000, FAR_SEGS = 175;
  const clampN = (x, a, b) => (x < a ? a : x > b ? b : x);

  class Terrain {
    constructor(mapId, quality) {
      this.extent = FAR_SIZE / 2; // the world (far mesh) ends this far from the centre
      this.def = Object.prototype.hasOwnProperty.call(MAPS, mapId) ? MAPS[mapId] : MAPS.hills;
      this.N = new Noise(this.def.seed);
      this.size = 2400;
      this.half = this.size / 2;
      this.segs = quality === 'low' ? 300 : quality === 'medium' ? 420 : 520;
      this.water = this.def.water;
      const N = this.N;
      // pad elevation & flatten
      this.padH = Math.max(this.def.raw(N, 0, 0), this.water + 2.5);
      this.flatten = [{ x: 0, z: 0, r0: 22, r1: 75, h: this.padH }];
    }

    rawHeight(x, z) {
      let h = this.def.raw(this.N, x, z);
      for (const f of this.flatten) {
        const d = Math.hypot(x - f.x, z - f.z);
        if (d < f.r1) h = lerp(f.h, h, smoothstep(f.r0, f.r1, d));
      }
      return h;
    }

    /** Level the ground around (x, z) for a pad / building. Never below the water line: a site in
     *  a hollow becomes a small dry plateau instead of a pad lying under the lake surface. */
    addFlatten(x, z, r0, r1) {
      const h = Math.max(this.rawHeight(x, z), this.water + FLATTEN_DRY_MARGIN);
      this.flatten.push({ x, z, r0, r1, h });
      return h;
    }

    generateHeights() {
      const n = this.segs + 1, step = this.size / this.segs;
      this.step = step;
      const H = new Float32Array(n * n);
      for (let j = 0; j < n; j++) {
        const z = -this.half + j * step;
        for (let i = 0; i < n; i++) H[j * n + i] = this.rawHeight(-this.half + i * step, z);
      }
      this.H = H; this.n = n;
    }

    // Exact height of the rendered triangle surface.
    heightAt(x, z) {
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
        h = this.def.raw(this.N, -half + i * step, -half + j * step) - 1.5;
        cache.set(key, h);
      }
      return h;
    }

    normalAt(x, z, out) {
      const e = 0.5;
      const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
      const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
      out.set(-dx / (2 * e), 1, -dz / (2 * e)).normalize();
      return out;
    }

    _buildGrid(size, segs, heightFn, skip, offsetY) {
      const n = segs + 1, step = size / segs, half = size / 2;
      const pos = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3);
      const hs = new Float32Array(n * n);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) hs[j * n + i] = heightFn(i, j, -half + i * step, -half + j * step);
      const out = [0, 0, 0];
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const k = j * n + i, x = -half + i * step, z = -half + j * step, h = hs[k];
          const hl = hs[j * n + Math.max(0, i - 1)], hr = hs[j * n + Math.min(n - 1, i + 1)];
          const hu = hs[Math.max(0, j - 1) * n + i], hd = hs[Math.min(n - 1, j + 1) * n + i];
          let nx = -(hr - hl) / (2 * step), nz = -(hd - hu) / (2 * step), ny = 1;
          const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
          pos[k * 3] = x; pos[k * 3 + 1] = h + offsetY; pos[k * 3 + 2] = z;
          nor[k * 3] = nx; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = nz;
          this.def.color(this.N, x, z, h, 1 - ny, out);
          col[k * 3] = out[0]; col[k * 3 + 1] = out[1]; col[k * 3 + 2] = out[2];
        }
      }
      const idx = [];
      for (let j = 0; j < segs; j++) {
        for (let i = 0; i < segs; i++) {
          if (skip && skip(-half + i * step, -half + j * step, step)) continue;
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      g.computeBoundingSphere();
      return g;
    }

    buildMeshes(material) {
      const n = this.n, H = this.H;
      const inner = this._buildGrid(this.size, this.segs, (i, j) => H[j * n + i], null, 0);
      const tiles = this._tiles(inner, material);
      const farSize = FAR_SIZE, farSegs = FAR_SEGS;
      const lim = this.half - 1;
      const far = this._buildGrid(farSize, farSegs,
        (i, j, x, z) => this.def.raw(this.N, x, z),
        (x, z, s) => x >= -lim && x + s <= lim && z >= -lim && z + s <= lim, -1.5);
      const m2 = new THREE.Mesh(far, material);
      return [tiles, m2];
    }

    // The detailed grid as TILES x TILES meshes sharing its vertex buffers (uploaded once), each
    // with its own index range and bounding sphere, so three.js skips the tiles outside the view:
    // drawn as one mesh, the whole grid (180k-350k triangles) went to the GPU every frame.
    _tiles(grid, material) {
      const TILES = 8, segs = this.segs, n = segs + 1, all = grid.index.array;
      const pos = grid.attributes.position.array;
      const group = new THREE.Group();
      for (let tj = 0; tj < TILES; tj++) {
        for (let ti = 0; ti < TILES; ti++) {
          const i0 = Math.floor(ti * segs / TILES), i1 = Math.floor((ti + 1) * segs / TILES);
          const j0 = Math.floor(tj * segs / TILES), j1 = Math.floor((tj + 1) * segs / TILES);
          const idx = new Uint32Array((i1 - i0) * (j1 - j0) * 6);
          let k = 0;
          for (let j = j0; j < j1; j++) {
            for (let i = i0; i < i1; i++) {
              const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
              idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
            }
          }
          const g = new THREE.BufferGeometry();
          for (const name of ['position', 'normal', 'color']) g.setAttribute(name, grid.attributes[name]);
          g.setIndex(new THREE.BufferAttribute(idx, 1));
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
          group.add(m);
        }
      }
      return group;
    }

    // Vegetation instances: [{type,x,y,z,s,rot}]
    generateVegetation(quality) {
      const rnd = mulberry32(this.def.seed * 7 + 3);
      const list = [];
      const spacing = quality === 'low' ? 13 : quality === 'medium' ? 10 : 8.5;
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
          const type = this.def.vegetation(this.N, px, pz, h, slope, rnd());
          if (!type) continue;
          if (this._blocked(px, pz)) continue;
          list.push({ type, x: px, y: h - 0.2, z: pz, s: 0.65 + rnd() * 0.75, rot: rnd() * Math.PI * 2, c: rnd() });
        }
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

  window.QTerrain = { Terrain, MAPS, lin, CITY, cityCell };
})();
