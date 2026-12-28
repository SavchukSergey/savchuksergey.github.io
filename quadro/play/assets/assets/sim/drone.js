// Quadcopter rigid-body physics, motor/battery/aero model and Betaflight-like flight controller.
//
// Frames: world is three.js Y-up (x east, z south). Body frame: +X right, +Y up, -Z forward.
// Body angular velocity w: pitch-up = +w.x, yaw-left = +w.y, roll-left = +w.z.
(function () {
  'use strict';
  const V3 = THREE.Vector3, Q = THREE.Quaternion;
  const G = 9.81, RHO = 1.225;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const wrapPi = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  const DEG = Math.PI / 180;

  const PRESETS = {
    trainer: {
      name: 'Trainer (camera drone)',
      mass: 0.95, arm: 0.125, I: [0.0105, 0.019, 0.0105],
      fmax: 5.4, tau: 0.055, kq: 0.018, propR: 0.12, pitchSpeed: 22,
      // a camera drone's drag (as the Mavic's): it holds its place in a storm; its 7 m/s is the GPS
      // limit, not a drag ceiling (with 0.04 / 0.028 it topped out at ~10 m/s and blew away in 8 m/s)
      cda: [0.011, 0.03, 0.011], rotorDrag: 0.012,
      cells: 3, capacity: 4.0, imax: 34.6, rint: 0.018, iidle: 0.4,
      rateP: [7, 7.5, 7], rateI: [14, 12, 14], maxAngle: 35,
      angleP: 3.6, crashSpeed: 4.5, camTilt: 0, gimbal: true, vision: true, fovDiag: 84,
      yawMax: 150,                // camera drones yaw slowly (deg/s), whatever the rate profile
      gpsMaxSpeed: 7,             // what it reaches at the GPS tilt limit (the default 9 it can't)
      color: 0xd8dde3,
    },
    fpv: {
      name: '5" Freestyle FPV',
      mass: 0.65, arm: 0.08, I: [0.0021, 0.0038, 0.0021],
      fmax: 12.5, tau: 0.024, kq: 0.016, propR: 0.0635, pitchSpeed: 65, // 5x4.3 props at ~30k rpm (6S): a 35-40 m/s quad
      cda: [0.007, 0.02, 0.006], rotorDrag: 0.016,
      // (rint: a 6S pack's ~6.5 mOhm a cell, 0.6 V of sag on a punch; iidle: the electronics and the
      // motors' losses a hover adds: 8 minutes on a full pack, as a real 5" does)
      cells: 6, capacity: 1.3, imax: 127, rint: 0.04, iidle: 3.0,
      rateP: [18, 30, 18], rateI: [40, 75, 40],
      angleP: 7, crashSpeed: 7, camTilt: 25, gimbal: false, fovDiag: 150,
      obstacleCrash: 5,           // a carbon freestyle frame shrugs off gate and branch taps
      color: 0x2a2a2e,
    },
    whoop: {
      name: '3" Cinewhoop',
      mass: 0.32, arm: 0.06, I: [0.0009, 0.0016, 0.0009],
      fmax: 4.8, tau: 0.03, kq: 0.012, propR: 0.038, pitchSpeed: 30,
      cda: [0.012, 0.03, 0.012], rotorDrag: 0.022, // ducts: ~0.7 1/s
      // (an 850 mAh 4S: ~11 mOhm a cell, 0.6 V of sag; a ducted whoop hovers about 6 minutes)
      cells: 4, capacity: 0.85, imax: 63.7, rint: 0.045, iidle: 3.3,
      rateP: [15, 27, 15], rateI: [32, 60, 32],
      angleP: 6.5, crashSpeed: 6, camTilt: 15, gimbal: false, fovDiag: 150,
      obstacleCrash: 5,           // ducted props: a whoop bounces off walls
      assistSpeed: 7,             // GPS mode speed (not DJI firmware: no gpsMaxSpeed): what the ducts allow at its tilt limit
      color: 0x355a8a, ducts: true,
    },

    // ---- real aircraft (with their stock remote). Derived from published specs: take-off weight,
    // diagonal size, prop size, battery, hover flight time, speed / climb limits and camera FOV.
    // arm = diagonal / (2 sqrt 2); fmax from an estimated thrust-to-weight ratio; imax so that a full pack
    // hovers for the rated flight time; I ~ m arm^2; rotorDrag, cda and pitchSpeed (the prop's
    // zero-thrust inflow at full speed, ~1.2-1.3x geometric pitch x rpm) so the Sport speed is reached
    // at the Sport tilt limit (maxAngle), and the Manual-mode speed of the FPV drones (no tilt limit)
    // at the steepest tilt that still holds altitude.
    // gps*: limits in GPS (Normal) mode; radioRange: video/control link (CE figure, open field).
    // fovDiag: lens diagonal FOV, converted to the viewport's vertical FOV in main.js.
    mini4pro: {
      name: 'DJI Mini 4 Pro',     // 249 g, 247 mm, 6" props, 2S 2590 mAh, 34 min, 16 m/s, 5 m/s climb
      mass: 0.249, arm: 0.087, I: [0.00135, 0.00243, 0.00135],
      fmax: 1.59, tau: 0.04, kq: 0.015, propR: 0.076, pitchSpeed: 31,
      cda: [0.00492, 0.02, 0.00492], rotorDrag: 0.0041,
      cells: 2, capacity: 2.59, imax: 16.1, rint: 0.03, iidle: 0.3,
      rateP: [9, 9, 9], rateI: [18, 15, 18], maxAngle: 35,
      angleP: 6, crashSpeed: 5, camTilt: 0, gimbal: true, attiHold: true, vision: true, fovDiag: 82, yawMax: 150, // 249 g: survives a 1 m drop
      gpsMaxSpeed: 12, gpsClimbRate: 5, gpsDescentRate: 5, radioRange: 10000,
      color: 0x9aa0a8,
    },
    air3: {
      name: 'DJI Air 3',          // 720 g, 8" props, 4S 4241 mAh, 46 min, 21 m/s, 10 m/s climb (sport)
      mass: 0.72, arm: 0.127, I: [0.00828, 0.01493, 0.00828],
      fmax: 4.24, tau: 0.05, kq: 0.017, propR: 0.10, pitchSpeed: 35,
      cda: [0.00732, 0.025, 0.00732], rotorDrag: 0.00854,
      cells: 4, capacity: 4.241, imax: 17.4, rint: 0.02, iidle: 0.4,
      rateP: [7.5, 7.5, 7.5], rateI: [15, 12, 15], maxAngle: 35,
      angleP: 3.8, crashSpeed: 4.5, camTilt: 0, gimbal: true, attiHold: true, vision: true, fovDiag: 82, yawMax: 150,
      gpsMaxSpeed: 12, gpsClimbRate: 6, gpsDescentRate: 6, radioRange: 10000,
      color: 0x8c949c,
    },
    mavic3pro: {
      name: 'DJI Mavic 3 Pro',    // 958 g, 380 mm, 9.4" props, 4S 5000 mAh, 43 min, 21 m/s, 8 m/s climb
      mass: 0.958, arm: 0.134, I: [0.01228, 0.02213, 0.01228],
      fmax: 5.4, tau: 0.055, kq: 0.018, propR: 0.12, pitchSpeed: 33,
      cda: [0.01024, 0.03, 0.01024], rotorDrag: 0.01152,
      cells: 4, capacity: 5.0, imax: 20.5, rint: 0.018, iidle: 0.5,
      rateP: [10, 9, 10], rateI: [20, 15, 20], maxAngle: 35,
      angleP: 5, crashSpeed: 4.5, camTilt: 0, gimbal: true, attiHold: true, vision: true, fovDiag: 84, yawMax: 150,
      gpsMaxSpeed: 15, gpsClimbRate: 6, gpsDescentRate: 6, radioRange: 8000,
      color: 0x6e747b,
    },
    inspire3: {
      name: 'DJI Inspire 3',      // 3995 g, 695 mm, 16" props, 2x TB51 (6S 8560 mAh), 28 min, 26 m/s
      mass: 3.995, arm: 0.246, I: [0.17126, 0.30875, 0.17126],
      fmax: 21.56, tau: 0.07, kq: 0.045,   // 16" props: torque/thrust ratio grows with diameter
      propR: 0.21, pitchSpeed: 40,
      cda: [0.0324, 0.05, 0.02916], rotorDrag: 0.04795,
      cells: 6, capacity: 8.56, imax: 51.3, rint: 0.012, iidle: 1.0,
      rateP: [9, 7.5, 9], rateI: [18, 12, 18], maxAngle: 40, // Sport tilt, as the Inspire 2's S mode
      angleP: 3.6, crashSpeed: 4, camTilt: 0, gimbal: true, attiHold: true, vision: true, fovDiag: 84, yawMax: 120,
      gpsMaxSpeed: 14, gpsClimbRate: 8, gpsDescentRate: 8, radioRange: 8000,
      color: 0x4a4f56, gear: true,
    },
    avata2: {
      name: 'DJI Avata 2',        // 377 g ducted, 3" props, 4S 2150 mAh, 23 min, 8 m/s Normal, 155 deg lens
      mass: 0.377, arm: 0.064, I: [0.00108, 0.00195, 0.00108],
      fmax: 3.24, tau: 0.03, kq: 0.012, propR: 0.038, pitchSpeed: 60,
      cda: [0.0063, 0.018, 0.0063], rotorDrag: 0.01232,
      cells: 4, capacity: 2.15, imax: 31, rint: 0.025, iidle: 0.4,
      rateP: [15, 27, 15], rateI: [32, 60, 32],
      angleP: 6.5, crashSpeed: 6, camTilt: 10, gimbal: false, vision: true, fovDiag: 155,
      obstacleCrash: 4.5,         // ducted props, built to bump into things
      gpsMaxSpeed: 8, gpsClimbRate: 6, gpsDescentRate: 6, radioRange: 10000,
      color: 0x3c4046, ducts: true,
    },
    djifpv: {
      name: 'DJI FPV',            // 795 g, 5.3" props, 6S 2000 mAh, 20 min, 39 m/s Manual, 150 deg lens
      mass: 0.795, arm: 0.087, I: [0.00424, 0.00764, 0.00424],
      fmax: 8.77, tau: 0.026, kq: 0.016, propR: 0.067, pitchSpeed: 80,
      cda: [0.0066, 0.022, 0.0054], rotorDrag: 0.01584,
      cells: 6, capacity: 2.0, imax: 48, rint: 0.022, iidle: 0.5,
      rateP: [16, 27, 16], rateI: [36, 66, 36],
      angleP: 6.5, crashSpeed: 6.5, camTilt: 20, gimbal: false, vision: true, fovDiag: 150,
      gpsMaxSpeed: 15, gpsClimbRate: 8, gpsDescentRate: 5, radioRange: 6000, // (DJI: N mode 15 m/s, 8 up, 5 down)
      color: 0x2c2f33,
    },
  };

  /** I-term gain factor (0..1): none while the mixer is saturated, fading out with a fast-moving
   *  setpoint (hp) or a large error. A plain function: the controller runs at 500 Hz. */
  function itermRelax(sat, hp, err) {
    return sat ? 0 : clamp(1 - Math.abs(hp) / TUNING.itermRelaxRate, 0, 1) * clamp(1 - Math.abs(err) / TUNING.itermErrLimit, 0, 1);
  }

  /** Preset by id; unknown ids (including inherited names like 'toString') fall back to the 5". */
  function presetOf(id) { return Object.prototype.hasOwnProperty.call(PRESETS, id) ? PRESETS[id] : PRESETS.fpv; }

  /** Vertical camera FOV (deg) for a viewport of aspect w/h, from the lens's diagonal FOV (what
   *  spec sheets quote). Matching the diagonal keeps the real framing on any screen shape. FPV lenses
   *  (150 deg+) are fisheyes; a rectilinear view that wide stretches the edges badly, so it is capped. */
  function presetFov(p, aspect) {
    const t = Math.tan(p.fovDiag * DEG / 2) / Math.sqrt(1 + aspect * aspect);
    // ... and on very wide (phone) screens keep the horizontal span under 140 deg
    return Math.min(110, 2 * Math.atan(t) / DEG, 2 * Math.atan(Math.tan(70 * DEG) / aspect) / DEG);
  }

  // Model constants shared by all presets (exported as QDrone.TUNING so the host and tests use them).
  /** A rotor's (prop and motor bell) inertia times its top speed (kg m^2 rad/s): with
   *  d(motor)/dt it gives the reaction torque. Top speed from the thrust, T = Ct rho n^2 D^4
   *  (Ct ~0.1); inertia ~ 1.5e-4 * fmax * R^2 (a 5" rotor: 7.5e-6 kg m^2), or the preset's jr. */
  function rotorJW(p) {
    const D = 2 * p.propR, n = Math.sqrt(p.fmax / (0.1 * 1.225 * D * D * D * D));
    const J = p.jr != null ? p.jr : 1.5e-4 * p.fmax * p.propR * p.propR;
    return J * 2 * Math.PI * n;
  }

  const TUNING = Object.freeze({
    gpsThrustMargin: 0.92,        // GPS / ATTI: the share of full thrust the tilt and climb may use (the rest: attitude control)
    motorIdle: 0.055,             // minimum motor command while armed (fraction of full), like dshot idle
    itermRelaxRate: 40 * DEG,     // setpoint high-pass (rad/s) above which I-term accumulation stops
    itermErrLimit: 120 * DEG,     // rate error (rad/s) above which I stops integrating (P handles transients)
    topContactReach: 0.3,         // a contact point this far (m) below a box top is resting on it
    topArrive: 0.02,              // ... if it was no further below it the step before (m), or rested on it
    rateFF: 0.5,                  // rate loop setpoint feed-forward (Betaflight 'FF'): the setpoint's
                                  // angular acceleration is commanded directly, P only trims the rest
    flapAccel: 0.1,              // blade flapping: rad/s^2 of nose-up per m/s of edgewise airflow at hover thrust
    gustAccel: 0.5,               // turbulence rocks the drone: rad/s^2 per m/s of gust strength
    canopySnagSpeed: 0.6,         // coming down onto a tree's canopy faster than this (m/s) catches the props: a crash
    obstacleCrashSpeed: 2.2,      // side impacts with trees / walls / gates faster than this (m/s) break the drone (a preset's obstacleCrash overrides it)
    skidCrashSpeed: 5,            // armed and sliding along the ground faster than this (m/s): the props strike it, the
                                  // frame cartwheels (a belly landing at 20 m/s came to rest upright)
    scrapeCrashSpeed: 6,          // armed and scraping along a wall faster than this (m/s): the props catch on it
    maxContactDepth: 0.15,        // a contact deeper than this (m) is pushed out, not sprung (a hard dive goes 9 cm)
    maxSpin: 250,                 // rad/s: the body rate is held below this
    steepFaceNy: 0.7,             // terrain steeper than this (normal y; ~45 deg) is hit like a wall
    contactStiffness: 900,        // ground spring (N/m) for a 0.65 kg drone; scaled with mass
    contactDamping: 18,           // ground damper (N s/m) for a 0.65 kg drone; scaled with mass
    contactRefMass: 0.65,
    groundFriction: 0.7,          // Coulomb friction coefficient
    frictionStiffness: 3000,      // static-friction spring per contact, per kg (N/m/kg)
    frictionDamping: 40,          // tangential damping per contact, per kg (N s/m/kg)
    radioRange: 650,              // full signal up to this distance from the pilot (m)
    radioFade: 500,               // signal fades to zero over this further distance (m)
    failsafeRecoverRssi: 0.25,    // link quality needed to leave failsafe
    // GPS mode is tuned like a consumer camera drone in its normal mode: gentle, predictable.
    gpsMaxSpeed: 9,               // GPS mode horizontal speed at full stick (m/s)
    gpsAccel: 3.5,                // GPS mode: target speed ramps up at most this fast (m/s^2)
    gpsBrake: 5.0,                // ... and down (braking) at most this fast (m/s^2)
    gpsJerk: 6,                   // how quickly the commanded acceleration may fade (m/s^3)
    gpsYawRate: 90 * DEG,         // GPS mode yaw rate at full stick
    stickExpo: 0.3,               // cubic expo for GPS / Angle stick shaping (softer around centre)
    headingP: 4,                  // Angle / Horizon heading hold gain (1/s)
    gpsClimbRate: 4.5,            // GPS mode climb / descent rates at full stick (m/s)
    gpsDescentRate: 3.0,
    yawLowpassHz: 40,             // yaw PID output low-pass (Hz)
    gpsMaxTilt: 25 * DEG,         // GPS mode tilt limit
    gpsLead: 1.5,                 // m/s the commanded GPS speed may run ahead of the real speed
    landingSpeed: 0.7,            // GPS mode: descent rate limit at touchdown (m/s) ...
    landingSlowdown: 0.9,         // ... growing by this much per metre of height (1/s)
    gpsVelP: 2.2, gpsVelI: 0.8,   // GPS velocity loop gains (presets may override velP / velI)
    rthAlt: 30,                   // Return-to-Home altitude above the home point (m), or higher if already higher
    rthSpeed: 10,                 // Return-to-Home cruise speed (m/s), capped by the drone's GPS speed
    forceLandSoc: 0.08,           // camera drones land themselves below this charge (GPS mode)
    attiTilt: 18,                 // ATTI (GPS lost): tilt (deg) at full stick, no position hold
    leeSlope: 0.15,               // upwind ground rising this steeply above the drone = full lee
    leeShelter: 0.7,              // fraction of the mean wind blocked in full lee
    leeGust: 0.6,                 // extra gust strength (x wind speed) in full lee
    slopeWindDepth: 40,           // the air follows the ground's slope this high above it (m, fading): lift on a
                                  // windward face, sink down a lee slope (where the flow has not broken away)
    gustLength: 11,               // gusts' size (m): their time is this over the speed through the air (a hover in
                                  // 6 m/s of wind: 1.8 s; light wind: slow swells; fast flight cuts through them)
  });
  /** GPS mode's speed at full stick (m/s) for preset [p]. */
  const gpsSpeed = (p) => p.gpsMaxSpeed || p.assistSpeed || TUNING.gpsMaxSpeed;

  // distances upwind (m) where the terrain is checked for shelter
  const LEE_SAMPLES = [15, 35, 70, 140];

  // Motor layout (Betaflight numbering, props-in): x, z, spin (reaction torque sign about +Y)
  const MOTORS = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];

  /** Cubic stick expo used by the self-levelling modes: f(x) = (1-k) x + k x^3, f(1) = 1. */
  function stickExpo(x) {
    const k = TUNING.stickExpo;
    return (1 - k) * x + k * x * x * x;
  }

  /** Betaflight "actual" rates (rad/s): center sensitivity (deg/s per unit stick near centre),
   *  max rate at full stick (deg/s) and expo, exactly as BF's applyActualRates:
   *  rate = center*x + max(0, max - center) * |x| * (x^5*expo + x*(1 - expo)). */
  function bfRate(x, center, max, expo) {
    const ax = Math.abs(x);
    const expof = ax * (Math.pow(ax, 5) * expo + ax * (1 - expo));
    return Math.sign(x) * (center * ax + Math.max(0, max - center) * expof) * DEG;
  }

  /** w x Iw (body frame, diagonal inertia I) into out. */
  function gyroTerm(I, x, y, z, out) {
    return out.set(y * I[2] * z - z * I[1] * y, z * I[0] * x - x * I[2] * z, x * I[1] * y - y * I[0] * x);
  }

  // Ornstein-Uhlenbeck gust process
  class Gust {
    constructor() { this.v = new V3(); }
    step(dt, sigma, tau) {
      const k = Math.sqrt(2 * dt / tau) * sigma;
      this.v.x += -this.v.x * dt / tau + k * gauss();
      this.v.y += -this.v.y * dt / tau + k * gauss() * 0.4;
      this.v.z += -this.v.z * dt / tau + k * gauss();
    }
  }
  // Resting LiPo cell voltage vs state of charge (typical discharge curve).
  const OCV_TABLE = [[0, 3.27], [0.05, 3.5], [0.1, 3.6], [0.2, 3.7], [0.3, 3.75], [0.4, 3.79], [0.5, 3.83],
    [0.6, 3.87], [0.7, 3.92], [0.8, 3.98], [0.9, 4.06], [1, 4.2]];
  function lipoOCV(soc) {
    for (let i = 1; i < OCV_TABLE.length; i++) {
      const [s1, v1] = OCV_TABLE[i];
      if (soc <= s1) { const [s0, v0] = OCV_TABLE[i - 1]; return v0 + (v1 - v0) * (soc - s0) / (s1 - s0); }
    }
    return 4.2;
  }
  /** Induced velocity of a rotor with hover inflow vh, in edgewise airflow vEdge and axial airflow
   *  vAxial >= 0 (climbing through its own wake's direction): Glauert's momentum equation
   *  vi * sqrt(vEdge^2 + (vAxial + vi)^2) = vh^2, by Newton's method from vh (4 steps: < 1e-9 vh). */
  function glauertInflow(vh, vEdge, vAxial) {
    const vh2 = vh * vh;
    let vi = vh;
    for (let k = 0; k < 4; k++) {
      const a = vAxial + vi, sq = Math.sqrt(vEdge * vEdge + a * a);
      vi = Math.max(1e-6 * vh, vi - (vi * sq - vh2) / (sq + vi * a / sq));
    }
    return vi;
  }

  function gauss() {
    let u = 0, v = 0; while (u === 0) u = Math.random(); while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---------------------------------------------------------------------------------------------
  class Drone {
    constructor(world, cfg) {
      this.world = world;
      this.configure(cfg);
      this.pos = new V3(); this.vel = new V3(); this.q = new Q(); this.w = new V3();
      this.motor = [0, 0, 0, 0]; this.motorCmd = [0, 0, 0, 0]; this.motorThrust = [0, 0, 0, 0];
      this.vrsNoise = [0, 0, 0, 0]; this._mix = [0, 0, 0, 0];
      this.gust = new Gust();
      this.wind = new V3();
      // scratch
      // scratch vectors, one per purpose (never shared between meanings within a step)
      this._f = new V3(); this._t = new V3(); this._up = new V3(); this._vrel = new V3(); this._vb = new V3();
      this._wt = new V3(); this._ww = new V3(); this._kick = new V3(); this._g = new V3();
      this._q = new Q(); this._qi = new Q(); this._e = new THREE.Euler(); this._eT = new THREE.Euler(); this._upT = new V3();
      this._n = new V3(); this._pw = new V3(); this._pv = new V3(); this._r = new V3();
      this.reset();
    }

    configure(cfg) {
      this.cfg = cfg;
      this.p = Object.assign({}, presetOf(cfg.preset));
      // DJI's flight controller (the camera drones, the trainer, and DJI's FPV drones): failsafe
      // RTH and the critical-battery landing in every mode, not only in GPS mode
      this.p.djiFirmware = this.p.gimbal === true || this.p.gpsMaxSpeed != null;
      this.rotorJW = rotorJW(this.p);
      const p = this.p;
      if (cfg.camTilt != null) p.camTilt = cfg.camTilt;
      this.mode = cfg.mode || this.mode || 'angle';
      // windDir: compass bearing the wind blows FROM (meteorological: 0 = from the north, 270 =
      // from the west). Bearing b points along (sin b, 0, -cos b); the air moves the opposite way.
      this.windBase = new V3();
      const wd = (cfg.windDir || 0) * DEG;
      this.windSpeed = cfg.wind || 0;
      this.windBase.set(-Math.sin(wd), 0, Math.cos(wd)).multiplyScalar(this.windSpeed);
      this.turbulence = cfg.turbulence != null ? cfg.turbulence : 0.5;
      this.vref = p.cells * 4.2;
      // practice (free flight only, set by the app): a pack that never runs down, and a link that
      // reaches as far as the world goes (lost only at its edge, so failsafe still brings it back)
      this.endlessBattery = cfg.endlessBattery === true;
      this.endlessSignal = cfg.endlessSignal === true;
    }

    /** Switch flight mode, dropping all controller state of the previous mode (integrators, GPS
     *  position/altitude hold) so the new mode starts from the current situation. */
    setMode(mode) {
      if (this.failsafe) return; // no link: the switch on the remote doesn't reach the drone
      if (this.rth && mode !== 'beginner') this.cancelRth();
      this.mode = mode;
      this._resetControl();
    }

    /** Drops the controller's state (integrators, holds): the next branch starts from the current
     *  situation. Also when a failsafe or a forced landing takes over from a manual mode (#485). */
    _resetControl() {
      this.iTerm.set(0, 0, 0); this.yawOut = 0; this.velI.set(0, 0, 0); this.altI = 0; if (this.ff) { this.ff.set(0, 0, 0); this.gustT.set(0, 0, 0); }
      this.holdActive = false; this.altHoldActive = false; this.headingHoldActive = false;
      // GPS ramp starts from the current motion, so entering GPS mode in flight has no jerk
      this.gpsCmdV.set(this.vel.x, 0, this.vel.z);
    }

    reset(pos, yaw) {
      this._surfY = undefined; this._surfN = 0;
      this.agl = 0; this.hgt = 0; this.hgtSensed = 0; this._waterY = undefined; // read by telemetry before the first physics step
      const t = this.world.terrain;
      const x = pos ? pos.x : 0, z = pos ? pos.z : 0;
      this.home = new V3(x, t.heightAt(x, z), z);
      this.homeYaw = yaw || 0; // heading at take-off: the line-of-sight pilot stands behind it
      this.pos.set(x, this.home.y + 0.06, z);
      this.vel.set(0, 0, 0); this.w.set(0, 0, 0);
      this.q.setFromAxisAngle(new V3(0, 1, 0), yaw || 0);
      this.motor.fill(0); this.motorCmd.fill(0);
      this.armed = false; this.crashed = false; this.crashReason = ''; this.crashKind = '';
      this.airmode = false;
      this.soc = 1.0; this.voltage = this.vref; this.current = 0; this.mah = 0;
      this.iTerm = new V3(); this.yawOut = 0; this.inflowGain = 0; this.velI = new V3(); this.altI = 0; this.spLP = new V3(); this.ff = new V3(); this.gustT = new V3(); this.gpsCmdV = new V3(); this.hdgT = null; this.yawBraking = false;
      this.flightTime = 0; this.onGround = true; this.groundTimer = 0;
      // static friction: per ground contact, the world point where it stuck (null = not touching)
      this._anchor = Drone.CONTACTS.map(() => null);
      // per contact: its height last step, and whether it rested on a box top (see the contacts)
      this._lastY = new Float64Array(Drone.CONTACTS.length).fill(NaN);
      this._onTop = new Uint8Array(Drone.CONTACTS.length);
      this.maxImpact = 0;
      this.rssi = 1; this.failsafe = false;
      this.thrBase = 0;
      this.splashed = false;
      this.holdActive = false; this.holdPos = new V3(); this.altHoldActive = false; this.altHold = 0;
      this.headingHoldActive = false; this.headingHold = 0;
      this.vFilt = this.vref;
      // failures switched on by the drill lessons: GPS lost (ATTI), radio link lost, a motor out
      // (index, -1 = none), extra battery drain (% of the pack per second)
      this.fail = { gps: false, link: false, motor: -1, drain: 0 };
      this.forceLand = false; // battery critical: landing itself (GPS mode)
      // something carried (kg; a mission's package): in the physics only - the flight controller
      // doesn't know it, its integrators make the weight up as on a real drone
      this.payload = 0;
      this.rth = null; // Return-to-Home state: {phase: 'climb' | 'return' | 'land', alt} or null
      this.shelter = -1; // < 0: not sampled yet (the first sample is taken as is, not faded in)
    }

    /** How much terrain upwind blocks the wind here (0 = open, 1 = deep in the lee of a ridge or
     *  cliff). The wake behind an obstacle reaches roughly 10 obstacle heights downwind, so ground
     *  that rises above the drone at a slope of 1 in 7 or more, seen from the drone, counts fully. */
    _lee(terrain) {
      if (this.windSpeed < 0.1) return 0;
      const ux = -this.windBase.x / this.windSpeed, uz = -this.windBase.z / this.windSpeed; // upwind
      let s = 0;
      for (const d of LEE_SAMPLES) {
        const h = terrain.heightAt(this.pos.x + ux * d, this.pos.z + uz * d);
        s = Math.max(s, clamp((h - this.pos.y) / d / TUNING.leeSlope, 0, 1));
      }
      return s;
    }

    /** The ground's slope along the wind under the drone (rise per metre downwind, over 30 m:
     *  + a windward face, - a lee slope), at most 1 either way. */
    _windSlope(terrain) {
      if (this.windSpeed < 0.1) return 0;
      const ux = this.windBase.x / this.windSpeed, uz = this.windBase.z / this.windSpeed, e = 15;
      const up = terrain.heightAt(this.pos.x + ux * e, this.pos.z + uz * e), back = terrain.heightAt(this.pos.x - ux * e, this.pos.z - uz * e);
      return clamp((up - back) / (2 * e), -1, 1);
    }

    /** The airframe's inertia with what it carries: a payload slung under the centre adds its
     *  own (a box) and, about the roll and pitch axes, its mass times its drop squared. The
     *  flight controller still works with the empty drone's (p.I), as a real one is tuned. */
    _inertia() {
      const I = this.p.I, m = this.payload;
      if (!(m > 0)) return I;
      const own = m * Drone.PAYLOAD_SIZE * Drone.PAYLOAD_SIZE / 6, off = m * Drone.PAYLOAD_DROP * Drone.PAYLOAD_DROP;
      const c = this._Ic || (this._Ic = [0, 0, 0]);
      c[0] = I[0] + own + off; c[1] = I[1] + own; c[2] = I[2] + own + off;
      return c;
    }

    arm(input) {
      const tr = window.QI18n.t; // the player's language (i18n.js)
      if (this.crashed) return tr('armReset');
      // no link: the switch on the remote doesn't reach the drone (as for the mode switch); a
      // disarm here dropped a drone flying itself home
      if (this.failsafe) return tr('armNoLink');
      if (this.armed) { this.armed = false; return null; }
      const up = this._up.set(0, 1, 0).applyQuaternion(this.q);
      if (up.y < Math.cos(25 * DEG)) return tr('armTilted');
      const centred = this.mode === 'beginner' || this._attiHold(); // (the throttle sets the climb rate)
      const thrOk = centred ? input.throttle < 0.6 : input.throttle < 0.06;
      if (!thrOk) return tr(centred ? 'armThrCenter' : 'armThrLow');
      if (this.soc < 0.03) return tr('armBattery');
      // DJI firmware refuses a take-off it would have to cut short: below the forced-landing charge
      if (this.p.djiFirmware && this.soc < (this.p.forceLandSoc ?? TUNING.forceLandSoc)) return tr('armBattery');
      // DJI firmware only starts the motors on the ground (a drone whose motors stopped falls)
      if (this.p.djiFirmware && !this.onGround && (this.agl ?? 0) > 1) return tr('armInAir');
      this.armed = true; this.airmode = false;
      this.iTerm.set(0, 0, 0); this.yawOut = 0; this.velI.set(0, 0, 0); this.altI = 0; if (this.ff) { this.ff.set(0, 0, 0); this.gustT.set(0, 0, 0); }
      // (the setpoint filter too: frozen at the disarm, its feed-forward kicked the re-armed drone)
      this.spLP.set(0, 0, 0);
      return null;
    }

    /** Starts Return-to-Home (GPS mode, in the air): climb to the RTH altitude, fly home, land.
     *  Returns an error message, or null when it started. */
    /** Switches a failure on (drill lessons): 'gps', 'link', 'motor' (index) or 'drain' (%/s). */
    failure(kind, v) {
      this.fail[kind] = v;
      if (kind === 'gps' && v && this.rth) this.cancelRth(true);
      if (this.onEvent) this.onEvent('fail_' + kind);
    }
    /** A camera drone flown in Angle is in ATTI: no GPS positioning (it drifts with the wind). */
    _atti() { return this.p.gimbal === true && this.mode === 'angle'; }
    /** A DJI camera drone's ATTI (attiHold): the barometer holds the height with the throttle
     *  centred, the stick sets the climb rate. The Trainer's Angle stays manual throttle, which is
     *  what its Angle lessons teach (#488). */
    _attiHold() { return this.p.attiHold === true && this.mode === 'angle'; }

    /** Starts Return-to-Home; [failsafe]: the firmware's own on a lost link, in any flight mode. */
    startRth(failsafe = false) {
      const tr = window.QI18n.t;
      if (!this.armed || this.crashed) return tr('rthNotFlying');
      if (this.mode !== 'beginner' && !failsafe) return tr('rthNeedsMode');
      if (this.onGround) return tr('rthOnGround');
      if (this.fail.gps) return tr('rthNoFix');
      const alt = Math.max(TUNING.rthAlt, this.pos.y - this.home.y); // never descends first
      this.rth = { phase: 'climb', alt };
      this.holdActive = false; this.altHoldActive = false; this.headingHoldActive = false;
      if (this.onEvent) this.onEvent('rth');
      return null;
    }
    /** Ends RTH. [firmware]: the drone's own decision (no GPS fix), which needs no link. */
    cancelRth(firmware = false) {
      if (!this.rth || (this.failsafe && !firmware)) return; // no link: the drone can't hear the pilot's cancel
      this.rth = null;
      this.gpsCmdV.set(this.vel.x, 0, this.vel.z); // the sticks take over from the current motion
      if (this.onEvent) this.onEvent('rthcancel');
    }
    /** RTH autopilot: target velocity (horizontal + vertical) and heading for this step. */
    _rthTarget(p) {
      const r = this.rth, h = this.home;
      const dx = h.x - this.pos.x, dz = h.z - this.pos.z, dist = Math.hypot(dx, dz);
      const targetY = h.y + r.alt;
      if (r.phase === 'climb' && this.pos.y >= targetY - 0.5) r.phase = 'return';
      if (r.phase === 'return' && dist < 1.5) { r.phase = 'land'; if (this.onEvent) this.onEvent('rthland'); }
      const out = this._rthOut || (this._rthOut = { vx: 0, vz: 0, vy: 0, yaw: null, phase: '' });
      out.phase = r.phase; out.vx = 0; out.vz = 0; out.yaw = null;
      // climb, slowing down over the last metres so heavy drones don't overshoot
      if (r.phase === 'climb') out.vy = clamp((targetY - this.pos.y) * 0.8, 0.6, p.gpsClimbRate || TUNING.gpsClimbRate);
      else if (r.phase === 'return') {
        // speed tapers so the drone stops over the pad (braking at gpsBrake)
        const v = Math.min(TUNING.rthSpeed, gpsSpeed(p), Math.sqrt(2 * TUNING.gpsBrake * 0.6 * dist));
        out.vx = dx / dist * v; out.vz = dz / dist * v;
        out.vy = clamp((targetY - this.pos.y) * 1.2, -1.5, 1.5);
        if (dist > 8) out.yaw = Math.atan2(-dx, -dz); // nose towards home (yaw of the forward axis -z)
      } else {
        // over the pad: hold it and come down
        out.vx = clamp(dx * 0.9, -2, 2); out.vz = clamp(dz * 0.9, -2, 2);
        out.vy = -(p.gpsDescentRate || TUNING.gpsDescentRate);
      }
      return out;
    }

    /// Crashes with the reason [key] of the string table (in the player's language); the key goes
    /// to the app too, which picks its advice by it (`kind` in the telemetry).
    crashAs(key, params) {
      if (this.crashed) return;
      this.crashKind = key;
      this.crash(window.QI18n.t(key, params));
    }

    crash(reason) {
      if (this.crashed) return;
      this.crashed = true; this.armed = false; this.crashReason = reason; this.rth = null;
      if (this.onCrash) this.onCrash(reason);
    }

    // ------------------------------------------------------------------ flight controller
    _controller(dt, inp) {
      const p = this.p, cfg = this.cfg;
      const rates = cfg.rates || {};
      const rc = rates.center || (this.p.gimbal ? 150 : 200), rm = rates.max || (this.p.gimbal ? 400 : 670), ex = rates.expo != null ? rates.expo : 0.3;
      const ym = Math.min(rates.yawMax || rm * 0.8, p.yawMax || Infinity), yc = Math.min(rates.yawCenter || rc * 0.9, ym);
      const wt = this._wt; // target body rates
      const yawRate = bfRate(inp.yaw, yc, ym, ex);
      const e = this._e.setFromQuaternion(this.q, 'YXZ');
      let thr;
      // battery critical: DJI firmware lands the drone itself in every mode (in GPS mode the pilot
      // can still steer it, below; in the others it takes over, as on a link loss)
      if (this.p.djiFirmware && this.mode !== 'beginner' && !this.forceLand && !this.onGround && this.soc < (p.forceLandSoc ?? TUNING.forceLandSoc)) {
        this.forceLand = true; if (this.rth) this.rth = null;
        if (this.onEvent) this.onEvent('forceland');
      }
      const mode = this.failsafe || (this.forceLand && this.mode !== 'beginner') ? 'failsafe' : this.mode;
      // the GPS controller taking over from a manual branch (a link loss or a forced landing in
      // Acro / Angle / Horizon): it starts from now, not from the command of the last mode switch -
      // that sent DJI FPV sideways or away from home for seconds (#485)
      // (a camera drone's Angle is DJI's ATTI: the GPS controller without the position feedback,
      // so the barometer holds the height with the throttle centred, #488)
      const atti = this._attiHold();
      const manual = mode === 'acro' || (mode === 'angle' && !atti) || mode === 'horizon';
      if (!manual && this._manual) this._resetControl();
      this._manual = manual;

      if (mode === 'acro') {
        this.hdgT = null;
        wt.set(-bfRate(inp.pitch, rc, rm, ex), -yawRate, -bfRate(inp.roll, rc, rm, ex));
        thr = inp.throttle;
      } else if ((mode === 'angle' && !atti) || mode === 'horizon') {
        const maxA = (cfg.maxAngle || p.maxAngle || 55) * DEG;
        // Heading hold: the target heading moves only with the yaw stick. With a plain body yaw
        // rate of zero, tilting about pitch and roll together and back turns the drone (the two
        // rotations don't commute): up to 34 deg after a full diagonal stick, with no yaw input.
        // With the yaw stick in use the stick's rate rules and the heading follows the drone (a
        // target running ahead of a drone that yaws slower than asked would wind up and swing it
        // back on release); after a yaw it locks only once the turn has stopped, as a DJI drone's
        // does, so the rate loop alone brakes it.
        if (this.hdgT == null || this.onGround || yawRate !== 0) this.hdgT = e.y;
        if (yawRate !== 0) this.yawBraking = true;
        else if (this.yawBraking) {
          if (Math.abs(this.w.y) > 10 * DEG) this.hdgT = e.y;
          else this.yawBraking = false;
        }
        this._levelRates(-stickExpo(inp.pitch) * maxA, -stickExpo(inp.roll) * maxA, this.hdgT, wt, rm);
        // heading correction fades out towards 75 deg of tilt, where the Euler heading is unreliable
        const up = this._upT.set(0, 1, 0).applyQuaternion(this.q).y;
        const hk = clamp((up - 0.26) / 0.5, 0, 1);
        wt.y = -yawRate + TUNING.headingP * hk * wrapPi(this.hdgT - e.y);
        if (mode === 'horizon') {
          const k = clamp(Math.max(Math.abs(inp.roll), Math.abs(inp.pitch)), 0, 1);
          const kk = k * k;
          wt.x = wt.x * (1 - kk) + (-bfRate(inp.pitch, rc, rm, ex)) * kk;
          wt.z = wt.z * (1 - kk) + (-bfRate(inp.roll, rc, rm, ex)) * kk;
          wt.y = wt.y * (1 - kk) + (-yawRate) * kk;
          if (kk > 0.5) this.hdgT = e.y; // flipping in Horizon: follow the drone instead of fighting it
        }
        thr = inp.throttle;
        // the Trainer in Angle (manual throttle): its firmware still keeps the climb and descent
        // rates within the aircraft's limits (the DJI camera drones' ATTI holds the height, below)
        if (this._atti() && !this.onGround) {
          const vf = this.voltage / this.vref, tilt = Math.max(0.5, up);
          const thrFor = (ay) => {
            const u = Math.sqrt(clamp(p.mass * (G + ay) / tilt / (4 * p.fmax * vf * vf), 0, 1));
            return clamp((u - TUNING.motorIdle) / (1 - TUNING.motorIdle), 0, 1);
          };
          const cr = p.gpsClimbRate || TUNING.gpsClimbRate, dr = p.gpsDescentRate || TUNING.gpsDescentRate;
          // (each bound only near its rate: a cap well below the rate, computed without the
          // payload's weight, held a drone with the delivery kit down)
          const lo = this.vel.y < 1 - dr ? thrFor(clamp((-dr - this.vel.y) * 3, -6, 8)) : 0;
          const hi = this.vel.y > cr - 1 ? thrFor(clamp((cr - this.vel.y) * 3, -6, 8)) : 1;
          thr = clamp(thr, lo, hi);
        }
      } else {
        this.hdgT = null;
        // beginner / GPS (or failsafe = auto land)
        const vmax = gpsSpeed(p), yawH = e.y;
        const fx = -Math.sin(yawH), fz = -Math.cos(yawH), rx = Math.cos(yawH), rz = -Math.sin(yawH);
        let sp = mode === 'failsafe' ? 0 : inp.pitch, sr = mode === 'failsafe' ? 0 : inp.roll;
        // stick -> desired velocity (with expo), then ramp the commanded velocity towards it at a
        // limited acceleration, feeding that acceleration forward. Without the ramp a full stick
        // saturated the velocity loop and the drone snapped to its tilt limit (over-reaction).
        const sx = stickExpo(sp), sy = stickExpo(sr);
        let dvx = (fx * sx + rx * sy) * vmax, dvz = (fz * sx + rz * sy) * vmax;
        // Return-to-Home: the autopilot sets the target velocity instead of the sticks
        if (this.rth && this.fail.gps) this.cancelRth(true); // no position: RTH can't navigate (a failsafe then lands)
        const rth = this.rth ? this._rthTarget(p) : null;
        const yawIn = mode === 'failsafe' ? 0 : inp.yaw;
        if (rth) { dvx = rth.vx; dvz = rth.vz; }
        const cv = this.gpsCmdV;
        if (this.onGround) cv.set(this.vel.x, 0, this.vel.z); // nothing to ramp while sitting on the ground
        const ex_ = dvx - cv.x, ez_ = dvz - cv.z, en = Math.hypot(ex_, ez_);
        // acceleration limit, tapered (a <= sqrt(2 J e)) as the target speed is approached, so the
        // feed-forward fades out instead of stepping to zero while the drone is still tilted
        const aLim = Math.min(Math.hypot(dvx, dvz) >= Math.hypot(cv.x, cv.z) ? TUNING.gpsAccel : TUNING.gpsBrake,
          Math.sqrt(2 * TUNING.gpsJerk * Math.hypot(dvx - cv.x, dvz - cv.z)));
        const step_ = Math.min(en, aLim * dt), k_ = en > 1e-9 ? step_ / en : 0;
        cv.x += ex_ * k_; cv.z += ez_ * k_;
        // never command more than a little above the speed actually flown: a target the drone can't
        // reach at its tilt limit (headwind, heavy drone) would otherwise keep it pushing on for
        // a second after the stick is released, until the ramp came down to the real speed
        if (!this.onGround) {
          const vNow = Math.hypot(this.vel.x, this.vel.z), cvn = Math.hypot(cv.x, cv.z);
          if (cvn > vNow + TUNING.gpsLead) cv.multiplyScalar((vNow + TUNING.gpsLead) / cvn);
        }
        // feed-forward: the ramp's acceleration plus the drag at the commanded speed (rotor drag +
        // body drag), so the velocity integrator only trims - otherwise it carries the cruise drag
        // compensation and keeps pushing the drone on for seconds after it has stopped
        const ms = this.motor[0] + this.motor[1] + this.motor[2] + this.motor[3];
        const dragK = (p.rotorDrag * 4 * ms + 0.5 * RHO * p.cda[2] * Math.hypot(cv.x, cv.z)) / p.mass;
        const ffx = ex_ * k_ / dt + dragK * cv.x, ffz = ez_ * k_ / dt + dragK * cv.z;
        let tvx = cv.x, tvz = cv.z;
        // GPS position hold: once sticks are centred and the drone has slowed down, lock the position
        // and steer back to it, so gusts don't make it drift and sway.
        const idle = Math.abs(sp) < 0.03 && Math.abs(sr) < 0.03 && !this.onGround && !rth;
        if (!idle) this.holdActive = false;
        else if (!this.holdActive && Math.hypot(this.vel.x, this.vel.z) < 0.7) {
          this.holdActive = true; this.holdPos.copy(this.pos);
        }
        if (this.holdActive) {
          tvx += clamp((this.holdPos.x - this.pos.x) * 0.9, -2.5, 2.5);
          tvz += clamp((this.holdPos.z - this.pos.z) * 0.9, -2.5, 2.5);
        }
        let s = (inp.throttle - 0.5) * 2;
        s = Math.abs(s) < 0.08 ? 0 : (s - Math.sign(s) * 0.08) / 0.92;
        let tvy = s > 0 ? s * (p.gpsClimbRate || TUNING.gpsClimbRate) : s * (p.gpsDescentRate || TUNING.gpsDescentRate);
        // landing protection (as camera drones do with their downward sensors): the descent slows
        // down close to the ground, so a full down stick ends in a soft touchdown, not a crash
        if (tvy < 0) tvy = Math.max(tvy, -(TUNING.landingSpeed + TUNING.landingSlowdown * Math.max(0, this.hgtSensed ?? this.hgt ?? this.agl ?? 10)));
        // altitude hold: with the throttle centred, lock the height and steer back to it
        if (s === 0 && mode !== 'failsafe' && !this.onGround) {
          if (!this.altHoldActive && Math.abs(this.vel.y) < 0.5) { this.altHoldActive = true; this.altHold = this.pos.y; }
          if (this.altHoldActive) tvy = clamp((this.altHold - this.pos.y) * 1.2, -1.5, 1.5);
        } else this.altHoldActive = false;
        if (mode === 'failsafe') tvy = -1.2;
        // battery critical: the drone lands itself; the pilot can still steer it (not climb)
        // (drones whose firmware does that: the camera drones and DJI's FPV drones, not a home-built quad)
        if (this.soc < (p.forceLandSoc ?? TUNING.forceLandSoc) && !this.onGround && p.djiFirmware && !this.forceLand) {
          this.forceLand = true; if (this.rth) { this.rth = null; } if (this.onEvent) this.onEvent('forceland');
        }
        // (on the ground too: there the up stick took the climb rate back, the drone hopped off the
        // grass and touched down again for as long as it was held, and never disarmed)
        // It comes down at its own descent rate (at most 4 m/s) while high, 1.5 m/s for the last 20 m:
        // at 1.5 m/s all the way the pack ran empty on the way down from a mountain (150 m up).
        if (this.forceLand && p.djiFirmware) {
          tvy = Math.min(tvy, (this.agl ?? 0) > 20 ? -Math.min(4, p.gpsDescentRate ?? TUNING.gpsDescentRate) : -1.5);
          this.altHoldActive = false;
        }
        if (rth && !this.forceLand) {
          tvy = rth.vy;
          if (tvy < 0) tvy = Math.max(tvy, -(TUNING.landingSpeed + TUNING.landingSlowdown * Math.max(0, this.hgtSensed ?? this.hgt ?? this.agl ?? 10)));
        }
        // velocity PI -> acceleration
        const evx = tvx - this.vel.x, evz = tvz - this.vel.z, evy = tvy - this.vel.y;
        const landed = this.onGround && tvy <= 0.2;
        const viX = this.velI.x, viZ = this.velI.z, altI0 = this.altI;
        if (!landed) {
          this.velI.x = clamp(this.velI.x + evx * dt * (p.velI || TUNING.gpsVelI), -4, 4);
          this.velI.z = clamp(this.velI.z + evz * dt * (p.velI || TUNING.gpsVelI), -4, 4);
          // (up to 3 g: the integrator carries the weight the controller doesn't know of, a payload;
          // it stops where the motors saturate, so a drone that can't lift it doesn't wind up)
          this.altI = clamp(this.altI + evy * dt * 1.5, -5, 3 * G);
        } else { this.velI.multiplyScalar(perStep(0.98, dt)); this.altI = Math.min(this.altI, 0); }
        let ax = evx * (p.velP || TUNING.gpsVelP) + this.velI.x + ffx, az = evz * (p.velP || TUNING.gpsVelP) + this.velI.z + ffz;
        // manoeuvring stays at the gentle GPS tilt limit, but never below the tilt the wind needs
        // (the drag of the wind on a drone holding still, as a real one estimates it) plus a margin
        // to make headway, up to the Angle-mode limit: holding position, flying into the wind and
        // RTH all get it, as camera drones do. A cap that dropped to the gentle limit under stick
        // made pushing into the wind lose ground, and RTH was blown away.
        const hardCap = Math.max(TUNING.gpsMaxTilt, (p.maxAngle || 35) * DEG);
        const wv = Math.hypot(this.wind.x, this.wind.z);
        const windTilt = Math.atan((p.rotorDrag * 4 * ms + 0.5 * RHO * p.cda[2] * wv) * wv / p.mass / G);
        const tiltCap = this.holdActive ? hardCap : Math.min(hardCap, Math.max(TUNING.gpsMaxTilt, windTilt + 5 * DEG));
        const amax = G * Math.tan(tiltCap), am = Math.hypot(ax, az);
        if (am > amax) {
          // tilt-limited: the speed error can't be corrected faster, so don't wind the integrator
          // up (it would keep the drone pitched after the stick is released)
          if (!landed) { this.velI.x = viX; this.velI.z = viZ; }
          ax *= amax / am; az *= amax / am;
        }
        // the climb demand is limited, the weight trim (the integrator) is not: clamped together,
        // a payload the drone can lift (0.5 kg on a whoop) left it no demand to climb with
        const ayP = clamp(evy * 3.5, -6, 8), ay = ayP + this.altI;
        // altitude anti-windup: don't integrate while the demand is clamped and it climbs anyway
        // (only the acceleration is limited); not climbing, the trim must grow to carry the weight
        // (up to where the motors saturate, below)
        const stuck = evy > 0 && this.vel.y < 0.3 && !landed;
        this.altStuck = stuck ? (this.altStuck || 0) + dt : 0; // (a normal take-off is off in ~0.2 s)
        if (ayP !== evy * 3.5 && !landed && !(stuck && this.altStuck > 0.4)) this.altI = altI0;
        if (this.fail.gps || this._atti()) {
          // ATTI: the sticks set the tilt; no velocity or position feedback, so the drone drifts
          // with the wind and coasts on after the sticks are released (altitude hold still works)
          const am_ = G * Math.tan(TUNING.attiTilt * DEG);
          ax = (fx * sx + rx * sy) * am_; az = (fz * sx + rz * sy) * am_;
          this.velI.x = 0; this.velI.z = 0; this.holdActive = false;
        }
        // height first (as PX4 and DJI do): the tilt may only take the thrust that is left once
        // the climb demand is held. Tilted into a wind it can't beat, with the motors at full,
        // the drone gave up height to hold its place (a storm sank a Trainer 19 m from 40 m, the
        // most wind put it on the ground from 15 m); now it is blown downwind at its height
        const vf = this.voltage / this.vref;
        // the thrust lost to inflow through the discs (airspeed, climb) as the physics below models
        // it at the current motor speed: left to the integrator, it ran out in a gusty rated wind
        const mAvg = Math.max((this.motor[0] + this.motor[1] + this.motor[2] + this.motor[3]) / 4 * vf, 0.08);
        const inflowK = clamp(1 - (this.inflowGain || 0) / (p.pitchSpeed * mAvg), 0.5, 1); // (losses only: descending, VRS offsets the gain)
        if (!landed) {
          const tMax = 4 * p.fmax * vf * vf * inflowK * TUNING.gpsThrustMargin / p.mass; // m/s^2
          const az_ = Math.max(G + ay, 0.3 * G), ahMax = Math.sqrt(Math.max(tMax * tMax - az_ * az_, 0));
          const ah = Math.hypot(ax, az);
          if (ah > ahMax) {
            this.velI.x = viX; this.velI.z = viZ; // (as at the tilt limit: no wind-up)
            const k = ahMax / ah;
            ax *= k; az *= k;
          }
        }
        // the attitude that points the thrust along (ar, G + ay, af): the collective below gives
        // G + ay upwards, so the tilt is taken against that, not G (braking while descending
        // over-braked by up to 1.8x); the roll, applied after the pitch (YXZ), against the thrust
        // left in the pitch plane (atan(ar / G) over-tilted it ~10 % at 25 deg of pitch) (#486)
        const af = ax * fx + az * fz, ar = ax * rx + az * rz, gv = Math.max(G + ay, 0.3 * G);
        this._levelRates(landed ? 0 : -Math.atan(af / gv), landed ? 0 : -Math.atan(ar / Math.hypot(af, gv)), e.y, wt, 300);
        // heading hold (like a compass-stabilised camera drone): with the yaw stick centred, lock
        // the heading and steer back to it, so gusts and torque noise can't slowly turn the drone
        if (Math.abs(yawIn) < 0.03 && !this.onGround) {
          if (!this.headingHoldActive && Math.abs(this.w.y) < 10 * DEG) { this.headingHoldActive = true; this.headingHold = e.y; }
        } else this.headingHoldActive = false;
        if (this.headingHoldActive) {
          let he = this.headingHold - e.y;
          he -= Math.round(he / (2 * Math.PI)) * 2 * Math.PI;
          wt.y = clamp(he * 6, -30 * DEG, 30 * DEG);
        } else wt.y = -stickExpo(yawIn) * TUNING.gpsYawRate;
        // RTH: on the way back the nose turns towards home
        if (rth && rth.yaw != null && !this.forceLand) wt.y = clamp(wrapPi(rth.yaw - e.y) * 2, -TUNING.gpsYawRate, TUNING.gpsYawRate);
        // collective from desired vertical accel, compensating tilt & battery sag
        const up = this._up.set(0, 1, 0).applyQuaternion(this.q);
        const tilt = Math.max(0.5, up.y);
        const tNeed = p.mass * (G + ay) / tilt / inflowK;
        // exact motor command for that thrust, mapped back through the mixer's idle offset
        // (u = idle + (1-idle)*thr) so the collective is not biased high
        const uRaw = tNeed / (4 * p.fmax * vf * vf);
        if ((uRaw > 1 || uRaw < TUNING.motorIdle * TUNING.motorIdle) && !landed) this.altI = altI0; // thrust saturated: no wind-up
        const uNeed = Math.sqrt(clamp(uRaw, 0, 1));
        thr = clamp((uNeed - TUNING.motorIdle) / (1 - TUNING.motorIdle), 0, 1);
        if (landed) thr = Math.min(thr, 0.08);
        // auto-disarm after landing with stick held down
        if (this.onGround && (inp.throttle < 0.12 || mode === 'failsafe' || this.forceLand || (rth && rth.phase === 'land')) && Math.abs(this.vel.y) < 0.3) {
          this.groundTimer += dt;
          // also after a failsafe auto-landing: otherwise the motors idle until the battery is flat
          if (this.groundTimer > 1.5 && this.armed) { this.armed = false; this.rth = null; if (this.onEvent) this.onEvent('autodisarm'); }
        } else this.groundTimer = 0;
      }

      // ---- rate PID (outputs angular acceleration -> torque)
      if (thr > 0.18) this.airmode = true;
      const errx = wt.x - this.w.x, erry = wt.y - this.w.y, errz = wt.z - this.w.z;
      // resting on the ground with the throttle down, the controller stands aside even with airmode
      // latched: on a slope the attitude can't be levelled, and trying drives the drone downhill
      const pidScale = this.airmode && !(this.onGround && thr < 0.18) ? 1 : clamp(thr / 0.18, 0, 1);
      // on the ground (a slope, a roof) the attitude error can't be corrected: integrating it would
      // wind the I-term up and tip the drone on take-off, so it waits until the drone is flying
      if (!this.airmode || this.onGround) this.iTerm.multiplyScalar(perStep(0.9, dt));
      else {
        // I-term relax (as in Betaflight): while the setpoint is changing fast (stick flicks) the
        // error is expected and transient, so don't integrate it - otherwise the I-term winds up
        // during the step and the rate overshoots when it is reached.
        const sp = this.spLP, a = Math.min(1, dt * 2 * Math.PI * 15);
        const kff = TUNING.rateFF * a / dt; // = d(sp)/dt per unit of (wt - sp)
        this.ff.set((wt.x - sp.x) * kff, (wt.y - sp.y) * kff, (wt.z - sp.z) * kff);
        sp.x += (wt.x - sp.x) * a; sp.y += (wt.y - sp.y) * a; sp.z += (wt.z - sp.z) * a;
        // Anti-windup: while the mixer is saturated (last step) the error can't be corrected
        // any faster, so integrating it would only cause overshoot later.
        // Large transient errors are handled by P; I only trims small steady-state offsets.
        const sat = this.mixSat;
        this.iTerm.x = clamp(this.iTerm.x + errx * dt * p.rateI[0] * itermRelax(sat, wt.x - sp.x, errx), -40, 40);
        this.iTerm.y = clamp(this.iTerm.y + erry * dt * p.rateI[1] * itermRelax(sat, wt.y - sp.y, erry), -20, 20);
        this.iTerm.z = clamp(this.iTerm.z + errz * dt * p.rateI[2] * itermRelax(sat, wt.z - sp.z, errz), -40, 40);
      }
      if (!this.airmode || this.onGround) this.ff.set(0, 0, 0);
      const ax_ = (errx * p.rateP[0] + this.iTerm.x + this.ff.x) * pidScale;
      // (no setpoint feed-forward on yaw: with the rotors' reaction torque a yaw command already
      // turns the frame at once - the feed-forward only made it overshoot)
      // yaw low-pass (as Betaflight's yaw_lowpass_hz): the rotors' reaction torque passes the yaw
      // command straight through, and near idle the force-to-command map is steep, so unfiltered
      // the yaw loop chatters at the step rate
      const ayRaw = (erry * p.rateP[1] + this.iTerm.y) * pidScale;
      const ay_ = this.yawOut += (ayRaw - this.yawOut) * Math.min(1, dt * 2 * Math.PI * TUNING.yawLowpassHz);
      const az_ = (errz * p.rateP[2] + this.iTerm.z + this.ff.z) * pidScale;
      // gyroscopic feed-forward (w x Iw)
      const I = p.I, w = this.w;
      const tx = I[0] * ax_ + (w.y * I[2] * w.z - w.z * I[1] * w.y);
      const ty = I[1] * ay_ + (w.z * I[0] * w.x - w.x * I[2] * w.z);
      const tz = I[2] * az_ + (w.x * I[1] * w.y - w.y * I[0] * w.x);

      // ---- mixer: allocate collective + torques to motor forces, saturate in the force domain
      // (where torque is linear in the commands), then take the square root to get motor commands.
      const idle = TUNING.motorIdle;
      const u0 = idle + (1 - idle) * clamp(thr, 0, 1);
      const Fmin = p.fmax * idle * idle, Fmax = p.fmax;
      const F0 = p.fmax * u0 * u0;
      const a = p.arm, c = p.kq;
      const F = this._mix;
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < 4; i++) {
        const m = MOTORS[i];
        F[i] = F0 + (-m[1]) * tx / (4 * a) + m[0] * tz / (4 * a) + m[2] * ty / (4 * c);
        if (F[i] < mn) mn = F[i]; if (F[i] > mx) mx = F[i];
      }
      this.mixSat = mx - mn > Fmax - Fmin;
      if (this.mixSat) {
        // can't fit: scale the differential part down (keeps the torque direction) and centre it
        const k = (Fmax - Fmin) / (mx - mn), mid = (mx + mn) / 2, centre = (Fmax + Fmin) / 2;
        for (let i = 0; i < 4; i++) F[i] = centre + (F[i] - mid) * k;
      } else {
        let shift = 0;
        if (mx > Fmax) shift = Fmax - mx;                          // throttle headroom
        else if (mn < Fmin && this.airmode) shift = Fmin - mn;     // airmode: keep control at zero throttle
        for (let i = 0; i < 4; i++) F[i] += shift;
      }
      for (let i = 0; i < 4; i++) this.motorCmd[i] = Math.sqrt(clamp(F[i], Fmin, Fmax) / p.fmax);
      this.thrBase = thr;
    }

    // Angle-level controller using quaternion error to the target attitude.
    /** Self-levelling: body pitch / roll rates that tilt the drone to (pitchT, rollT) around the
     *  current heading. Tilt only: the error is the rotation that takes the body's up axis to the
     *  target up direction, which has no component about the body's own up axis, so heading is
     *  left entirely to the yaw rate loop. (A full-attitude error built from Euler angles with the
     *  current yaw turned the drone by up to 34 deg after a diagonal stick, with no yaw input.) */
    _levelRates(pitchT, rollT, yaw, out, maxRate) {
      // own scratch Euler: the controller still reads this._e (current attitude) after this call
      const qt = this._q.setFromEuler(this._eT.set(pitchT, yaw, rollT, 'YXZ'));
      // target up direction, in body axes
      const u = this._upT.set(0, 1, 0).applyQuaternion(qt).applyQuaternion(this._qi.copy(this.q).invert());
      // rotation axis = body up x u = (u.z, 0, -u.x); angle between them
      const sinA = Math.hypot(u.x, u.z), ang = Math.atan2(sinA, u.y);
      const g = this.p.angleP * (sinA > 1e-9 ? ang / sinA : 1);
      const mr = maxRate * DEG;
      // exactly upside down the axis is undefined (u.x = u.z = 0): roll out about x
      if (sinA <= 1e-9 && u.y < 0) out.set(clamp(this.p.angleP * Math.PI, -mr, mr), 0, 0);
      else out.set(clamp(u.z * g, -mr, mr), 0, clamp(-u.x * g, -mr, mr));
    }

    /** Link range (m): the preset's, but the signal is lost before the edge of the world (DJI links
     *  reach 10 km; the map ends at 7 km), so failsafe brings the drone back instead. */
    get radioRange() {
      const r = this.endlessSignal ? 1e6 : this.p.radioRange || TUNING.radioRange, ext = this.world.terrain.extent;
      return ext ? Math.min(r, ext - TUNING.radioFade - 300) : r;
    }

    // ------------------------------------------------------------------ physics step
    /** Advances the drone by dt seconds. The model is tuned for (and integrated explicitly at)
     *  Drone.STEP: a longer dt runs as several steps of at most that, a non-positive one is a no-op.
     *  dt is capped at Drone.MAX_DT: a huge or corrupt one would block the thread for seconds. */
    step(dt, inp) {
      if (!(dt > 0)) return;
      if (!inp) inp = Drone.NO_INPUT; // (a missing input: sticks centred, throttle down)
      dt = Math.min(dt, Drone.MAX_DT);
      // a stick that isn't a finite number (NaN, a missing field) is centred: one bad value would
      // turn the drone's state into NaN for good
      if (inp && !(Number.isFinite(inp.roll) && Number.isFinite(inp.pitch) && Number.isFinite(inp.yaw) && Number.isFinite(inp.throttle))) {
        const f = (v, d) => (Number.isFinite(v) ? v : d);
        inp = { ...inp, roll: f(inp.roll, 0), pitch: f(inp.pitch, 0), yaw: f(inp.yaw, 0), throttle: f(inp.throttle, 0) };
      }
      const n = Math.ceil(dt / Drone.STEP - 1e-9), h = dt / n;
      for (let i = 0; i < n; i++) this._step(h, inp);
    }

    _step(dt, inp) {
      const p = this.p, world = this.world, terrain = world.terrain;
      if (this.splashed) return;

      // radio link quality vs distance from pilot
      const dist = Math.hypot(this.pos.x - this.home.x, this.pos.z - this.home.z);
      this.rssi = this.fail.link ? 0 : clamp(1 - (dist - this.radioRange) / TUNING.radioFade, 0, 1);
      if (this.rssi <= 0 && this.armed && !this.failsafe) {
        this.failsafe = true;
        if (this.onEvent) this.onEvent('failsafe');
        // a drone with GPS flies home by itself (close to home it just lands): in GPS mode, and in
        // every mode on DJI's drones; without a position fix (ATTI) it lands where it is
        if ((this.mode === 'beginner' || this.p.djiFirmware) && !this._atti() && !this.rth && !this.onGround && dist > 20 && !this.fail.gps) this.startRth(true);
      }
      if (this.failsafe && this.rssi > TUNING.failsafeRecoverRssi) {
        this.failsafe = false;
        if (this.mode !== 'beginner') this.rth = null; // link back: the pilot has the sticks again
      }

      if (this.armed && !this.crashed) this._controller(dt, inp);
      else { this.motorCmd.fill(0); this.thrBase = 0; }
      if (this.armed && this.failsafe && this.mode !== 'beginner' && !this.p.djiFirmware) {
        // home-built racing quads: failsafe = drop
        this.motorCmd.fill(0); this.armed = false;
        if (this.onEvent) this.onEvent('disarmed');
      }

      // battery
      // electrical power ~ (effective rotor speed)^3; the pack delivers it at its present voltage, so
      // the current rises only as 1/V while the pack sags (imax = current at full speed, full pack)
      const vfb = Math.max(0.5, this.voltage / this.vref);
      let pw = 0;
      for (let i = 0; i < 4; i++) { const r = this.motor[i] * vfb; pw += r * r * r; }
      this.current = p.iidle * (this.armed ? 1 : 0.2) + p.imax * pw / 4 / vfb;
      if (!this.endlessBattery) this.mah += this.current * dt / 3.6 + this.fail.drain / 100 * p.capacity * 1000 * dt;
      this.soc = Math.max(0, 1 - this.mah / (p.capacity * 1000));
      const cellOCV = lipoOCV(this.soc);
      this.voltage = Math.max(p.cells * 2.8, p.cells * cellOCV - this.current * p.rint);
      // the voltage the warnings go by: sag-compensated (as Betaflight's vbat_sag_compensation: the
      // pack's resting voltage, the measured one plus the current times its resistance) and
      // averaged, so LOW BATTERY means little charge left, not a punch: on the raw voltage a 5"
      // flown hard warned at 70 % (its real 0.65 V of sag). The OSD's cell voltage still sags.
      this.vFilt += (this.voltage + this.current * p.rint - this.vFilt) * Math.min(1, dt / 3);
      // an emptying pack: the thrust fades over its last 2 % (the voltage collapses), to none at 0
      if (this.soc < 0.02 && this.armed) { const k = this.soc / 0.02; for (let i = 0; i < 4; i++) this.motorCmd[i] *= k; }
      const vf = this.voltage / this.vref;

      // wind (log profile with height above ground; gusts). Over a lake or a river: above its
      // surface, not its bed (#440: the OSD, the wind profile and the ground effect all read the bed)
      const gnd = terrain.heightAt(this.pos.x, this.pos.z);
      const agl = this.pos.y - Math.max(gnd, this._waterY ?? -Infinity);
      // height above whatever is below (roofs, platforms, terrain) for ground effect and landing
      // protection; the scan over the buildings runs at ~50 Hz, the terrain part every step
      if (--this._surfN <= 0 || this._surfY === undefined) {
        this._surfN = 10;
        this._surfY = world.surfaceBelow ? world.surfaceBelow(this.pos.x, this.pos.y, this.pos.z) : -Infinity;
        this._waterY = terrain.waterAt ? terrain.waterAt(this.pos.x, this.pos.z) : -Infinity;
        this._leeT = this._lee(terrain);
        this._slopeT = this._windSlope(terrain);
      }
      const hgt = Math.min(agl, this.pos.y - Math.min(this._surfY, this.pos.y));
      this.hgt = hgt;
      // what a camera drone's downward sensors make of it: water fools them (DJI warns of it), so
      // landing protection sees through to the bed and doesn't slow for the surface (deliberate)
      this.hgtSensed = Math.min(this.pos.y - gnd, this.pos.y - Math.min(this._surfY, this.pos.y));
      const hf = clamp(Math.log(Math.max(agl, 0.3) / 0.15) / Math.log(10 / 0.15), 0.15, 1.4);
      // lee of terrain: the mean wind drops and the air behind the ridge is rough (rotor turbulence:
      // stronger, shorter gusts). Faded over 0.3 s, as it is sampled at ~50 Hz.
      if (this.shelter < 0) this.shelter = this._leeT; else this.shelter += (this._leeT - this.shelter) * Math.min(1, dt / 0.3);
      const sh = this.shelter;
      const sigma = (this.windSpeed * (0.35 + TUNING.leeGust * sh) + 0.15) * this.turbulence;
      // (Taylor's frozen turbulence: the eddies go by at the speed through the mean wind; rotor air
      // in the lee is choppier still)
      const through = Math.hypot(this.vel.x - this.windBase.x, this.vel.y, this.vel.z - this.windBase.z);
      // the eddies grow with height (Dryden's low-altitude length, MIL-HDBK-1797: ~15 m at 2 m,
      // ~70 m at 10 m, ~150 m at 30 m): at a camera drone's height the gusts were ~14x too quick;
      // near the ground the tuned size stays (#487)
      const hFt = Math.max(agl, 0.3) * 3.281, dryden = hFt / Math.pow(0.177 + 0.000823 * Math.min(hFt, 1000), 1.2) / 3.281;
      const gustL = Math.max(TUNING.gustLength, dryden);
      this.gust.step(dt, sigma, clamp(gustL / Math.max(through, 1), 0.6, 25) * (1 - 0.6 * sh));
      // the log profile is the mean wind's: the gusts keep their strength near the ground (in the
      // surface layer sigma_u hardly changes with height, so the air gets gustier relative to the
      // mean wind lower down, where trainees hover, #464); only vertical eddies are damped by the
      // ground itself
      this.wind.copy(this.windBase).multiplyScalar((1 - TUNING.leeShelter * sh) * hf).add(this.gust.v);
      this.wind.y -= this.gust.v.y * (1 - Math.min(hf, 1));
      // the mean flow follows the ground: up a windward face, down a lee slope it still clings to
      // (behind a cliff it has broken away: the shelter above, and no sink)
      const slope = this._slopeT || 0, follow = slope > 0 ? 1 : 1 - sh;
      this.wind.y += this.windSpeed * (1 - TUNING.leeShelter * sh) * hf * slope * follow * Math.exp(-Math.max(agl, 0) / TUNING.slopeWindDepth);

      // relative air velocity in body frame
      const qi = this._qi.copy(this.q).invert();
      const vrel = this._vrel.copy(this.vel).sub(this.wind);
      const vb = this._vb.copy(vrel).applyQuaternion(qi);
      const axial = vb.y; // >0 : moving "up" through the air along thrust axis
      const hspd = Math.hypot(vb.x, vb.z);

      // vortex ring state / propwash severity
      const thrustNow = this.motorThrust[0] + this.motorThrust[1] + this.motorThrust[2] + this.motorThrust[3];
      const vh = Math.sqrt(Math.max(thrustNow, 0.1) / 4 / (2 * RHO * Math.PI * p.propR * p.propR));
      let vrs = 0;
      // onset ~0.5 vh, fully developed ~1.3 vh (measured VRS boundaries, e.g. Johnson / Wolkovitch);
      // a little forward speed blows the ring away
      if (axial < -0.5 * vh) vrs = clamp((-axial - 0.5 * vh) / (0.8 * vh), 0, 1) * clamp(1 - hspd / (0.9 * vh), 0, 1);
      if (axial < -2.2 * vh) vrs *= clamp(1 - (-axial - 2.2 * vh) / vh, 0, 1); // windmill state beyond VRS
      // Inflow through the discs (Glauert momentum theory, vi = vh^2 / sqrt(Ve^2 + (Va + vi)^2)):
      // edgewise airflow (translational lift) and axial airflow both lower the induced velocity, so
      // the total inflow grows by less than the axial airspeed. inflowGain, how much it exceeds
      // hover's, costs thrust below. Descent uses the inflow without the axial term (VRS and the
      // windmill state are modelled above).
      const inflowGain = glauertInflow(vh, hspd, Math.max(axial, 0)) + axial - vh;
      this.inflowGain = inflowGain; // (the altitude hold's feed-forward estimates the loss from it)

      // ground effect
      const ge = clamp(1 / (1 - Math.pow(p.propR / (4 * Math.max(hgt, p.propR * 0.6)), 2)), 1, 1.25);

      const F = this._f.set(0, 0, 0), T = this._t.set(0, 0, 0);
      let rsum = 0;
      for (let i = 0; i < 4; i++) {
        // first-order motor response (faster spin-up than spin-down under braking)
        const cmd = i === this.fail.motor ? 0 : this.motorCmd[i];
        const tau = cmd > this.motor[i] ? p.tau : p.tau * 1.3;
        const dm = (cmd - this.motor[i]) * Math.min(1, dt / tau);
        this.motor[i] += dm;
        // rotor reaction torque: speeding a rotor up (or braking it) pushes the frame the other
        // way, like the rotor's drag torque, J_rotor * d(omega)/dt - most of a real quad's quick
        // yaw response and of its yaw stop (the drag torque alone made a 5" coast ~60 deg)
        T.y += MOTORS[i][2] * this.rotorJW * vf * dm / dt;
        const r = this.motor[i] * vf;
        rsum += this.motor[i];
        let th = p.fmax * r * r;
        th *= clamp(1 - inflowGain / (p.pitchSpeed * Math.max(r, 0.08)), 0, 1.25);
        th *= ge;
        if (vrs > 0) {
          // Ornstein-Uhlenbeck turbulence (1/12 s correlation, std 0.28): independent of the step size
          this.vrsNoise[i] += -this.vrsNoise[i] * 12 * dt + 0.28 * Math.sqrt(24 * dt) * gauss();
          th *= 1 - vrs * (0.28 + 0.22 * this.vrsNoise[i]);
        }
        th = Math.max(0, th);
        this.motorThrust[i] = th;
        const m = MOTORS[i];
        const mx = m[0] * p.arm, mz = m[1] * p.arm;
        F.y += th;
        // r x F with F = (0, th, 0): (-mz*th, 0, mx*th)
        T.x += -mz * th; T.z += mx * th;
        T.y += m[2] * p.kq * th;
      }
      this.vrs = vrs;
      // rotor (induced) drag, H-force: proportional to rotor speed and in-plane airspeed
      F.x -= p.rotorDrag * rsum * vb.x * 4;
      F.z -= p.rotorDrag * rsum * vb.z * 4;
      // body form drag
      const sp = vb.length();
      F.x -= 0.5 * RHO * p.cda[0] * sp * vb.x;
      F.y -= 0.5 * RHO * p.cda[1] * sp * vb.y;
      F.z -= 0.5 * RHO * p.cda[2] * sp * vb.z;
      // aerodynamic moments, scaled by the thrust (relative to hover) the rotors are making:
      // - blade flapping: edgewise airflow tilts the discs away from it, pitching the nose up in
      //   forward flight and leaning the drone downwind in a crosswind (the pilot trims against it)
      // - turbulence: the rotors meet different gusts, rocking the drone (an OU process, ~0.15 s)
      const mass = p.mass + this.payload;
      const load = clamp(thrustNow / (mass * G), 0, 1.5);
      if (load > 0.05) {
        // up x (air flow = -vb): torque axis (-vb.z, 0, vb.x)
        const kf = TUNING.flapAccel * load;
        T.x += -vb.z * kf * p.I[0]; T.z += vb.x * kf * p.I[2];
        const gt = this.gustT, gk = Math.sqrt(2 * dt / 0.15) * sigma; // (as strong low down, #464)
        gt.x += -gt.x * dt / 0.15 + gk * gauss(); gt.z += -gt.z * dt / 0.15 + gk * gauss();
        // (differential thrust x arm over inertia ~ m arm^2: bigger frames are rocked less)
        const ga = TUNING.gustAccel * load * clamp(0.11 / p.arm, 0.3, 1.5);
        T.x += gt.x * ga * p.I[0]; T.z += gt.z * ga * p.I[2];
      }
      // rotational aero damping
      // (in proportion to the inertia, as rotor damping ~ thrust x arm^2 is: one decay rate for
      // every frame, the 5" quad's. An absolute constant damped a whoop 130x faster than an
      // Inspire, #465)
      const dk = -0.0006 * (1 + rsum);
      T.x += this.w.x * dk * p.I[0] / 0.0021; T.y += this.w.y * dk * p.I[1] / 0.0038; T.z += this.w.z * dk * p.I[2] / 0.0021;

      // to world
      const Fw = this._pw.copy(F).applyQuaternion(this.q);
      Fw.y -= mass * G;
      const Tw = this._pv.copy(T).applyQuaternion(this.q); // torque in world, contacts add to it

      // ---- ground contacts
      this.onGround = false;
      let impact = 0, impactOn = 'ground', faceHit = 0, roofDamp = 0, skid = 0;
      const pts = Drone.CONTACTS, tops = world.solidTopAt ? world : null;
      const n = this._n;
      let sunk = 0; // the deepest contact past TUNING.maxContactDepth: pushed out, not sprung
      const sunkN = this._sunkN || (this._sunkN = new THREE.Vector3());
      for (let k = 0; k < pts.length; k++) {
        const c = pts[k];
        const rw = this._r.set(c[0] * p.arm * 1.15, c[1], c[2] * p.arm * 1.15).applyQuaternion(this.q);
        const px = this.pos.x + rw.x, py = this.pos.y + rw.y, pz = this.pos.z + rw.z;
        // the ground here: terrain, or the top of a building / box the point is resting on, which
        // then supports the drone like the ground (torque, friction, flip checks), not just its centre
        let gh = terrain.heightAt(px, pz), on = 'ground';
        // a box top holds a point that came down onto it (above it last step) or rests there; one
        // arriving from the side, below the top, hits the wall instead: as if on the top, its
        // spring fired at full depth and flung the drone up off the edge
        const was = this._lastY[k];
        this._lastY[k] = py;
        if (tops) {
          const st = tops.solidTopAt(px, py, pz, TUNING.topContactReach);
          if (st > gh && (this._onTop[k] || !(was < st - TUNING.topArrive))) { gh = st; on = 'roof'; }
        }
        this._onTop[k] = 0;
        const depth = gh - py;
        if (depth <= 0) { this._anchor[k] = null; continue; }
        if (on === 'roof') this._onTop[k] = 1;
        // deeper than any landing goes (a jump in a surface, a teleport): out by position, as the
        // obstacles push; a spring that deep would fire the drone off at hundreds of m/s
        // It is still a contact for the crash checks: into a steep face at speed a point sinks past
        // the depth in one step, and pushed straight up it rode up cliffs without a crash.
        if (depth > TUNING.maxContactDepth) {
          this._anchor[k] = null;
          if (on === 'roof') n.set(0, 1, 0); else terrain.normalAt(px, pz, n);
          const vn = this.vel.x * n.x + this.vel.y * n.y + this.vel.z * n.z;
          if (-vn > impact) { impact = -vn; impactOn = on; }
          if (on === 'ground' && n.y < TUNING.steepFaceNy && -vn > faceHit) faceHit = -vn;
          if (depth > sunk) { sunk = depth; sunkN.copy(n); }
          continue;
        }
        this.onGround = true;
        if (on === 'roof') n.set(0, 1, 0); else terrain.normalAt(px, pz, n);
        // point velocity = v + w_world x r
        const ww = this._ww.copy(this.w).applyQuaternion(this.q);
        const pvx = this.vel.x + (ww.y * rw.z - ww.z * rw.y);
        const pvy = this.vel.y + (ww.z * rw.x - ww.x * rw.z);
        const pvz = this.vel.z + (ww.x * rw.y - ww.y * rw.x);
        const vn = pvx * n.x + pvy * n.y + pvz * n.z;
        if (-vn > impact) { impact = -vn; impactOn = on; }
        if (on === 'ground' && n.y < TUNING.steepFaceNy && -vn > faceHit) faceHit = -vn;
        const ms = mass / TUNING.contactRefMass, k_ = TUNING.contactStiffness * ms, d_ = TUNING.contactDamping * ms;
        let fn = k_ * depth - d_ * vn;
        if (fn < 0) fn = 0;
        // the part of a roof contact's push that damps the approach: the obstacle contact below
        // takes that approach velocity away itself, so it must not also push (a dive bounced off roofs)
        if (on === 'roof' && vn < 0) roofDamp += Math.min(fn, -d_ * vn);
        // friction: stick-slip. Each contact is held to the point where it touched down by a stiff
        // tangential spring (plus damping on the sliding velocity); when that force would exceed
        // mu * normal force the contact slips and the anchor is dragged along. A purely viscous
        // model let a parked drone creep down any slope (3 m/min on 20 deg).
        const tvx = pvx - vn * n.x, tvy = pvy - vn * n.y, tvz = pvz - vn * n.z;
        const ts = Math.hypot(tvx, tvy, tvz);
        if (ts > skid) skid = ts;
        let a = this._anchor[k];
        if (!a) a = this._anchor[k] = new V3(px, py, pz);
        let dx = a.x - px, dy = a.y - py, dz = a.z - pz;
        const dn = dx * n.x + dy * n.y + dz * n.z;
        dx -= dn * n.x; dy -= dn * n.y; dz -= dn * n.z; // tangential part of the stretch
        const ks = TUNING.frictionStiffness * mass, cs = TUNING.frictionDamping * mass;
        let ftx = ks * dx - cs * tvx, fty = ks * dy - cs * tvy, ftz = ks * dz - cs * tvz;
        const ft = Math.hypot(ftx, fty, ftz), fmax = TUNING.groundFriction * fn;
        if (ft > fmax) {
          const sc = fmax / ft;
          ftx *= sc; fty *= sc; ftz *= sc;
          // slipping: move the anchor so the spring alone carries the sliding friction
          const dl = Math.hypot(dx, dy, dz), want = fmax / ks;
          if (dl > want) { const f = want / dl; a.set(px + dx * f, py + dy * f, pz + dz * f); }
        }
        const fx = n.x * fn + ftx, fy = n.y * fn + fty, fz = n.z * fn + ftz;
        Fw.x += fx; Fw.y += fy; Fw.z += fz;
        Tw.x += rw.y * fz - rw.z * fy; Tw.y += rw.z * fx - rw.x * fz; Tw.z += rw.x * fy - rw.y * fx;
        // the top on the ground: props down, a flip. On a steep face (the drone on its side
        // against a cliff) it is a wall bump instead, survived when slow (faceHit above), as on
        // a building's wall
        if (c[3] && rsum > 0.6 && this.armed && !(on === 'ground' && n.y < TUNING.steepFaceNy)) this.crashAs('crashFlipped');
      }
      // a cliff or steep slope stops the drone like a wall, not like a (belly) landing
      if (faceHit > (this.p.obstacleCrash ?? TUNING.obstacleCrashSpeed) && !this.crashed) this.crashAs('crashSlope', { v: faceHit.toFixed(1) });
      if (impact > p.crashSpeed && !this.crashed) this.crashAs('crashHit_' + impactOn, { v: impact.toFixed(1) });
      // A glancing touch: little speed into the ground, a lot along it. The crash above sees only
      // the first; the props meet the ground either way (motors stopped, it just slides).
      if (skid > TUNING.skidCrashSpeed && this.armed && !this.crashed) this.crashAs('crashSkid', { v: skid.toFixed(1) });
      if (this.onGround && this.armed && !this.crashed) {
        const up = this._up.set(0, 1, 0).applyQuaternion(this.q);
        if (up.y < 0.2 && rsum > 0.5) this.crashAs('crashUpsideDown');
      }

      // ---- obstacles
      // up to three contacts a step, each pushed out before the next is looked for: into an inside
      // corner (two walls) the one resolved alone let the other push the drone through it
      // the drone's shape: a flat ellipsoid, as wide as the props reach (between the tips along an
      // axis and on a diagonal: the motors sit at +-arm each way) and as tall as the frame (#441).
      // The colliders take a sphere: the widest one finds the contacts, and each contact's depth is
      // then cut back to the ellipsoid's own reach along its normal (exact against a flat face).
      const rH = p.arm * 1.207 + p.propR, rV = Math.max(0.05, p.arm * 0.5);
      for (let pass = 0; pass < 3; pass++) {
        let hit = world.collide(this.pos, rH);
        // a deck (the boat, a real map's roof) met from above holds the drone up by its feet, not by
        // the whole sphere round it (which floated an Inspire 36 cm over the deck): the contact
        // begins where the feet ([Drone.FOOT] below the centre) reach the top. (A box house's top:
        // world.solidTopAt, its contact points.)
        if (hit && (hit.kind === 'boat' || (hit.kind === 'building' && hit.custom)) && hit.ny > 0.7) {
          const d2 = hit.depth - (rH - Drone.FOOT);
          if (d2 <= 0) hit = null;
          else hit.depth = d2;
        } else if (hit) {
          const ny2 = hit.ny * hit.ny, reach = Math.sqrt(rH * rH * (1 - ny2) + rV * rV * ny2);
          const d2 = hit.depth - (rH - reach);
          if (d2 <= 0) hit = null;
          else hit.depth = d2;
        }
        if (hit) {
          const vn = this.vel.x * hit.nx + this.vel.y * hit.ny + this.vel.z * hit.nz;
          // standing on a roof / gate top: behaves like ground. Not a tree: the props catch in the
          // branches, so coming down onto one is a crash unless it is a mere brush
          const top = hit.ny > 0.7 && hit.kind !== 'tree' && hit.kind !== 'wire';
          // a power line: the props catch in it, however slowly they meet it
          if (hit.kind === 'wire' && !this.crashed) this.crashAs('crashWire');
          // (by the descent, on any part of the canopy facing up at all: its sloped shoulder caught the
          // props as surely as its top, and the wider drone meets the shoulder first, #441)
          if (hit.kind === 'tree' && hit.ny > 0.1 && this.vel.y < -TUNING.canopySnagSpeed && !this.crashed) this.crashAs('crashTreeTop');
          if (top) {
            this.onGround = true;
            if (vn < 0) {
              Fw.y -= roofDamp;
              const what = hit.kind === 'gate' ? 'gate' : hit.kind === 'boat' ? 'deck' : 'roof';
              if (-vn > p.crashSpeed && !this.crashed) this.crashAs('crashHit_' + what, { v: (-vn).toFixed(1) });
              // inelastic contact: cancel the approach velocity, Coulomb-like friction on the rest,
              // relative to the surface (a moving deck carries the drone along: hit.vx / hit.vz)
              this.vel.x -= vn * hit.nx; this.vel.y -= vn * hit.ny; this.vel.z -= vn * hit.nz;
              const svx = hit.vx || 0, svz = hit.vz || 0, rx = this.vel.x - svx, rz = this.vel.z - svz;
              const fr = Math.min(1, dt * 0.7 * G / Math.max(0.05, Math.hypot(rx, rz)));
              this.vel.x -= rx * fr; this.vel.z -= rz * fr;
            }
          } else if (vn < 0) {
            const speed = -vn;
            if (speed > (this.p.obstacleCrash ?? TUNING.obstacleCrashSpeed) && !this.crashed) this.crashAs(hit.kind === 'tree' ? 'crashTree' : hit.kind === 'gate' ? 'crashGate' : hit.kind === 'pylon' ? 'crashPylon' : 'crashBuilding');
            // a glancing pass along a wall: little speed into it, the props catch on it all the same
            if (hit.kind !== 'tree' && this.armed && !this.crashed) {
              const vt = Math.hypot(this.vel.x - vn * hit.nx, this.vel.y - vn * hit.ny, this.vel.z - vn * hit.nz);
              if (vt > TUNING.scrapeCrashSpeed) this.crashAs('crashScrape', { v: vt.toFixed(1) });
            }
            // impacts bounce with a little restitution; resting/sliding contact (steep roofs, walls)
            // only cancels the approach velocity. Coulomb friction acts on the tangential velocity,
            // so the drone slides off slopes steeper than atan(mu) instead of sticking to them.
            const jn = speed * (speed > 0.5 ? 1.3 : 1);
            this.vel.x += jn * hit.nx; this.vel.y += jn * hit.ny; this.vel.z += jn * hit.nz;
            const vn2 = this.vel.x * hit.nx + this.vel.y * hit.ny + this.vel.z * hit.nz;
            const tx = this.vel.x - vn2 * hit.nx, ty = this.vel.y - vn2 * hit.ny, tz = this.vel.z - vn2 * hit.nz;
            const vt = Math.hypot(tx, ty, tz);
            if (vt > 1e-9) {
              const f = Math.min(1, TUNING.groundFriction * jn / vt);
              this.vel.x -= tx * f; this.vel.y -= ty * f; this.vel.z -= tz * f;
            }
            if (this.crashed) this.vel.multiplyScalar(0.3);
            if (speed > 0.5) {
              const kick = Math.min(1, speed / 4);
              this.w.multiplyScalar(0.5).add(this._kick.set(gauss() * 8 * kick, gauss() * 4 * kick, gauss() * 8 * kick));
            }
          }
          this.pos.x += hit.nx * hit.depth; this.pos.y += hit.ny * hit.depth; this.pos.z += hit.nz * hit.depth;
        }
        // (a tree is no wall: its branches catch the props; once is enough)
        if (!hit || hit.kind === 'tree') break;
      }

      // out along the surface's normal (a vertical depth d is d * ny from a plane: off a cliff
      // face that is sideways, not up it), and no velocity into the surface
      if (sunk > 0) {
        const ny = Math.max(sunkN.y, 0.05), out = sunk * ny;
        this.pos.x += sunkN.x * out; this.pos.y += sunkN.y * out; this.pos.z += sunkN.z * out;
        const vn = this.vel.x * sunkN.x + this.vel.y * sunkN.y + this.vel.z * sunkN.z;
        if (vn < 0) { this.vel.x -= vn * sunkN.x; this.vel.y -= vn * sunkN.y; this.vel.z -= vn * sunkN.z; }
      }

      // ---- integrate translational
      this.vel.addScaledVector(Fw, dt / mass);
      this.pos.addScaledVector(this.vel, dt);

      // ---- integrate rotational (body frame)
      const Tb = Tw.applyQuaternion(qi);
      const I = this._inertia(), w = this.w;
      // Euler's equations, midpoint step: the gyroscopic term w x Iw is evaluated half a step ahead
      // (explicit Euler made a free tumble gain energy)
      const g0 = gyroTerm(I, w.x, w.y, w.z, this._g);
      const h = dt * 0.5;
      const mx = w.x + (Tb.x - g0.x) / I[0] * h, my = w.y + (Tb.y - g0.y) / I[1] * h, mz = w.z + (Tb.z - g0.z) / I[2] * h;
      const g = gyroTerm(I, mx, my, mz, this._g);
      w.x += (Tb.x - g.x) / I[0] * dt; w.y += (Tb.y - g.y) / I[1] * dt; w.z += (Tb.z - g.z) / I[2] * dt;
      if (this.onGround && !this.armed) w.multiplyScalar(perStep(0.97, dt));
      // (no real quad spins faster: a motor-out yaw spin peaks near 160 rad/s; past this a single
      // step's rotation is too large for the gyroscopic midpoint step, which then diverges)
      const wl = w.length();
      if (wl > TUNING.maxSpin) w.multiplyScalar(TUNING.maxSpin / wl);
      const dq = this._q.set(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 1);
      this.q.multiply(dq).normalize();

      // water
      if (this.pos.y < (terrain.waterAt ? terrain.waterAt(this.pos.x, this.pos.z) : terrain.water) + 0.05 && !this.splashed) {
        this.splashed = true; this.vel.set(0, 0, 0); this.w.set(0, 0, 0);
        this.crashAs('crashWater');
      }

      if (this.armed && !this.onGround) this.flightTime += dt;
      this.agl = agl;
      this._keepGood();
    }

    /** The last finite state, kept each step: should anything still turn the state into NaN or
     *  Infinity (which no later step undoes), the drone goes back to it, crashed, instead of
     *  vanishing for good. */
    _keepGood() {
      const P = this.pos, V = this.vel, W = this.w, R = this.q;
      if (Number.isFinite(P.x + P.y + P.z + V.x + V.y + V.z + W.x + W.y + W.z + R.x + R.y + R.z + R.w)) {
        const g = this._good || (this._good = { pos: new V3(), q: new Q(), v: 0 });
        g.pos.copy(P); g.q.copy(R); g.v = V.length();
        return;
      }
      const g = this._good;
      if (g) { P.copy(g.pos); R.copy(g.q); } else { P.set(this.home.x, this.home.y, this.home.z); R.set(0, 0, 0, 1); }
      V.set(0, 0, 0); W.set(0, 0, 0);
      this.motorCmd.fill(0);
      this.crashAs('crashSlope', { v: g ? g.v.toFixed(1) : '0' });
    }

    get heading() {
      const e = this._e.setFromQuaternion(this.q, 'YXZ');
      let h = -e.y / DEG; if (h < 0) h += 360; return h;
    }
  }
  Drone.STEP = 0.002; // the physics step (500 Hz)
  /** A bleed-off of k per 2 ms step, for a step of dt: the same per second whatever the frame rate
   *  (a frame's steps are dt / ceil(dt / STEP), 1-2 ms; a flat k per step decayed up to 2x faster). */
  function perStep(k, dt) { return Math.pow(k, dt / Drone.STEP); }
  Drone.NO_INPUT = Object.freeze({ roll: 0, pitch: 0, yaw: 0, throttle: 0 });
  Drone.MAX_DT = 0.25; // the longest a single step() call advances (125 physics steps)
  // contact points: [x factor, y offset, z factor, isTop]
  /** A payload hangs this far below the centre (m) and is this wide (a box, m): its inertia. */
  Drone.PAYLOAD_DROP = 0.12;
  Drone.PAYLOAD_SIZE = 0.15;

  /** How far below its centre a drone stands on its feet (the contact points' lowest, m). */
  Drone.FOOT = 0.04;
  Drone.CONTACTS = [[1, -0.035, 1, 0], [1, -0.035, -1, 0], [-1, -0.035, 1, 0], [-1, -0.035, -1, 0], [0, -0.04, 0, 0], [0, 0.05, 0, 1]];

  // (the visual model, buildDroneModel, is in models.js)
  window.QDrone = { TUNING, Drone, PRESETS, MOTORS, presetFov, bfRate, glauertInflow };
})();
