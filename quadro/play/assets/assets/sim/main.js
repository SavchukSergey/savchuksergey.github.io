// Simulation host: renderer, camera views, fixed-step physics loop and the Flutter bridge.
(function () {
  'use strict';
  const { World } = window.QWorld;
  const { Drone, buildDroneModel } = window.QDrone;
  const { createLesson } = window.QLessons;
  const V3 = THREE.Vector3;
  const DEG = Math.PI / 180;

  // ------------------------------------------------------------------ bridge
  const embedded = !!window.FlutterBridge || window.parent !== window;
  /** The share of the way an exponential smoothing at rate [k] (1/s) moves in [dt]: the same
   *  motion at any frame rate (dt * k ran 21 % fast at 30 fps and stopped smoothing at all
   *  below 12 fps, #491). */
  function ease(dt, k) { return 1 - Math.exp(-k * dt); }

  function send(obj) {
    const s = JSON.stringify(obj);
    if (window.FlutterBridge) window.FlutterBridge.postMessage(s);
    else if (window.parent !== window) window.parent.postMessage(s, location.origin);
  }
  window.simReceive = function (msg) {
    try { handle(typeof msg === 'string' ? JSON.parse(msg) : msg); } catch (e) { console.error(e); }
  };
  // Only the embedding Flutter page (same origin) may control the simulator.
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== location.origin) return;
    if (typeof e.data === 'string' && e.data[0] === '{') window.simReceive(e.data);
  });
  // An error inside the frame loop repeats every frame: the same one is reported once in 10 s,
  // and at most 5 different ones a second, so the app is not flooded - but a different, real
  // error (a failed load right after a context loss) still gets through.
  let lastErr = '', lastErrT = -1e9, burstT = -1e9, burst = 0;
  /** Tells the app; [warn]: the flight goes on (an unknown id fell back to the default, a stray
   *  script error), so a loading screen keeps loading instead of showing the error screen. */
  function reportError(msg, warn) {
    const now = Date.now();
    if (msg === lastErr && now - lastErrT < 10000) return;
    if (now - burstT > 1000) { burstT = now; burst = 0; }
    if (++burst > 5) return;
    lastErr = msg; lastErrT = now;
    send(warn ? { t: 'error', msg, warn: true } : { t: 'error', msg });
  }
  window.onerror = (m, src, line) => reportError(String(m) + ' @' + line, true);

  // ------------------------------------------------------------------ renderer
  // Created by load(), once the graphics quality is known.
  // High (on a desktop GPU; see tiledGpu): logarithmic depth, so a 5 cm near plane (FPV next to the ground) and a 12 km
  // far plane don't make shorelines and the water surface z-fight. Every fragment then writes its
  // own depth, which turns off early depth testing; on mobile (tile-based) GPUs that made the
  // overdraw of terrain, trees and water expensive (a few FPS on a Mali tablet). Medium / low use a
  // plain depth buffer, the same 5 cm near plane (a larger one clips the pad in front of the FPV
  // camera) and a 6 km far plane (the thinnest fog, alpine, hides 97 % there). Custom shaders include the logdepthbuf chunks, which compile away when it is off.
  let renderer = null;
  const camera = new THREE.PerspectiveCamera(110, 1, 0.05, 12000);
  /** A tile-based mobile GPU (phones, tablets, TVs, Arm Chromebooks), by its name: there the
   *  logarithmic depth was 95-100 ms of high's 165-185 ms frame on a Mali-G57 tablet
   *  (tools/bench-costs.mjs). Asked of a throwaway context, before the renderer is made. */
  function tiledGpu() {
    try {
      const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
      if (!gl) return false;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return /Mali|Adreno|PowerVR|Apple GPU|Immortalis|Xclipse|Maleoon|VideoCore/i.test(name);
    } catch (e) { return false; }
  }
  /** Whether the browser draws WebGL on the processor (graphics acceleration off, or the GPU
   *  blocklisted): the game then runs at a few frames a second, and the player is told why. */
  function softwareGpu() {
    try {
      const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
      if (!gl) return false;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return /SwiftShader|Basic Render Driver|llvmpipe|softpipe|Software Rasterizer/i.test(name);
    } catch (e) { return false; }
  }
  /** An advanced graphics option (#454: cfg.gfx[k], 'on' or 'off'), else [auto] (the quality's). */
  function gfxOn(k, auto) {
    const v = state.cfg && state.cfg.gfx && state.cfg.gfx[k];
    return v === 'on' ? true : v === 'off' ? false : auto;
  }

  /** A drawn-into target's multisampling ([want]: it would be, as the screen is): none on a
   *  tile-based GPU (tiledGpu). There a multisampled target is resolved through memory, not on the
   *  chip as the screen is: on a Mali-G57 tablet the FPV feed's (2x or 4x alike) cost 46 ms of a
   *  109 ms frame, its pass 13 ms (#492). (The feed's resampling softens the edges a little.) */
  function offscreenSamples(tiled, want) { return want && !tiled ? 4 : 0; }

  function makeRenderer(q) {
    // (high on a mobile GPU: everything else of high, the plain depth of medium)
    const Q = window.QTerrain.qualityOf(q), tiled = tiledGpu(), logDepth = Q.logDepth && !tiled;
    state.logDepth = logDepth;
    // the screen multisampled only when the scene is drawn straight onto it: through the post chain
    // or the FPV feed, their own targets are (the screen then shows one full-screen pass, #468)
    const bloom = gfxOn('bloom', Q.post), shafts = gfxOn('shafts', Q.post);
    const wantPost = !!window.QPost && (Q.post || ((bloom || shafts) && !Q.lowShader));
    const wantFeed = !!window.QFeed && Q.feedTaps > 0 && (state.cfg.feed === 'digital' || state.cfg.feed === 'analog');
    state.screenAA = Q.antialias && !wantPost && !wantFeed;
    renderer = new THREE.WebGLRenderer({ antialias: state.screenAA, powerPreference: 'high-performance', logarithmicDepthBuffer: logDepth });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.autoClear = false;
    renderer.info.autoReset = false; // (reset once a frame: the frame's counts, post chain and all)
    document.body.appendChild(renderer.domElement);
    // the device can take the GPU away (memory pressure, a driver reset): freeze the flight rather
    // than fly on blind, and carry on if the context comes back (three.js restores its resources)
    renderer.domElement.addEventListener('webglcontextlost', (e) => {
      if (state.disposed) return; // released on purpose
      e.preventDefault(); // allows a restore
      state.gfxLost = true;
      audio.silence();
      reportError(window.QI18n.t('gfxLost'));
      // (said as an event too: the app's stall watchdog then expects the silence, #478)
      send({ t: 'event', e: 'gfxLost', msg: '' });
    });
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      state.gfxLost = false; state.last = performance.now(); state.dirty = true;
      // three.js uploads again what it has the data for, but render targets come back empty: the
      // sky light (an environment map) and the far trees' atlases are drawn again (#466)
      const w = state.world;
      if (w && state.scene) {
        if (w.skyLightSrc) useSkyLight(w, state.scene);
        try { w.rebakeImpostors(renderer); } catch (e) { console.error(e); }
      }
      lastErr = ''; // (lost again later: said again, though within the repeat filter's 10 s)
      send({ t: 'event', e: 'gfxRestored', msg: '' }); // the app takes its "graphics lost" banner down
    });
    // ultra: the scene through the post chain (post.js); without it if it can't be made
    // (or below it, for the bloom or the sun shafts asked for: not on low)
    post = null;
    state.shaftsOn = shafts;
    if (wantPost) {
      try { post = window.QPost.create(THREE, renderer, { bloom, samples: offscreenSamples(tiled, true) }); } catch (e) { console.error(e); post = null; }
    }
    state.post = post; // (window.__sim.post: its exposure for a look)
    // the FPV feed's pass (feed.js, #447): not on low; the post chain's scene target is multisampled
    // already, else the feed's own is (as the screen would be)
    feed = null;
    if (Q.feedTaps > 0 && window.QFeed) {
      // (the post chain failed to be made: the feed's target multisampled instead)
      try { feed = window.QFeed.create(THREE, renderer, { taps: Q.feedTaps, samples: offscreenSamples(tiled, !post && Q.antialias) }); } catch (e) { console.error(e); feed = null; }
    }
    state.feed = feed;
    camera.near = 0.05;
    camera.far = logDepth ? 12000 : 6000;
    camera.updateProjectionMatrix();
  }
  // overlay: video static / signal loss / vignette
  const overlayScene = new THREE.Scene();
  const overlayCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const overlayMat = new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { amount: { value: 0 }, time: { value: 0 }, res: { value: new THREE.Vector2(1, 1) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      uniform float amount, time; uniform vec2 res; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 px = floor(vUv * res / 2.0);
        float n = h(px + fract(time) * 917.0);
        float line = step(0.985 - amount * 0.25, h(vec2(floor(vUv.y * res.y / 3.0), floor(time * 30.0))));
        float a = clamp(amount * (0.35 + 0.65 * n) + line * amount, 0.0, 1.0);
        gl_FragColor = vec4(vec3(n * 0.9), a);
      }`,
  });
  overlayScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), overlayMat));

  let post = null; // the post chain (ultra quality: post.js)
  /** The lake's reflection (#451: world.js renderMirror), before the frame's scene. */
  function drawMirror() {
    const w = state.world;
    if (!w || !w.mirror) return;
    try { w.renderMirror(renderer, camera, renderer.getDrawingBufferSize(tmpSize)); } catch (e) { console.error(e); w.mirror.u.mirrorOn.value.x = 0; w.mirror = null; }
  }

  /** The sun shafts' sun (#450) for the post chain (post.js shaftStrength), once a world. */
  function sunShafts() {
    const w = state.world, a = w && w.atmos;
    if (!a) return null;
    if (state._shaftW !== w) { state._shaftW = w; state._shaft = { dir: w.sunDir, color: a.sunColor, strength: state.shaftsOn ? window.QPost.shaftStrength(a, w.sunDir) : 0 }; }
    return state._shaft;
  }
  let feed = null; // the FPV feed's pass (feed.js)
  const tmpSize = new THREE.Vector2();
  function resize() {
    if (!renderer) return;
    const w = window.innerWidth, h = window.innerHeight;
    const cap = window.QTerrain.qualityOf(state.quality).dprCap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap) * state.resScale);
    renderer.setSize(w, h);
    if (post || feed) {
      const v = renderer.getDrawingBufferSize(tmpSize);
      if (post) post.setSize(v.x, v.y);
      if (feed) feed.setSize(v.x, v.y);
    }
    camera.aspect = w / h; camera.updateProjectionMatrix();
    overlayMat.uniforms.res.value.set(w, h);
  }
  window.addEventListener('resize', () => { state.dirty = true; resize(); });

  // ------------------------------------------------------------------ state
  const state = {
    scene: null, world: null, drone: null, model: null, lesson: null,
    input: { roll: 0, pitch: 0, yaw: 0, throttle: 0 },
    prevPos: new V3(), prevQ: new THREE.Quaternion(), curPos: new V3(), curQ: new THREE.Quaternion(), lerpOk: false,
    dirty: true, wakeT: 0, drawnT: 0, wasStill: false, disposed: false, raf: 0,
    view: 'fpv', paused: false, loaded: false, gfxLost: false, quality: 'high', resScale: 1, resStep: 0, adaptT: 0,
    adapt: { t: 0, slowT: 0, fastT: 0, upT: -1e9, upFrom: 0, ceil: 0, ceilUntil: 0, hold: 20 },
    cfg: {}, acc: 0, lsteps: 0, last: performance.now(), telemT: 0, lessonT: 0,
    fps: 60, fpsAcc: 0, fpsN: 0, camPos: new V3(), camSmooth: new V3(), gimbalQ: new THREE.Quaternion(), losQ: new THREE.Quaternion(),
    staticT: 0, lessonStatus: null, lessonDone: false,
    // the FPV feed (#447): the camera's poses for the latency, the one shown, its turn rate (camera
    // frame), the link's quality for the video (distance and terrain in the way)
    feedHist: [], feedT: 0, feedQ: new THREE.Quaternion(), feedW: new V3(), feedShown: false, linkQ: 1, blockT: 0, block: 1,
    // statistics: cumulative since load (never reset), plus per-attempt clock
    odo: 0, air: 0, airborne: false, airT: 0, gndT: 0, attemptT: 0, attemptOn: false,
    // flight recording of the current attempt, the ghost of the best run, replay playback
    recorder: new window.QReplay.Recorder(), ghost: null, replay: null,
  };
  window.__sim = state; // debugging handle
  const audio = new window.QAudio.SimAudio();
  // (a page kept in the back/forward cache comes back: only quiet then, the next frame wakes it)
  window.addEventListener('pagehide', (e) => { if (e && e.persisted) audio.silence(); else audio.dispose(); });
  // a hidden tab or a backgrounded app: no sound, and the audio thread asleep (it wakes with the next frame)
  document.addEventListener('visibilitychange', () => { if (document.hidden) audio.silence(); });
  resize();

  function handle(m) {
    // a still picture is redrawn after a command (view, seek, config...), but not for the stick
    // input the app streams every frame: while paused the sticks move nothing
    if (m.t !== 'input') state.dirty = true;
    switch (m.t) {
      case 'load': load(m); break;
      case 'input':
        if (state.replay) break; // a replay flies the recorded sticks, not the app's
        // clamp: one absurd value (e.g. 1e100) would otherwise turn the motor state into NaN for good
        state.input.roll = stick(m.r, -1); state.input.pitch = stick(m.p, -1); state.input.yaw = stick(m.y, -1); state.input.throttle = stick(m.th, 0);
        break;
      case 'cmd': command(m.c, m); break;
      case 'ghost': setGhost(m.rec); break;
    }
  }

  function stick(v, lo) { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(1, v)) : 0; }

  /** Keeps only known config keys with sane values: the host is trusted, but a bad value must not
   *  crash or poison the simulation (e.g. preset 'toString', wind 1e9, NaN rates). */
  function sanitizeCfg(c) {
    const out = {};
    if (!c || typeof c !== 'object') return out;
    const num = (v, lo, hi) => { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined; };
    if (typeof c.preset === 'string' && Object.prototype.hasOwnProperty.call(QDrone.PRESETS, c.preset)) out.preset = c.preset;
    if (['beginner', 'angle', 'horizon', 'acro'].includes(c.mode)) out.mode = c.mode;
    for (const [k, lo, hi] of [['wind', 0, 20], ['windDir', -360, 360], ['turbulence', 0, 1.5], ['camTilt', 0, 90], ['fov', 20, 150], ['maxAngle', 10, 80]]) {
      const v = num(c[k], lo, hi); if (v !== undefined) out[k] = v;
    }
    if (c.rates && typeof c.rates === 'object') {
      const r = {};
      for (const [k, lo, hi] of [['center', 10, 1500], ['max', 10, 2000], ['expo', 0, 1], ['yawMax', 10, 2000], ['yawCenter', 10, 1500]]) {
        const v = num(c.rates[k], lo, hi); if (v !== undefined) r[k] = v;
      }
      out.rates = r;
    }
    if (typeof c.sound === 'boolean') out.sound = c.sound;
    if (['clean', 'digital', 'analog'].includes(c.feed)) out.feed = c.feed;
    // advanced graphics (#454): each 'on' or 'off', else (unknown, missing) the quality's own
    if (c.gfx && typeof c.gfx === 'object') {
      const g = {};
      for (const k of ['shafts', 'mirror', 'bloom']) if (c.gfx[k] === 'on' || c.gfx[k] === 'off') g[k] = c.gfx[k];
      if (Object.keys(g).length) out.gfx = g;
    }
    // practice options (free flight): only a real true turns one on
    if (c.endlessBattery === true) out.endlessBattery = true;
    if (c.endlessSignal === true) out.endlessSignal = true;
    return out;
  }

  const MODES = ['beginner', 'angle', 'horizon', 'acro'], VIEWS = ['fpv', 'chase', 'los'];

  function command(c, m) {
    if (c === 'dispose') { dispose(); return; }
    // (released: a late command - sound, arm - must not start the audio again, in the parent
    // page on the web, where nothing would close it, #483)
    if (state.disposed) return;
    const d = state.drone;
    if (!d) return;
    // a replay shows a recorded flight: the pilot's arm / mode commands don't apply to it
    if (state.replay && (c === 'arm' || c === 'mode')) return;
    switch (c) {
      case 'arm': {
        const err = d.arm(state.input);
        send({ t: 'event', e: err ? 'armfail' : d.armed ? 'armed' : 'disarmed', msg: err || '' });
        audio.start();
        break;
      }
      case 'reset': resetDrone(); break;
      case 'rth': {
        // toggles: starts Return-to-Home, or cancels it (the pilot takes over)
        if (state.replay) break;
        if (d.rth) { d.cancelRth(); break; }
        const err = d.startRth();
        if (err) send({ t: 'event', e: 'rthfail', msg: err });
        break;
      }
      case 'view': state.view = VIEWS.includes(m.v) ? m.v : nextView(); send({ t: 'event', e: 'view', msg: state.view }); break;
      case 'mode':
        if (!MODES.includes(m.v)) break;
        d.setMode(m.v); state.cfg.mode = m.v;
        break;
      case 'pause': state.paused = !!m.v; if (state.paused) audio.silence(); break;
      case 'render': state.hidden = !m.v; if (state.hidden) audio.silence(); break;
      case 'sound': audio.setEnabled(!!m.v); break;
      case 'armKey': window.QI18n.armButton = typeof m.v === 'string' && m.v ? m.v.slice(0, 12) : null; break;
      case 'replay': replayCommand(m); if (state.demo && Number.isFinite(m.speed)) state.demoSpeed = state.replay.speed; break;
      case 'demo': if (state.loaded) startDemo(m.v); break;
    }
  }

  /** The flight screen is gone: stop the frame loop and give the GPU context back now, rather
   *  than whenever the page (an iframe, a WebView) is collected - a browser allows only a few
   *  live contexts, and the next flight would make another. */
  /** Thrown out of the load when the screen was disposed meanwhile. */
  const DISPOSED = { disposed: true };

  function dispose() {
    if (state.disposed) return;
    state.disposed = true; state.paused = true; state.loaded = false;
    audio.dispose();
    if (state.raf) cancelAnimationFrame(state.raf);
    if (renderer) {
      try { renderer.dispose(); renderer.forceContextLoss(); } catch (e) { console.error(e); }
    }
  }

  // ------------------------------------------------------------------ ghost & replay
  function setGhost(rec) {
    if (!state.loaded || state.replay) return;
    if (state.ghost) { state.ghost.dispose(state.scene); state.ghost = null; }
    if (!rec) return;
    try { state.ghost = new window.QReplay.Ghost(state.scene, rec, buildDroneModel); }
    catch (e) { console.error(e); send({ t: 'error', msg: window.QI18n.t('ghostError', { err: e.message }) }); }
  }

  /** {v: 'play'|'pause'|'toggle'}, {seek: seconds}, {speed: factor} */
  function replayCommand(m) {
    const r = state.replay;
    if (!r) return;
    if (m.v === 'play') { if (r.t >= r.track.duration) seekReplay(0); r.playing = true; }
    else if (m.v === 'pause') r.playing = false;
    else if (m.v === 'toggle') replayCommand({ v: r.playing ? 'pause' : 'play' });
    if (Number.isFinite(m.seek)) seekReplay(m.seek);
    if (Number.isFinite(m.speed) && m.speed > 0) r.speed = Math.min(8, m.speed);
  }

  /** Jump to time t. The lesson is re-run on the same fixed clock as in the live run, so gates,
   *  beacons and the hunt's crates are where they were: forward from where it is, or from the start
   *  when seeking backwards. */
  function seekReplay(t) {
    const r = state.replay;
    t = Math.max(0, Math.min(r.track.duration, t));
    if (t < r.lt || r.lt === undefined) {
      // back to the nearest checkpoint at or before t (or the start)
      const cps = r.cps || (r.cps = []);
      let cp = null;
      for (const c of cps) if (c.lt <= t + 1e-9) cp = c;
      if (cp) { state.lesson.restore(cp.s); r.lk = cp.lk; } else { state.lesson.reset(); r.lk = 0; }
      r.lt = r.lk * LESSON_DT;
      // failures a drill lesson struck are struck again as the lesson re-runs
      const d = state.drone;
      d.fail = { gps: false, link: false, motor: -1, drain: 0 }; d.forceLand = false; d.mah = 0;
    }
    // the picture jumps there at once; the lesson catches up in slices of SEEK_BUDGET_MS a frame
    // (10 min of target hunt re-ran 1.25 s on a desktop in one go: seconds of a frozen tablet)
    r.seekTo = t; r.t = t;
    continueSeek(); // (caught up at once: the pose at t is applied there)
    if (r.seekTo != null) applyPoseOnly(t);
    state.camSmooth.set(0, 0, 0);
  }

  const SEEK_BUDGET_MS = 30;
  /** Re-runs the replay's lesson towards r.seekTo for at most SEEK_BUDGET_MS; done: no seekTo. */
  function continueSeek() {
    const r = state.replay, t0 = performance.now();
    advanceReplayLesson(r.seekTo, () => performance.now() - t0 > SEEK_BUDGET_MS);
    if ((r.lk + 1) * LESSON_DT > r.seekTo + 1e-9) {
      r.seekTo = null;
      applyReplayPose(r.t);
    }
  }

  /** The recorded pose at t, drawn while the lesson is still catching up with it. */
  function applyPoseOnly(t) {
    const r = state.replay, d = state.drone, s = r.track.sample(t, r.s);
    d.pos.copy(s.pos); d.q.copy(s.q); d.vel.copy(s.vel); d.w.copy(s.w);
  }

  function advanceReplayLesson(t, outOfTime) {
    const r = state.replay, d = state.drone;
    let k = 0;
    // the lesson clock counts whole ticks (k * LESSON_DT, as in the live run): a running sum of
    // 0.016 drifts off the recorded tick times and lands a hair past a respawn
    while ((r.lk + 1) * LESSON_DT <= t + 1e-9) {
      if (outOfTime && ++k % 64 === 0 && outOfTime()) return;
      r.lt = ++r.lk * LESSON_DT;
      applyReplayPose(r.lt);
      // objectives light up as in the original run; results are not reported, and a respawn needs
      // nothing: the recording already has the drone back on the pad
      state.lesson.tick(LESSON_DT, d);
      // checkpoints every 10 s, so seeking back re-runs at most 10 s of the lesson
      if (state.lesson.snapshot) {
        const cps = r.cps || (r.cps = []), last = cps.length ? cps[cps.length - 1].lt : 0;
        if (r.lt - last >= CHECKPOINT_S - 1e-9) cps.push({ lt: r.lt, lk: r.lk, s: state.lesson.snapshot() });
      }
    }
  }

  function applyReplayPose(t) {
    const r = state.replay, d = state.drone, s = r.track.sample(t, r.s);
    d.pos.copy(s.pos); d.q.copy(s.q); d.vel.copy(s.vel); d.w.copy(s.w);
    for (let i = 0; i < 4; i++) d.motor[i] = s.mot[i];
    const T = state.world.terrain;
    d.agl = d.pos.y - Math.max(T.heightAt(d.pos.x, d.pos.z), T.waterAt ? T.waterAt(d.pos.x, d.pos.z) : -Infinity); // (as live: above the water)
    // the recorded state (on a deck or a roof too, RTH, failsafe); an older recording: the pose
    if (!window.QReplay.applyFlags(d, s.flags)) {
      d.onGround = d.agl < 0.12 && Math.abs(d.vel.y) < 0.3;
      d.rth = null; d.failsafe = false;
    }
    // (an older recording: armed until its end or while the props turn; a disarm didn't show)
    if (!window.QReplay.armKnown(s.flags)) d.armed = t < r.track.duration || d.motor.some((v) => v > 0.06);
    d.crashed = false;
    state.input.roll = s.inp[0]; state.input.pitch = s.inp[1]; state.input.yaw = s.inp[2]; state.input.throttle = s.inp[3];
    state.attemptT = t;
  }

  function replayStep(dt) {
    const r = state.replay;
    if (r.seekTo != null) {
      // still catching up with a seek: playing waits, and the frames keep coming until done
      continueSeek();
      state.dirty = true;
      return;
    }
    if (r.playing) {
      // a trick demonstration starts over after a moment at its end
      if (r.loop && r.t >= r.track.duration) {
        r.hold = (r.hold || 0) + dt;
        if (r.hold >= DEMO_HOLD) { r.hold = 0; seekReplay(0); }
        return;
      }
      const step = dt * r.speed;
      r.t = Math.min(r.track.duration, r.t + step);
      advanceReplayLesson(r.t);
      applyReplayPose(r.t);
      if (r.t >= r.track.duration && !r.loop) r.playing = false;
    }
  }

  // ------------------------------------------------------------------ trick demonstrations
  // The tricks explainer: a trick's demonstration flight (tricks.js) played over and over as a
  // replay, above the launch pad, seen from the side, with its path drawn and the drone shown at
  // a few moments along it. The app reads the replay clock and the sticks from the telemetry.
  const DEMO_HOLD = 0.8; // s at the end before it starts over
  const DEMO_CLEAR = 12; // m: the lowest point of the path above the land under it
  const DEMO_SCALE = 6;  // the drone drawn this much bigger: a 5" quad is a speck from where the whole trick shows

  function startDemo(id) {
    const f = window.QTricks.fly(id);
    if (!f) { reportError(window.QI18n.t('unknownId', { id: String(id) }), true); return; }
    stopDemo();
    const S = f.rec.stride, D = f.rec.data.slice(), terrain = state.world.terrain, home = state.drone.home;
    // over the pad, as low as the land under the path allows: the ground in view shows the height
    let oy = -Infinity;
    for (let i = 0; i < D.length; i += S) oy = Math.max(oy, terrain.heightAt(home.x + D[i + 1] / 100, home.z + D[i + 3] / 100) + DEMO_CLEAR - D[i + 2] / 100);
    const ox = Math.round(home.x * 100), oyc = Math.round(oy * 100), oz = Math.round(home.z * 100);
    // the camera frames the trick itself: the run-up comes in from out of the picture
    const pts = [], box = new THREE.Box3(), from = (f.steps[1] ? f.steps[1].from : 0) - 0.3, to = f.steps[f.steps.length - 1].from + 0.15;
    for (let i = 0; i < D.length; i += S) {
      D[i + 1] += ox; D[i + 2] += oyc; D[i + 3] += oz;
      const p = new V3(D[i + 1] / 100, D[i + 2] / 100, D[i + 3] / 100);
      if (i % (S * 3) === 0) pts.push(p); // (every 3rd sample: plenty for a smooth tube)
      if (D[i] / 1000 >= from && D[i] / 1000 <= to) box.expandByPoint(p);
    }
    const rec = { v: f.rec.v, rate: f.rec.rate, stride: S, data: D, preset: 'fpv' };
    // the path as a tube (a WebGL line is one pixel wide whatever its width)
    const line = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), pts.length * 2, 0.09, 6, false),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.8, fog: false, depthWrite: false }));
    line.frustumCulled = false; line.isDemoPath = true;
    state.scene.add(line);
    const ghosts = f.keys.map((k) => {
      const g = new window.QReplay.Ghost(state.scene, rec, buildDroneModel);
      g.model.scale.setScalar(DEMO_SCALE); g.update(k);
      return g;
    });
    state.model.scale.setScalar(DEMO_SCALE);
    state.demo = { id, line, ghosts, box, steps: f.steps };
    state.replay = { track: new window.QReplay.Track(rec), t: 0, speed: state.demoSpeed || 1, playing: true, s: window.QReplay.makeSample(), loop: true };
    state.view = 'chase'; // (the drone drawn; no FPV picture noise)
    seekReplay(0);
    // the app highlights the step being flown: when each one starts and ends (s)
    send({ t: 'demo', id, duration: +f.duration.toFixed(3), steps: f.steps.map((st) => [+st.from.toFixed(3), +st.to.toFixed(3)]) });
  }

  function stopDemo() {
    const dm = state.demo;
    if (!dm) return;
    state.scene.remove(dm.line); dm.line.geometry.dispose(); dm.line.material.dispose();
    for (const g of dm.ghosts) g.dispose(state.scene);
    state.model.scale.setScalar(1);
    state.demo = null; state.replay = null;
  }

  /** From the side of the path, far enough to see all of it, swinging slowly round it. */
  function demoCamera(dt) {
    const dm = state.demo, c = dm.box.getCenter(tmpV2), size = dm.box.getSize(tmpV);
    const span = Math.max(size.y, size.z, size.x, 10), tf = Math.tan(25 * DEG); // (fov 50 deg)
    dm.a = (dm.a || 0) + dt;
    const yaw = 0.35 * Math.sin(dm.a * 0.25), dist = 1.3 * Math.max(Math.max(size.y, 6) / (2 * tf), Math.max(size.z, size.x, 6) / (2 * tf * camera.aspect)) + 2;
    const cx = c.x + Math.cos(yaw) * dist, cz = c.z + Math.sin(yaw) * dist;
    const g = state.world.terrain.heightAt(cx, cz) + 2;
    camera.position.set(cx, Math.max(g, c.y + span * 0.15), cz);
    camera.lookAt(c);
    camera.fov = 50;
  }

  function nextView() { return state.view === 'fpv' ? 'chase' : state.view === 'chase' ? 'los' : 'fpv'; }

  function applyConfig() {
    const d = state.drone, cfg = state.cfg;
    const mode = d.mode;
    d.configure(cfg);
    if (!cfg.mode) d.mode = mode;
    camera.fov = cfg.fov || QDrone.presetFov(d.p, camera.aspect);
    camera.updateProjectionMatrix();
    audio.setEnabled(cfg.sound !== false);
  }

  function resetDrone() {
    const d = state.drone, s = state.lesson.spawn;
    d.reset(new V3(s.x, 0, s.z), s.yaw);
    snapPose();
    state.lesson.reset(); state.lsteps = 0;
    state.lessonDone = false; state.lessonFailedSent = false;
    state.camSmooth.set(0, 0, 0);
    state.airborne = false; state.airT = 0; state.gndT = 0; state.attemptT = 0; state.attemptOn = false;
    state.recorder.reset(); state.coachFrom = 0; state.coachCrashed = false;
    if (state.tricks) state.tricks.reset();
    if (state.replay) seekReplay(0);
    send({ t: 'event', e: 'reset' });
  }

  /** The coach's debrief of the flight just ended (coach.js): end = 'crash' | 'land' | 'done'.
   *  A landing or a crash reads the flight since the last debrief; a completed lesson, the whole
   *  attempt. Sent even when there is nothing to say, so the app drops an older one. */
  function coachReport(end) {
    if (state.replay) return;
    const d = state.drone, C = window.QCoach;
    const items = C.analyze(state.recorder.toJSON(), {
      from: end === 'done' ? 0 : state.coachFrom, end, mode: d.mode, lesson: state.lesson.id, crashKind: d.crashKind,
      crashed: end === 'done' && !!state.coachCrashed, // a drone lost earlier in this attempt
      power: d.soc <= 0 ? 'flat' : d.forceLand ? 'critical' : d.fail.motor >= 0 ? 'motor' : undefined,
    });
    state.coachFrom = state.attemptT;
    send({ t: 'coach', end, items: items.map((f) => ({ id: f.id, at: +f.at.toFixed(2), text: C.text(f) })) });
  }

  /** Next drone on the H pad, keeping the lesson's progress, the attempt clock and the recording. */
  /** After a teleport (reset, respawn): nothing is drawn between the old place and the new one. */
  function snapPose() { state.prevPos.copy(state.drone.pos); state.prevQ.copy(state.drone.q); }

  function respawnDrone() {
    const d = state.drone, s = state.lesson.spawn;
    d.reset(new V3(s.x, 0, s.z), s.yaw);
    snapPose();
    state.camSmooth.set(0, 0, 0);
    state.airborne = false; state.airT = 0; state.gndT = 0;
    send({ t: 'event', e: 'respawn' });
  }

  /** The text of a drone event (i18n.js event_<e>), or '' for one without. */
  const EVENT_MSG = ['failsafe', 'autodisarm', 'disarmed', 'rth', 'rthland', 'rthcancel'];
  const eventMsg = (e) => (EVENT_MSG.includes(e) ? window.QI18n.t('event_' + e) : '');

  function load(m) {
    if (state.disposed) return; // (a load after dispose would make a WebGL context nothing frees)
    // One world per page: a duplicate 'load' would build a second scene and leak the first.
    if (state.loading || state.loaded) { console.warn('sim: ignoring duplicate load'); return; }
    // after a failed load the page is spent (its renderer may hold a context): the app starts a new one
    if (state.loadFailed) { reportError(window.QI18n.t('loadAgain')); return; }
    state.loading = true;
    window.QI18n.setLang(m.lang); // the app's language for everything the simulator says
    // ids index tables: only known ones (an id like 'constructor' would find Object.prototype's)
    state.quality = ['low', 'medium', 'high', 'ultra'].includes(m.quality) ? m.quality : 'high';
    const mapId = typeof m.map === 'string' && Object.prototype.hasOwnProperty.call(window.QTerrain.MAPS, m.map) ? m.map : 'hills';
    // an id this simulator doesn't know (a page older than the app): flown on the default, but said
    if (m.map !== undefined && mapId !== m.map) reportError(window.QI18n.t('unknownId', { id: String(m.map) }), true);
    state.cfg = sanitizeCfg(m.cfg);
    // (practice options are for free flight: a lesson's battery and range are part of it)
    if ((m.lesson || 'free') !== 'free') { delete state.cfg.endlessBattery; delete state.cfg.endlessSignal; }
    // (where the dynamic resolution settled last time at this quality)
    state.resStep = savedResStep(state.quality); state.resScale = RES_STEPS[state.resStep];
    try {
      makeRenderer(state.quality);
    } catch (e) {
      // no WebGL (disabled, blocklisted GPU, out of GPU memory): say so instead of letting the
      // app wait for its load timeout
      console.error(e);
      state.loading = false;
      send({ t: 'error', msg: window.QI18n.t('noWebgl') });
      return;
    }
    perfInit(m.perf);
    resize();
    renderer.shadowMap.enabled = !!window.QTerrain.qualityOf(state.quality).shadows;
    send({ t: 'loading', msg: window.QI18n.t('loadTerrain') });
    const tLoad = performance.now();
    // Built in steps with a pause between them, so the app can show each step on a progress
    // bar (one blocking build left the loading screen frozen for seconds on a slow tablet).
    const progress = (msg, p) => send({ t: 'loading', msg, p: Math.round(p * 1000) / 1000 });
    // every pause of the load is also where it stops once the flight screen has gone (dispose)
    const yieldUi = () => new Promise((r, j) => setTimeout(() => (state.disposed ? j(DISPOSED) : r()), 16));
    // a long step comes as an iterator of slices: work ~40 ms at a time, then let the page (and,
    // on the web, the app around this frame, which shares its thread) breathe
    const sliced = async (it) => {
      if (!it) return undefined;
      let t0 = performance.now();
      for (;;) {
        const r = it.next();
        if (r.done) return r.value;
        // (a step waiting on something, the ground's photos: it yields the promise)
        if (r.value && typeof r.value.then === 'function') { await r.value; t0 = performance.now(); continue; }
        if (performance.now() - t0 > 40) { await yieldUi(); t0 = performance.now(); }
      }
    };
    (async () => {
      try {
        await yieldUi();
        const scene = new THREE.Scene();
        const time = Object.prototype.hasOwnProperty.call(QWorld.TIMES, m.time) ? m.time : 'noon';
        const weather = Object.prototype.hasOwnProperty.call(QWorld.WEATHERS, m.weather) ? m.weather : 'clear';
        const caps = renderer.capabilities;
        // (three.js is WebGL2 only: float textures are core; some GPUs still have too few in the vertex stage)
        const vertexTextures = caps.maxVertexTextures >= 2;
        // a real map's files (the app downloads them: { map, photos }, each { url, integrity })
        const files = m.files && typeof m.files === 'object' ? m.files : null;
        const mirror = gfxOn('mirror', null); // (null: the quality's)
        // (the lake mirror draws into a half-float target: only where the GPU can, #481)
        const floatTargets = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
        const world = new World(scene, { map: mapId, quality: state.quality, time, weather, vertexTextures, floatTargets, files, mirror: mirror === null ? undefined : mirror ? 0.5 : 0 });
        const lesson = createLesson(m.lesson || 'free');
        if (m.lesson && lesson.id !== m.lesson) reportError(window.QI18n.t('unknownId', { id: String(m.lesson) }), true);
        // the world steps take ~70 % of the load, shaders and the minimap the rest
        const steps = world.buildSteps(lesson);
        const total = steps.reduce((a, st) => a + st.weight, 0);
        let done = 0;
        for (const st of steps) {
          progress(st.label, 0.7 * done / total);
          await yieldUi();
          await sliced(st.run());
          done += st.weight;
        }
        if (world.fine && !fineGroundWorks(world)) world.dropFineGround();
        perf.ground = world.fine ? 'fine' : 'coarse';
        lesson.build(world);
        const drone = new Drone(world, state.cfg);
        drone.onCrash = (reason) => send({ t: 'event', e: 'crash', msg: reason });
        // a replay re-runs the lesson, which may strike failures again: no messages for those
        drone.onEvent = (e) => { if (!state.replay) send({ t: 'event', e, msg: eventMsg(e) }); };
        const model = buildDroneModel(state.cfg.preset || 'fpv');
        scene.add(model);
        // (the last world's mirror target: its GPU memory)
        if (state.world && state.world.mirror && state.world.mirror.target) state.world.mirror.target.dispose();
        // the colour grade for its time and weather (#453: the post chain's, or the feed's without it)
        { const g = window.QPost ? window.QPost.gradeFor(time, weather) : null; if (g) { if (post) post.setGrade(g); if (feed) feed.setGrade(g); } }
        Object.assign(state, { scene, world, drone, model, lesson, view: VIEWS.includes(m.view) ? m.view : 'fpv' });
        applyConfig();
        resetDrone();
        if (m.replay) {
          const track = new window.QReplay.Track(m.replay);
          if (!track.n) throw new Error(window.QI18n.t('replayEmpty'));
          state.replay = { track, t: 0, speed: 1, playing: false, s: window.QReplay.makeSample() };
          seekReplay(0);
        }
        if (m.demo) { state.demoSpeed = Number.isFinite(m.speed) && m.speed > 0 ? Math.min(1, m.speed) : 1; startDemo(m.demo); }
        progress(window.QI18n.t('loadGraphics'), 0.72);
        await yieldUi();
        useSkyLight(world, scene);
        // the farthest trees as impostors (drawn once here; the cones stay if it fails)
        try { world.bakeImpostors(renderer); } catch (e) { console.error(e); }
        let tc = performance.now();
        // into what the frames draw into: the post chain's target on ultra (no tone mapping, linear
        // output: other programs than the screen's, which the first frame would compile again)
        // (with the FPV feed on, the scene goes into its target first, through the chain or not)
        const into = post ? post.scene : feedKind() ? feed.target : null;
        if (into) renderer.setRenderTarget(into);
        try { renderer.compile(scene, camera); } finally { if (into) renderer.setRenderTarget(null); }
        if (feed) { try { feed.compile(); } catch (e) { console.error(e); } }
        // the lake's mirror (#451): drawn once, its programs (a half-float target's) made now
        if (world.mirror) { try { world.renderMirror(renderer, camera, renderer.getDrawingBufferSize(tmpSize)); } catch (e) { console.error(e); world.mirror = null; } }
        const tCompile = performance.now() - tc;
        // minimap: rendered while the loading screen is still up, so it doesn't stall the first
        // flying frames (it used to be drawn right after 'loaded')
        progress(window.QI18n.t('loadMap'), 0.85);
        await yieldUi();
        tc = performance.now();
        try {
          const px = window.QTerrain.qualityOf(state.quality).minimap;
          const img = await sliced(window.QMinimap.renderMinimapSteps(world, px));
          send({ t: 'minimap', img, size: world.terrain.size, range: drone.radioRange });
        } catch (e) { if (e === DISPOSED) throw e; console.error(e); }
        const T = world.timings;
        perf.load = `heights ${T.heights} terrain ${T.terrain} trees ${T.trees} shaders ${Math.round(tCompile)} ` +
          `minimap ${Math.round(performance.now() - tc)}  total ${Math.round(performance.now() - tLoad)}  (page ${Math.round(tLoad)})`;
        console.log('loaded in', Math.round(performance.now() - tLoad), 'ms', JSON.stringify(T));
        if (state.disposed) return;
        state.loaded = true;
        progress(window.QI18n.t('loadReady'), 1);
        send({ t: 'loaded', map: world.def.name, trees: world.treeCount });
      } catch (e) {
        if (e === DISPOSED) return; // nobody is waiting for this world any more
        console.error(e); // (the stack goes to the console; the pilot gets the message)
        state.loadFailed = true;
        reportError(String(e && e.message || e));
      } finally {
        state.loading = false;
      }
    })();
  }

  /** Light the scene from its sky (#419): the world's sky light as a PMREM environment map, in
   *  place of the hemisphere light (glossy parts reflect the sky, the fill light comes from where
   *  the sky is bright). Made once a flight; on a failure the hemisphere light stays. */
  function useSkyLight(world, scene) {
    const sl = world.skyLight || world.skyLightSrc;
    if (!sl) return;
    world.skyLight = null;
    world.skyLightSrc = sl; // (kept: drawn again if the GPU context comes back, #466)
    if (scene.environment) { scene.environment.dispose(); scene.environment = null; }
    let pm = null, tex = null;
    try {
      const half = new Uint16Array(sl.data.length);
      for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(sl.data[i]);
      // (half floats: their linear filtering is core in WebGL2, full floats' is an extension)
      tex = new THREE.DataTexture(half, sl.w, sl.h, THREE.RGBAFormat, THREE.HalfFloatType);
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.LinearSRGBColorSpace;
      tex.magFilter = tex.minFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      pm = new THREE.PMREMGenerator(renderer);
      scene.environment = pm.fromEquirectangular(tex).texture;
      if (world.hemi) world.hemi.visible = false;
    } catch (e) { console.error(e); scene.environment = null; if (world.hemi) world.hemi.visible = true; }
    finally { if (pm) pm.dispose(); if (tex) tex.dispose(); }
  }

  // ------------------------------------------------------------------ camera
  const tmpQ = new THREE.Quaternion(), tmpQ2 = new THREE.Quaternion(), tmpV = new V3(), tmpV2 = new V3(), tmpE = new THREE.Euler();
  const X_AXIS = new V3(1, 0, 0);
  const { LOS_BACK, pilotXZ } = window.QLessons; // line of sight: the pilot stands this far behind the launch pad (m)
  /** Where the pilot stands (x, z): behind the launch pad, opposite the heading at take-off. */
  function pilotX(d) { return pilotXZ(d)[0]; }
  function pilotZ(d) { return pilotXZ(d)[1]; }
  /** The FPV feed's kind ('digital' | 'analog') when its pass is on, else null. Every view then
   *  draws through it (the others plainly): the scene's programs are the same whatever the view
   *  (a target's, not the screen's: a view change would compile them all again mid-flight). */
  function feedKind() {
    const k = state.cfg.feed;
    return feed && (k === 'digital' || k === 'analog') ? k : null;
  }

  /** The FPV camera's pose (in camera, before the shake) as the feed shows it: from its latency
   *  ago, held while a digital link has frozen; and the turn rate between the poses shown (for the
   *  rolling shutter and the blur: the shake is the frame's, not the camera's turn). */
  function feedPose(dt) {
    const kind = feedKind(), H = state.feedHist;
    state.feedT += dt;
    // (the poses' entries reused: a new one and two clones every frame were garbage, #469)
    const pool = state.feedPool || (state.feedPool = []);
    if (!kind) { while (H.length) pool.push(H.pop()); state.feedShown = false; state.feedW.set(0, 0, 0); return; }
    const e = pool.pop() || { t: 0, p: new V3(), q: new THREE.Quaternion() };
    e.t = state.feedT; e.p.copy(camera.position); e.q.copy(camera.quaternion);
    H.push(e);
    const lat = window.QFeed.KINDS[kind].latency, want = state.feedT - lat;
    while (H.length > 2 && H[1].t <= want) pool.push(H.shift());
    if (H.length > 1 && H[0].t <= want) {
      const a = H[0], b = H[1], f = b.t > a.t ? Math.min(1, (want - a.t) / (b.t - a.t)) : 1;
      camera.position.lerpVectors(a.p, b.p, f);
      camera.quaternion.slerpQuaternions(a.q, b.q, f);
    } else if (H.length) { camera.position.copy(H[0].p); camera.quaternion.copy(H[0].q); }
    const look = window.QFeed.linkLook(kind, state.linkQ);
    if (look.freeze && state.feedShown) { camera.position.copy(state.feedPos); camera.quaternion.copy(state.feedQ); }
    // the turn rate: the step between the poses shown, in the camera's frame (none over a jump: a
    // reset, a view change)
    if (state.feedShown && dt > 0) {
      tmpQ2.copy(state.feedQ).invert().multiply(camera.quaternion);
      if (tmpQ2.w < 0) { tmpQ2.x = -tmpQ2.x; tmpQ2.y = -tmpQ2.y; tmpQ2.z = -tmpQ2.z; tmpQ2.w = -tmpQ2.w; }
      const ang = 2 * Math.acos(Math.min(1, tmpQ2.w)), sn = Math.sqrt(Math.max(0, 1 - tmpQ2.w * tmpQ2.w));
      if (ang > 1 || sn < 1e-9) state.feedW.set(0, 0, 0);
      else state.feedW.set(tmpQ2.x, tmpQ2.y, tmpQ2.z).multiplyScalar(ang / sn / dt);
    } else state.feedW.set(0, 0, 0);
    state.feedPos = (state.feedPos || new V3()).copy(camera.position);
    state.feedQ.copy(camera.quaternion);
    state.feedShown = true;
  }

  /** The video link's quality (0..1): the distance's (the drone's rssi) and, a few times a second,
   *  the ground between the pilot (eyes 1.7 m up) and the drone: 5.8 GHz video fades behind a hill
   *  - though never lost by terrain alone (lessons fly behind ridges): the distance does that. */
  function updateLink(dt, d) {
    let obst = 1;
    if (!d.endlessSignal) {
      state.obstT = (state.obstT || 0) - dt;
      if (state.obstT <= 0 || state.obst == null) {
        state.obstT = 0.1;
        const T = d.world.terrain, px = pilotX(d), pz = pilotZ(d), py = T.heightAt(px, pz) + 1.7;
        let pen = 0;
        for (let i = 1; i < 24; i++) {
          const f = i / 24, x = px + (d.pos.x - px) * f, z = pz + (d.pos.z - pz) * f, y = py + (d.pos.y - py) * f;
          pen = Math.max(pen, T.heightAt(x, z) - y);
        }
        state.obst = Math.max(0.35, 1 - pen / 8);
      }
      obst = state.obst;
    }
    const want = d.rssi * obst;
    state.linkQ += (want - state.linkQ) * ease(dt, 4);
  }

  function updateCamera(dt) {
    const d = state.drone, p = d.p;
    const fpv = state.view === 'fpv';
    state.model.visible = !fpv;
    if (fpv) {
      const sc = p.arm / 0.08;
      tmpV.set(0, 0.02 * sc, -0.07 * sc).applyQuaternion(d.q);
      camera.position.copy(d.pos).add(tmpV);
      const tilt = (state.cfg.camTilt != null ? state.cfg.camTilt : p.camTilt) * DEG;
      if (p.gimbal) {
        // 3-axis gimbal: keep horizon level, follow yaw smoothly. The camera tilt setting is the
        // gimbal's downward pitch here (an FPV camera tilts up instead, see below).
        tmpE.setFromQuaternion(d.q, 'YXZ');
        tmpQ.setFromEuler(tmpE.set(-tilt, tmpE.y, 0, 'YXZ'));
        state.gimbalQ.slerp(tmpQ, ease(dt, 12));
        camera.quaternion.copy(state.gimbalQ);
      } else {
        tmpQ.setFromAxisAngle(X_AXIS, tilt);
        camera.quaternion.copy(d.q).multiply(tmpQ);
      }
      feedPose(dt);
      if (!p.gimbal) {
        // frame vibration + propwash shake
        const vib = (d.thrBase * 0.0015 + (d.vrs || 0) * 0.02) * (d.armed ? 1 : 0);
        if (vib > 0) {
          tmpE.set((Math.random() - 0.5) * vib, (Math.random() - 0.5) * vib, (Math.random() - 0.5) * vib);
          camera.quaternion.multiply(tmpQ2.setFromEuler(tmpE));
        }
      }
      camera.fov = state.cfg.fov || QDrone.presetFov(p, camera.aspect);
    } else if (state.view === 'chase') {
      tmpE.setFromQuaternion(d.q, 'YXZ');
      const yaw = tmpE.y;
      const dist = 0.9 + p.arm * 8;
      tmpV.set(Math.sin(yaw) * dist, 0.3 + p.arm * 2.5, Math.cos(yaw) * dist).add(d.pos);
      const g = d.world.terrain.heightAt(tmpV.x, tmpV.z) + 0.3;
      if (tmpV.y < g) tmpV.y = g;
      if (state.camSmooth.lengthSq() === 0) state.camSmooth.copy(tmpV);
      state.camSmooth.lerp(tmpV, ease(dt, 6));
      camera.position.copy(state.camSmooth);
      camera.lookAt(tmpV2.copy(d.pos).add(tmpV.set(0, 0.15, 0)));
      camera.fov = 75;
    } else {
      // line of sight: the pilot stands 6 m behind the launch pad (behind the drone's heading at
      // take-off), eyes 1.7 m above the ground, and follows the drone with their head: a smooth turn,
      // not a locked-on camera. The view narrows a little with distance, as a pilot concentrates on
      // the drone, but never zooms in like binoculars: far away the drone is small, as it is for real.
      const px = pilotX(d), pz = pilotZ(d);
      camera.position.set(px, d.world.terrain.heightAt(px, pz) + 1.7, pz);
      camera.lookAt(d.pos);
      const snap = state.losView !== true || state.camSmooth.lengthSq() === 0;
      if (snap) state.losQ.copy(camera.quaternion);
      else state.losQ.slerp(camera.quaternion, ease(dt, 9));
      camera.quaternion.copy(state.losQ);
      state.camSmooth.copy(camera.position);
      const dist = camera.position.distanceTo(d.pos);
      camera.fov = Math.max(35, Math.min(55, 55 - (dist - 20) * 0.15));
    }
    state.losView = state.view === 'los';
    const shotView = !embedded && state.shot && state.lesson.shotView ? state.lesson.shotView(d.world) : null;
    if (shotView) {
      // standalone ?shot=1 with a lesson: the picture of the lesson for its card (lessons.js)
      camera.position.fromArray(shotView.from);
      camera.lookAt(tmpV.fromArray(shotView.at));
      camera.fov = 60;
    } else if (!embedded && state.shot) {
      // standalone ?shot=1: a still of the map for the Free flight picker, from behind and above the pad
      tmpE.setFromQuaternion(d.q, 'YXZ');
      const yaw = tmpE.y, sx = Math.sin(yaw), cz = Math.cos(yaw);
      const indoor = d.world.def && d.world.def.indoor, back = indoor ? 5 : 16; // (the hall's wall is 8 m behind the pad)
      const hx = d.home.x + sx * back, hz = d.home.z + cz * back;
      camera.position.set(hx, Math.max(d.pos.y, d.world.terrain.heightAt(hx, hz)) + (indoor ? 6 : 9), hz);
      camera.lookAt(d.home.x - sx * 30, d.pos.y, d.home.z - cz * 30);
      camera.fov = 60;
    }
    if (state.demo) demoCamera(dt);
    fitNear();
    camera.updateProjectionMatrix();
  }

  /** The near plane as far out as what's around the camera allows (5 cm to 50 cm): the depth
   *  buffer's precision a few hundred metres off goes with it (24 bits, no logarithmic depth on
   *  medium / low or a mobile GPU). At 5 cm the water and a gently sloping shore 300 m off were
   *  within 0.1 m of each other in depth there: the coastline flickered as the camera moved. The
   *  ground's distance (across its slope), the drone's (when seen), and anything solid within 1.25
   *  or 0.5 m (World.collide: trees, buildings, gates, boats) bring it in; indoors it stays at 5 cm. */
  function fitNear() {
    const w = state.world, p = camera.position, d = state.drone;
    let n = 0.5;
    if (!w || (w.def && w.def.indoor)) n = 0.05;
    else {
      const T = w.terrain, h = w.surfaceBelow(p.x, p.y, p.z);
      const gx = T.heightAt(p.x + 1, p.z) - T.heightAt(p.x - 1, p.z), gz = T.heightAt(p.x, p.z + 1) - T.heightAt(p.x, p.z - 1);
      // the nearest surface: the ground (along its slope's normal) or the water over it (flat)
      let clear = Math.min((p.y - h) / Math.sqrt(1 + (gx * gx + gz * gz) / 4), p.y - T.waterAt(p.x, p.z));
      if (state.view !== 'fpv') clear = Math.min(clear, p.distanceTo(d.pos) - d.p.arm * 3);
      // a corner of the near plane is n / cos(corner angle) away: with an FPV's wide view (110
      // degrees and more) that is ~3 n, so the corner ray pointed at the surface must still fall short
      const tv = Math.tan(camera.fov * Math.PI / 360), th = tv * camera.aspect;
      n = Math.min(n, clear * 0.9 / Math.sqrt(1 + tv * tv + th * th));
      if (n > 0.2 && w.collide(p, 1.25)) n = 0.2;
      if (n > 0.05 && w.collide(p, 0.5)) n = 0.05;
    }
    camera.near = Math.max(0.05, n);
  }

  function updateModel(dt) {
    const d = state.drone, m = state.model;
    m.position.copy(d.pos); m.quaternion.copy(d.q);
    window.QReplay.animateProps(m, d.motor, dt);
    if (state.ghost) state.ghost.update(state.attemptT);
  }

  // ------------------------------------------------------------------ statistics
  // Takeoff/landing use debounced ground contact so bounces don't count as extra flights.
  function updateStats(dt, d) {
    const flying = !d.onGround && !d.crashed;
    if (flying) {
      state.gndT = 0;
      state.airT += dt;
      state.odo += d.vel.length() * dt;
      state.air += dt;
      if (!state.airborne && state.airT > 0.3 && d.agl > 0.2) { state.airborne = true; send({ t: 'event', e: 'takeoff' }); }
    } else {
      state.airT = 0;
      state.gndT += dt;
      if (state.airborne && (d.crashed || state.gndT > 0.5)) {
        state.airborne = false;
        if (!d.crashed) { send({ t: 'event', e: 'landed' }); if (state.attemptOn) coachReport('land'); }
      }
    }
  }

  /** Whether the GPU draws the fine ground right: its own vertex shader code (FINE_GROUND_GLSL,
   *  float textures of the terrain grid read in a vertex shader, as the grass does too) run at a
   *  few vertices and points, checked against the CPU's grid and heightAt. Some mobile GPUs
   *  claim float vertex textures (WebGL2) and read zeros: the fine ground then lay black at
   *  height 0 under the coarse mesh's hole for it, a black square following the drone. Draws one
   *  triangle into a tiny target that is lit only if every check holds, and reads it back. */
  function fineGroundWorks(world) {
    if (typeof renderer.readRenderTargetPixels !== 'function' || !THREE.WebGLRenderTarget) return true;
    const pr = world.fineProbe();
    const f = (v) => { const s = Number(v).toPrecision(9); return /[.e]/.test(s) ? s : s + '.0'; };
    const tol = (h) => f(0.05 + 1e-4 * Math.abs(h));
    const checks = [
      ...pr.vtx.map((q) => `ok *= step(abs(qH(${f(q.i)}, ${f(q.j)}) - ${f(q.h)}), ${tol(q.h)});
          ok *= step(length(texture2D(qCol, qTx(${f(q.i)}, ${f(q.j)})).rgb - vec3(${q.c.map(f).join(', ')})), 0.01);`),
      ...pr.pts.map((q) => `ok *= step(abs(qHeight(vec2(${f(q.x)}, ${f(q.z)}), 0.0) - ${f(q.h)}), ${tol(q.h)});`),
    ].join('\n          ');
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: pr.uniforms, // (the fine ground's own: shared, not disposed here)
      vertexShader: `${pr.glsl}
        varying float vOk;
        void main() {
          float ok = 1.0;
          ${checks}
          vOk = ok;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: 'varying float vOk; void main() { gl_FragColor = vec4(vOk, 0.0, 0.0, 1.0); }',
      depthTest: false, depthWrite: false,
    });
    const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(mesh);
    const rt = new THREE.WebGLRenderTarget(4, 4);
    const prevTarget = renderer.getRenderTarget(), prevColor = new THREE.Color(), prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(prevColor);
    const px = new Uint8Array(4 * 4 * 4);
    let ok = false;
    try {
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 1); renderer.clear();
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(rt, 0, 0, 4, 4, px);
      ok = px[0] > 200 && px[px.length - 4] > 200;
    } catch (e) {
      console.error(e);
    } finally {
      renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevColor, prevAlpha);
      rt.dispose(); g.dispose(); mat.dispose();
    }
    if (!ok) console.warn('the fine ground reads the terrain wrong on this GPU: coarse ground only');
    return ok;
  }

  // ------------------------------------------------------------------ loop
  const H = 1 / 500;
  const LESSON_STEPS = 8;           // lessons tick every 8 physics steps...
  const LESSON_DT = LESSON_STEPS * H; // ...16 ms: the lesson clock, live and in a replay
  /** Dynamic resolution, in steps of RES_STEPS. Called twice a second with the measured FPS.
   *  Below 40 FPS for ~2 s: a step down (still slow at the lowest, shadows go off, for good: back
   *  on, every material recompiles). At 55 FPS or more (the screen's refresh, as good as it
   *  gets) for ~5 s: a step up. A step up that turns out too slow is the ceiling for a while,
   *  each time twice as long (20 s, 40 s, 80 s...), so it settles instead of see-sawing. The step
   *  it settles on is kept (per quality, in the page's storage) and the next flight starts there,
   *  instead of slow frames while it walks down again. */
  const RES_STEPS = [1, 0.85, 0.72, 0.61, 0.5];
  const RES_KEY = (q) => 'quadro.resStep.' + q;
  function savedResStep(q) {
    try { const v = Number(window.localStorage && window.localStorage.getItem(RES_KEY(q))); return v > 0 && v < RES_STEPS.length ? Math.floor(v) : 0; } catch (e) { return 0; }
  }
  function saveResStep() {
    try { if (window.localStorage) window.localStorage.setItem(RES_KEY(state.quality), String(state.resStep)); } catch (e) { /* (no storage: starts at full) */ }
  }
  function setResStep(k) { state.resStep = k; state.resScale = RES_STEPS[k]; resize(); }
  function adaptQuality(fps) {
    const a = state.adapt;
    if (state.paused || state.hidden) { a.slowT = 0; a.fastT = 0; return; }
    state.adaptT += 0.5; a.t += 0.5;
    if (state.adaptT < 3) return; // let the first frames (shader compile, uploads) pass
    a.slowT = fps < 40 ? a.slowT + 0.5 : 0;
    a.fastT = fps >= 55 ? a.fastT + 0.5 : 0;
    if (a.slowT >= 2) {
      a.slowT = 0; a.fastT = 0;
      // (soon after a step up: that step is too much)
      if (a.t - a.upT < 6 && state.resStep < a.upFrom) { a.ceil = a.upFrom; a.ceilUntil = a.t + a.hold; a.hold *= 2; }
      if (state.resStep < RES_STEPS.length - 1) { setResStep(state.resStep + 1); saveResStep(); }
      else if (renderer.shadowMap.enabled) { renderer.shadowMap.enabled = false; state.scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((mm) => { mm.needsUpdate = true; }); }); }
    } else if (a.fastT >= 5 && state.resStep > 0) {
      a.fastT = 0;
      const ceil = a.t < a.ceilUntil ? a.ceil : 0;
      if (state.resStep - 1 < ceil) return;
      a.upFrom = state.resStep; a.upT = a.t;
      setResStep(state.resStep - 1); saveResStep();
    }
  }

  // ------------------------------------------------------------------ performance readout
  // Settings > Show performance stats (or ?perf=1): CPU ms per frame for physics, scene update and
  // render submission, draw calls, triangles, render scale and the GPU / WebGL renderer, to tell a
  // slow device's bottleneck apart (GPU, CPU, or a software-rendering WebView).
  const perf = { on: false, el: null, phys: 0, upd: 0, draw: 0, n: 0, t: 0, gpu: '', load: '' };
  function perfInit(on) {
    perf.on = !!on;
    if (!perf.on || perf.el) return;
    perf.el = document.createElement('div');
    perf.el.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:10;font:11px/1.35 monospace;color:#fff;background:rgba(0,0,0,.55);padding:4px 6px;border-radius:4px;pointer-events:none;white-space:pre';
    document.body.appendChild(perf.el);
    try {
      const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
      perf.gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).slice(0, 60);
    } catch (e) { perf.gpu = '?'; }
  }
  function perfFrame(now, phys, upd, draw) {
    perf.phys += phys; perf.upd += upd; perf.draw += draw; perf.n++;
    if (now - perf.t < 500) return;
    const k = 1 / Math.max(1, perf.n), r = renderer.info.render;
    perf.el.textContent = `${Math.round(state.fps)} FPS  ${(1000 / Math.max(1, state.fps)).toFixed(1)} ms/frame  ${renderer.getPixelRatio().toFixed(2)}x ${window.innerWidth}x${window.innerHeight}
` +
      `CPU ms  phys ${(perf.phys * k).toFixed(1)}  update ${(perf.upd * k).toFixed(1)}  render ${(perf.draw * k).toFixed(1)}
` +
      `${r.calls} draws  ${Math.round(r.triangles / 1000)}k tris  shadows ${renderer.shadowMap.enabled ? 'on' : 'off'}  ${state.quality}  ground ${perf.ground || '?'}  depth ${state.logDepth ? 'log' : 'plain'}
${perf.gpu}` +
      (perf.load ? `
load ms  ${perf.load}` : '');
    perf.phys = perf.upd = perf.draw = 0; perf.n = 0; perf.t = now;
  }

  /** Compass bearing (deg, 0..359) the wind comes from; 0 in calm air. */
  function windFrom(w) {
    if (Math.hypot(w.x, w.z) < 0.05) return 0;
    const b = Math.round(Math.atan2(-w.x, w.z) / DEG);
    return (b + 360) % 360;
  }

  /** Tricks are named as they are flown, in any flight (lessons.js TrickDetector; the app shows
   *  the name). Not in the acro tricks lesson, which counts them itself, nor in GPS mode, which
   *  can't fly them; not in a replay. */
  function trickTick(d) {
    if (state.replay || state.lesson.countsTricks) return; // (the tricks lesson and a practice say it themselves)
    const det = state.tricks || (state.tricks = new window.QLessons.TrickDetector());
    if (d.mode === 'beginner' || !d.armed || d.crashed) { det.reset(); return; }
    const t = det.update(LESSON_DT, d), a = det.attempt;
    if (t) send({ t: 'event', e: 'trick', msg: t });
    // a trick tried that didn't count: what was missing (the app shows it when the coach is on).
    // Not for a flip from a hover: in free flight that is a flip, not a power loop gone wrong
    // (a practice or the tricks lesson says it all the same).
    else if (a && !a.ok && !a.checks.some((c) => c.k === 'speed' && c.v < 11)) send({ t: 'event', e: 'trickMiss', msg: window.QLessons.trickMissText(a) });
  }

  /** One lesson tick (live). Completion and failure are reported the moment they happen. */
  function lessonTick(d, now) {
    trickTick(d);
    const st = state.lesson.tick(LESSON_DT, d);
    if (!st) return;
    state.lst = st;
    // a target struck (target hunt): the app gives the controller a jolt
    const hits = state.lesson.hits | 0;
    if (hits > (state.hitsSeen | 0) && !state.replay) send({ t: 'event', e: 'hit' });
    state.hitsSeen = hits;
    if (state.lessonDone) return; // (it keeps ticking: some lessons animate on)
    // lessons with several sorties (target hunt) put a fresh drone back on the pad themselves
    if (st.respawn) {
      // sample the hit / loss pose and the fresh drone on the pad (same time stamp: the replay
      // jumps instead of flying between them), so a replay reproduces the hit exactly
      if (state.attemptOn) state.recorder.finish(state.attemptT, d, state.input);
      respawnDrone();
      if (state.attemptOn) state.recorder.finish(state.attemptT + 0.001, d, state.input);
    }
    if (st.done) {
      state.lessonDone = true; state.attemptOn = false;
      // the recording goes first, so the host can keep it if this run is a new best
      state.recorder.finish(state.attemptT, d, state.input);
      coachReport('done'); // (before the completion: the app shows the debrief in its dialog)
      send(Object.assign({ t: 'rec', lesson: state.lesson.id, preset: state.cfg.preset || 'fpv' }, state.recorder.toJSON()));
      send({ t: 'lesson', text: st.text, progress: 1, done: true, score: st.score, time: +state.attemptT.toFixed(2) });
    } else if (st.failed) {
      // once per crash: the status cannot change until the pilot resets
      if (!state.lessonFailedSent) { state.lessonFailedSent = true; send({ t: 'lesson', text: st.text, progress: st.progress, failed: true }); }
    }
  }

  const CHECKPOINT_S = 10;         // replay: lesson state saved this often (s)
  const STILL_REDRAW_MS = 500;     // a still picture (paused, replay stopped) is redrawn this often anyway
  function frame(now) {
    if (state.disposed) return;
    state.raf = requestAnimationFrame(frame);
    let dt = (now - state.last) / 1000; state.last = now;
    if (dt > 0.1) dt = 0.1;
    if (!state.loaded || state.gfxLost || (state.hidden && state.paused)) return; // covered by another screen, or no GPU
    const d = state.drone;
    // nothing moves while paused (or behind the lesson-complete dialog) or in a stopped replay:
    // draw only after a command or a resize, not 60 times a second (battery, heat, fan noise)
    // (for a moment after a change, or after stopping, drawing goes on: the camera glides to its place)
    const still = !!(state.paused || (state.replay && !state.replay.playing));
    if (state.dirty || still !== state.wasStill) state.wakeT = now + 800;
    if (state.dirty) state.telemT = 0; // and tell the app what changed straight away (replay seek)
    state.dirty = false; state.wasStill = still;
    if (still && now > state.wakeT && now - state.drawnT < STILL_REDRAW_MS) return;
    state.drawnT = now;
    // (a replay catching up with a seek is slow on purpose: not a sign of a slow GPU)
    if (state.replay && state.replay.seekTo != null) { state.fpsAcc = 0; state.fpsN = 0; state.adapt.slowT = 0; state.adapt.fastT = 0; }
    else if (!still) {
      state.fpsAcc += dt; state.fpsN++;
      if (state.fpsAcc > 0.5) { state.fps = state.fpsN / state.fpsAcc; state.fpsAcc = 0; state.fpsN = 0; adaptQuality(state.fps); }
    }

    const tP0 = performance.now();
    if (state.replay) {
      if (!state.paused || state.replay.seekTo != null) replayStep(dt);
    } else if (!state.paused) {
      // Physics, the attempt clock and the lessons advance together, step by step: a lesson ticks
      // every LESSON_STEPS steps on the pose of that very moment, at attempt time k * LESSON_DT -
      // the times and (interpolated) poses a replay ticks it on, so it re-runs the same way.
      state.acc += dt;
      let n = 0;
      state.lst = null;
      while (state.acc >= H && n < 60) {
        state.prevPos.copy(d.pos); state.prevQ.copy(d.q); // for drawing between steps (below)
        d.step(H, state.input); state.acc -= H; n++;
        // the attempt (and the lesson clock with it) starts when the motors are armed
        if (d.armed && !state.attemptOn && !state.lessonDone && !d.crashed) { state.attemptOn = true; state.lsteps = 0; }
        if (d.crashed && state.attemptOn) {
          // the moment of the crash ends the recording's flight: the coach reads what led to it
          state.recorder.finish(state.attemptT, d, state.input);
          coachReport('crash');
          state.coachCrashed = true;
        }
        if (d.crashed) state.attemptOn = false;
        if (state.attemptOn) state.attemptT += H;
        if (++state.lsteps >= LESSON_STEPS) { state.lsteps = 0; lessonTick(d, now); }
      }
      if (n >= 60) state.acc = 0;
      if (n === 0 && !state.lerpOk) snapPose();
      state.lerpOk = true;
      updateStats(dt, d);
      if (state.attemptOn) state.recorder.sample(state.attemptT, d, state.input);
      const st = state.lst;
      // progress text: a few times a second is plenty
      if (st && !state.lessonDone && !st.failed && now - state.lessonT > 150) { state.lessonT = now; send({ t: 'lesson', text: st.text, progress: st.progress }); }
    }

    // Drawn where the drone is *now*, between the last two 500 Hz steps by the time left over in
    // the accumulator - not at the last step: at 144 Hz a frame gets 3 or 4 steps, and the
    // uneven jumps showed as judder (+-14 % apparent speed). The true pose is put back below.
    const lerp = !state.replay && !state.paused && state.lerpOk;
    if (lerp) {
      state.curPos.copy(d.pos); state.curQ.copy(d.q);
      const a = Math.min(1, state.acc / H);
      d.pos.lerpVectors(state.prevPos, state.curPos, a);
      d.q.slerpQuaternions(state.prevQ, state.curQ, a);
    }
    const tU0 = performance.now();
    updateCamera(dt);
    updateModel(still ? 0 : dt);
    // (how hard the props blow: their thrust over the drone's weight, none disarmed or crashed)
    const blow = d.armed && !d.crashed ? Math.min(1.5, (d.motorThrust[0] + d.motorThrust[1] + d.motorThrust[2] + d.motorThrust[3]) / (d.p.mass * 9.81)) : 0;
    state.world.update(state.paused ? 0 : dt, camera.position, d.pos, d.wind, blow);

    // video link degradation (FPV only): the overlay's static; with the feed's pass (digital,
    // analog) the link is the pass's, the overlay's only the crash's
    const kind = feedKind();
    let noise = 0;
    if (state.view !== 'fpv') { state.feedHist.length = 0; state.feedShown = false; }
    if (state.view === 'fpv') {
      updateLink(state.paused ? 0 : dt, d);
      noise = kind ? 0 : Math.pow(1 - d.rssi, 1.6) * 0.95;
      if (d.crashed) { state.staticT += dt; noise = Math.max(noise, Math.max(0, 0.7 - state.staticT * 0.5)); } else state.staticT = 0;
    }
    overlayMat.uniforms.amount.value = noise;
    overlayMat.uniforms.time.value = now / 1000;

    const tR0 = performance.now();
    renderer.info.reset(); // (the frame's counts: the post chain renders a dozen times; autoReset is off)
    renderer.clear();
    if (kind) {
      // (the FPV view the feed's; the others plain)
      const fpv = state.view === 'fpv', u = feed.uniforms;
      const K = fpv ? window.QFeed.KINDS[kind] : window.QFeed.PLAIN, look = window.QFeed.linkLook(kind, fpv ? state.linkQ : 1);
      u.uBarrel.value = fpv ? window.QFeed.barrelFor(camera.fov) : 0;
      u.uFringe.value = K.fringe; u.uVignette.value = K.vignette;
      u.uReadout.value = K.readout; u.uShutter.value = K.shutter;
      u.uW.value.copy(state.feedW).clampLength(0, 30);
      u.uTime.value = now / 1000;
      u.uSnow.value = look.snow; u.uTear.value = look.tear; u.uColour.value = look.colour;
      u.uBlock.value = look.block; u.uSoft.value = look.soft; u.uBlack.value = look.black;
      const restore = feed.widen(camera);
      drawMirror();
      renderer.setRenderTarget(feed.target);
      if (post) post.render(state.scene, camera, dt, sunShafts());
      else { renderer.clear(); renderer.render(state.scene, camera); }
      restore();
      feed.render(null, !post);
    } else if (post) { drawMirror(); post.render(state.scene, camera, dt, sunShafts()); }
    else { drawMirror(); renderer.render(state.scene, camera); }
    if (perf.on) perfFrame(now, tU0 - tP0, tR0 - tU0, performance.now() - tR0);
    if (noise > 0.01) renderer.render(overlayScene, overlayCam);
    if (lerp) { d.pos.copy(state.curPos); d.q.copy(state.curQ); }

    // audio
    if (state.replay && !state.replay.playing) audio.silence();
    else if (!state.paused) {
      const air = d.vel.distanceTo(d.wind);
      audio.update(d, camera.position.distanceTo(d.pos), air, state.view === 'fpv');
    }

    // telemetry ~25 Hz
    if (now - state.telemT > 40) {
      state.telemT = now;
      tmpE.setFromQuaternion(d.q, 'YXZ');
      const hs = Math.hypot(d.vel.x, d.vel.z);
      // Position as the remote knows it: from GPS. Without a fix it stays at the last fixed point
      // (the map's drone marker stops there and home is out of reach) until the fix returns.
      const fix = state.gpsFix || (state.gpsFix = { x: d.pos.x, z: d.pos.z });
      if (!d.fail.gps) { fix.x = d.pos.x; fix.z = d.pos.z; }
      send({
        t: 'telem',
        // alt: above the ground below (vision sensors, lessons, stats); h: above the take-off point,
        // what a real remote's altimeter (barometer) shows
        alt: +d.agl.toFixed(2), h: +(d.pos.y - d.home.y - 0.06).toFixed(2), msl: +d.pos.y.toFixed(1), spd: +d.vel.length().toFixed(2), hs: +hs.toFixed(2), vs: +d.vel.y.toFixed(2),
        volt: +d.voltage.toFixed(2), cell: +(d.voltage / d.p.cells).toFixed(2), cellF: +(d.vFilt / d.p.cells).toFixed(2), pct: Math.round(d.soc * 100), amp: +d.current.toFixed(1), mah: Math.round(d.mah),
        thr: +d.thrBase.toFixed(3), armed: d.armed, mode: d.mode, dist: Math.round(Math.hypot(fix.x - d.home.x, fix.z - d.home.z)),
        rssi: +d.rssi.toFixed(2),
        // a replay has no battery or flight clock (the recording holds poses, sticks and motors):
        // its timer is the attempt clock
        ft: +(state.replay ? state.attemptT : d.flightTime).toFixed(1), hdg: Math.round(d.heading), pitch: Math.round(tmpE.x / DEG), roll: Math.round(-tmpE.z / DEG),
        crashed: d.crashed, reason: d.crashReason, kind: d.crashKind, view: state.view, fps: Math.round(state.fps), res: +(renderer.getPixelRatio()).toFixed(2), sh: renderer.shadowMap.enabled, fs: d.failsafe, vrs: +(d.vrs || 0).toFixed(2),
        wind: +d.wind.length().toFixed(1), wdir: windFrom(d.wind), ground: d.onGround, rth: d.rth ? d.rth.phase : undefined,
        ub: d.endlessBattery || undefined, us: d.endlessSignal || undefined, // practice: no battery / range limit
        nogps: d.fail.gps || undefined, mout: d.fail.motor >= 0 || undefined, fland: d.forceLand || undefined,
        mot: d.motor.map(v => +v.toFixed(3)), // actual motor speeds 0..1, Betaflight order M1..M4
        rp: state.replay ? [+state.replay.t.toFixed(2), +state.replay.track.duration.toFixed(2), state.replay.playing ? 1 : 0, state.replay.speed] : undefined,
        in: state.replay ? [state.input.roll, state.input.pitch, state.input.yaw, state.input.throttle].map(v => +v.toFixed(3)) : undefined,
        odo: +state.odo.toFixed(2), air: +state.air.toFixed(2), at: +state.attemptT.toFixed(1),
        x: +fix.x.toFixed(1), z: +fix.z.toFixed(1), hx: +d.home.x.toFixed(1), hz: +d.home.z.toFixed(1),
        pl: [+pilotX(d).toFixed(1), +pilotZ(d).toFixed(1)],
        gim: !!d.p.gimbal, vis: !!d.p.vision, // stabilised camera; downward vision sensors
        mk: state.lesson.markers().map(m => [Math.round(m[0]), Math.round(m[1]), m[2]]),
      });
    }
  }
  state.raf = requestAnimationFrame(frame);

  // ------------------------------------------------------------------ standalone debug mode
  if (!embedded) {
    const params = new URLSearchParams(location.search);
    state.shot = params.get('shot') === '1';
    const keys = new Set();
    window.addEventListener('keydown', (e) => {
      keys.add(e.code);
      if (e.code === 'Space') command('arm');
      if (e.code === 'KeyR') command('reset');
      if (e.code === 'KeyH') command('rth');
      if (e.code === 'KeyC') command('view', {});
      if (e.code === 'KeyM') { const ms = ['beginner', 'angle', 'horizon', 'acro']; command('mode', { v: ms[(ms.indexOf(state.drone.mode) + 1) % 4] }); console.log('mode', state.drone.mode); }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    let thr = 0;
    setInterval(() => {
      if (!state.drone) return;
      const beginner = state.drone.mode === 'beginner';
      const ax = (a, b) => (keys.has(a) ? 1 : 0) - (keys.has(b) ? 1 : 0);
      if (beginner) thr = 0.5 + 0.5 * ax('KeyW', 'KeyS');
      else thr = Math.max(0, Math.min(1, thr + ax('KeyW', 'KeyS') * 0.016));
      state.input.throttle = thr;
      state.input.yaw = ax('KeyD', 'KeyA');
      state.input.pitch = ax('ArrowUp', 'ArrowDown');
      state.input.roll = ax('ArrowRight', 'ArrowLeft');
    }, 16);
    load({ map: params.get('map') || 'hills', lesson: params.get('lesson') || 'free', quality: params.get('q') || 'high', perf: params.get('perf') === '1',
      cfg: { preset: params.get('preset') || 'fpv', mode: params.get('mode') || 'angle', wind: 3, windDir: 325, turbulence: 0.5, feed: params.get('feed') || 'clean',
        // (?shafts=on, ?mirror=off, ?bloom=on: the advanced graphics, #454)
        gfx: { shafts: params.get('shafts'), mirror: params.get('mirror'), bloom: params.get('bloom') } }, view: params.get('view') || 'fpv',
      time: params.get('time') || 'noon', weather: params.get('weather') || 'clear', demo: params.get('demo') || undefined });
  } else {
    send({ t: 'ready', softwareGpu: softwareGpu() });
  }
})();
