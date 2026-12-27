// Post-processing for the ultra quality (#424): the scene drawn into a high-range, multisampled
// target, then bloom from its bright parts (the sun, its glints), a slow automatic exposure, the
// same ACES tone mapping as without it, a light colour grade and lens ghosts, onto the screen.
// Classic script: defines window.QPost.
(function () {
  'use strict';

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
  // a light grade (a touch of contrast and colour, a faint vignette); the output colour space
  const FINAL = `uniform sampler2D tScene, tBloom, tExp; uniform float uBloom, uGhost; varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    void main(){
      vec3 c = texture2D(tScene, vUv).rgb * texture2D(tExp, vec2(0.5)).r;
      c += texture2D(tBloom, vUv).rgb * uBloom;
      // lens ghosts: the bright parts mirrored through the centre, smaller and tinted
      vec2 g = vec2(0.5) - vUv;
      c += (texture2D(tBloom, vUv + g * 0.7).rgb * vec3(0.5, 0.7, 1.0) + texture2D(tBloom, vUv + g * 1.4).rgb * vec3(1.0, 0.8, 0.5)
          + texture2D(tBloom, vUv + g * 1.85).rgb * vec3(0.7, 1.0, 0.7)) * uGhost;
      c = ACESFilmicToneMapping(c);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.06);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.12);
      vec2 v = vUv - 0.5; c *= 1.0 - 0.18 * dot(v, v);
      gl_FragColor = linearToOutputTexel(vec4(clamp(c, 0.0, 1.0), 1.0)); }`;

  const LEVELS = 5;

  /** The post chain for [renderer] (three.js). render() draws the scene through it to the screen
   *  (or the renderer's present target); setSize() follows the drawing buffer. */
  function create(THREE, renderer) {
    // drawing into half floats needs an extension even on WebGL2; without it the frames would be
    // black, so no chain at all (main.js draws straight to the screen then)
    const ext = renderer.extensions;
    if (!(ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'))) throw new Error('post: no float render targets');
    const half = { type: THREE.HalfFloatType, depthBuffer: false };
    const scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    const lum = new THREE.WebGLRenderTarget(64, 64, Object.assign({ generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }, half));
    const exp = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, Object.assign({ minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }, half)));
    const down = [], up = [];
    for (let i = 0; i < LEVELS; i++) { down.push(new THREE.WebGLRenderTarget(4, 4, half)); up.push(new THREE.WebGLRenderTarget(4, 4, half)); }
    const mat = (fs, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
    const M = {
      lum: mat(LUM, { tScene: { value: null } }),
      expose: mat(EXPOSE, { tLum: { value: lum.texture }, tPrev: { value: null }, uRate: { value: 1 }, uRef: { value: 0.2 }, uLod: { value: 6 } }),
      bright: mat(BRIGHT, { tScene: { value: null }, tExp: { value: null }, uThreshold: { value: 1.0 }, uTexel: { value: new THREE.Vector2() } }),
      down: mat(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }),
      up: mat(UP, { tSrc: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() } }),
      final: mat(FINAL, { tScene: { value: null }, tBloom: { value: null }, tExp: { value: null }, uBloom: { value: 0.35 }, uGhost: { value: 0.03 } }),
    };
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), M.final);
    quad.frustumCulled = false;
    const qScene = new THREE.Scene(); qScene.add(quad);
    const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    let flip = 0, first = true;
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
        for (const t of [scene, lum, ...exp, ...down, ...up]) t.dispose();
        throw e;
      }
      renderer.setRenderTarget(was);
    }
    return {
      scene,
      /** The passes' uniforms (uBloom, uGhost, uThreshold, uRef...): for tuning by hand. */
      uniforms: { bloom: M.final.uniforms, bright: M.bright.uniforms, expose: M.expose.uniforms },
      /** The drawing buffer's size (px). */
      setSize(w, h) {
        w = Math.max(4, Math.floor(w)); h = Math.max(4, Math.floor(h));
        scene.setSize(w, h);
        let bw = w, bh = h;
        for (let i = 0; i < LEVELS; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); down[i].setSize(bw, bh); up[i].setSize(bw, bh); }
      },
      /** Draws [s] from [camera] through the chain; [dt]: seconds since the last frame (the exposure's pace). */
      render(s, camera, dt) {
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
        // bloom
        const b = M.bright.uniforms;
        b.tScene.value = scene.texture; b.tExp.value = next.texture; b.uTexel.value.set(0.5 / scene.width, 0.5 / scene.height);
        pass(M.bright, down[0]);
        for (let i = 1; i < LEVELS; i++) {
          M.down.uniforms.tSrc.value = down[i - 1].texture; M.down.uniforms.uTexel.value.set(1 / down[i - 1].width, 1 / down[i - 1].height);
          pass(M.down, down[i]);
        }
        let src = down[LEVELS - 1];
        for (let i = LEVELS - 2; i >= 0; i--) {
          const u = M.up.uniforms;
          u.tSrc.value = src.texture; u.tBase.value = down[i].texture; u.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
          pass(M.up, up[i]); src = up[i];
        }
        const f = M.final.uniforms;
        f.tScene.value = scene.texture; f.tBloom.value = src.texture; f.tExp.value = next.texture;
        pass(M.final, target);
      },
      /** The present exposure (reads one texel back from the GPU: for the debug readout only). */
      exposure() {
        const px = new Uint16Array(4);
        try { renderer.readRenderTargetPixels(exp[flip], 0, 0, 1, 1, px); } catch (e) { return NaN; }
        return THREE.DataUtils.fromHalfFloat(px[0]);
      },
      dispose() {
        for (const t of [scene, lum, ...exp, ...down, ...up]) t.dispose();
        for (const m of Object.values(M)) m.dispose();
        quad.geometry.dispose();
      },
    };
  }

  window.QPost = { create, LEVELS };
})();
