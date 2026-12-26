// Renders a top-down map image of the world (once per load) for the Flutter minimap.
(function () {
  'use strict';

  // Returns a JPEG data URL. Pixel (u, v) covers world x = -half + u*mpp, z = -half + v*mpp (north = -z = up).
  function renderMinimap(world, px) { return window.QTerrain.drain(renderMinimapSteps(world, px)); }

  /** The minimap as a JPEG data URL, drawn in slices of rows (a generator returning it).
   *  Water level and ground colour change slowly across the map: they are worked out on a grid at
   *  half the resolution and interpolated (the terrain's colour and river functions were 90 % of
   *  the time), while heights, shading and contour lines stay per pixel. */
  function* renderMinimapSteps(world, px) {
    const t = world.terrain;
    const size = t.size, half = t.half, mpp = size / px;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    const img = g.createImageData(px, px), d = img.data;

    // heights at pixel centres (+1 border for normals)
    const n = px + 2, H = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) H[j * n + i] = t.heightAt(-half + (i - 0.5) * mpp, -half + (j - 0.5) * mpp);
      if (j % 128 === 127) yield;
    }

    // water level and ground colour (with its steepness tint) on the coarse grid
    const cs = 2, cn = Math.ceil(px / cs) + 1, cm = mpp * cs;
    const WL = new Float32Array(cn * cn), C = new Float32Array(cn * cn * 3);
    const col = [0, 0, 0];
    for (let j = 0; j < cn; j++) {
      for (let i = 0; i < cn; i++) {
        const x = -half + (i + 0.25) * cm, z = -half + (j + 0.25) * cm;
        const k = j * cn + i, hh = t.heightAt(x, z);
        WL[k] = t.waterAt(x, z);
        const e = cm * 0.5;
        const sx = (t.heightAt(x + e, z) - t.heightAt(x - e, z)) / (2 * e), sz = (t.heightAt(x, z + e) - t.heightAt(x, z - e)) / (2 * e);
        t.colorAt(x, z, hh, 1 - 1 / Math.hypot(sx, 1, sz), col);
        C[k * 3] = col[0]; C[k * 3 + 1] = col[1]; C[k * 3 + 2] = col[2];
      }
      if (j % 32 === 31) yield;
    }
    const lerp2 = (A, stride, o, fu, fv, i0, j0) => {
      const a = (j0 * cn + i0) * stride + o, b = a + stride, c = a + cn * stride, e = c + stride;
      return (A[a] * (1 - fu) + A[b] * fu) * (1 - fv) + (A[c] * (1 - fu) + A[e] * fu) * fv;
    };

    const lx = -0.6, ly = 0.65, lz = -0.45; // light from the north-west
    const ll = Math.hypot(lx, ly, lz);
    const toS = (c) => Math.round(255 * Math.pow(Math.max(0, Math.min(1, c)), 1 / 2.2));
    for (let v = 0; v < px; v++) {
      const gv = (v + 0.5) / cs - 0.25, j0 = Math.min(cn - 2, Math.max(0, Math.floor(gv))), fv = Math.min(1, Math.max(0, gv - j0));
      for (let u = 0; u < px; u++) {
        const k = (v + 1) * n + (u + 1);
        const h = H[k];
        let nx = -(H[k + 1] - H[k - 1]) / (2 * mpp), nz = -(H[k + n] - H[k - n]) / (2 * mpp), ny = 1;
        const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
        const gu = (u + 0.5) / cs - 0.25, i0 = Math.min(cn - 2, Math.max(0, Math.floor(gu))), fu = Math.min(1, Math.max(0, gu - i0));
        let r, gg, b;
        const wl = lerp2(WL, 1, 0, fu, fv, i0, j0);
        if (h < wl) {
          const depth = Math.min(1, (wl - h) / 12);
          r = 0.05 + 0.08 * (1 - depth); gg = 0.16 + 0.15 * (1 - depth); b = 0.32 + 0.2 * (1 - depth);
        } else {
          const shade = 0.45 + 0.85 * Math.max(0, (nx * lx + ny * ly + nz * lz) / ll);
          r = lerp2(C, 3, 0, fu, fv, i0, j0) * shade; gg = lerp2(C, 3, 1, fu, fv, i0, j0) * shade; b = lerp2(C, 3, 2, fu, fv, i0, j0) * shade;
          // contour lines every 20 m
          const c0 = Math.floor(h / 20);
          if (c0 !== Math.floor(H[k + 1] / 20) || c0 !== Math.floor(H[k + n] / 20)) { r *= 0.72; gg *= 0.72; b *= 0.72; }
        }
        const o = (v * px + u) * 4;
        d[o] = toS(r); d[o + 1] = toS(gg); d[o + 2] = toS(b); d[o + 3] = 255;
      }
      if (v % 64 === 63) yield;
    }
    g.putImageData(img, 0, 0);

    const W = (x) => (x + half) / mpp;
    // vegetation: one path (and one fill) per kind, in slices: a real map's ~30k trees, each its
    // own fill, held the page for a long moment
    const KINDS = [['pine', 'rgba(20,55,25,0.75)', 2.2], ['broad', 'rgba(35,70,25,0.7)', 2.2], [null, 'rgba(90,90,50,0.6)', 0.8]];
    for (const [kind, colour, size] of KINDS) {
      g.fillStyle = colour;
      g.beginPath();
      let n = 0;
      for (const tr of world.vegetation || []) {
        if (kind ? tr.type !== kind : tr.type === 'pine' || tr.type === 'broad') continue;
        const x = W(tr.x), y = W(tr.z), r = Math.max(0.8, size * tr.s / mpp);
        g.moveTo(x + r, y); g.arc(x, y, r, 0, Math.PI * 2);
        if (++n % 4000 === 0) { g.fill(); yield; g.beginPath(); }
      }
      g.fill();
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

  window.QMinimap = { renderMinimap, renderMinimapSteps };
})();
