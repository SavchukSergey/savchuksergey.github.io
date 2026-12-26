// Scene construction: sky, lights, terrain material, water, vegetation, buildings, collision.
(function () {
  'use strict';
  const { Terrain, MAPS, lin, qualityOf } = window.QTerrain;
  const { mulberry32 } = window.QNoise;
  const DEG = Math.PI / 180;

  const NOISE_GLSL = `
    float qhash(vec2 p){ p = mod(p, 289.0); return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float qnoise(vec2 p){
      vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
      return mix(mix(qhash(i), qhash(i+vec2(1.0,0.0)), u.x), mix(qhash(i+vec2(0.0,1.0)), qhash(i+vec2(1.0,1.0)), u.x), u.y);
    }
    float qfbm(vec2 p){ float s=0.0, a=0.5; for(int i=0;i<5;i++){ s+=a*qnoise(p); p=p*2.03+vec2(17.0,9.0); a*=0.5; } return s; }
  `;

  /** qnoise as a texture: the same smooth value noise (a random value per whole-number lattice
   *  point, smoothstep between), baked at 4 texels per lattice cell, so the linear filter between
   *  texels follows the smooth curve closely. 128 cells across, tiling; the four channels are
   *  independent. Worked out per pixel from sin() hashes (16 for the ground's four layers, 20 for
   *  the sky's clouds, 36 for the water's waves) it was a fifth of a frame on a Mali-G57 tablet
   *  (tools/bench-costs.mjs): a texture read each is far cheaper. Mipmapped, so far away it
   *  averages out instead of sparkling. */
  function noiseData(cells = 128, per = 4) {
    const n = cells * per, data = new Uint8Array(n * n * 4);
    let x = 0x9e3779b9;
    const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
    for (let ch = 0; ch < 4; ch++) {
      const v = new Float32Array(cells * cells);
      for (let i = 0; i < v.length; i++) v[i] = rnd();
      const at = (i, j) => v[(j % cells) * cells + (i % cells)];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        // (texel centres: the filter's sample points)
        const fx = (i + 0.5) / per, fz = (j + 0.5) / per, ci = Math.floor(fx), cj = Math.floor(fz);
        let a = fx - ci, b = fz - cj; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
        const h = (at(ci, cj) * (1 - a) + at(ci + 1, cj) * a) * (1 - b) + (at(ci, cj + 1) * (1 - a) + at(ci + 1, cj + 1) * a) * b;
        data[(j * n + i) * 4 + ch] = Math.round(h * 255);
      }
    }
    return { data, size: n, cells };
  }
  let noiseTex = null;
  function noiseTexture() {
    if (noiseTex) return noiseTex;
    const d = noiseData(), t = new THREE.DataTexture(d.data, d.size, d.size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.needsUpdate = true;
    return (noiseTex = t);
  }
  // qtnoise4(p): qnoise's look from the texture (lattice cells of 1, as qnoise), its four
  // independent channels at once
  const NOISE_TEX_GLSL = `
    uniform sampler2D tNoise;
    vec4 qtnoise4(vec2 p) { return texture2D(tNoise, p * (1.0 / 128.0)); }
  `;

  /** The ground's close-up detail, made here (no image to download): a tiling 256 x 256 texture,
   *  R = soil and grass (clumps and fine grain), G = rock (cracks and strata, the bands
   *  along v). R is also the height of the ground's small bumps (the terrain shader). */
  function detailData(size = 256) {
    // tiling value noise: the lattice wraps at `cells`
    const lattice = (cells, seed) => {
      const v = new Float32Array(cells * cells);
      let x = seed * 2654435761 >>> 0;
      for (let i = 0; i < v.length; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; v[i] = x / 4294967296; }
      return (u, w) => {
        const fx = u * cells, fz = w * cells, i = Math.floor(fx), j = Math.floor(fz), a = fx - i, b = fz - j;
        const sa = a * a * (3 - 2 * a), sb = b * b * (3 - 2 * b);
        const at = (ii, jj) => v[((jj % cells + cells) % cells) * cells + ((ii % cells + cells) % cells)];
        return (at(i, j) * (1 - sa) + at(i + 1, j) * sa) * (1 - sb) + (at(i, j + 1) * (1 - sa) + at(i + 1, j + 1) * sa) * sb;
      };
    };
    // (nothing finer than 8 texels: finer only sparkles on screen)
    const oct = [4, 8, 16, 24, 32, 40].map((c, k) => lattice(c, 11 + k));
    const fbm = (u, w, from, to) => { let s = 0, a = 1, n = 0; for (let k = from; k <= to; k++) { s += a * oct[k](u, w); n += a; a *= 0.55; } return s / n; };
    const warp = lattice(8, 97), bands = lattice(16, 53);
    const data = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const u = i / size, w = j / size, k = (j * size + i) * 4;
      // soil and grass: clumps, then fine grain
      const clump = fbm(u, w, 1, 3), fine = fbm(u, w, 4, 5);
      const g = 0.5 + 0.9 * (clump - 0.5) + 0.9 * (fine - 0.5);
      // rock: strata (bands along w, bent by a warp) broken by cracks
      const sv = w * 6 + 0.9 * (warp(u, w) - 0.5);
      const strata = 0.5 + 0.5 * Math.sin(sv * Math.PI * 2 + 3 * (bands(u, w * 0.25) - 0.5));
      const crack = 1 - Math.min(1, Math.abs(oct[3](u, w) - 0.5) * 9);
      const rk = 0.5 + 0.35 * (fbm(u, w, 0, 5) - 0.5) * 2 + 0.22 * (strata - 0.5) - 0.2 * crack * crack;
      data[k] = Math.round(255 * Math.min(1, Math.max(0, g)));
      data[k + 1] = Math.round(255 * Math.min(1, Math.max(0, rk)));
      data[k + 2] = 0; data[k + 3] = 255;
    }
    return data;
  }
  let detailTex = null;
  function detailTexture() {
    if (detailTex) return detailTex;
    const size = 256, t = new THREE.DataTexture(detailData(size), size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
    return (detailTex = t);
  }

  // the terrain's close-up detail (see qTerrainDetail) and the ground's small bumps
  const TERRAIN_DETAIL_GLSL = `
    // signed (around 0): soil and grass at 4, 19 and 71 m, each fading out with distance as it
    // gets too fine to see (no shimmer, no visible repeat); rock on the steep projected from the
    // three axes at 11 and 37 m (no stretching on cliffs, strata across them)
    float qTerrainDetail(vec3 p, vec3 n, float steep, float dist) {
      float f1 = 1.0 - smoothstep(5.0, 70.0, dist), f2 = 1.0 - smoothstep(20.0, 320.0, dist), f3 = 1.0 - smoothstep(80.0, 1100.0, dist);
    #ifdef QTEX
      float g = 0.0; // (the grain: the photos have it, qGroundTex)
    #else
      float t1 = texture2D(tDetail, p.xz / 4.0).r;
    #ifndef QLOW
      // (on a slope, from the side too: seen from above only, it stretched into streaks)
      float side = smoothstep(0.08, 0.3, 1.0 - n.y);
      if (side > 0.001) {
        vec2 bs = pow(abs(n.xz), vec2(4.0)); bs /= max(bs.x + bs.y, 1e-4);
        float ts = texture2D(tDetail, vec2(p.z, p.y) / 4.0).r * bs.x + texture2D(tDetail, vec2(p.x, p.y) / 4.0).r * bs.y;
        t1 = mix(t1, ts, side * 0.7);
      }
    #endif
      float g = 0.32 * (t1 - 0.5) * f1 * qAmt; // (the grain: soil and grass, hardly any on sand)
    #endif
    #ifndef QLOW
    #ifndef QTEX
      g += 0.45 * (texture2D(tDetail, p.xz / 19.0 + vec2(0.37, 0.71)).r - 0.5) * f2; // (the photos' scale: they have it)
    #endif
      g += 0.42 * (texture2D(tDetail, p.xz / 71.0 + vec2(0.13, 0.29)).r - 0.5) * f3;
      float rk = 0.0;
      if (steep > 0.001) { // (flat ground, most of it: no rock to sample)
      vec3 b = pow(abs(n), vec3(4.0)); b /= (b.x + b.y + b.z);
    #ifndef QTEX
      vec2 px = vec2(p.z, p.y * 1.6), py = p.xz, pz = vec2(p.x, p.y * 1.6);
      float r1 = texture2D(tDetail, px / 11.0).g * b.x + texture2D(tDetail, py / 11.0).g * b.y + texture2D(tDetail, pz / 11.0).g * b.z;
      float r2 = texture2D(tDetail, px / 37.0).g * b.x + texture2D(tDetail, py / 37.0).g * b.y + texture2D(tDetail, pz / 37.0).g * b.z;
    #endif
      // layers in the rock seen from far: long horizontal bands on the walls
      float r3 = texture2D(tDetail, vec2((p.x + p.z) / 140.0, p.y / 9.0)).g;
      rk = 0.32 * (r3 - 0.5) * (1.0 - b.y) * (1.0 - smoothstep(300.0, 3000.0, dist));
    #ifndef QTEX
      rk += 0.5 * (r1 - 0.5) * (1.0 - smoothstep(10.0, 200.0, dist)) + 0.45 * (r2 - 0.5) * (1.0 - smoothstep(40.0, 900.0, dist));
    #endif
      }
    #else
      g += 0.38 * (texture2D(tDetail, p.xz / 19.0 + vec2(0.37, 0.71)).r - 0.5) * f2;
      float rk = 0.6 * (texture2D(tDetail, p.xz / 23.0).g - 0.5) * (1.0 - smoothstep(30.0, 600.0, dist));
    #endif
      return mix(g, rk, steep);
    }
    // the ground's small bumps tilting the surface (world space): the soil texture's slope, from
    // samples either side (filtered like the colour, so it doesn't sparkle with distance)
    vec3 qBumpNormal(vec3 p, vec3 n) {
      const float e = 0.06;
      vec2 uv = p.xz / 4.0;
      float hx = texture2D(tDetail, uv + vec2(e / 4.0, 0.0)).r - texture2D(tDetail, uv - vec2(e / 4.0, 0.0)).r;
      float hz = texture2D(tDetail, uv + vec2(0.0, e / 4.0)).r - texture2D(tDetail, uv - vec2(0.0, e / 4.0)).r;
      return normalize(n - vec3(hx, 0.0, hz) * 1.6);
    }
  `;

  // ---------------------------------------------------------------- the ground's photo textures
  // Six ground types (the layers of tools/build-ground-textures.py, in its order), each with the
  // map colours it is recognised by (the palettes of terrain.js, in sRGB): the ground's shader
  // weighs each vertex's colour against these and draws the two strongest types' photos.
  // 'grey' (pavement, scree, gravel) is asphalt on the paved maps (the ones with structures),
  // rock elsewhere.
  const GROUND_TYPES = ['grass', 'dirt', 'rock', 'sand', 'snow', 'asphalt'];
  const GROUND_REFS = [
    [0x5f7f34, 'grass'], [0x7c8f3c, 'grass'], [0x4a6b2a, 'grass'], [0x3e5a26, 'grass'], [0x9b9a5a, 'grass'],
    [0x6c8a45, 'grass'], [0x5c8a30, 'grass'],
    [0x7a6447, 'dirt'], [0x6b5a3e, 'dirt'], [0x5a4a32, 'dirt'], [0xa5532f, 'dirt'], [0xb86b3c, 'dirt'], [0x8c4529, 'dirt'],
    [0x77736b, 'rock'], [0x5a5650, 'rock'],
    [0xc8b68a, 'sand'], [0xd2a56d, 'sand'], [0xc48a52, 'sand'], [0xd9b98c, 'sand'],
    [0xf2f5f8, 'snow'],
    [0x3d3f42, 'asphalt'],
    [0x8f8a82, 'grey'], [0x9a907c, 'grey'], [0x9c9890, 'grey'], [0x8a8680, 'grey'], [0x7c7a74, 'grey'],
  ];
  /** The refs as the shader takes them: xyz the square root of the linear colour (closer to how
   *  different colours look than linear), w the layer. */
  function groundRefs(paved) {
    return GROUND_REFS.map(([hex, type]) => {
      const c = new THREE.Color().setHex(hex); // (linear, THREE.ColorManagement)
      const t = type === 'grey' ? (paved ? 'asphalt' : 'rock') : type;
      return new THREE.Vector4(Math.sqrt(c.r), Math.sqrt(c.g), Math.sqrt(c.b), GROUND_TYPES.indexOf(t));
    });
  }

  /** The map's saved grid (assets/sim/maps/<id>.js, tools/bake-maps.mjs), decoded: { key, H, E,
   *  M }; null when it can't be had (no file, no DecompressionStream: the grid is then worked
   *  out, the same numbers, slower). */
  /** Loads an optional script of the sim (loader.js: its failing to load is no fatal error),
   *  stamped with the page's version (?v=) so a cached old one isn't used. [file]: a downloaded
   *  one instead ({ url, integrity }: the app's copy, or the site's, its hash checked). */
  function loadScript(src, file) {
    return new Promise((res, rej) => {
      const el = document.createElement('script'), v = new URLSearchParams(location.search).get('v');
      if (file && file.url) {
        el.src = file.url;
        if (file.integrity) { el.integrity = file.integrity; el.crossOrigin = 'anonymous'; }
      } else el.src = src + (v ? '?v=' + encodeURIComponent(v) : '');
      el.dataset.optional = '1';
      el.onload = res; el.onerror = () => rej(new Error(src + ' did not load'));
      document.head.appendChild(el);
    });
  }

  async function bakedMap(id, file) {
    window.QBakedMaps = window.QBakedMaps || {};
    if (!window.QBakedMaps[id]) await loadScript('maps/' + id + '.js', file);
    const b = window.QBakedMaps[id];
    delete window.QBakedMaps[id]; // (its strings: the next flight loads the file again, from the cache)
    return window.QTerrain.decodeMapFile(b, async (b64) => {
      const bin = atob(b64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const out = new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
      return new Uint8Array(await out.arrayBuffer());
    });
  }

  /** A real map's photos (maps/<id>-photos.js: data: URLs, over the detailed grid and the far
   *  ground: tools/real-maps/swiss.py; as data: URLs because a page from file:// (Android's WebView)
   *  may not draw nor read the pixels of a file:// image): textures for the ground's shader ([size]
   *  px the near one at most) and smaller copies of their pixels for Terrain.colorAt (the vertices'
   *  colours, the minimap, the photo textures' choice of soil, grass or rock). Null when they can't
   *  be had. */
  async function realPhotos(id, size, T, file) {
    const load = async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img;
    };
    try {
      window.QMapPhotos = window.QMapPhotos || {};
      if (!window.QMapPhotos[id]) await loadScript('maps/' + id + '-photos.js', file);
      const urls = window.QMapPhotos[id];
      delete window.QMapPhotos[id]; // (its strings: the images keep what they need)
      const [near, far] = await Promise.all([load(urls.near), load(urls.far)]);
      // (a canvas whose pixels are read back lives in memory, not on the GPU: only the small copies
      // the colours are sampled from; a texture smaller than its photo is a plain canvas)
      const canvas = (img, w, read) => {
        const c = document.createElement('canvas');
        c.width = c.height = w;
        const g = c.getContext('2d', read ? { willReadFrequently: true } : undefined);
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, w, w);
        return { c, data: read ? g.getImageData(0, 0, w, w).data : null };
      };
      const half = T.half, farHalf = T.extent;
      const pn = canvas(near, 1024, true), pf = canvas(far, 512, true);
      const tex = (img, w) => {
        // (the near photo at 1024 is the copy already made for its colours)
        const t = new THREE.Texture(img.naturalWidth <= w ? img : img === near && w === 1024 ? pn.c : canvas(img, w, false).c);
        t.colorSpace = THREE.SRGBColorSpace; t.flipY = false;
        t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
        return t;
      };
      return {
        photos: { near: { w: 1024, data: pn.data, x0: -half, z0: -half, size: 2 * half }, far: { w: 512, data: pf.data, x0: -farHalf, z0: -farHalf, size: 2 * farHalf } },
        tex: { near: tex(near, size), far: tex(far, Math.min(size, 2048)), nearRect: new THREE.Vector3(-half, -half, 1 / (2 * half)), farRect: new THREE.Vector3(-farHalf, -farHalf, 1 / (2 * farHalf)) },
      };
    } catch (e) {
      console.warn('map photos:', e && e.message);
      return null;
    }
  }

  const groundTexCache = {};
  /** The photo textures at [size] (px), as two texture arrays (colour detail, normals), loading
   *  ground-tex.js first (6 MB: only when a quality uses it). Resolves to null when they can't be
   *  had (the file missing, an old browser): the ground then has its procedural detail only. Kept
   *  for the next flight (a new renderer uploads them again). */
  function groundTextures(size) {
    if (groundTexCache[size]) return groundTexCache[size];
    return (groundTexCache[size] = (async () => {
      if (!window.QGroundTex) await loadScript('ground-tex.js');
      const L = window.QGroundTex.layers, one = size * size * 4;
      const cv = document.createElement('canvas');
      cv.width = cv.height = size;
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingQuality = 'high';
      const col = new Uint8Array(one * L.length), nor = new Uint8Array(one * L.length);
      for (let i = 0; i < L.length; i++) {
        for (const [url, out] of [[L[i].color, col], [L[i].normal, nor]]) {
          const img = new Image();
          img.src = url;
          await img.decode();
          g.drawImage(img, 0, 0, size, size);
          out.set(g.getImageData(0, 0, size, size).data, i * one);
        }
      }
      const metres = L.map((l) => l.metres);
      window.QGroundTex = undefined; // (13 MB of strings; the browser keeps the file for another size)
      const arr = (data) => {
        const t = new THREE.DataArrayTexture(data, size, size, L.length);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
        return t;
      };
      return { color: arr(col), normal: arr(nor), scale: metres.map((m) => 1 / m) };
    })().catch((e) => {
      console.warn('ground textures:', e && e.message);
      delete groundTexCache[size];
      return null;
    }));
  }

  // The ground types' weights and choice use no arrays indexed at run time (w[i], qGScale[L]):
  // on a Mali GPU such an array leaves the registers for memory, and that cost a quarter of the
  // frame. Six weights are two vec3s; a type is a one-hot pair of vec3s; the choice is compares.

  // the vertex's weight for each ground type: its colour against each type's colours
  const GROUND_TEX_VERT_GLSL = `
    uniform vec4 qGRef[${GROUND_REFS.length}];
    varying vec3 vGW0; // grass, dirt, rock
    varying vec3 vGW1; // sand, snow, asphalt
    void qGroundWeights(vec3 c) {
      vec3 s = sqrt(max(c, vec3(0.0))), wa = vec3(0.0), wb = vec3(0.0);
      for (int i = 0; i < ${GROUND_REFS.length}; i++) {
        vec3 d = s - qGRef[i].xyz;
        float e = exp(-dot(d, d) * 90.0), L = qGRef[i].w;
        wa = max(wa, e * step(abs(vec3(0.0, 1.0, 2.0) - L), vec3(0.5)));
        wb = max(wb, e * step(abs(vec3(3.0, 4.0, 5.0) - L), vec3(0.5)));
      }
      vGW0 = wa; vGW1 = wb;
    }
  `;
  // a pixel's photo detail (a factor on the colour, 1 = none) and tilted normal (world space):
  // the two strongest types, each less the third's weight (so neither jumps in where the order
  // changes); rock also on the steep, projected from the side there (no streaks down cliffs)
  const GROUND_TEX_FRAG_GLSL = `
    uniform highp sampler2DArray tGround;
    uniform highp sampler2DArray tGroundN;
    uniform vec3 qGScaleA; // 1 / each photo's size (m): grass, dirt, rock
    uniform vec3 qGScaleB; // sand, snow, asphalt
    uniform float qGAmt;
    varying vec3 vGW0;
    varying vec3 vGW1;
    // the strongest of the six (A, B): its weight, layer, and one-hot mask (oa, ob)
    float qGTop(vec3 A, vec3 B, out float L, out vec3 oa, out vec3 ob) {
      float m = A.x; L = 0.0;
      if (A.y > m) { m = A.y; L = 1.0; }
      if (A.z > m) { m = A.z; L = 2.0; }
      if (B.x > m) { m = B.x; L = 3.0; }
      if (B.y > m) { m = B.y; L = 4.0; }
      if (B.z > m) { m = B.z; L = 5.0; }
      oa = step(abs(vec3(0.0, 1.0, 2.0) - L), vec3(0.5)); ob = step(abs(vec3(3.0, 4.0, 5.0) - L), vec3(0.5));
      return m;
    }
    // grass and sand from 50 m out (qGFar): the photo larger and turned. Their 15 / 30 m repeat
    // lined up into a grid across a field seen from afar (close up it doesn't show). One larger
    // read (3.7 times, turned 37 degrees) still did, at 55 m: so two, 3.7 times at 37 degrees and
    // 5.3 times at -58 degrees, one or the other by a noise 110 m across. Their lattices don't line
    // up with each other and the noise has none, so neither shows as a grid.
    vec4 qGTopRead(highp sampler2DArray t, vec2 xz, float L, float k, float far) {
      bool two = far > 0.01 && (L == 0.0 || L == 3.0);
      float f = two ? (far > 0.99 ? 1.0 : far) : 0.0;
      vec4 a = vec4(0.0), b = vec4(0.0);
      if (f < 1.0) a = texture(t, vec3(xz * k, L));
      if (two) {
        float m = smoothstep(0.35, 0.65, qtnoise4(xz * 0.009 + 11.0).g);
        // (both read always: a read only on one side of a noise's threshold would pick its mip
        // level from neighbours that skipped it)
        vec4 b1 = texture(t, vec3(mat2(0.799, -0.602, 0.602, 0.799) * xz * (k * 0.27), L));
        vec4 b2 = texture(t, vec3(mat2(0.530, 0.848, -0.848, 0.530) * xz * (k * 0.19) + 0.37, L));
        b = mix(b1, b2, m);
      }
      return mix(a, b, f);
    }
    float qGFar;
    // layer L (its scale k): from above, or on a slope from the side it faces more (one read, not
    // two), or on a wall from that side alone. (No early returns: the reads in branches then
    // compile cleanly everywhere.)
    vec4 qGS(highp sampler2DArray t, vec3 p, vec3 n, float L, float k, float side) {
      float f = side < 0.01 ? 0.0 : side > 0.99 ? 1.0 : side;
      vec4 top = vec4(0.0), sd = vec4(0.0);
      if (f < 1.0) top = qGTopRead(t, p.xz, L, k, qGFar);
      if (f > 0.0) sd = texture(t, vec3((abs(n.x) > abs(n.z) ? p.zy : p.xy) * k, L));
      return mix(top, sd, f);
    }
    vec3 qGroundTex(vec3 p, vec3 n, float steep, float dist, out vec3 nrm) {
      nrm = n;
      // none beyond 2.2 km: there the photos' mipmaps average to no change anyway
      float qFar = smoothstep(1200.0, 2200.0, dist);
      if (qFar > 0.999) return vec3(1.0);
      qGFar = smoothstep(50.0, 130.0, dist);
      vec3 A = vec3(vGW0.xy, max(vGW0.z, steep * 1.5)), B = vGW1, oa, ob;
      float La, Lb, Lc;
      float wa = qGTop(A, B, La, oa, ob);
      float ka = dot(oa, qGScaleA) + dot(ob, qGScaleB);
      A -= oa * 10.0; B -= ob * 10.0;
      float wb = qGTop(A, B, Lb, oa, ob);
      float kb = dot(oa, qGScaleA) + dot(ob, qGScaleB);
      A -= oa * 10.0; B -= ob * 10.0;
      float c3 = max(qGTop(A, B, Lc, oa, ob), 0.0);
      wa -= c3; wb -= c3;
      float sum = wa + wb;
      if (sum < 1e-4) { wa = 1.0; wb = 0.0; sum = 1.0; }
      wa /= sum; wb /= sum;
      float side = smoothstep(0.08, 0.3, 1.0 - n.y);
      vec3 col = qGS(tGround, p, n, La, ka, La == 2.0 ? side : 0.0).rgb * wa;
      if (wb > 0.01) col += qGS(tGround, p, n, Lb, kb, Lb == 2.0 ? side : 0.0).rgb * wb;
      if (dist < 160.0) { // (farther the bumps are below a pixel: their mipmaps flat anyway)
        // the strongest type's bumps only (one read); the photos' rows run down from the top,
        // so their green (up the image) is towards -z
        vec2 t = (texture(tGroundN, vec3(p.xz * ka, La)).xy * 2.0 - 1.0) * wa * (La == 0.0 || La == 3.0 ? 1.0 - qGFar : 1.0); // (the larger read's bumps: below a pixel)
        nrm = normalize(n + vec3(t.x, 0.0, -t.y));
      }
      return mix(vec3(1.0), col * 2.0, qGAmt * (1.0 - qFar));
    }
  `;

  /** The coarse ground's vertices eased into the next coarser level's shape as they get far
   *  (Terrain's TILE_MORPH, morphHeights), so a tile switching level changes nothing seen. */
  const TILE_MORPH_GLSL = `
    attribute vec2 qMorph;   // the vertex's height on level 1's triangles, on level 2's
    uniform vec4 qMorphD;    // into level 1 from .x to .y m from the camera; into level 2: .z to .w
    void qMorphTo(inout vec3 p) {
      float d = distance((modelMatrix * vec4(p, 1.0)).xyz, cameraPosition);
      p.y = mix(mix(p.y, qMorph.x, smoothstep(qMorphD.x, qMorphD.y, d)), qMorph.y, smoothstep(qMorphD.z, qMorphD.w, d));
    }
  `;

  /** The smooth heights near the drone, the same sum as Terrain.heightAt (Catmull-Rom through
   *  the grid's vertices, blended to its triangles by Terrain.S) done in a vertex shader over a
   *  small fine grid that moves with the drone. Towards its rim it turns into the triangles, so
   *  it meets the coarse mesh (which skips the square inside the rim) without a step. */
  const FINE_GROUND_GLSL = `
    uniform sampler2D qHS;   // per vertex of the terrain grid: height, smooth weight, natural ground (Terrain.M)
    uniform sampler2D qCol;  // and its colour
    uniform vec4 qGrid;      // grid: half size, step, vertices per side, cells per side
    uniform vec4 qFine;      // fine mesh: centre x, z, the coarse hole's half size, its own half size
    vec2 qTx(float i, float j) { return (vec2(i, j) + 0.5) / qGrid.z; }
    float qH(float i, float j) { return texture2D(qHS, qTx(i, j)).r; }
    // the triangles (as Terrain.triangleHeight)
    float qTri(float i, float j, float u, float v) {
      float a = qH(i, j), b = qH(i + 1.0, j), c = qH(i, j + 1.0), d = qH(i + 1.0, j + 1.0);
      return u + v <= 1.0 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1.0 - u) + (b - d) * (1.0 - v);
    }
    vec4 qCR(float t) { float t2 = t * t, t3 = t2 * t; return vec4(-t + 2.0 * t2 - t3, 2.0 - 5.0 * t2 + 3.0 * t3, t + 4.0 * t2 - 3.0 * t3, t3 - t2) * 0.5; }
    // height at world (x, z); rim 0..1: how far to turn into the triangles
    float qHeight(vec2 p, float rim) {
      vec2 f = (p + qGrid.x) / qGrid.y;
      vec2 c = clamp(floor(f), vec2(1.0), vec2(qGrid.w - 2.0));
      float i = c.x, j = c.y, u = f.x - i, v = f.y - j;
      float tri = qTri(i, j, u, v);
      vec4 a = qCR(u), b = qCR(v);
      float h = 0.0;
      for (int q = 0; q < 4; q++) {
        float jj = j - 1.0 + float(q);
        float row = dot(a, vec4(qH(i - 1.0, jj), qH(i, jj), qH(i + 1.0, jj), qH(i + 2.0, jj)));
        h += (q == 0 ? b.x : q == 1 ? b.y : q == 2 ? b.z : b.w) * row;
      }
      float s0 = texture2D(qHS, qTx(i, j)).g, s1 = texture2D(qHS, qTx(i + 1.0, j)).g;
      float s2 = texture2D(qHS, qTx(i, j + 1.0)).g, s3 = texture2D(qHS, qTx(i + 1.0, j + 1.0)).g;
      float s = mix(mix(s0, s1, u), mix(s2, s3, u), v) * (1.0 - rim);
      return mix(tri, h, s);
    }
    float qNatural(vec2 p) {
      vec2 f = clamp((p + qGrid.x) / qGrid.y, vec2(0.0), vec2(qGrid.w - 0.001));
      vec2 c = floor(f); float u = f.x - c.x, v = f.y - c.y;
      return mix(mix(texture2D(qHS, qTx(c.x, c.y)).b, texture2D(qHS, qTx(c.x + 1.0, c.y)).b, u),
                 mix(texture2D(qHS, qTx(c.x, c.y + 1.0)).b, texture2D(qHS, qTx(c.x + 1.0, c.y + 1.0)).b, u), v);
    }
    vec3 qColAt(vec2 p) {
      vec2 f = clamp((p + qGrid.x) / qGrid.y, vec2(0.0), vec2(qGrid.w - 0.001));
      vec2 c = floor(f); float u = f.x - c.x, v = f.y - c.y;
      vec3 a = texture2D(qCol, qTx(c.x, c.y)).rgb, b = texture2D(qCol, qTx(c.x + 1.0, c.y)).rgb;
      vec3 d = texture2D(qCol, qTx(c.x, c.y + 1.0)).rgb, e = texture2D(qCol, qTx(c.x + 1.0, c.y + 1.0)).rgb;
      return mix(mix(a, b, u), mix(d, e, u), v);
    }
    void qFineGround(vec2 local, out vec3 pos, out vec3 nrm, out vec3 col) {
      vec2 p = local + qFine.xy;
      // the rim: the outer third turns into the triangles, all of it by the hole's edge
      float r = max(abs(local.x), abs(local.y));
      float rim = smoothstep(qFine.w * 0.6, qFine.z, r);
      float h = qHeight(p, rim), e = qGrid.y * 0.25;
      float hx = qHeight(p + vec2(e, 0.0), rim) - qHeight(p - vec2(e, 0.0), rim);
      float hz = qHeight(p + vec2(0.0, e), rim) - qHeight(p - vec2(0.0, e), rim);
      pos = vec3(p.x, h, p.y);
      nrm = normalize(vec3(-hx, 2.0 * e, -hz));
      col = qColAt(p);
    }
  `;

  /** Grass tufts on a grid of cells around the drone, placed in the vertex shader: each instance
   *  is a cell by its offset from the centre, so a tuft stays on its spot of ground as the grid
   *  moves (its jitter, turn and size come from the cell's world index). Only on natural grassy
   *  ground (green, dry, Terrain.M), sparse in patches, smaller towards the edge; swaying in the
   *  wind, and blown flat under the drone when it is low (prop wash). */
  const GRASS_GLSL = `
    attribute vec2 aCell;
    attribute float aTip;    // 0 at a blade's root, 1 at its tip
    uniform vec4 qGC;        // centre x, z, cell size, cells from the centre to the edge
    uniform vec4 qWash;      // drone x, y, z, how hard its props blow (0..1)
    uniform vec4 qBreeze;    // wind x, z, time, the water's level
    vec3 qHash3(vec2 c) {
      vec3 p = fract(vec3(c.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yxz + 33.33);
      return fract((p.xxy + p.yxx) * p.zyx);
    }
    void qGrassTuft(out vec3 pos, out vec3 col) {
      vec2 wc = floor(qGC.xy / qGC.z) + aCell - qGC.w;
      vec3 r = qHash3(wc);
      vec2 p = (wc + 0.1 + 0.8 * r.xy) * qGC.z;
      // the cheap reasons for no tuft first (outside the circle, between the patches, not grassy,
      // not natural ground): most cells end there, before the 24 texture reads of the height.
      // A tuft with no size is one point, a triangle of no area the GPU drops.
      pos = vec3(p.x, -1e4, p.y); col = vec3(0.0);
      float d = length(p - qGC.xy) / (qGC.w * qGC.z);
      float size = (1.0 - smoothstep(0.7, 1.0, d)) * smoothstep(0.25, 0.55, qnoise(p * 0.11) * 0.7 + r.z * 0.3);
      if (size <= 0.0) return;
      vec3 g = qColAt(p);
      size *= smoothstep(0.42, 0.46, g.g / (g.r + g.g + g.b + 1e-4));
      if (size <= 0.0) return;
      size *= smoothstep(0.3, 0.6, qNatural(p));
      if (size <= 0.0) return;
      float h = qHeight(p, 0.0);
      size *= step(qBreeze.w + 0.3, h) * (0.7 + 0.6 * r.z)
            * smoothstep(0.6, 2.0, length(vec3(p.x, h, p.y) - cameraPosition)); // (none filling the lens)
      if (size <= 0.0) return;
      float a = r.x * 6.2832, ca = cos(a), sa = sin(a);
      vec3 l = position * size;
      l.xz = mat2(ca, -sa, sa, ca) * l.xz;
      // wind sways the tips; the props flatten them, pushed out from under the drone
      float t = aTip * aTip;
      vec2 sway = qBreeze.xy * 0.03 * (0.6 + 0.4 * sin(qBreeze.z * 2.3 + r.y * 6.2832 + p.x * 0.4));
      vec2 away = p - qWash.xz; float ad = length(away);
      float wash = qWash.w * (1.0 - smoothstep(0.4, 3.5, ad)) * (0.75 + 0.25 * sin(qBreeze.z * 23.0 + r.x * 40.0));
      vec2 push = ad > 1e-3 ? away / ad * wash * 0.32 : vec2(0.0);
      l.xz += (sway + push) * t * size;
      l.y *= 1.0 - wash * 0.55 * aTip;
      pos = vec3(p.x, h - 0.03, p.y) + l;
      // the ground's colour: darker at the root, a lighter yellower tip
      col = g * mix(vec3(0.62, 0.66, 0.6), vec3(1.12, 1.16, 0.9), aTip) * (0.88 + 0.24 * r.y);
    }
  `;

  class GrassCover {
    /** [reach] m from the drone to the edge, tufts [cell] m apart. */
    constructor(fine, terrain, reach, cell) {
      this.T = terrain; this.fine = fine; this.cell = cell; this.R = Math.round(reach / cell);
      this.uniforms = {
        qGC: { value: new THREE.Vector4(1e7, 1e7, cell, this.R) },
        qWash: { value: new THREE.Vector4(0, -1e4, 0, 0) },
        qBreeze: { value: new THREE.Vector4(0, 0, 0, terrain.water) },
      };
    }

    /** One tuft: a few thin blades leaning out from its root. */
    static tuft() {
      const rnd = mulberry32(17), pos = [], tip = [];
      const BLADES = 9;
      for (let b = 0; b < BLADES; b++) {
        const a = (b / BLADES) * Math.PI * 2 + rnd() * 0.8, lean = 0.04 + rnd() * 0.14, hgt = 0.14 + rnd() * 0.22, w = 0.009 + rnd() * 0.009;
        const sp = 0.04 + rnd() * 0.12, ox = Math.cos(a) * sp, oz = Math.sin(a) * sp, px = -Math.sin(a) * w, pz = Math.cos(a) * w;
        pos.push(ox - px, 0, oz - pz, ox + px, 0, oz + pz, ox + Math.cos(a) * lean, hgt, oz + Math.sin(a) * lean);
        tip.push(0, 0, 1);
      }
      return { pos: new Float32Array(pos), tip: new Float32Array(tip) };
    }

    mesh(material) {
      const t = GrassCover.tuft(), side = this.R * 2 + 1;
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(t.pos, 3));
      g.setAttribute('aTip', new THREE.BufferAttribute(t.tip, 1));
      const cells = new Float32Array(side * side * 2);
      for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) { cells[(j * side + i) * 2] = i; cells[(j * side + i) * 2 + 1] = j; }
      g.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 2));
      g.instanceCount = side * side;
      const m = new THREE.Mesh(g, material);
      m.frustumCulled = false; m.receiveShadow = true;
      return (this._mesh = m);
    }

    follow(p, time, wind) {
      const u = this.uniforms, T = this.T, c = this.cell;
      u.qGC.value.x = Math.round(p.x / c) * c; u.qGC.value.y = Math.round(p.z / c) * c;
      const above = p.y - T.heightAt(p.x, p.z);
      u.qWash.value.set(p.x, p.y, p.z, 1 - Math.min(1, Math.max(0, (above - 0.4) / 3)));
      u.qBreeze.value.x = wind ? wind.x : 0; u.qBreeze.value.y = wind ? wind.z : 0; u.qBreeze.value.z = time;
      // off the detailed grid (where the fine ground is gone too): none
      if (this._mesh) this._mesh.visible = !!this.fine._mesh && this.fine._mesh.visible;
    }
  }

  class FineGround {
    /** [segs] cells per side, [cell] m each. */
    constructor(terrain, segs, cell) {
      const T = terrain, n = T.n;
      this.T = T; this.segs = segs; this.cell = cell; this.half = segs * cell / 2;
      // heights and smooth weights; colours (as the coarse mesh's vertices)
      const hs = new Float32Array(n * n * 4);
      for (let k = 0; k < n * n; k++) { hs[k * 4] = T.H[k]; hs[k * 4 + 1] = T.S ? T.S[k] : 0; hs[k * 4 + 2] = T.M ? T.M[k] : 0; }
      const tex = (data) => {
        const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
        t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
        return t;
      };
      this.colData = new Float32Array(n * n * 4);
      this.uniforms = {
        qHS: { value: tex(hs) },
        qCol: { value: tex(this.colData) },
        qGrid: { value: new THREE.Vector4(T.half, T.step, n, T.segs) },
        // (far away until it follows the drone: no hole)
        qFine: { value: new THREE.Vector4(1e7, 1e7, this.half - cell * 1.5, this.half) },
      };
    }

    /** Colours from the coarse grid's geometry (once it is built), one per grid vertex. On low
     *  quality the coarse mesh has every [stride]th vertex only: its colours are spread over the
     *  grid between them (as the mesh draws them). Copied as they were, they filled a quarter of
     *  the grid and left the rest black: a black square under the drone, and no grass. */
    setColors(color, stride = 1) {
      const c = color.array, d = this.colData, n = this.T.n, m = (n - 1) / stride + 1;
      if (c.length !== m * m * 3) throw new Error(`fine ground colours: ${c.length / 3} for a ${m} x ${m} mesh`);
      for (let j = 0; j < n; j++) {
        const fj = j / stride, j0 = Math.min(m - 2, Math.floor(fj)), v = fj - j0;
        for (let i = 0; i < n; i++) {
          const fi = i / stride, i0 = Math.min(m - 2, Math.floor(fi)), u = fi - i0;
          const a = (j0 * m + i0) * 3, b = a + 3, e = a + m * 3, f = e + 3, k = (j * n + i) * 4;
          for (let ch = 0; ch < 3; ch++) {
            d[k + ch] = (c[a + ch] * (1 - u) + c[b + ch] * u) * (1 - v) + (c[e + ch] * (1 - u) + c[f + ch] * u) * v;
          }
        }
      }
      this.uniforms.qCol.value.needsUpdate = true;
    }

    mesh(material) {
      const g = new THREE.PlaneGeometry(this.segs * this.cell, this.segs * this.cell, this.segs, this.segs);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, material);
      m.frustumCulled = false; m.receiveShadow = true;
      return (this._mesh = m);
    }

    /** Centre it on p, moved in whole grid cells (the fine vertices then sample the same spots). */
    follow(p) {
      const st = this.T.step, f = this.uniforms.qFine.value;
      const x = Math.round(p.x / st) * st, z = Math.round(p.z / st) * st;
      f.x = x; f.y = z;
      // off the detailed grid: none (the far mesh there is drawn as it is)
      const out = Math.max(Math.abs(x), Math.abs(z)) + this.half > this.T.half - st * 2;
      if (out) { f.x = f.y = 1e7; }
      if (this._mesh) this._mesh.visible = !out;
    }
  }

  /** The air, for everything three.js fogs: haze thicker low in the valleys and thinner up
   *  on the peaks (its density falls with height, summed along the line of sight), and lit
   *  by the sun when looking towards it, as the sky's own glow there (so the far hills fade
   *  into it). The values: shared objects (UniformsUtils.clone keeps a plain object's
   *  reference), set per map by World._setupAtmosphere. */
  const AIR = {
    qAirSun: { value: { x: 0, y: 1, z: 0, w: 0 } },   // towards the sun; w: the height where the haze is as set (m)
    qAirGlow: { value: { x: 0, y: 0, z: 0, w: 0.004 } }, // the sun's glow in it (as the sky's); w: its fall with height (1/m)
    qAirSky: { value: { x: 0.7, y: 0.8, z: 0.9, w: 0 } }, // the sky at the horizon; w: clear air's own haze (1/m), any weather
  };
  /** Shadows fade out over the outer tenth of the shadow camera's square, rather than stopping
   *  in a line across the ground where it ends (World.update moves and sizes the square). */
  (function patchShadowEdge() {
    const C = THREE.ShaderChunk, ret = 'return mix( 1.0, shadow, shadowIntensity );';
    const parts = C.shadowmap_pars_fragment.split('float getShadow(');
    let done = 0;
    for (let i = 1; i < parts.length; i++) {
      if (!parts[i].includes(ret)) continue;
      parts[i] = parts[i].replace(ret, 'vec2 qEdge = abs(shadowCoord.xy * 2.0 - 1.0);\nshadow = mix(shadow, 1.0, smoothstep(0.8, 1.0, max(qEdge.x, qEdge.y)));\n' + ret);
      done++;
    }
    if (done) C.shadowmap_pars_fragment = parts.join('float getShadow(');
    else console.warn('shadow edge fade: three.js shadow code not as expected (left as it is)');
  })();

  (function patchFog() {
    const C = THREE.ShaderChunk;
    C.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth;\nvarying vec3 vFogWorld;\n#endif\n';
    // (the world position from the view one: no model matrix needed, instanced meshes included)
    C.fog_vertex = '#ifdef USE_FOG\nvFogDepth = - mvPosition.z;\nvec3 qV = mvPosition.xyz - viewMatrix[3].xyz;\nvFogWorld = vec3(dot(viewMatrix[0].xyz, qV), dot(viewMatrix[1].xyz, qV), dot(viewMatrix[2].xyz, qV));\n#endif\n';
    C.fog_pars_fragment = `#ifdef USE_FOG
      uniform vec3 fogColor;
      varying float vFogDepth;
      varying vec3 vFogWorld;
      uniform vec4 qAirSun, qAirGlow, qAirSky;
      #ifdef FOG_EXP2
        uniform float fogDensity;
      #else
        uniform float fogNear, fogFar;
      #endif
    #endif
    `;
    C.fog_fragment = `#ifdef USE_FOG
      vec3 qRay = vFogWorld - cameraPosition;
      float qLen = length(qRay);
      #ifdef FOG_EXP2
        // mean density along the ray, relative to that at qAirSun.w: exp(-k (h - base)), capped
        float qk = qAirGlow.w, qh0 = cameraPosition.y - qAirSun.w, qh1 = vFogWorld.y - qAirSun.w;
        float qr0 = min(exp(-qk * qh0), 3.0), qr1 = min(exp(-qk * qh1), 3.0);
        float qMean = abs(qh1 - qh0) > 1.0 ? (qr0 - qr1) / (qk * (qh1 - qh0)) : 0.5 * (qr0 + qr1);
        qMean = clamp(qMean, 0.15, 3.0);
        float fogFactor = 1.0 - exp(- fogDensity * fogDensity * qLen * qLen * qMean);
      #else
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
        float qMean = 1.0;
      #endif
      // clear air: far land turns towards the sky's colour (kilometres off), then the haze
      gl_FragColor.rgb = mix(gl_FragColor.rgb, qAirSky.rgb, (1.0 - exp(- qAirSky.w * qLen * qMean)) * 0.85);
      float qSun = max(dot(qRay / max(qLen, 1e-3), qAirSun.xyz), 0.0);
      vec3 qAir = fogColor + vec3(qAirGlow.xyz) * pow(qSun, 10.0) * 0.25;
      gl_FragColor.rgb = mix(gl_FragColor.rgb, qAir, fogFactor);
    #endif
    `;
    // every material three.js fogs gets the two (the built-in ones and ShaderMaterials merging UniformsLib.fog)
    Object.assign(THREE.UniformsLib.fog, AIR);
    for (const k in THREE.ShaderLib) { const u = THREE.ShaderLib[k].uniforms; if (u && u.fogColor) Object.assign(u, AIR); }
  })();

  // ---------------------------------------------------------------- geometry helpers
  function part(geo, colorHex, matrix) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    if (matrix) g.applyMatrix4(matrix);
    const c = lin(colorHex), n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2]; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }
  function merge(parts) {
    let total = 0; for (const p of parts) total += p.attributes.position.count;
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3);
    let o = 0;
    for (const p of parts) {
      pos.set(p.attributes.position.array, o * 3);
      nor.set(p.attributes.normal.array, o * 3);
      col.set(p.attributes.color.array, o * 3);
      o += p.attributes.position.count;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }
  const M = (x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) => new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(sx, sy, sz));

  function jitter(geo, amount, seed) {
    const r = mulberry32(seed), p = geo.attributes.position;
    const map = new Map();
    for (let i = 0; i < p.count; i++) {
      const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
      if (!map.has(key)) map.set(key, [(r() - 0.5) * amount, (r() - 0.5) * amount, (r() - 0.5) * amount]);
      const d = map.get(key);
      p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
    }
    geo.computeVertexNormals();
    return geo;
  }

  /** Foliage shading in its vertex colours (each face its own): darker low in the crown and
   *  inside it, lighter at its top and outer tips (the light a real crown lets through), and a
   *  little from face to face (leaves and needles, not one painted colour). */
  function leafy(g, seed, dark = 0.58, vary = 0.2) {
    const p = g.attributes.position.array, c = g.attributes.color.array, r = mulberry32(seed);
    let y0 = Infinity, y1 = -Infinity, cx = 0, cz = 0;
    const n = p.length / 3;
    for (let i = 0; i < n; i++) { y0 = Math.min(y0, p[i * 3 + 1]); y1 = Math.max(y1, p[i * 3 + 1]); cx += p[i * 3]; cz += p[i * 3 + 2]; }
    cx /= n; cz /= n;
    let rad = 1e-6;
    for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(p[i * 3] - cx, p[i * 3 + 2] - cz));
    for (let f = 0; f < n; f += 3) {
      let y = 0, d = 0;
      for (let v = f; v < f + 3; v++) { y += p[v * 3 + 1]; d += Math.hypot(p[v * 3] - cx, p[v * 3 + 2] - cz); }
      const t = (y / 3 - y0) / Math.max(y1 - y0, 1e-6), out = d / 3 / rad;
      // a face turned down (a tier's underside) gets only the ground's bounce light: lifted a
      // little, or the tiers show black bands
      const ux = p[f * 3 + 3] - p[f * 3], uy = p[f * 3 + 4] - p[f * 3 + 1], uz = p[f * 3 + 5] - p[f * 3 + 2];
      const vx = p[f * 3 + 6] - p[f * 3], vy = p[f * 3 + 7] - p[f * 3 + 1], vz = p[f * 3 + 8] - p[f * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const down = Math.max(0, -ny / (Math.hypot(nx, ny, nz) || 1));
      const k = (dark + (1 - dark) * (0.55 * t + 0.45 * out)) * (1 - vary / 2 + vary * r()) * 1.12 * (1 + 0.8 * down);
      for (let v = f; v < f + 3; v++) for (let q = 0; q < 3; q++) c[v * 3 + q] *= k;
    }
    return g;
  }
  /** Foliage lit as a volume, not as facets: each normal from [c] (x, y, z) out through the
   *  vertex, the height difference times [sy] and [lift] added upwards. A crown of hard-lit
   *  flat faces read as a carved toy; real leaves and needles scatter the light, so a crown
   *  shades smoothly from its sunlit side round to its shadowed one (the faces' own colours,
   *  leafy, still give it its grain). */
  function soft(g, c, sy = 1, lift = 0) {
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] - c[0], y = (p[i + 1] - c[1]) * sy + lift, z = p[i + 2] - c[2], l = Math.hypot(x, y, z) || 1;
      n[i] = x / l; n[i + 1] = y / l; n[i + 2] = z / l;
    }
    g.attributes.normal.needsUpdate = true;
    return g;
  }
  /** A pine's tier: a cone, its rim ragged (branches), turned at random; lit as a volume round
   *  the trunk (outwards, a little up). */
  const tier = (r, h, segs, y, seed, hex) => {
    const rnd = mulberry32(seed);
    const g = jitter(new THREE.ConeGeometry(r, h, segs, 1), r * 0.32, seed);
    return soft(leafy(part(g, hex, M(0, y, 0, 1, 1, 1, rnd() * Math.PI * 2)), seed + 1), [0, y, 0], 0.4, r * 0.45);
  };
  const blob = (r, detail, x, y, z, seed, hex, sy = 0.85, vary = 0.2) =>
    soft(leafy(part(jitter(new THREE.IcosahedronGeometry(r, detail), r * 0.3, seed), hex, M(x, y, z, 1, sy, 1)), seed + 1, 0.58, vary), [x, y - r * 0.2, z]);
  // (open-ended: the foot is in the ground and the top inside the crown)
  const trunk = (r0, r1, h, hex) => leafy(part(new THREE.CylinderGeometry(r0, r1, h, 6, 1, true), hex, M(0, h / 2, 0)), 3, 0.7);

  // (within TREE_SHAPE's sizes: what the drone collides with)
  const TREE_GEO = {
    pine: () => merge([
      trunk(0.14, 0.28, 3.0, 0x5a3d26),
      tier(2.3, 3.0, 8, 3.3, 11, 0x2c552a),
      tier(1.95, 2.7, 8, 4.7, 12, 0x305b2d),
      tier(1.6, 2.4, 8, 6.1, 13, 0x346230),
      tier(1.2, 2.1, 7, 7.4, 14, 0x386833),
      tier(0.75, 2.4, 6, 8.7, 15, 0x3c6e36),
    ]),
    broad: () => merge([
      trunk(0.2, 0.34, 3.6, 0x5e4630),
      leafy(part(new THREE.CylinderGeometry(0.07, 0.12, 1.8, 5, 1, true), 0x5e4630, new THREE.Matrix4().makeRotationZ(-0.9).setPosition(0.6, 3.6, 0.15)), 4, 0.7),
      leafy(part(new THREE.CylinderGeometry(0.07, 0.12, 1.6, 5, 1, true), 0x5e4630, new THREE.Matrix4().makeRotationX(0.85).setPosition(-0.1, 3.7, -0.55)), 5, 0.7),
      blob(2.3, 1, 0, 5.3, 0, 21, 0x4b782e),
      blob(1.6, 0, 1.3, 4.6, 0.5, 22, 0x568634),
      blob(1.5, 0, -1.1, 4.9, -0.8, 23, 0x4f7f30),
      blob(1.3, 0, 0.2, 6.2, -0.3, 24, 0x5b8c38),
    ]),
    shrub: () => merge([
      blob(0.75, 1, 0, 0.45, 0, 7, 0x7d7f45, 0.7),
    ]),
    cactus: () => merge([
      part(new THREE.CylinderGeometry(0.24, 0.27, 3.2, 8), 0x4f7a3a, M(0, 1.6, 0)),
      part(new THREE.CylinderGeometry(0.15, 0.15, 1.2, 7), 0x4f7a3a, M(0.55, 2.1, 0)),
      part(new THREE.CylinderGeometry(0.15, 0.15, 0.6, 7), 0x4f7a3a, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(0.3, 1.5, 0)),
      part(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 7), 0x4f7a3a, M(-0.5, 1.9, 0)),
      part(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 7), 0x4f7a3a, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(-0.27, 1.45, 0)),
    ]),
  };

  /** A spruce as it grows: a trunk, whorls of drooping branches (each a thin blade, its tip
   *  lower than its root, of its own length and turn) narrowing to a spike, round a dark core
   *  that fills the gaps between them. ~420 triangles. */
  function spruce(seed) {
    const rnd = mulberry32(seed), parts = [trunk(0.13, 0.3, 4.2, 0x553a24)];
    const W = 13, y0 = 1.5, y1 = 9.5, pos = [];
    for (let w = 0; w < W; w++) {
      const t = w / (W - 1), y = y0 + (y1 - y0) * t, R = 2.3 * Math.pow(1 - t, 0.8) + 0.14;
      const nb = Math.round(10 - 5 * t), turn = rnd() * Math.PI * 2;
      for (let b = 0; b < nb; b++) {
        const a = turn + (b + (rnd() - 0.5) * 0.5) / nb * Math.PI * 2, len = R * (0.85 + 0.3 * rnd());
        const drop = len * (0.36 + 0.14 * rnd()), wid = Math.min(0.95, 0.12 + len * 0.36);
        const ca = Math.cos(a), sa = Math.sin(a), px = -sa, pz = ca, m = len * 0.5;
        const root = [0, y + 0.22, 0], under = [0, y - 0.18, 0], tip = [ca * len, y - drop, sa * len];
        const L = [ca * m + px * wid, y - drop * 0.3, sa * m + pz * wid], Rt = [ca * m - px * wid, y - drop * 0.3, sa * m - pz * wid];
        // (wound to face out: up and down)
        pos.push(...root, ...L, ...tip, ...root, ...tip, ...Rt, ...under, ...tip, ...L, ...under, ...Rt, ...tip);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    parts.push(soft(leafy(part(g, 0x2f5a2c), seed + 1, 0.5), [0, 5, 0], 0.35, 1.2));
    // (the core: small and dark, the shade inside the crown between the branches)
    parts.push(soft(leafy(part(new THREE.ConeGeometry(0.7, 7.4, 7, 1, true), 0x1c381a, M(0, 5.3, 0)), seed + 2, 0.6), [0, 5.3, 0], 0.4, 0.5));
    return merge(parts);
  }
  /** A broadleaf: a trunk forking into boughs, a crown of many leaf clumps (each lit round its
   *  own middle, darker inside) with gaps between them. ~440 triangles. */
  function oak(seed) {
    const rnd = mulberry32(seed), bark = 0x6a5a48, parts = [trunk(0.18, 0.34, 3.4, bark)];
    const bough = (len, rz, ry, y) => leafy(part(new THREE.CylinderGeometry(0.06, 0.13, len, 5, 1, true), bark,
      new THREE.Matrix4().makeRotationY(ry).multiply(new THREE.Matrix4().makeRotationZ(rz)).setPosition(Math.sin(rz) * -len * 0.45 * Math.cos(ry), y + Math.cos(rz) * len * 0.45, Math.sin(rz) * len * 0.45 * Math.sin(ry))), 4, 0.7);
    for (let i = 0; i < 4; i++) parts.push(bough(2.0 + rnd() * 0.6, 0.55 + rnd() * 0.35, i * 1.6 + rnd(), 3.1));
    const greens = [0x4a772d, 0x527f31, 0x5a8a37, 0x456f2a];
    const cy = 5.3, n = 20;
    for (let i = 0; i < n; i++) {
      // on an uneven shell (and a few inside), more round the sides and top than underneath
      const u = (i + 0.5) / n, phi = Math.acos(1 - 1.6 * u), th = i * 2.399 + rnd() * 0.5;
      const sh = i < 3 ? 0.35 : 0.8 + 0.3 * rnd(), r = (0.75 + rnd() * 0.4) * (i < 3 ? 1.4 : 1);
      const x = Math.sin(phi) * Math.cos(th) * 1.95 * sh, y = cy + Math.cos(phi) * 1.45 * sh - 0.2, z = Math.sin(phi) * Math.sin(th) * 1.95 * sh;
      parts.push(blob(r, 0, x, y, z, seed + 10 + i, greens[i % greens.length], 0.8, 0.08));
    }
    return merge(parts);
  }
  // high quality's near trees (qualityOf().treeDetail): the same sizes as TREE_GEO's
  const TREE_GEO_DETAIL = { pine: () => spruce(41), broad: () => oak(51) };

  // Distant versions (beyond NEAR_TREES): the same silhouette and colours with ~1/8 of the
  // triangles. Most visible trees are far away, so this is most of the vegetation's GPU cost.
  const TREE_FAR_GEO = {
    pine: () => merge([
      part(new THREE.CylinderGeometry(0.2, 0.28, 2.6, 4, 1, true), 0x5a3d26, M(0, 1.3, 0)),
      soft(leafy(part(new THREE.ConeGeometry(2.3, 8.6, 6, 1, true), 0x33602f, M(0, 5.6, 0)), 31, 0.7), [0, 5.6, 0], 0.4, 1),
    ]),
    broad: () => merge([
      part(new THREE.CylinderGeometry(0.25, 0.34, 3.4, 4, 1, true), 0x5e4630, M(0, 1.7, 0)),
      soft(leafy(part(new THREE.IcosahedronGeometry(2.9, 0), 0x527f32, M(0.35, 5.0, 0.2, 1.05, 0.85, 1)), 32, 0.7), [0.35, 4.6, 0.2]),
    ]),
    shrub: () => merge([
      part(new THREE.OctahedronGeometry(0.8, 0), 0x7d7f45, M(0, 0.45, 0, 1.2, 0.7, 1.2)),
    ]),
    cactus: () => merge([
      part(new THREE.CylinderGeometry(0.24, 0.27, 3.2, 5, 1, true), 0x4f7a3a, M(0, 1.6, 0)),
      part(new THREE.CylinderGeometry(0.15, 0.15, 1.2, 4, 1, true), 0x4f7a3a, M(0.55, 2.1, 0)),
      part(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 4, 1, true), 0x4f7a3a, M(-0.5, 1.9, 0)),
    ]),
  };
  // The farthest (past treeDist, to treeEdge): one shape a tree, 4-8 triangles, no trunk; every
  // other tree. Hillsides a kilometre or two off then still show their forest through the haze.
  // (No shrubs or cacti there: too small to see.)
  const TREE_EDGE_GEO = {
    pine: () => merge([soft(part(new THREE.ConeGeometry(2.3, 9.6, 4, 1, true), 0x33602f, M(0, 5.1, 0)), [0, 5.1, 0], 0.4, 1)]),
    broad: () => merge([soft(part(new THREE.OctahedronGeometry(2.9, 0), 0x527f32, M(0.35, 5.0, 0.2, 1.05, 0.85, 1)), [0.35, 4.6, 0.2])]),
  };

  // the shadow square (half its side, m) by the height flown over the ground (m): World._shadowReach
  const SHADOW_REACH = [{ alt: -1e9, half: 70 }, { alt: 30, half: 110 }, { alt: 70, half: 170 }, { alt: 130, half: 250 }];
  const NEAR_TREES = 260; // m from a chunk's centre (chunks are 120 m) to switch to the detailed trees

  // collision shapes per tree type (scaled by s), one for every quality (each draws its own tree
  // inside it): the pine's cone reaches down to the detailed spruce's lowest, drooping whorl (its
  // tips 0.1-0.75 m up, 2.4 m out) and the cheap cone's foot; above 1.9 m it is as it was. The
  // broad crown is as wide as the detailed oak's outer leaf clumps.
  const TREE_SHAPE = {
    pine: { trunk: 0.3, cb: 0.5, top: 9.9, cr: 2.5, cone: true },
    broad: { trunk: 0.35, cb: 3.0, top: 7.6, cr: 3.2, cone: false, cy: 5.2 },
    shrub: { trunk: 0.8, cb: 0, top: 1.0, cr: 0, cone: false },
    cactus: { trunk: 0.45, cb: 0, top: 3.2, cr: 0, cone: false },
  };

  /** Flat, horizontal landing-pad disc (not added to the scene). */
  /** Water surface of a river that runs above the map's water level: a strip along its centre
   *  line at its own (falling) surface height, as wide as the channel plus part of the bank slope
   *  (its edges go under the banks). It ends where the river reaches the lake, whose plane takes
   *  over (a strip overlapping the plane would flicker against it). */
  function riverRibbon(r, water) {
    const X = r.x, Z = r.z, S = r.s, hw = r.ribbonHalfWidth();
    let n = X.length;
    for (let i = 0; i < X.length; i++) if (S[i] <= water + 0.1) { n = i + 1; break; }
    const pos = new Float32Array(n * 6), nor = new Float32Array(n * 6), idx = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(X.length - 1, i + 1);
      const tx = X[b] - X[a], tz = Z[b] - Z[a], tl = Math.hypot(tx, tz) || 1;
      const nx = -tz / tl * hw, nz = tx / tl * hw, y = Math.max(S[i], water + 0.1);
      pos.set([X[i] + nx, y, Z[i] + nz, X[i] - nx, y, Z[i] - nz], i * 6);
      nor.set([0, 1, 0, 0, 1, 0], i * 6);
      if (i) { const k = (i - 1) * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); } // facing up
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  function padMesh(color, radius) {
    const pad = new THREE.Mesh(new THREE.CircleGeometry(radius || 2.2, 48),
      new THREE.MeshStandardMaterial({ map: makePadTexture(color), roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    pad.rotation.x = -Math.PI / 2;
    pad.receiveShadow = true;
    return pad;
  }

  function makePadTexture(color) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#2a2d31'; g.beginPath(); g.arc(128, 128, 127, 0, Math.PI * 2); g.fill();
    g.strokeStyle = color; g.lineWidth = 12; g.beginPath(); g.arc(128, 128, 104, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#f4f4f4'; g.font = 'bold 150px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('H', 128, 136);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }

  // ---------------------------------------------------------------------------------------------
  // Tree collision grid: 20 m cells with integer keys (this runs every 2 ms physics step,
  // so no string keys / allocations).
  const TREE_CELL = 20;
  const treeCellKey = (gx, gz) => (gx + 32768) * 65536 + (gz + 32768);

  // Time of day: sun elevation (deg), azimuth turn from the map's noon sun, colours, light levels.
  // (dusk: the sun just below the horizon; the light comes from a little above it, dimly)
  const TIMES = {
    morning: { elev: 14, az: -70, sun: 0xffd8a8, top: 0x4a7cc6, horizon: 0xe4d6cc, fog: 0xd6d4d2, sunI: 0.8, hemiI: 0.85, cloudLight: 0.95 },
    noon: null,
    sunset: { elev: 4, az: 75, sun: 0xff8a40, top: 0x33508e, horizon: 0xf0a070, fog: 0xd4a088, sunI: 0.62, hemiI: 0.62, cloudLight: 0.85 },
    dusk: { elev: -4, lightElev: 10, az: 85, sun: 0x8090c8, top: 0x0e1834, horizon: 0x5a4c6c, fog: 0x3c3c54, sunI: 0.16, hemiI: 0.5, cloudLight: 0.35 },
  };
  // Weather: cloud cover, how grey and dark the colours get, sun and sky light, fog, rain.
  const WEATHERS = {
    clear: {},
    overcast: { cover: 0.97, grey: 0.55, dark: 0.92, sun: 0.28, hemi: 1.1, density: 0.0009 },
    fog: { cover: 0.97, grey: 0.6, sun: 0.22, hemi: 1.05, density: 0.0095, haze: 0.9 },
    rain: { cover: 0.98, grey: 0.65, dark: 0.8, sun: 0.18, hemi: 0.95, density: 0.0022, haze: 0.35, rain: 1 },
    storm: { cover: 1, grey: 0.75, dark: 0.62, sun: 0.1, hemi: 0.85, density: 0.003, haze: 0.45, rain: 1.6 },
  };

  class World {
    constructor(scene, opts) {
      this.scene = scene;
      this.opts = opts;
      this.quality = opts.quality || 'high';
      // the fine ground and the grass read the terrain from float textures in the vertex shader:
      // a GPU that can't (WebGL1 without float textures or vertex texture units) draws only the
      // coarse triangles, with no hole cut for a fine mesh that would never appear
      this.vertexTextures = opts.vertexTextures !== false;
      this.time = 0;
      this.colliders = [];  // boxes {min:Vector3,max:Vector3}
      this.colliderGroups = []; // {min, max, list}: boxes of one cluster (structures.js), tested only near it
      this.footprints = []; // structure outlines for the minimap {x, z, w, d, color}
      this.treeGrid = new Map();
      this.dynamic = [];    // objects with update(dt)
      this.custom = [];     // objects with collide(pos, radius)
      this.roofs = [];      // gable roof colliders
      this._hit = { kind: '', nx: 0, ny: 0, nz: 0, depth: 0 }; // reused collision result
    }

    /** The height grid: the map's saved one when the page can have it (loaded while the loading
     *  screen shows: the loader awaits the promise this yields), else worked out. */
    *_heightsSteps() {
      let baked = null, ph = null;
      if (!this._sync && typeof DecompressionStream === 'function' && typeof document !== 'undefined' && typeof Image === 'function') {
        // (a real map's photos load alongside its grid, not after it)
        const F = this.opts.files || {};
        const pp = this.terrain.def.real ? realPhotos(this.terrain.id, qualityOf(this.quality).photo || 2048, this.terrain, F.photos).then((v) => { ph = { v }; }) : null;
        let got;
        const p = bakedMap(this.terrain.id, F.map).then((v) => { got = { v }; }, (e) => { console.warn('saved map:', e && e.message); got = { v: null }; });
        while (!got) yield p;
        baked = got.v;
        // a real map: its far ground and forest came with the grid; its photos now
        if (baked && (baked.far || baked.trees)) this.terrain.setReal(baked);
        if (pp) while (!ph) yield pp;
      }
      yield* this.terrain.generateHeightsSteps(baked);
      // a real map is its saved grid: without it (the file not loaded, made for another pad, no
      // DecompressionStream) the land is flat, and its photos, houses and pylons would lie on
      // a plain - no flight there, and the pilot is told why
      if (this.terrain.def.real && !this._sync) {
        if (!this.terrain.baked) throw new Error(window.QI18n.t('mapMissing'));
        if (baked.buildings || baked.power) this.realObjects = { buildings: baked.buildings, power: baked.power };
        if (ph && ph.v) { this.terrain.setReal(ph.v); this.photoTex = ph.v.tex; }
      }
    }

    /** The whole build at once (tests, tools): nothing waited for (no photo textures, no saved map). */
    build(lesson) {
      this._sync = true;
      for (const s of this.buildSteps(lesson)) { const it = s.run(); if (it) window.QTerrain.drain(it); }
    }

    /** The build as separate steps, so the loader can yield between them and report progress:
     *  [{key, label, weight, run}]; weight is the step's rough share of the build time. Timings
     *  (ms per key) end up in this.timings for the performance readout. */
    buildSteps(lesson) {
      const T = this.timings = {};
      const tr = window.QI18n.t; // step labels in the player's language (i18n.js)
      // run(): does the step, or (for the long ones, generator functions) returns an iterator the
      // loader drives in slices; T[key] counts only the time spent working
      const step = (key, label, weight, fn) => ({ key, label, weight, run: () => {
        let spent = 0;
        const timed = (f) => { const t = performance.now(); try { return f(); } finally { spent += performance.now() - t; T[key] = Math.round(spent); } };
        const r = timed(fn);
        return r && typeof r.next === 'function' ? { next: () => timed(() => r.next()) } : null;
      } });
      return [
        step('setup', tr('loadBuildings'), 1, () => {
          const terrain = this.terrain = new Terrain(this.opts.map, this.quality);
          this.def = terrain.def;
          this.rnd = mulberry32(this.def.seed + 99);
          this.buildingSites = this._chooseBuildingSites(this.def.buildings || 0);
          // the map's own levelled spots end here (its saved grid has them); the lesson's follow
          terrain.baseFlattens = terrain.flatten.length;
          if (lesson && lesson.prepare) lesson.prepare(this);
        }),
        step('heights', tr('loadTerrain'), 25, () => this._heightsSteps()),
        step('terrain', tr('loadLandscape'), 20, () => { this._setupAtmosphere(); return this._setupTerrain(); }),
        step('objects', tr('loadObjects'), 3, () => {
          this._setupWater(); this._setupBuildings();
          if (this.def.structures) window.QStructures.build(this, this.def.structures);
          if (this.realObjects) window.QStructures.real(this, this.realObjects);
          this._setupPad(0, 0, '#ffb020'); this._setupCones();
        }),
        step('trees', tr('loadTrees'), 12, () => this._setupVegetation()),
      ];
    }

    // --------------------------------------------------------------- atmosphere
    /** The map's sky and light, changed by the time of day and the weather (opts.time, opts.weather). */
    _atmosphere() {
      const def = this.def, C = (h) => new THREE.Color(h);
      const t = TIMES[this.opts.time] || null, w = WEATHERS[this.opts.weather] || WEATHERS.clear;
      const a = {
        top: C(t ? t.top : def.skyTop), horizon: C(t ? t.horizon : def.skyHorizon), fog: C(t ? t.fog : def.fog),
        sunColor: C(t ? t.sun : def.sunColor), sunI: 3.2 * (t ? t.sunI : 1), hemiI: 1.15 * (t ? t.hemiI : 1),
        density: def.fogDensity, cover: def.cloudCover, haze: 0, cloudLight: t ? t.cloudLight : 1, rain: w.rain || 0,
      };
      // the sun: the map's direction at noon; lower and turned east (morning) or west (evening)
      const s0 = new THREE.Vector3(...def.sun).normalize();
      const az = Math.atan2(s0.x, s0.z) + (t ? t.az * DEG : 0);
      const el = t ? t.elev * DEG : Math.asin(s0.y), lel = t && t.lightElev != null ? t.lightElev * DEG : el;
      const dir = (e) => new THREE.Vector3(Math.cos(e) * Math.sin(az), Math.sin(e), Math.cos(e) * Math.cos(az));
      a.sunDir = dir(el); a.lightDir = dir(Math.max(lel, 4 * DEG));
      // weather: clouds, greyer and darker colours, less sun, thicker air
      if (w.cover != null) a.cover = w.cover;
      const grey = (c) => { const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11; c.lerp(new THREE.Color(l, l, l), w.grey || 0).multiplyScalar(w.dark || 1); };
      for (const k of ['top', 'horizon', 'fog']) grey(a[k]);
      a.sunI *= w.sun ?? 1; a.hemiI *= w.hemi ?? 1;
      if (w.density) a.density = Math.max(a.density, w.density);
      a.haze = w.haze || 0;
      if (w.haze) a.fog.lerp(a.horizon, 0.5);
      a.cloudLight *= w.dark || 1;
      return a;
    }

    /** The light the ground throws back up (the hemisphere light's lower half): the map's own
     *  ground colour around the pad (green on grass, orange in the canyon), as bright as the one
     *  brown all maps had (only its hue is the map's). */
    _groundBounce() {
      const old = new THREE.Color(0x6b5a40), T = this.terrain, out = [0, 0, 0];
      let r = 0, g = 0, b = 0, k = 0;
      for (let z = -600; z <= 600; z += 40) for (let x = -600; x <= 600; x += 40) {
        if (T.waterAt(x, z) > T.heightAt(x, z)) continue; // (not the lakes)
        T.colorAt(x, z, T.heightAt(x, z), 0.1, out);
        r += out[0]; g += out[1]; b += out[2]; k++;
      }
      if (!k) return old;
      const c = new THREE.Color(r / k, g / k, b / k), lum = (q) => 0.2126 * q.r + 0.7152 * q.g + 0.0722 * q.b;
      return c.multiplyScalar(lum(old) / Math.max(lum(c), 1e-4));
    }

    _setupAtmosphere() {
      const def = this.def, scene = this.scene;
      const a = this.atmos = this._atmosphere();
      this.sunDir = a.sunDir; this.lightDir = a.lightDir;
      scene.fog = new THREE.FogExp2(a.fog, a.density);
      scene.background = a.fog.clone();
      // the haze is as set around the height where one flies (the home pad, plus some): below
      // it, in the valleys, thicker; on the peaks, thinner
      const air = AIR.qAirSun.value, glow = AIR.qAirGlow.value, sd = this.sunDir;
      air.x = sd.x; air.y = sd.y; air.z = sd.z; air.w = this.terrain.heightAt(0, 0) + 40;
      // (the sun's glow as the sky draws it, which fades it out once the sun has set)
      const up = Math.min(1, Math.max(0, (sd.y + 0.04 + 0.05) / 0.07));
      glow.x = a.sunColor.r * up; glow.y = a.sunColor.g * up; glow.z = a.sunColor.b * up;
      glow.w = def.airFall ?? 1 / 260;
      const sky = AIR.qAirSky.value;
      sky.x = a.horizon.r; sky.y = a.horizon.g; sky.z = a.horizon.b; sky.w = def.clearAir ?? 1 / 4500;

      const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
          top: { value: a.top }, horizon: { value: a.horizon },
          fogc: { value: a.fog },
          sunDir: { value: this.sunDir }, sunColor: { value: a.sunColor },
          cover: { value: a.cover }, time: { value: 0 }, haze: { value: a.haze }, cloudLight: { value: a.cloudLight }, tNoise: { value: noiseTexture() },
        },
        // on the far plane (just inside it: exactly on it, some GPUs clip it), behind everything
        vertexShader: `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = vec4(p.xy, p.w * 0.999999, p.w); }`,
        fragmentShader: `
          uniform vec3 top, horizon, fogc, sunDir, sunColor; uniform float cover, time, haze, cloudLight; varying vec3 vDir;
          ${NOISE_TEX_GLSL}
          float qfbmT(vec2 p){ vec4 a = qtnoise4(p), b = qtnoise4(p * 2.03 + vec2(17.0, 9.0)), c = qtnoise4(p * 4.12 + vec2(51.5, 27.3)), e = qtnoise4(p * 8.37 + vec2(121.0, 64.0)), f = qtnoise4(p * 16.99 + vec2(262.0, 139.0));
            return 0.5 * a.r + 0.25 * b.g + 0.125 * c.b + 0.0625 * e.a + 0.03125 * f.r; }
          void main(){
            vec3 d = normalize(vDir);
            float h = clamp(d.y, 0.0, 1.0);
            vec3 col = mix(horizon, top, pow(h, 0.45));
            col = mix(col, fogc, (1.0 - smoothstep(-0.02, 0.12, d.y)));
            float s = max(dot(d, sunDir), 0.0);
            vec2 uv = d.xz / (d.y + 0.12) * 1.3 + vec2(time * 0.004, time * 0.0015);
            float n = qfbmT(uv * 1.6);
            float c = smoothstep(1.0 - cover - 0.05, 1.0 - cover + 0.35, n) * smoothstep(0.0, 0.2, d.y);
            vec3 cloud = mix(vec3(0.62, 0.66, 0.72), vec3(1.0), smoothstep(0.3, 0.9, n)) * (0.85 + 0.35 * pow(s, 4.0));
            cloud *= cloudLight * mix(vec3(1.0), sunColor, 0.3);
            col = mix(col, cloud * mix(horizon, vec3(1.0), 0.6), c * 0.9);
            col += sunColor * (pow(s, 900.0) * 30.0 * (1.0 - c) + pow(s, 10.0) * 0.25) * smoothstep(-0.05, 0.02, sunDir.y + 0.04);
            col = mix(col, fogc, haze);
            gl_FragColor = vec4(col, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      });
      this.skyMat = skyMat;
      this.sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 16), skyMat);
      // Drawn after everything opaque, depth-tested: its clouds (fbm per pixel) are worked out
      // only where the sky shows. Drawn first, it shaded the whole screen and the land painted over
      // most of it: 13-24 ms of a frame on a Mali-G57 tablet (tools/bench-costs.mjs). (Water and
      // other transparent things still come after it.)
      this.sky.renderOrder = 1e9; this.sky.frustumCulled = false;
      scene.add(this.sky);

      const hemi = new THREE.HemisphereLight(a.horizon, this._groundBounce().multiplyScalar(Math.min(1, a.hemiI / 1.15)), a.hemiI);
      scene.add(hemi);
      const sun = this.sun = new THREE.DirectionalLight(a.sunColor, a.sunI);
      sun.position.copy(this.lightDir).multiplyScalar(400);
      if (qualityOf(this.quality).shadows) {
        sun.castShadow = true;
        const sz = qualityOf(this.quality).shadowMap;
        sun.shadow.mapSize.set(sz, sz);
        const cam = sun.shadow.camera;
        cam.left = -70; cam.right = 70; cam.top = 70; cam.bottom = -70; cam.near = 10; cam.far = 900;
        sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
      }
      scene.add(sun); scene.add(sun.target);
      if (a.rain && !def.indoor) this._setupRain(a.rain); // (the warehouse: the flying is under a roof)
    }

    /** Rain: streaks in a box that travels with the camera, moved on the GPU (no per-frame work but
     *  one uniform); the count scales with the quality setting. */
    _setupRain(k) {
      const n = Math.round({ low: 900, medium: 2200, high: 4500 }[this.quality] * k);
      const rnd = mulberry32(4242), base = new Float32Array(n * 6), end = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const x = rnd(), y = rnd(), z = rnd();
        base.set([x, y, z, x, y, z], i * 6); end[i * 2 + 1] = 1;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(base, 3));
      g.setAttribute('end', new THREE.BufferAttribute(end, 1));
      this.rainMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, fog: false,
        uniforms: { cam: { value: new THREE.Vector3() }, fall: { value: new THREE.Vector3(0, -9, 0) }, time: { value: 0 }, opacity: { value: 0.42 + 0.12 * k } },
        vertexShader: `
          attribute float end; uniform vec3 cam, fall; uniform float time; varying float vA;
          const vec3 BOX = vec3(70.0, 40.0, 70.0);
          void main() {
            vec3 p = position * BOX + fall * time;
            p = mod(p - cam + BOX * 0.5, BOX) - BOX * 0.5 + cam;
            p -= fall * 0.06 * end;             // the streak: where the drop was 60 ms ago
            vA = 1.0 - smoothstep(15.0, 35.0, length(p - cam));
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: `uniform float opacity; varying float vA; void main() { gl_FragColor = vec4(0.78, 0.82, 0.88, opacity * vA); }`,
      });
      this.rain = new THREE.LineSegments(g, this.rainMat);
      this.rain.frustumCulled = false;
      this.scene.add(this.rain);
    }

    // --------------------------------------------------------------- terrain
    *_setupTerrain() {
      const T = this.terrain, Q = qualityOf(this.quality), low = Q.lowShader;
      // the photo textures (not on low quality; not in a build at once, nor without images: tests):
      // the load waits for them, yielding the promise to the loader (main.js)
      if (Q.groundTex && !low && !this._sync && typeof Image === 'function') {
        let got;
        const p = groundTextures(Q.groundTex).then((v) => { got = { v }; });
        while (!got) yield p;
        this.groundTex = got.v;
      }
      // the fine mesh near the drone: the smooth surface heightAt flies on, where the coarse
      // triangles (4.6-8 m) showed facets; the coarse mesh leaves a hole for it
      this.fine = this.vertexTextures ? new FineGround(T, Q.fineGrid, T.step / 4) : null;
      const mat = this._terrainMaterial(false);
      const [inner, far] = yield* T.buildMeshesSteps(mat);
      this.scene.add(inner); this.scene.add(far);
      this.tiles = inner; // (their detail set by distance each frame: Terrain.updateTileLod)
      if (!this.fine) return;
      const fineMat = this._terrainMaterial(true);
      this.fine.setColors(inner.children[0].geometry.attributes.color, T.meshStride);
      this.scene.add(this.fine.mesh(fineMat));
      // grass tufts around the drone (not on low quality: weak GPUs)
      if (Q.grass > 0 && T.def.grass !== false) {
        this.grass = new GrassCover(this.fine, T, Q.grass, 0.62);
        this.scene.add(this.grass.mesh(this._grassMaterial()));
      }
    }

    /** What fineGroundWorks (main.js) checks on the GPU: grid vertices' heights and colours as
     *  the textures hold them, and the smooth height at a few points as heightAt has it. */
    fineProbe() {
      const T = this.terrain, n = T.n, c = Math.floor(n / 2), d = this.fine.colData;
      const vtx = [[c + 7, c - 11], [c - 23, c + 5], [c + 31, c + 29]].map(([i, j]) => {
        const k = j * n + i;
        return { i, j, h: T.H[k], c: [d[k * 4], d[k * 4 + 1], d[k * 4 + 2]] };
      });
      const pts = [[37.3, -51.7], [-12.9, 23.4], [101.6, 88.2]].map(([x, z]) => ({ x, z, h: T.heightAt(x, z) }));
      return { glsl: FINE_GROUND_GLSL, uniforms: this.fine.uniforms, vtx, pts };
    }

    /** Back to the coarse ground only (the GPU draws the fine ground wrong): no fine mesh, no
     *  grass, and no hole in the coarse mesh for them. */
    dropFineGround() {
      if (!this.fine) return;
      this.fine.uniforms.qFine.value.set(1e7, 1e7, -1, 0);
      for (const o of [this.fine._mesh, this.grass && this.grass._mesh]) {
        if (!o) continue;
        this.scene.remove(o); o.geometry.dispose(); o.material.dispose();
      }
      this.fine = null; this.grass = undefined;
    }

    /** The tufts' material: lit like the ground (normals straight up), coloured by it. */
    _grassMaterial() {
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide });
      const G = this.grass;
      mat.customProgramCacheKey = () => 'grass';
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, this.fine.uniforms, G.uniforms);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\n' + NOISE_GLSL + FINE_GROUND_GLSL + GRASS_GLSL)
          .replace('#include <color_vertex>', '#include <color_vertex>\nvec3 qGP, qGC; qGrassTuft(qGP, qGC); vColor.rgb = qGC;')
          .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
          .replace('#include <begin_vertex>', 'vec3 transformed = qGP;');
        // both faces lit as the ground: straight up (three.js turns the normal round on a back
        // face). (Not from vNormal: three.js r160+ shades a geometry without a normal attribute
        // flat, and then declares no vNormal.)
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);');
      };
      return mat;
    }

    /** The ground's material: the map's colours with close-up detail (soil, grass and rock, with
     *  a bump); low quality: one sample each, no bump (weak GPUs: TVs, old phones). [fine]: for
     *  the fine mesh (heights, normals and colours from the grid's textures); else the coarse
     *  one, with a hole where the fine mesh is. */
    _terrainMaterial(fine) {
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
      const low = qualityOf(this.quality).lowShader, tex = detailTexture(), amt = this.terrain.def.detail ?? 1, rockAmt = this.terrain.def.rockDetail ?? (this.terrain.def.detail ?? 1);
      const F = this.fine, G = !low && this.groundTex;
      const P = this.photoTex;
      mat.defines = Object.assign(mat.defines || {}, low ? { QLOW: '' } : {}, fine ? { QFINE: '' } : {}, G ? { QTEX: '' } : {}, P ? { QPHOTO: '' } : {});
      mat.customProgramCacheKey = () => 'terrain' + (low ? '-low' : '') + (fine ? '-fine' : '') + (G ? '-tex' : '') + (P ? '-photo' : '');
      mat.onBeforeCompile = (sh) => {
        if (G) {
          Object.assign(sh.uniforms, {
            tGround: { value: G.color }, tGroundN: { value: G.normal },
            qGScaleA: { value: new THREE.Vector3(...G.scale.slice(0, 3)) }, qGScaleB: { value: new THREE.Vector3(...G.scale.slice(3, 6)) },
            qGAmt: { value: this.terrain.def.texture ?? 1 }, qGRef: { value: groundRefs(!!this.terrain.def.structures) },
          });
        }
        if (P) Object.assign(sh.uniforms, { tPhotoN: { value: P.near }, tPhotoF: { value: P.far }, qPhotoN: { value: P.nearRect }, qPhotoF: { value: P.farRect } });
        sh.uniforms.tDetail = { value: tex };
        sh.uniforms.tNoise = { value: noiseTexture() };
        sh.uniforms.qAmt = { value: amt };
        sh.uniforms.qRockAmt = { value: rockAmt };
        // (no fine mesh: a hole of no size)
        Object.assign(sh.uniforms, F ? F.uniforms : { qFine: { value: new THREE.Vector4(0, 0, -1, 0) } });
        if (!fine) sh.uniforms.qMorphD = { value: new THREE.Vector4(...window.QTerrain.TILE_MORPH) };
        let vs = sh.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNorm;\n' + (fine ? FINE_GROUND_GLSL : TILE_MORPH_GLSL) + (G ? GROUND_TEX_VERT_GLSL : ''));
        if (fine) {
          vs = vs
            .replace('#include <color_vertex>', '#include <color_vertex>\nvec3 qFP, qFN, qFC; qFineGround(position.xz, qFP, qFN, qFC); vColor.rgb = qFC;')
            .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = qFN;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif')
            .replace('#include <begin_vertex>', 'vec3 transformed = qFP;');
        }
        const start = fine ? 'vec3 transformed = qFP;' : '#include <begin_vertex>';
        sh.vertexShader = vs
          .replace(start, start + (fine ? '' : '\nqMorphTo(transformed);') + '\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWNorm = normalize(mat3(modelMatrix) * objectNormal);' + (G ? '\nqGroundWeights(vColor.rgb);' : ''));
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNorm;\nuniform sampler2D tDetail;\nuniform float qAmt;\nuniform float qRockAmt;\nuniform vec4 qFine;\n' + (P ? 'uniform sampler2D tPhotoN, tPhotoF;\nuniform vec3 qPhotoN, qPhotoF;\n' : '') + NOISE_TEX_GLSL + TERRAIN_DETAIL_GLSL + (G ? GROUND_TEX_FRAG_GLSL : ''))
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
            #ifndef QFINE
              // (the fine mesh is drawn here)
              if (max(abs(vWPos.x - qFine.x), abs(vWPos.z - qFine.y)) < qFine.z) discard;
            #endif`)
          .replace('#include <color_fragment>', `#include <color_fragment>
            float qNear = 0.0, qSteep = 0.0; vec3 qN = vec3(0.0, 1.0, 0.0);
            #ifdef QPHOTO
            {
              // a real map: the aerial photos for its colours (the near one over the detailed
              // grid, faded into the far one over its last 60 m), both sampled everywhere (their
              // mipmaps need the derivatives outside any branch)
              // On a wall a photo taken from above is stretched down it into streaks (the trees
              // on its top run down the rock): there it is read blurred (a coarser mipmap: only
              // its tone) and greyer, and the rock texture (side-on) gives the detail.
              float qWall = smoothstep(0.35, 0.65, 1.0 - normalize(vWNorm).y);
              vec2 uN = (vWPos.xz - qPhotoN.xy) * qPhotoN.z, uF = (vWPos.xz - qPhotoF.xy) * qPhotoF.z;
              vec3 cN = texture2D(tPhotoN, clamp(uN, 0.0, 1.0), 7.0 * qWall).rgb, cF = texture2D(tPhotoF, clamp(uF, 0.0, 1.0), 3.0 * qWall).rgb;
              float edge = min(min(uN.x, 1.0 - uN.x), min(uN.y, 1.0 - uN.y)) / qPhotoN.z;
              vec3 qP = mix(cF, cN, smoothstep(0.0, 60.0, edge));
              diffuseColor.rgb = mix(qP, vec3(dot(qP, vec3(0.299, 0.587, 0.114))), 0.55 * qWall) * 1.25;
            }
            #endif
            {
              float dist = length(vWPos - cameraPosition);
              float n1 = qtnoise4(vWPos.xz * 0.08).r;
              float n2 = qtnoise4(vWPos.xz * 0.45 + 3.0).g;
              float n3 = qtnoise4(vWPos.xz * 2.1 + 7.0).b;
              float n4 = qtnoise4(vWPos.xz * 8.0 + 1.0).a;
              float f2 = 1.0 - smoothstep(60.0, 500.0, dist);
              float f3 = 1.0 - smoothstep(8.0, 120.0, dist);
              float f4 = 1.0 - smoothstep(2.0, 25.0, dist);
              float d = (n1 - 0.5) * 0.30 + (n2 - 0.5) * 0.30 * f2 + (n3 - 0.5) * 0.30 * f3 + (n4 - 0.5) * 0.25 * f4;
              diffuseColor.rgb *= 1.0 + d;
              // soil and grass on the flat, rock on the steep (strata on the cliffs); less on snow
              // and sand (bright, smooth); each map sets how much (paved maps, sand: little)
              vec3 wn = normalize(vWNorm);
              float steep = qSteep = smoothstep(0.30, 0.55, 1.0 - wn.y);
              float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
              float qSoft = 1.0 - 0.7 * smoothstep(0.45, 0.75, lum);
              float qFade = qSoft * mix(qAmt, qRockAmt * 1.4, steep);
              qNear = (1.0 - smoothstep(4.0, 35.0, dist)) * qSoft * qAmt * qAmt; // the bump: only close up (farther it shimmers)
              diffuseColor.rgb *= 1.0 + qTerrainDetail(vWPos, wn, steep, dist) * qFade;
            #ifdef QTEX
              // the photos: their detail, and their bumps out to 160 m (mipmapped: no shimmer)
              diffuseColor.rgb *= qGroundTex(vWPos, wn, steep, dist, qN);
              qNear = (1.0 - smoothstep(40.0, 160.0, dist)) * qGAmt;
            #elif !defined(QLOW)
              if (dist < 35.0) qN = qBumpNormal(vWPos, wn);
            #endif
            }`)
          .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
            #ifndef QLOW
              if (qNear > 0.001) normal = normalize(mix(normal, normalize((viewMatrix * vec4(qN, 0.0)).xyz), qNear * (1.0 - qSteep)));
            #endif`);
      };
      return mat;
    }

    // --------------------------------------------------------------- water
    _setupWater() {
      const t = this.terrain, rivers = (t.rivers || []).filter((r) => !r.flat);
      if (t.water < -500 && !rivers.length) return;
      const def = this.def;
      const mat = new THREE.ShaderMaterial({
        transparent: true, fog: true,
        extensions: { derivatives: true }, // fwidth() on WebGL1
        uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
          time: { value: 0 }, tNoise: { value: noiseTexture() }, top: { value: this.atmos.top.clone() }, horizon: { value: this.atmos.horizon.clone() },
          deep: { value: new THREE.Color(0x1f4a5a).multiplyScalar(Math.min(1, this.atmos.hemiI / 1.15)) }, sunDir: { value: this.sunDir }, sunColor: { value: this.atmos.sunColor.clone().multiplyScalar(this.atmos.sunI / 3.2) },
        }]),
        vertexShader: `
          varying vec3 vW;
          #include <common>
          #include <fog_pars_vertex>
          #include <logdepthbuf_pars_vertex>
          void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>
          #include <fog_vertex>
          }`,
        fragmentShader: `
          uniform float time; uniform vec3 top, horizon, deep, sunDir, sunColor; varying vec3 vW;
          #include <fog_pars_fragment>
          #include <logdepthbuf_pars_fragment>
          ${NOISE_TEX_GLSL}
          // Anti-aliased waves: each octave fades out once a pixel covers more than ~1/3 of its
          // period (fw = world size of one pixel), otherwise distant / grazing water sparkles and
          // shimmers with every tiny camera movement.
          float octave(float f, float fw){ return 1.0 - smoothstep(0.15, 0.4, f * fw); }
          float wave(vec2 p, float fw){
            return qtnoise4(p*0.15 + vec2(time*0.05, time*0.03)).r * 0.6 * octave(0.15, fw)
                 + qtnoise4(p*0.6 - vec2(time*0.11, -time*0.07)).g * 0.3 * octave(0.6, fw)
                 + qtnoise4(p*2.3 + vec2(time*0.3, time*0.2)).b * 0.1 * octave(2.3, fw);
          }
          void main(){
            #include <logdepthbuf_fragment>
            vec2 dw = fwidth(vW.xz);
            float fw = max(dw.x, dw.y);
            float e = max(0.25, fw);
            float dist = length(cameraPosition - vW);
            float amp = 0.45 * (1.0 - smoothstep(40.0, 1200.0, dist)) + 0.06;
            float h0 = wave(vW.xz, fw), hx = wave(vW.xz + vec2(e,0.0), fw), hz = wave(vW.xz + vec2(0.0,e), fw);
            vec3 N = normalize(vec3(-(hx-h0)/e*amp, 1.0, -(hz-h0)/e*amp));
            vec3 V = normalize(cameraPosition - vW);
            float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
            vec3 R = reflect(-V, N);
            vec3 refl = mix(horizon, top, clamp(R.y * 1.5, 0.0, 1.0));
            vec3 col = mix(deep, refl, clamp(fres, 0.0, 1.0));
            // glint: widen and dim it as the pixel footprint grows (keeps the energy, avoids fireflies)
            float gl = clamp(fw * 4.0, 0.0, 1.0);
            float spec = pow(max(dot(R, sunDir), 0.0), mix(220.0, 40.0, gl));
            col += sunColor * spec * mix(6.0, 1.2, gl);
            gl_FragColor = vec4(col, mix(0.78, 0.97, fres));
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            #include <fog_fragment>
          }`,
      });
      this.waterMat = mat;
      if (t.water > -500) {
        const water = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000, 1, 1), mat);
        water.rotation.x = -Math.PI / 2; water.position.y = t.water;
        this.scene.add(water);
      }
      for (const r of rivers) this.scene.add(new THREE.Mesh(riverRibbon(r, t.water), mat));
    }

    // --------------------------------------------------------------- buildings
    _chooseBuildingSites(count) {
      const sites = [], t = this.terrain, rnd = this.rnd;
      let tries = 0;
      while (sites.length < count && tries++ < 400) {
        const a = rnd() * Math.PI * 2, r = 60 + rnd() * (sites.length < 3 ? 160 : 600);
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const h = t.rawHeight(x, z);
        if (h < t.water + 2.5) continue;
        if (t.riverDist && t.riverDist(x, z) < 50) continue; // not on a river bank or its floodplain
        const g = Math.abs(t.rawHeight(x + 8, z) - t.rawHeight(x - 8, z)) + Math.abs(t.rawHeight(x, z + 8) - t.rawHeight(x, z - 8));
        if (g > 4) continue;
        if (sites.some(s => Math.hypot(s.x - x, s.z - z) < 40)) continue;
        const barn = rnd() < 0.3;
        const w = barn ? 10 : 7 + rnd() * 2, d = barn ? 14 : 8 + rnd() * 3, hh = barn ? 5 : 3 + rnd() * 2.5;
        const rot = rnd() < 0.5 ? 0 : Math.PI / 2;
        const y = t.addFlatten(x, z, Math.max(w, d) * 0.8, Math.max(w, d) * 0.8 + 14);
        t.reserve(x, z, Math.max(w, d) + 6);
        sites.push({ x, z, y, w, d, h: hh, rot, barn, c: rnd() });
      }
      return sites;
    }

    _setupBuildings() {
      const parts = [];
      const wallCols = [0xe9e2d0, 0xd9cdb4, 0xc9c3b8, 0xf0ece2];
      for (const s of this.buildingSites) {
        const m = M(s.x, s.y, s.z, 1, 1, 1, s.rot);
        const wall = s.barn ? 0x8e2b22 : wallCols[Math.floor(s.c * wallCols.length)];
        const roof = s.barn ? 0x3e3a36 : (s.c > 0.5 ? 0x7a3d2c : 0x4b4f55);
        parts.push(part(new THREE.BoxGeometry(s.w, s.h + 0.6, s.d), wall, new THREE.Matrix4().multiplyMatrices(m, M(0, (s.h + 0.6) / 2 - 0.6, 0))));
        // roof prism
        const rr = s.w * 0.45;
        const prism = new THREE.CylinderGeometry(rr, rr, s.d + 0.8, 3, 1);
        prism.rotateX(-Math.PI / 2);
        const sx = (s.w / 2 + 0.5) / (0.866 * rr);
        parts.push(part(prism, roof, new THREE.Matrix4().multiplyMatrices(m, M(0, s.h + rr / 2, 0, sx, 1, 1))));
        // door + windows
        parts.push(part(new THREE.BoxGeometry(1.1, 2.1, 0.1), 0x4a3424, new THREE.Matrix4().multiplyMatrices(m, M(s.w * 0.2, 1.05, s.d / 2 + 0.04))));
        for (const wx of [-s.w * 0.25, s.w * 0.25 + 1.2]) {
          if (s.barn) break;
          parts.push(part(new THREE.BoxGeometry(1.1, 1.0, 0.1), 0x37495a, new THREE.Matrix4().multiplyMatrices(m, M(wx - 0.6, s.h * 0.6, s.d / 2 + 0.04))));
        }
        if (!s.barn) parts.push(part(new THREE.BoxGeometry(0.7, 1.6, 0.7), 0x6b5b50, new THREE.Matrix4().multiplyMatrices(m, M(s.w * 0.25, s.h + rr, -s.d * 0.2))));
        this._addBuildingColliders(s, rr);
      }
      if (!parts.length) return;
      const mesh = new THREE.Mesh(merge(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.scene.add(mesh);
    }

    /** Colliders matching the building mesh: wall box, gable roof (two slopes + gable ends) and chimney. */
    _addBuildingColliders(s, rr) {
      const rot = !!s.rot, V = THREE.Vector3;
      const hw = (rot ? s.d : s.w) / 2, hd = (rot ? s.w : s.d) / 2;
      // walls up to the eaves
      this.colliders.push({ min: new V(s.x - hw, s.y - 1, s.z - hd), max: new V(s.x + hw, s.y + s.h, s.z + hd) });
      // roof prism: eaves at h (half-width w/2 + 0.5 across the ridge), ridge at h + 1.5 rr, length d + 0.8
      const across = s.w / 2 + 0.5, along = (s.d + 0.8) / 2;
      this.roofs.push({ x: s.x, z: s.z, base: s.y + s.h, rise: rr * 1.5, across, along, rot });
      // chimney (local offset rotated like the mesh: x' = x cos + z sin, z' = -x sin + z cos)
      if (!s.barn) {
        const lx = s.w * 0.25, lz = -s.d * 0.2;
        const cx = s.x + (rot ? lz : lx), cz = s.z + (rot ? -lx : lz), cy = s.y + s.h + rr;
        this.colliders.push({ min: new V(cx - 0.35, cy - 0.8, cz - 0.35), max: new V(cx + 0.35, cy + 0.8, cz + 0.35) });
      }
    }

    /** Sphere vs. gable roof. Returns the scratch hit or null. */
    _collideRoof(r, pos, radius, hit) {
      const dx = pos.x - r.x, dz = pos.z - r.z;
      const u = r.rot ? -dz : dx, v = r.rot ? dx : dz;   // u: across the ridge, v: along it
      const au = Math.abs(u), av = Math.abs(v);
      if (au > r.across + radius || av > r.along + radius || pos.y < r.base - radius || pos.y > r.base + r.rise + radius) return null;
      const k = r.rise / r.across, n = Math.sqrt(1 + k * k);
      // signed distance to the sloped plane on this side (positive above the roof surface)
      const surf = r.base + r.rise * (1 - Math.min(au, r.across) / r.across);
      const dist = (pos.y - surf) / n;
      if (dist >= radius) return null;
      const slopeDepth = radius - dist;
      // alternative exits: past the gable end, or past the eave
      const endDepth = r.along + radius - av, eaveDepth = r.across + radius - au;
      hit.kind = 'building';
      const su = u < 0 ? -1 : 1, sv = v < 0 ? -1 : 1;
      let nu, nv, ny, depth;
      if (slopeDepth <= endDepth && slopeDepth <= eaveDepth) { nu = su * k / n; ny = 1 / n; nv = 0; depth = slopeDepth; }
      else if (endDepth <= eaveDepth) { nu = 0; ny = 0; nv = sv; depth = endDepth; }
      else { nu = su; ny = 0; nv = 0; depth = eaveDepth; }
      // back to world axes (inverse of u/v above)
      hit.nx = r.rot ? nv : nu; hit.nz = r.rot ? -nu : nv; hit.ny = ny; hit.depth = depth;
      return hit;
    }

    // --------------------------------------------------------------- pads, markers
    _setupPad(x, z, color, radius) {
      const pad = padMesh(color, radius);
      pad.position.set(x, this.terrain.heightAt(x, z) + 0.03, z);
      this.scene.add(pad);
      return pad;
    }
    /** A landing pad on the ground at (x, z); radius in metres (default: the H pad's 2.2 m). */
    addPad(x, z, color, radius) { return this._setupPad(x, z, color || '#30d0ff', radius); }

    _setupCones() {
      const geo = merge([
        part(new THREE.ConeGeometry(0.18, 0.5, 12), 0xff6a13, M(0, 0.27, 0)),
        part(new THREE.CylinderGeometry(0.12, 0.14, 0.07, 12), 0xf5f5f5, M(0, 0.25, 0)),
        part(new THREE.BoxGeometry(0.42, 0.03, 0.42), 0xff6a13, M(0, 0.015, 0)),
      ]);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2, r = 10;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const c = new THREE.Mesh(geo, mat);
        c.position.set(x, this.terrain.heightAt(x, z), z);
        c.castShadow = true;
        this.scene.add(c);
      }
    }

    // --------------------------------------------------------------- vegetation
    _setupVegetation() {
      const list = this.terrain.generateVegetation(this.quality);
      this.treeCount = list.length;
      this.vegetation = list;
      const chunk = 120, half = this.terrain.half;
      const byKey = new Map();
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
      // the crowns sway in the wind, each tree in its own time (more with height; the foot still)
      this._treeSway = { value: new THREE.Vector4(0, 0, 0, 0) }; // time, wind x, wind z (m/s)
      mat.customProgramCacheKey = () => 'trees';
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.qSway = this._treeSway;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform vec4 qSway;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            #ifdef USE_INSTANCING
            {
              float qPh = dot(instanceMatrix[3].xz, vec2(0.37, 0.53));
              float qB = max(position.y - 1.2, 0.0) * 0.12; qB *= qB;
              float qW = 0.06 + min(length(qSway.yz), 12.0) * 0.012;
              transformed.x += (sin(qSway.x * 1.3 + qPh) * qW + qSway.y * 0.006) * qB;
              transformed.z += (sin(qSway.x * 1.07 + qPh * 1.7) * qW + qSway.z * 0.006) * qB;
            }
            #endif`);
      };
      const geos = {}, farGeos = {}, detail = qualityOf(this.quality).treeDetail;
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      const col = new THREE.Color();
      for (const t of list) {
        const key = t.type + ':' + Math.floor((t.x + half) / chunk) + ':' + Math.floor((t.z + half) / chunk);
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(t);
        // collision grid
        const gk = treeCellKey(Math.floor(t.x / TREE_CELL), Math.floor(t.z / TREE_CELL));
        if (!this.treeGrid.has(gk)) this.treeGrid.set(gk, []);
        this.treeGrid.get(gk).push(t);
      }
      this.treeChunks = [];
      // Distant trees: one InstancedMesh per type per FAR_BLOCK (not per 120 m chunk: hundreds of
      // draw calls of ~5 trees each). Each chunk owns a range of its block's instances, shown
      // only while the chunk is in the far band (update() zeroes the range otherwise).
      const FAR_BLOCK = 600, blocks = new Map();
      for (const [key, arr] of byKey) {
        const [type, ci, cj] = key.split(':');
        const bk = type + ':' + Math.floor(+ci * chunk / FAR_BLOCK) + ':' + Math.floor(+cj * chunk / FAR_BLOCK);
        if (!blocks.has(bk)) blocks.set(bk, { type, n: 0, chunks: [] });
        const b = blocks.get(bk);
        b.chunks.push(key); b.n += arr.length;
      }
      const farOf = new Map(); // chunk key -> { block mesh, first instance }
      for (const b of blocks.values()) {
        if (!farGeos[b.type]) farGeos[b.type] = TREE_FAR_GEO[b.type]();
        const lo = new THREE.InstancedMesh(farGeos[b.type], mat, b.n);
        lo.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        lo.userData.full = null; // the instances' own matrices (filled below)
        let at = 0;
        for (const k of b.chunks) { farOf.set(k, { mesh: lo, start: at }); at += byKey.get(k).length; }
        lo.visible = false; lo.userData.shown = 0;
        this.scene.add(lo);
      }
      for (const [key, arr] of byKey) {
        const type = key.split(':')[0];
        if (!geos[type]) geos[type] = (detail && TREE_GEO_DETAIL[type] || TREE_GEO[type])();
        const im = new THREE.InstancedMesh(geos[type], mat, arr.length);
        let cx = 0, cz = 0;
        arr.forEach((t, i) => {
          q.setFromAxisAngle(up, t.rot); s.set(t.s, t.s * (0.85 + t.c * 0.3), t.s); p.set(t.x, t.y, t.z);
          m.compose(p, q, s); im.setMatrixAt(i, m);
          col.setRGB(0.8 + t.c * 0.35, 0.85 + ((t.c * 7.3) % 1) * 0.3, 0.8 + ((t.c * 3.1) % 1) * 0.2);
          im.setColorAt(i, col);
          cx += t.x; cz += t.z;
        });
        im.castShadow = type !== 'shrub';
        im.userData.type = type;
        im.computeBoundingSphere();
        // the distant version: this chunk's range in its block, same matrices and colours
        const far = farOf.get(key), lo = far.mesh;
        for (let i = 0; i < arr.length; i++) {
          im.getColorAt(i, col); lo.setColorAt(far.start + i, col);
        }
        im.userData.center = new THREE.Vector3(cx / arr.length, 0, cz / arr.length);
        im.userData.far = { mesh: lo, start: far.start, n: arr.length, on: true };
        im.visible = false;
        this.scene.add(im);
        this.treeChunks.push(im);
      }
      // every block starts with all its instances hidden (zero scale); update() shows the far ones
      const zero = new THREE.Matrix4().makeScale(0, 0, 0);
      for (const c of this.treeChunks) this._showFar(c, false, zero);
      // a block's bounds: of its chunks' trees (its instances are zero while hidden)
      const boxes = new Map(), tmp = new THREE.Box3();
      for (const c of this.treeChunks) {
        const b = c.userData.far.mesh;
        if (!boxes.has(b)) boxes.set(b, new THREE.Box3());
        boxes.get(b).union(c.boundingSphere.getBoundingBox(tmp));
      }
      for (const [b, box] of boxes) b.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      this._setupEdgeTrees(mat, col, zero);
    }

    /** The farthest trees (qualityOf().treeEdge, TREE_EDGE_GEO): every other tree of a chunk, in
     *  meshes per far block, shown for chunks past treeDist (as _showFar does). */
    _setupEdgeTrees(mat, col, zero) {
      const Q = qualityOf(this.quality);
      if (!(Q.treeEdge > Q.treeDist)) return;
      const blocks = new Map(), geos = {};
      for (const c of this.treeChunks) {
        const type = c.userData.type;
        if (!TREE_EDGE_GEO[type]) continue;
        const key = c.userData.far.mesh; // (the far blocks: one type each)
        if (!blocks.has(key)) blocks.set(key, { type, n: 0, chunks: [] });
        const b = blocks.get(key), n = Math.ceil(c.count / 2);
        b.chunks.push({ c, start: b.n, n }); b.n += n;
      }
      for (const [far, b] of blocks) {
        if (!geos[b.type]) geos[b.type] = TREE_EDGE_GEO[b.type]();
        const lo = new THREE.InstancedMesh(geos[b.type], mat, b.n);
        lo.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        lo.userData.shown = b.n; // (all, as made: each chunk's hidden next)
        for (const { c, start, n } of b.chunks) {
          const all = c.instanceMatrix.array, src = new Float32Array(n * 16);
          for (let i = 0; i < n; i++) {
            src.set(all.subarray(i * 32, i * 32 + 16), i * 16);
            c.getColorAt(i * 2, col); lo.setColorAt(start + i, col);
          }
          c.userData.edge = { mesh: lo, start, n, on: true, src };
          this._showTier(c.userData.edge, src, false, zero);
        }
        lo.boundingSphere = far.boundingSphere; // (the same trees' block)
        this.scene.add(lo);
      }
    }

    /** Shows / hides a chunk's trees in its far block (a hidden instance has zero scale). */
    _showFar(c, on, zero) { this._showTier(c.userData.far, c.instanceMatrix.array, on, zero); }

    /** Shows / hides a chunk's range f ({ mesh, start, n, on }) of a block mesh: its matrices from src. */
    _showTier(f, src, on, zero) {
      if (f.on === on) return;
      f.on = on;
      const dst = f.mesh.instanceMatrix.array;
      if (on) dst.set(src.subarray(0, f.n * 16), f.start * 16);
      else for (let i = 0; i < f.n; i++) zero.toArray(dst, (f.start + i) * 16);
      f.mesh.instanceMatrix.needsUpdate = true;
      f.mesh.userData.shown += on ? f.n : -f.n;
      f.mesh.visible = f.mesh.userData.shown > 0;
    }

    // --------------------------------------------------------------- per frame
    /** The shadow square's size for the height flown over the ground: 70 m either side low
     *  down (the shadow map's texels small: sharp), up to 250 m high up (where 70 m left the
     *  trees around without shadows). In steps, each kept until well past the next (no flicker
     *  of sharpness about a threshold). */
    _shadowReach(f) {
      const sh = this.sun.shadow;
      if (!this.sun.castShadow || !sh) return;
      const alt = f.y - this.terrain.heightAt(f.x, f.z);
      // up a step past its height; down one only 10 m under it
      let next = this._reach ?? 0;
      while (next < SHADOW_REACH.length - 1 && alt > SHADOW_REACH[next + 1].alt) next++;
      while (next > 0 && alt < SHADOW_REACH[next].alt - 10) next--;
      if (next === this._reach) return;
      this._reach = next;
      const r = SHADOW_REACH[next];
      const cam = sh.camera;
      cam.left = -r.half; cam.right = r.half; cam.top = r.half; cam.bottom = -r.half;
      cam.updateProjectionMatrix();
      this._texel = (cam.right - cam.left) / sh.mapSize.x;
    }

    update(dt, camPos, focus, wind) {
      this.time += dt;
      this.skyMat.uniforms.time.value = this.time;
      if (this.waterMat) this.waterMat.uniforms.time.value = this.time;
      this.sky.position.copy(camPos);
      if (this.tiles) this.terrain.updateTileLod(this.tiles, camPos);
      // shadow follows the drone, moved in whole shadow-map texels across the light (its camera's
      // right and up axes): edges then rasterise the same each frame instead of crawling
      const f = focus || camPos;
      this._shadowReach(f);
      if (!this._lx) {
        const L = this.lightDir;
        this._lx = new THREE.Vector3(0, 1, 0).cross(L); // the shadow camera's right...
        if (this._lx.lengthSq() < 1e-8) this._lx.set(1, 0, 0); // (a sun straight overhead)
        this._lx.normalize();
        this._ly = L.clone().cross(this._lx).normalize();           // ...and up (three.js lookAt, up = +y)
        this._t = new THREE.Vector3();
        const sh = this.sun.shadow;
        this._texel = sh && sh.mapSize.x ? (sh.camera.right - sh.camera.left) / sh.mapSize.x : 2;
      }
      const k = this._texel, u = Math.round(f.dot(this._lx) / k) * k, v = Math.round(f.dot(this._ly) / k) * k, w = f.dot(this.lightDir);
      const t = this._t.copy(this._lx).multiplyScalar(u).addScaledVector(this._ly, v).addScaledVector(this.lightDir, w);
      this.sun.target.position.copy(t);
      this.sun.position.copy(t).addScaledVector(this.lightDir, 400);
      if (this.rainMat) {
        const u = this.rainMat.uniforms;
        u.cam.value.copy(camPos); u.time.value = this.time;
        if (wind) u.fall.value.set(wind.x, -9, wind.z);
      }
      const maxD = qualityOf(this.quality).treeDist, edgeD = qualityOf(this.quality).treeEdge || 0;
      const zero = this._zeroM || (this._zeroM = new THREE.Matrix4().makeScale(0, 0, 0));
      for (const c of this.treeChunks) {
        const d = Math.hypot(c.userData.center.x - camPos.x, c.userData.center.z - camPos.z);
        c.visible = d < NEAR_TREES;
        this._showFar(c, d >= NEAR_TREES && d < maxD, zero); // (only a change costs anything)
        const e = c.userData.edge;
        if (e) this._showTier(e, e.src, d >= maxD && d < edgeD, zero);
      }
      if (this._treeSway) { const v = this._treeSway.value; v.x = this.time; if (wind) { v.y = wind.x; v.z = wind.z; } }
      if (this.fine) this.fine.follow(f);
      if (this.grass) this.grass.follow(f, this.time, wind);
      for (const o of this.dynamic) o.update(dt, this.time);
    }

    // --------------------------------------------------------------- collision
    // Returns null or {kind, nx, ny, nz, depth}
    /** Height of the highest surface (terrain, building wall top, roof, platform) below (x, y, z):
     *  what a downward-looking sensor would measure against. */
    surfaceBelow(x, y, z) {
      let h = this.terrain.heightAt(x, z);
      for (const b of this.colliders) {
        if (x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z && b.max.y <= y + 0.05 && b.max.y > h) h = b.max.y;
      }
      for (const g of this.colliderGroups) {
        if (x < g.min.x || x > g.max.x || z < g.min.z || z > g.max.z) continue;
        for (const b of g.list) {
          if (x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z && b.max.y <= y + 0.05 && b.max.y > h) h = b.max.y;
        }
      }
      for (const r of this.roofs) {
        const dx = x - r.x, dz = z - r.z;
        const au = Math.abs(r.rot ? -dz : dx), av = Math.abs(r.rot ? dx : dz);
        if (au > r.across || av > r.along) continue;
        const surf = r.base + r.rise * (1 - au / r.across);
        if (surf <= y + 0.05 && surf > h) h = surf;
      }
      // moving platforms (lessons' boats), a real map's buildings: objects that can say how high
      // their top is at (x, z) (the highest no higher than y)
      for (const c of this.custom) {
        const s = c.surfaceAt ? c.surfaceAt(x, z, y) : null;
        if (s != null && s <= y + 0.05 && s > h) h = s;
      }
      return h;
    }

    collide(pos, radius) {
      // every custom object, not the first that touches: a real map's houses come before its power
      // lines, and a drone grazing a roof must still catch in the wire over it. A wire wins (it
      // crashes), else the deepest contact (copied: some share world._hit)
      let best = null;
      for (const c of this.custom) {
        const h = c.collide(pos, radius);
        if (!h || (best && (best.kind === 'wire' || (h.kind !== 'wire' && h.depth <= best.depth)))) continue;
        best = Object.assign(this._best || (this._best = {}), h); // (made once)
        if (h.vx === undefined) { best.vx = undefined; best.vz = undefined; }
        best.custom = true; // (its top holds the drone by its feet: drone.js)
      }
      if (best) return best;
      const gx = Math.floor(pos.x / TREE_CELL), gz = Math.floor(pos.z / TREE_CELL);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const arr = this.treeGrid.get(treeCellKey(gx + i, gz + j));
        if (!arr) continue;
        for (const t of arr) {
          const sh = TREE_SHAPE[t.type], s = t.s;
          const dy = pos.y - t.y;
          if (dy < -radius || dy > sh.top * s * 1.05) continue;
          const dx = pos.x - t.x, dz = pos.z - t.z;
          const dh = Math.hypot(dx, dz);
          let allowed = sh.trunk * s;
          if (sh.cr > 0 && dy > sh.cb * s) {
            // in the canopy's height band the trunk is inside it; above the canopy there is none
            let c;
            if (sh.cone) c = sh.cr * s * (1 - (dy - sh.cb * s) / ((sh.top - sh.cb) * s));
            else {
              const ey = (dy - sh.cy * s) / (2.3 * s);
              c = 1 - ey * ey > 0 ? sh.cr * s * Math.sqrt(1 - ey * ey) : 0;
            }
            allowed = c > 0 ? Math.max(allowed, c) : 0;
          }
          if (dh < allowed + radius) {
            // out sideways (right on the axis: any side), unless the canopy's top is the nearer
            // way out: then up and out along its slope, as off a roof, so a drone coming down onto
            // a tree meets it instead of sinking through to the trunk
            const hDepth = allowed + radius - dh;
            let nx = dh > 1e-4 ? dx / dh : 1, nz = dh > 1e-4 ? dz / dh : 0, ny = 0, depth = hDepth;
            const R = sh.cr * s;
            if (R > 0 && dy > sh.cb * s && dh < R) {
              const top = sh.cone ? (sh.cb + (sh.top - sh.cb) * (1 - dh / R)) * s : sh.cy * s + 2.3 * s * Math.sqrt(1 - (dh / R) * (dh / R));
              const v = top + radius - dy; // how far up the canopy's surface is
              if (v <= 0) continue; // above the canopy here (over its tip): clear of it
              {
                // the surface near this point as the plane through both ways out: its normal and distance
                const L = Math.hypot(hDepth, v);
                nx *= v / L; nz *= v / L; ny = hDepth / L; depth = hDepth * v / L;
              }
            }
            const h = this._hit; // scratch: no allocation at 500 Hz
            h.kind = 'tree'; h.nx = nx; h.ny = ny; h.nz = nz; h.depth = depth;
            return h;
          }
        }
      }
      const hit = this._hit;
      if (this._boxHit(this.colliders, pos, radius, hit)) return hit;
      for (const g of this.colliderGroups) {
        if (pos.x < g.min.x - radius || pos.x > g.max.x + radius || pos.y < g.min.y - radius || pos.y > g.max.y + radius ||
            pos.z < g.min.z - radius || pos.z > g.max.z + radius) continue;
        if (this._boxHit(g.list, pos, radius, hit)) return hit;
      }
      for (const r of this.roofs) if (this._collideRoof(r, pos, radius, hit)) return hit;
      return null;
    }

    /** The first box of [list] the sphere (pos, radius) overlaps, pushed out along the axis of
     *  smallest penetration, written to [hit]; false if none. */
    _boxHit(list, pos, radius, hit) {
      for (const b of list) {
        // a centre above a wide box's top: the drone's contact points rest on it (solidTopAt)
        if (pos.y >= b.max.y && b.max.x - b.min.x > radius && b.max.z - b.min.z > radius) continue;
        if (pos.x > b.min.x - radius && pos.x < b.max.x + radius && pos.y > b.min.y - radius && pos.y < b.max.y + radius &&
            pos.z > b.min.z - radius && pos.z < b.max.z + radius) {
          // push out along the axis of smallest penetration (no allocation: runs at 500 Hz)
          let depth = pos.x - (b.min.x - radius), nx = -1, ny = 0, nz = 0, q;
          if ((q = b.max.x + radius - pos.x) < depth) { depth = q; nx = 1; }
          if ((q = pos.y - (b.min.y - radius)) < depth) { depth = q; nx = 0; ny = -1; }
          if ((q = b.max.y + radius - pos.y) < depth) { depth = q; nx = 0; ny = 1; }
          if ((q = pos.z - (b.min.z - radius)) < depth) { depth = q; nx = 0; ny = 0; nz = -1; }
          if ((q = b.max.z + radius - pos.z) < depth) { depth = q; nx = 0; ny = 0; nz = 1; }
          hit.kind = b.kind || 'building'; hit.nx = nx; hit.ny = ny; hit.nz = nz; hit.depth = depth;
          return true;
        }
      }
      return false;
    }

    /** The top of the highest box (building, rack, crate...) whose footprint holds (x, z) and whose
     *  top is at most [reach] above y while the box is not above the point: the surface a drone's
     *  contact point at (x, y, z) rests on (a real map's roof too). -Infinity if none. */
    solidTopAt(x, y, z, reach) {
      let h = World._topIn(this.colliders, x, y, z, reach, -Infinity);
      // a real map's buildings (their mesh: its top at x, z no more than reach above the point)
      for (const c of this.custom) {
        if (!c.solidTop) continue;
        const s = c.surfaceAt(x, z, y + reach - 0.05);
        if (s != null && s > h) h = s;
      }
      for (const g of this.colliderGroups) {
        if (x < g.min.x || x > g.max.x || z < g.min.z || z > g.max.z || y < g.min.y || y > g.max.y + reach) continue;
        h = World._topIn(g.list, x, y, z, reach, h);
      }
      return h;
    }

    static _topIn(list, x, y, z, reach, h) {
      for (const b of list) {
        if (x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z && b.min.y <= y && b.max.y <= y + reach && b.max.y > h) h = b.max.y;
      }
      return h;
    }

    addCollider(min, max, kind) { this.colliders.push({ min, max, kind }); }
  }

  window.QWorld = { riverRibbon, World, MAPS, part, merge, M, padMesh, TIMES, WEATHERS, detailData, GROUND_TYPES, GROUND_REFS, groundRefs };
})();
