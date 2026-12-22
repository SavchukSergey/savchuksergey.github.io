// Renders a top-down map image of the world (once per load) for the Flutter minimap.
(function () {
  'use strict';

  // Returns a JPEG data URL. Pixel (u, v) covers world x = -half + u*mpp, z = -half + v*mpp (north = -z = up).
  function renderMinimap(world, px) {
    const t = world.terrain, def = t.def, N = t.N;
    const size = t.size, half = t.half, mpp = size / px;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    const img = g.createImageData(px, px), d = img.data;

    // heights at pixel centres (+1 border for normals)
    const n = px + 2, H = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) H[j * n + i] = t.heightAt(-half + (i - 0.5) * mpp, -half + (j - 0.5) * mpp);

    const col = [0, 0, 0];
    const lx = -0.6, ly = 0.65, lz = -0.45; // light from the north-west
    const ll = Math.hypot(lx, ly, lz);
    const toS = (c) => Math.round(255 * Math.pow(Math.max(0, Math.min(1, c)), 1 / 2.2));
    for (let v = 0; v < px; v++) {
      for (let u = 0; u < px; u++) {
        const k = (v + 1) * n + (u + 1);
        const h = H[k];
        const x = -half + (u + 0.5) * mpp, z = -half + (v + 0.5) * mpp;
        let nx = -(H[k + 1] - H[k - 1]) / (2 * mpp), nz = -(H[k + n] - H[k - n]) / (2 * mpp), ny = 1;
        const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
        let r, gg, b;
        if (h < t.water) {
          const depth = Math.min(1, (t.water - h) / 12);
          r = 0.05 + 0.08 * (1 - depth); gg = 0.16 + 0.15 * (1 - depth); b = 0.32 + 0.2 * (1 - depth);
        } else {
          def.color(N, x, z, h, 1 - ny, col);
          const shade = 0.45 + 0.85 * Math.max(0, (nx * lx + ny * ly + nz * lz) / ll);
          r = col[0] * shade; gg = col[1] * shade; b = col[2] * shade;
          // contour lines every 20 m
          const c0 = Math.floor(h / 20);
          if (c0 !== Math.floor(H[k + 1] / 20) || c0 !== Math.floor(H[k + n] / 20)) { r *= 0.72; gg *= 0.72; b *= 0.72; }
        }
        const o = (v * px + u) * 4;
        d[o] = toS(r); d[o + 1] = toS(gg); d[o + 2] = toS(b); d[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);

    const W = (x) => (x + half) / mpp;
    // vegetation
    for (const tr of world.vegetation || []) {
      const big = tr.type === 'pine' || tr.type === 'broad';
      g.fillStyle = tr.type === 'pine' ? 'rgba(20,55,25,0.75)' : tr.type === 'broad' ? 'rgba(35,70,25,0.7)' : 'rgba(90,90,50,0.6)';
      const r = Math.max(0.8, (big ? 2.2 : 0.8) * tr.s / mpp);
      g.beginPath(); g.arc(W(tr.x), W(tr.z), r, 0, Math.PI * 2); g.fill();
    }
    // buildings
    g.fillStyle = '#d8d2c4'; g.strokeStyle = '#3a3530'; g.lineWidth = 1;
    for (const s of world.buildingSites || []) {
      const w = (s.rot ? s.d : s.w) / mpp, dd = (s.rot ? s.w : s.d) / mpp;
      g.fillRect(W(s.x) - w / 2, W(s.z) - dd / 2, w, dd);
      g.strokeRect(W(s.x) - w / 2, W(s.z) - dd / 2, w, dd);
    }
    // structures (city blocks, warehouse, bando)
    for (const f of world.footprints || []) {
      g.fillStyle = f.color;
      g.fillRect(W(f.x - f.w / 2), W(f.z - f.d / 2), Math.max(1, f.w / mpp), Math.max(1, f.d / mpp));
      g.strokeRect(W(f.x - f.w / 2), W(f.z - f.d / 2), Math.max(1, f.w / mpp), Math.max(1, f.d / mpp));
    }
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  window.QMinimap = { renderMinimap };
})();
