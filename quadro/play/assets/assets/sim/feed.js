// The FPV video feed (#447): what a real FPV camera and its radio link make of the picture. The
// scene is drawn into a target, a little wider than the view; one full-screen pass then makes it
// the feed's picture:
//  - the lens: wide FPV lenses bow straight lines (barrel distortion, the corners kept, the middle
//    a little larger), fringe colours at the edges and darken the corners;
//  - the sensor: its rows are read top to bottom (rolling shutter: a fast roll skews the picture)
//    over a short exposure (motion blur), both from the camera's turn rate;
//  - the link: analog fades into snow, torn lines and grey; digital breaks into blocks.
// Classic script: defines window.QFeed.
(function () {
  'use strict';

  const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  // the colour grade's GLSL (post.js, loaded first; on its own, as tests load it: none)
  const GRADE = (window.QPost && window.QPost.GRADE_GLSL) || 'uniform vec3 uLift, uGain; uniform vec2 uSatCon; vec3 qGrade(vec3 c) { return c; }';
  const FRAG = `
    uniform sampler2D tSrc;
    uniform vec2 uTan, uOutTan;  // half-view tangents (x, y): the drawn frame's, the feed's
    uniform float uBarrel, uFringe, uVignette;
    uniform vec3 uW;             // the camera's turn rate in its own frame (rad/s)
    uniform float uReadout, uShutter; // s: the sensor's top-to-bottom read, its exposure
    uniform float uTime, uSnow, uTear, uColour, uBlock, uSoft, uBlack;
    uniform vec2 uRes;
    varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    ${GRADE}
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    // v turned by the rotation vector a (Rodrigues)
    vec3 turn(vec3 v, vec3 a) {
      float t = length(a);
      if (t < 1e-6) return v;
      vec3 k = a / t; float c = cos(t), s = sin(t);
      return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
    }
    vec2 toSrc(vec3 d) { return (d.xy / -d.z) / uTan * 0.5 + 0.5; }
    vec3 fetch(vec2 uv) { return texture2D(tSrc, clamp(uv, vec2(0.0), vec2(1.0))).rgb; }
    void main() {
      vec2 uv = vUv;
      // analog: torn lines (a row slips sideways) as the signal weakens
      if (uTear > 0.0) {
        float row = floor(uv.y * uRes.y / 2.0), fr = floor(uTime * 30.0);
        float tear = step(1.0 - uTear * 0.35, hash(vec2(floor(row / 6.0), fr)));
        uv.x += tear * (hash(vec2(row, fr)) - 0.5) * 0.06 * uTear;
      }
      // digital: the picture in blocks (whole 16 px squares, some of them stale)
      if (uBlock > 0.0) {
        vec2 cell = floor(uv * uRes / 16.0);
        float b = step(1.0 - uBlock, hash(cell + floor(uTime * 12.0) * 0.37));
        uv = mix(uv, (cell + 0.5) * 16.0 / uRes, b);
      }
      vec2 q = uv * 2.0 - 1.0;
      // the lens: from the feed's point to a ray (corners where they were; |q| = sqrt 2 there)
      float r2 = dot(q, q) * 0.5;
      vec2 p = q * uOutTan * (1.0 - uBarrel + uBarrel * r2);
      vec3 d = normalize(vec3(p, -1.0));
      // the sensor: this row was read (0.5 - y) * readout from the frame's middle; the exposure
      // ends there. The camera then pointed where its turn rate says.
      float row = (0.5 - uv.y) * uReadout;
      vec3 c = vec3(0.0);
      // (the samples spread over the exposure, each pixel's offset by a random part of a step: grain,
      // not as many ghosts as samples)
      if (uShutter <= 0.0 && uReadout <= 0.0) c = fetch(toSrc(d)); // (plain: one look)
      else {
        float jit = hash(floor(vUv * uRes) + fract(uTime * 7.0) * 113.0);
        for (int i = 0; i < TAPS; i++) {
          float tau = row - uShutter * (float(i) + jit) / float(TAPS);
          c += fetch(toSrc(turn(d, uW * tau)));
        }
        c /= float(TAPS);
      }
      // digital: a starved bitrate softens the picture (uSoft px)
      if (uSoft > 0.0) {
        vec2 s0 = toSrc(turn(d, uW * row)), e = uSoft / uRes;
        c = mix(c, 0.25 * (fetch(s0 + e) + fetch(s0 - e) + fetch(s0 + vec2(e.x, -e.y)) + fetch(s0 - vec2(e.x, -e.y))), 0.8);
      }
      // colour fringes toward the edges (red a little out, blue a little in)
      if (uFringe > 0.0) {
        vec2 s0 = toSrc(turn(d, uW * row));
        vec2 off = (s0 - 0.5) * uFringe * r2;
        c.r += fetch(s0 + off).r - fetch(s0).r;
        c.b += fetch(s0 - off).b - fetch(s0).b;
      }
      #ifdef TONEMAP
        // (no post chain: the grade here; with it, the chain's already in the picture)
        c = qGrade(ACESFilmicToneMapping(c));
      #endif
      c = clamp(c, 0.0, 1.0);
      // the lens's darker corners
      c *= 1.0 - uVignette * r2 * r2;
      // analog: colour goes, snow and faint lines come, as the signal fades
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uColour);
      if (uSnow > 0.0) {
        float n = hash(floor(vUv * uRes / 1.5) + fract(uTime) * 917.0);
        float line = 0.92 + 0.08 * sin(vUv.y * uRes.y * 1.5);
        c = mix(c * mix(1.0, line, min(1.0, uSnow * 3.0)), vec3(n), clamp(uSnow * (0.4 + 0.6 * n), 0.0, 1.0));
      }
      c *= 1.0 - uBlack;
      gl_FragColor = linearToOutputTexel(vec4(c, 1.0));
    }`;

  /** The feed's settings per kind: [latency] s, the sensor's [readout] and [shutter] s. */
  const KINDS = {
    digital: { latency: 0.025, readout: 0.008, shutter: 0.002, fringe: 0.004, vignette: 0.22 },
    analog: { latency: 0.004, readout: 0.014, shutter: 0.003, fringe: 0.008, vignette: 0.3 },
  };
  /** No lens, no sensor (the chase and line-of-sight views through the pass). */
  const PLAIN = { latency: 0, readout: 0, shutter: 0, fringe: 0, vignette: 0 };
  // the frame is drawn this much wider than the feed shows (tangent): room for the skew and the blur
  const OVERSCAN = 1.06;

  /** How strongly a lens [fovV] (deg, vertical) wide bows lines: none at 70 deg and under, the
   *  most (0.22: the middle 1.28x larger) from 110 deg (an FPV fisheye). */
  function barrelFor(fovV) { return 0.22 * Math.min(1, Math.max(0, (fovV - 70) / 40)); }

  /** What the link does to the picture at quality [q] (0..1) for feed [kind]. */
  function linkLook(kind, q) {
    const s = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    if (kind === 'analog') {
      const w = 1 - q;
      return { snow: Math.pow(w, 1.6) * 0.95, tear: s(0.25, 0.85, w), colour: s(0.15, 0.6, q), block: 0, soft: 0, black: 0, freeze: false };
    }
    // digital: soft, then blocks, then a frozen picture, then nothing
    return { snow: 0, tear: 0, colour: 1, soft: 2.5 * s(0.7, 0.35, q), block: 0.6 * s(0.5, 0.15, q), freeze: q < 0.2, black: s(0.12, 0.04, q) };
  }

  /** The pass for [renderer] (three.js); [opts.taps]: exposure samples (1: no motion blur),
   *  [opts.samples]: the drawn frame's multisampling. Throws where the frame can't be drawn in
   *  half floats (the feed is then off: main.js draws as before). */
  function create(THREE, renderer, opts) {
    const o = Object.assign({ taps: 4, samples: 0 }, opts);
    const ext = renderer.extensions;
    if (!(ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'))) throw new Error('feed: no float render targets');
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: o.samples });
    const uniforms = {
      tSrc: { value: target.texture }, uTan: { value: new THREE.Vector2(1, 1) }, uOutTan: { value: new THREE.Vector2(1, 1) },
      uBarrel: { value: 0 }, uFringe: { value: 0 }, uVignette: { value: 0 }, uW: { value: new THREE.Vector3() },
      uReadout: { value: 0 }, uShutter: { value: 0 }, uTime: { value: 0 }, uSnow: { value: 0 }, uTear: { value: 0 },
      uColour: { value: 1 }, uBlock: { value: 0 }, uSoft: { value: 0 }, uBlack: { value: 0 }, uRes: { value: new THREE.Vector2(4, 4) },
      uLift: { value: new THREE.Vector3(1, 1, 1) }, uGain: { value: new THREE.Vector3(1, 1, 1) }, uSatCon: { value: new THREE.Vector2(1, 0) },
    };
    const mat = (tonemap) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms, depthTest: false, depthWrite: false, toneMapped: false,
      defines: Object.assign({ TAPS: Math.max(1, Math.round(o.taps)) }, tonemap ? { TONEMAP: '' } : {}),
    });
    const M = { hdr: mat(true), ldr: mat(false) };
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), M.hdr);
    quad.frustumCulled = false;
    const qScene = new THREE.Scene(); qScene.add(quad);
    const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    return {
      target, uniforms,
      /** The colour grade (post.js gradeFor's), applied without the post chain. */
      setGrade(g) { if (window.QPost) window.QPost.setGrade(uniforms, g); },
      setSize(w, h) {
        w = Math.max(4, Math.floor(w)); h = Math.max(4, Math.floor(h));
        target.setSize(w, h); uniforms.uRes.value.set(w, h);
      },
      /** The view [camera] is widened by OVERSCAN for drawing into [target]; this puts it back. */
      widen(camera) {
        const fov = camera.fov;
        camera.fov = 2 * Math.atan(Math.tan(fov * Math.PI / 360) * OVERSCAN) * 180 / Math.PI;
        camera.updateProjectionMatrix();
        uniforms.uOutTan.value.set(Math.tan(fov * Math.PI / 360) * camera.aspect, Math.tan(fov * Math.PI / 360));
        uniforms.uTan.value.copy(uniforms.uOutTan.value).multiplyScalar(OVERSCAN);
        return () => { camera.fov = fov; camera.updateProjectionMatrix(); };
      },
      /** [target] onto [out] (null: the screen) as the feed; [hdr]: the target holds the scene
       *  before tone mapping (no post chain), else after. */
      render(out, hdr) {
        quad.material = hdr ? M.hdr : M.ldr;
        renderer.setRenderTarget(out); renderer.render(qScene, qCam);
      },
      /** Compiles the pass's programs (at load: not on the first frame it draws). */
      compile() { for (const m of [M.hdr, M.ldr]) { quad.material = m; renderer.compile(qScene, qCam); } },
      dispose() { target.dispose(); M.hdr.dispose(); M.ldr.dispose(); quad.geometry.dispose(); },
    };
  }

  window.QFeed = { create, KINDS, PLAIN, OVERSCAN, barrelFor, linkLook };
})();
