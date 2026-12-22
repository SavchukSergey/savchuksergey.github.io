// Seeded 2D simplex noise + fractal helpers.
(function () {
  'use strict';

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const F2 = 0.5 * (Math.sqrt(3) - 1);
  const G2 = (3 - Math.sqrt(3)) / 6;
  const GX = [1, -1, 1, -1, 1, -1, 0, 0];
  const GY = [1, 1, -1, -1, 0, 0, 1, -1];

  class Noise {
    constructor(seed) {
      this.rand = mulberry32(seed);
      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) p[i] = i;
      for (let i = 255; i > 0; i--) {
        const j = Math.floor(this.rand() * (i + 1));
        const t = p[i]; p[i] = p[j]; p[j] = t;
      }
      this.perm = new Uint8Array(512);
      for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
      this.maxOct = Infinity;
    }

    // Returns value in roughly [-1, 1].
    n2(xin, yin) {
      const perm = this.perm;
      const s = (xin + yin) * F2;
      const i = Math.floor(xin + s), j = Math.floor(yin + s);
      const t = (i + j) * G2;
      const x0 = xin - (i - t), y0 = yin - (j - t);
      let i1, j1;
      if (x0 > y0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
      const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
      const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
      const ii = i & 255, jj = j & 255;
      let n = 0;
      let t0 = 0.5 - x0 * x0 - y0 * y0;
      if (t0 > 0) { const g = perm[ii + perm[jj]] & 7; t0 *= t0; n += t0 * t0 * (GX[g] * x0 + GY[g] * y0); }
      let t1 = 0.5 - x1 * x1 - y1 * y1;
      if (t1 > 0) { const g = perm[ii + i1 + perm[jj + j1]] & 7; t1 *= t1; n += t1 * t1 * (GX[g] * x1 + GY[g] * y1); }
      let t2 = 0.5 - x2 * x2 - y2 * y2;
      if (t2 > 0) { const g = perm[ii + 1 + perm[jj + 1]] & 7; t2 *= t2; n += t2 * t2 * (GX[g] * x2 + GY[g] * y2); }
      return 70 * n;
    }

    // [maxOct] caps the octaves of fbm / ridged (the coarse far terrain sets it so that detail
    // finer than its vertex spacing doesn't alias into stripes); the missing octaves count as 0,
    // so the large-scale shape stays the same.
    fbm(x, y, oct = 5, lac = 2.0, gain = 0.5) {
      let a = 1, f = 1, sum = 0, norm = 0;
      const used = Math.min(oct, this.maxOct);
      for (let o = 0; o < oct; o++) {
        if (o < used) sum += a * this.n2(x * f + o * 17.3, y * f - o * 9.1);
        norm += a; a *= gain; f *= lac;
      }
      return sum / norm;
    }

    // Ridged multifractal in [0,1]; sharp crests like mountain ridges. Each octave is rotated
    // (by about 37 degrees more than the last): without it the crease lines of every octave
    // follow the same simplex lattice directions and whole ranges line up in diagonal stripes.
    ridged(x, y, oct = 5, lac = 2.0, gain = 0.5) {
      let a = 1, f = 1, sum = 0, norm = 0, prev = 1, px = x, py = y;
      const used = Math.min(oct, this.maxOct);
      for (let o = 0; o < oct; o++) {
        if (o < used) {
          let n = 1 - Math.abs(this.n2(px * f + o * 31.7, py * f + o * 7.7));
          n *= n;
          sum += n * a * prev;
          prev = Math.min(1, n * 1.6);
        }
        norm += a;
        a *= gain; f *= lac;
        const rx = 0.8 * px - 0.6 * py; py = 0.6 * px + 0.8 * py; px = rx;
      }
      return sum / norm;
    }
  }

  function smoothstep(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  window.QNoise = { Noise, mulberry32, smoothstep, lerp, clamp };
})();
