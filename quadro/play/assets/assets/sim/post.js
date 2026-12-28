// Post-processing for the ultra quality (#424): the scene drawn into a high-range, multisampled
// target, then bloom from its bright parts (the sun, its glints), a slow automatic exposure, the
// same ACES tone mapping as without it, a light colour grade and lens ghosts, onto the screen;
// sun shafts (#450): the sky seen past the land near the sun, smeared toward it.
// Classic script: defines window.QPost.
(function () {
  'use strict';

  // the colour grade (#453), on a tone-mapped colour (0..1): saturation, an S curve, and the
  // shadows and the light each tinted (lift, gain); per time and weather (gradeFor). Here and in
  // the video feed's pass (feed.js: without this chain).
  const GRADE_GLSL = `uniform vec3 uLift, uGain; uniform vec2 uSatCon;
    vec3 qGrade(vec3 c) {
      c = clamp(c, 0.0, 1.0);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = clamp(mix(vec3(l), c, uSatCon.x), 0.0, 1.0);
      c = mix(c, c * c * (3.0 - 2.0 * c), uSatCon.y);
      return clamp(c * mix(uLift, uGain, smoothstep(0.05, 0.8, l)), 0.0, 1.0);
    }`;
  // per time: sat(uration), con(trast: the S curve's share), lift (the shadows' tint), gain (the light's)
  const GRADES = {
    morning: { sat: 1.05, con: 0.1, lift: [0.96, 0.99, 1.06], gain: [1.04, 1.0, 0.94] },
    noon: { sat: 1.06, con: 0.12, lift: [0.99, 1.0, 1.03], gain: [1.01, 1.0, 0.98] },
    sunset: { sat: 1.1, con: 0.14, lift: [0.92, 0.96, 1.1], gain: [1.08, 1.0, 0.88] },
    dusk: { sat: 0.94, con: 0.1, lift: [0.9, 0.95, 1.14], gain: [1.0, 0.98, 1.05] },
  };
  // per weather: saturation and contrast scaled, the tints drawn toward [tint] by [k]
  const WEATHER_GRADES = {
    clear: { sat: 1, con: 1, k: 0 },
    overcast: { sat: 0.85, con: 0.8, k: 0.6, lift: [0.97, 1.0, 1.04], gain: [0.98, 1.0, 1.02] },
    fog: { sat: 0.75, con: 0.5, k: 0.7, lift: [0.98, 1.0, 1.02], gain: [1.0, 1.0, 1.0] },
    rain: { sat: 0.8, con: 0.9, k: 0.7, lift: [0.95, 0.99, 1.06], gain: [0.97, 1.0, 1.03] },
    storm: { sat: 0.7, con: 1.0, k: 0.8, lift: [0.93, 0.98, 1.08], gain: [0.96, 1.0, 1.04] },
  };
  /** The grade for a flight's [time] and [weather] (world.js TIMES, WEATHERS; unknown ones: noon,
   *  clear): { sat, con, lift: [r, g, b], gain: [r, g, b] }. */
  function gradeFor(time, weather) {
    const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
    const t = own(GRADES, time) || GRADES.noon, w = own(WEATHER_GRADES, weather) || WEATHER_GRADES.clear;
    const mix = (a, b) => a.map((v, i) => (b ? v + (b[i] - v) * w.k : v));
    return { sat: t.sat * w.sat, con: t.con * w.con, lift: mix(t.lift, w.lift), gain: mix(t.gain, w.gain) };
  }
  /** Sets the grade's uniforms ({ uLift, uGain, uSatCon }) to [g] (gradeFor). */
  function setGrade(u, g) {
    u.uLift.value.set(g.lift[0], g.lift[1], g.lift[2]); u.uGain.value.set(g.gain[0], g.gain[1], g.gain[2]);
    u.uSatCon.value.set(g.sat, g.con);
  }

  const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  // the scene's brightness as a log (for the exposure: its mean over the frame, by mipmaps)
  const LUM = `uniform sampler2D tScene; varying vec2 vUv;
    void main(){ vec3 c = texture2D(tScene, vUv).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor = vec4(log(max(l, 1e-4)), 0.0, 0.0, 1.0); }`;
  // the exposure, eased toward the one the frame's mean asks for (one texel, kept frame to frame)
  const EXPOSE = `uniform sampler2D tLum, tPrev; uniform float uRate, uRef, uLod; varying vec2 vUv;
    void main(){
      float mean = exp(textureLod(tLum, vec2(0.5), uLod).r);
      // gently: half of the full correction, and within a stop and a half either way (uRef: a
      // daylight frame's mean, measured: such a frame stays at 1, as without the chain)
      float want = clamp(pow(uRef / max(mean, 1e-4), 0.5), 0.55, 1.6);
      float prev = texture2D(tPrev, vec2(0.5)).r;
      gl_FragColor = vec4(prev > 0.0 ? mix(prev, want, uRate) : want, 0.0, 0.0, 1.0); }`;
  // bloom: the bright part (a soft knee over the threshold), then down and up a chain of halves
  const BRIGHT = `uniform sampler2D tScene; uniform sampler2D tExp; uniform float uThreshold; uniform vec2 uTexel; varying vec2 vUv;
    void main(){
      vec3 c = vec3(0.0);
      c += texture2D(tScene, vUv + uTexel * vec2(-1.0, -1.0)).rgb; c += texture2D(tScene, vUv + uTexel * vec2(1.0, -1.0)).rgb;
      c += texture2D(tScene, vUv + uTexel * vec2(-1.0, 1.0)).rgb; c += texture2D(tScene, vUv + uTexel * vec2(1.0, 1.0)).rgb;
      c *= 0.25 * texture2D(tExp, vec2(0.5)).r;
      float l = max(c.r, max(c.g, c.b)), k = uThreshold * 0.5;
      float s = clamp(l - uThreshold + k, 0.0, 2.0 * k); s = s * s / (4.0 * k + 1e-4);
      gl_FragColor = vec4(c * max(s, l - uThreshold) / max(l, 1e-4), 1.0); }`;
  const DOWN = `uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
      c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb; c += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
      c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb; c += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
      gl_FragColor = vec4(c / 8.0, 1.0); }`;
  const UP = `uniform sampler2D tSrc, tBase; uniform vec2 uTexel; varying vec2 vUv;
    void main(){
      vec3 c = vec3(0.0);
      c += texture2D(tSrc, vUv + uTexel * vec2(-2.0, 0.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(2.0, 0.0)).rgb;
      c += texture2D(tSrc, vUv + uTexel * vec2(0.0, -2.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.0, 2.0)).rgb;
      c += (texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
          + texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb) * 2.0;
      gl_FragColor = vec4(c / 12.0 + texture2D(tBase, vUv).rgb, 1.0); }`;
  // onto the screen: exposure, bloom, ghosts; ACES as three.js's (its exposure: the renderer's);
  // the grade (GRADE_GLSL), a faint vignette; the output colour space
  const FINAL = `uniform sampler2D tScene, tBloom, tExp, tShaft; uniform float uBloom, uGhost; uniform vec3 uShaft; varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    ${GRADE_GLSL}
    vec3 ghost(sampler2D t, vec2 uv){ vec2 e = smoothstep(0.0, 0.2, uv) * smoothstep(1.0, 0.8, uv); return texture2D(t, uv).rgb * e.x * e.y; }
    void main(){
      vec3 c = texture2D(tScene, vUv).rgb * texture2D(tExp, vec2(0.5)).r;
      c += texture2D(tBloom, vUv).rgb * uBloom;
      // lens ghosts: the bright parts mirrored through the centre, smaller and tinted
      // (each faded toward the screen's edges: past them a tap reads the edge's texels, and a bright
      // sky there drew a hard-rimmed disc)
      vec2 g = vec2(0.5) - vUv;
      c += (ghost(tBloom, vUv + g * 0.7) * vec3(0.5, 0.7, 1.0) + ghost(tBloom, vUv + g * 1.4) * vec3(1.0, 0.8, 0.5)
          + ghost(tBloom, vUv + g * 1.85) * vec3(0.7, 1.0, 0.7)) * uGhost;
      c += texture2D(tShaft, vUv).rgb * uShaft;
      c = qGrade(ACESFilmicToneMapping(c));
      vec2 v = vUv - 0.5; c *= 1.0 - 0.18 * dot(v, v);
      gl_FragColor = linearToOutputTexel(vec4(clamp(c, 0.0, 1.0), 1.0)); }`;

  // sun shafts (#450): where the sky shows (nothing drew depth there: the dome writes none) near
  // the sun, its light; then smeared toward the sun's place on the screen in three passes of
  // finer steps (12, then 144, then 1728 to the way), each tap a little weaker
  const SHAFT_MASK = `uniform sampler2D tScene, tDepth, tExp; uniform vec2 uSun; uniform float uAspect; varying vec2 vUv;
    void main(){
      float sky = step(0.99999, texture2D(tDepth, vUv).r);
      vec2 d = (vUv - uSun) * vec2(uAspect, 1.0);
      vec3 c = min(texture2D(tScene, vUv).rgb * texture2D(tExp, vec2(0.5)).r, vec3(2.5));
      gl_FragColor = vec4(c * sky * exp(-dot(d, d) * 14.0), 1.0); }`;
  const SHAFT_BLUR = `uniform sampler2D tSrc; uniform vec2 uSun; uniform float uLen; varying vec2 vUv;
    void main(){
      vec2 step = (uSun - vUv) * uLen, uv = vUv;
      vec3 s = vec3(0.0); float w = 0.0, k = 1.0;
      for (int i = 0; i < 12; i++) { s += texture2D(tSrc, uv).rgb * k; w += k; k *= 0.9; uv += step; }
      gl_FragColor = vec4(s / w, 1.0); }`;

  const LEVELS = 5;

  /** How strong the sun shafts are (#450) for an atmosphere (world.js _atmosphere) and its sun:
   *  strongest with a low sun in clear air; none under thick cloud, in rain or with the sun down. */
  function shaftStrength(a, sunDir) {
    const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    const y = sunDir.y;
    return 0.32 * (1 - sm(0.55, 0.9, a.cover || 0)) * (1 - Math.min(1, (a.rain || 0) * 2)) * sm(-0.03, 0.03, y) * (0.5 + 0.5 * (1 - sm(0.1, 0.7, y)));
  }

  /** The post chain for [renderer] (three.js). render() draws the scene through it to the screen
   *  (or the renderer's present target); setSize() follows the drawing buffer. [opts.bloom]:
   *  false - no bloom nor lens ghosts (their passes skipped; #454). [opts.samples]: the scene
   *  target's multisampling (default 4; main.js: none on a tile-based GPU, #492). */
  function create(THREE, renderer, opts) {
    const bloomOn = !opts || opts.bloom !== false, samples = opts && opts.samples != null ? opts.samples : 4;
    // drawing into half floats needs an extension even on WebGL2; without it the frames would be
    // black, so no chain at all (main.js draws straight to the screen then)
    const ext = renderer.extensions;
    if (!(ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'))) throw new Error('post: no float render targets');
    const half = { type: THREE.HalfFloatType, depthBuffer: false };
    // (its depth kept for the sun shafts' sky mask)
    const scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples, depthTexture: new THREE.DepthTexture(4, 4) });
    const lum = new THREE.WebGLRenderTarget(64, 64, Object.assign({ generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }, half));
    const exp = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, Object.assign({ minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }, half)));
    const down = [], up = [];
    for (let i = 0; i < LEVELS; i++) { down.push(new THREE.WebGLRenderTarget(4, 4, half)); up.push(new THREE.WebGLRenderTarget(4, 4, half)); }
    const shaft = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, half)); // (a quarter of the screen's size)
    const mat = (fs, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
    const M = {
      lum: mat(LUM, { tScene: { value: null } }),
      expose: mat(EXPOSE, { tLum: { value: lum.texture }, tPrev: { value: null }, uRate: { value: 1 }, uRef: { value: 0.2 }, uLod: { value: 6 } }),
      bright: mat(BRIGHT, { tScene: { value: null }, tExp: { value: null }, uThreshold: { value: 1.0 }, uTexel: { value: new THREE.Vector2() } }),
      down: mat(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }),
      up: mat(UP, { tSrc: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() } }),
      final: mat(FINAL, { tScene: { value: null }, tBloom: { value: null }, tExp: { value: null }, tShaft: { value: null }, uBloom: { value: 0.35 }, uGhost: { value: 0.015 }, uShaft: { value: new THREE.Vector3() },
        uLift: { value: new THREE.Vector3(1, 1, 1) }, uGain: { value: new THREE.Vector3(1, 1, 1) }, uSatCon: { value: new THREE.Vector2(1.06, 0.12) } }),
      shaftMask: mat(SHAFT_MASK, { tScene: { value: null }, tDepth: { value: scene.depthTexture }, tExp: { value: null }, uSun: { value: new THREE.Vector2() }, uAspect: { value: 1 } }),
      shaftBlur: mat(SHAFT_BLUR, { tSrc: { value: null }, uSun: { value: new THREE.Vector2() }, uLen: { value: 1 } }),
    };
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), M.final);
    quad.frustumCulled = false;
    const qScene = new THREE.Scene(); qScene.add(quad);
    const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    let flip = 0, first = true;
    const bloomK = M.final.uniforms.uBloom.value, ghostK = M.final.uniforms.uGhost.value;
    const SHAFT_LENS = [1 / 12, 1 / 144, 1 / 1728]; // (the blur's three steps; not made each frame, #469)
    const sunAt = new THREE.Vector3(), camDir = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
    const pass = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qScene, qCam); };

    // the scene's (multisampled) and a bloom target, drawn into once: complete, or no chain
    {
      const gl = renderer.getContext(), was = renderer.getRenderTarget();
      try {
        for (const t of [scene, down[0]]) {
          renderer.setRenderTarget(t); renderer.clear();
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('post: render target incomplete');
        }
      } catch (e) {
        renderer.setRenderTarget(was);
        for (const t of [scene, lum, ...exp, ...down, ...up, ...shaft]) t.dispose();
        throw e;
      }
      renderer.setRenderTarget(was);
    }
    return {
      scene,
      /** The passes' uniforms (uBloom, uGhost, uThreshold, uRef...): for tuning by hand. */
      uniforms: { bloom: M.final.uniforms, bright: M.bright.uniforms, expose: M.expose.uniforms, shaft: M.shaftMask.uniforms },
      /** The colour grade (gradeFor's). */
      setGrade(g) { setGrade(M.final.uniforms, g); },
      /** The drawing buffer's size (px). */
      setSize(w, h) {
        w = Math.max(4, Math.floor(w)); h = Math.max(4, Math.floor(h));
        scene.setSize(w, h);
        let bw = w, bh = h;
        for (let i = 0; i < LEVELS; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); down[i].setSize(bw, bh); up[i].setSize(bw, bh); }
        for (const t of shaft) t.setSize(Math.max(2, w >> 2), Math.max(2, h >> 2));
      },
      /** Draws [s] from [camera] through the chain; [dt]: seconds since the last frame (the exposure's pace);
       *  [sun]: { dir (world, to the sun), color (THREE.Color), strength (0: no shafts) }. */
      render(s, camera, dt, sun) {
        const target = renderer.getRenderTarget();
        renderer.setRenderTarget(scene); renderer.clear(); renderer.render(s, camera);
        // exposure: the frame's mean brightness, eased (half the way in ~1.5 s; at once the first frame)
        M.lum.uniforms.tScene.value = scene.texture; pass(M.lum, lum);
        const prev = exp[flip], next = exp[1 - flip];
        // (the first frame: all the way, whatever the old texel holds)
        M.expose.uniforms.uRate.value = first ? 1 : 1 - Math.exp(-Math.max(0, Math.min(dt, 0.5)) / 2.2);
        M.expose.uniforms.tPrev.value = prev.texture;
        pass(M.expose, next);
        flip = 1 - flip; first = false;
        const f = M.final.uniforms;
        f.tScene.value = scene.texture; f.tExp.value = next.texture;
        // bloom (none: its passes skipped, no ghosts)
        let src = null;
        if (bloomOn) {
          const b = M.bright.uniforms;
          b.tScene.value = scene.texture; b.tExp.value = next.texture; b.uTexel.value.set(0.5 / scene.width, 0.5 / scene.height);
          pass(M.bright, down[0]);
          for (let i = 1; i < LEVELS; i++) {
            M.down.uniforms.tSrc.value = down[i - 1].texture; M.down.uniforms.uTexel.value.set(1 / down[i - 1].width, 1 / down[i - 1].height);
            pass(M.down, down[i]);
          }
          src = down[LEVELS - 1];
          for (let i = LEVELS - 2; i >= 0; i--) {
            const u = M.up.uniforms;
            u.tSrc.value = src.texture; u.tBase.value = down[i].texture; u.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
            pass(M.up, up[i]); src = up[i];
          }
        }
        f.tBloom.value = src ? src.texture : lum.texture;
        f.uBloom.value = bloomOn ? bloomK : 0; f.uGhost.value = bloomOn ? ghostK : 0;
        // sun shafts: only with the sun ahead (on the screen or just off it)
        camera.getWorldDirection(camDir);
        const ahead = sun && sun.strength > 0 ? Math.min(1, Math.max(0, (camDir.dot(sun.dir) - 0.1) / 0.3)) : 0;
        if (ahead > 0) {
          sunAt.copy(camera.position).addScaledVector(sun.dir, 1000).project(camera);
          const sx = sunAt.x * 0.5 + 0.5, sy = sunAt.y * 0.5 + 0.5;
          // (fading as the sun leaves the screen: its shafts would stream in from nowhere)
          const off = Math.max(Math.abs(sunAt.x), Math.abs(sunAt.y));
          const k = ahead * Math.min(1, Math.max(0, (1.6 - off) / 0.6)) * sun.strength;
          if (k > 0) {
            const m = M.shaftMask.uniforms;
            m.tScene.value = scene.texture; m.tExp.value = next.texture; m.uSun.value.set(sx, sy); m.uAspect.value = scene.width / scene.height;
            pass(M.shaftMask, shaft[0]);
            const b2 = M.shaftBlur.uniforms; b2.uSun.value.set(sx, sy);
            let a = 0;
            for (const len of SHAFT_LENS) { b2.tSrc.value = shaft[a].texture; b2.uLen.value = len; pass(M.shaftBlur, shaft[1 - a]); a = 1 - a; }
            f.tShaft.value = shaft[a].texture;
            // (the sky's own colour, warm near a low sun already: only a little of the sun's on top)
            const l = Math.max(1e-4, 0.2126 * sun.color.r + 0.7152 * sun.color.g + 0.0722 * sun.color.b);
            f.uShaft.value.set(sun.color.r / l, sun.color.g / l, sun.color.b / l).lerp(ONE, 0.7).multiplyScalar(k);
          } else f.uShaft.value.set(0, 0, 0);
        } else f.uShaft.value.set(0, 0, 0);
        if (!f.tShaft.value) f.tShaft.value = shaft[0].texture;
        pass(M.final, target);
      },
      /** The present exposure (reads one texel back from the GPU: for the debug readout only). */
      exposure() {
        const px = new Uint16Array(4);
        try { renderer.readRenderTargetPixels(exp[flip], 0, 0, 1, 1, px); } catch (e) { return NaN; }
        return THREE.DataUtils.fromHalfFloat(px[0]);
      },
      dispose() {
        for (const t of [scene, lum, ...exp, ...down, ...up, ...shaft]) t.dispose();
        for (const m of Object.values(M)) m.dispose();
        quad.geometry.dispose();
      },
    };
  }

  window.QPost = { create, LEVELS, shaftStrength, gradeFor, setGrade, GRADE_GLSL };
})();
