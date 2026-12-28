// 3D models of the drones, built in code from simple shapes (no model files): one builder per
// family (DJI folding camera drones, Inspire, 5" freestyle, cinewhoop, Avata, DJI FPV), sized from
// each preset's arm length and propeller radius, so the props sit where the physics puts them.
//
// Model contract (main.js, replay.js): a THREE.Group, body frame +X right, +Y up, -Z forward,
// origin at the physics centre; userData.props[i] = { disc, blade, dir } for motor i (MOTORS
// order), userData.gimbal = a node kept level (camera drones), or null.
(function () {
  'use strict';
  const { PRESETS, MOTORS } = window.QDrone;
  const presetOf = (id) => (Object.prototype.hasOwnProperty.call(PRESETS, id) ? PRESETS[id] : PRESETS.fpv);

  /** Where the ground contacts of the physics are (Drone.CONTACTS: 3.5-4 cm below the centre):
   *  every model is shifted so its feet rest there. */
  const FOOT = -0.037;

  // ------------------------------------------------------------------ materials
  const std = (color, roughness = 0.5, metalness = 0.1) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  /** Carbon fibre's 2 x 2 twill (#452): 3 mm tows, the two directions' sheen apart, on the face's
   *  dominant plane (the part's own coordinates); faded out once a tow is under ~2 px. */
  function weave(mat) {
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vQL, vQLN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvQL = position; vQLN = normal;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vQL, vQLN;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec3 a = abs(vQLN);
            vec2 uv = (a.x > a.y && a.x > a.z ? vQL.yz : a.y > a.z ? vQL.xz : vQL.xy) / 0.003;
            float on = 1.0 - smoothstep(0.25, 0.5, max(fwidth(uv.x), fwidth(uv.y)));
            float warp = step(mod(floor(uv.x) + floor(uv.y), 4.0), 1.5);
            vec2 f = fract(uv);
            float tow = mix(sin(f.y * 3.14159), sin(f.x * 3.14159), warp);
            diffuseColor.rgb *= mix(1.0, mix(0.7, 1.35, warp) * (0.8 + 0.2 * tow), on);
          }`);
    };
    mat.customProgramCacheKey = () => 'qWeave';
    return mat;
  }
  const M = {
    carbon: () => weave(std(0x1b1c1f, 0.35, 0.3)),
    black: () => std(0x16171a, 0.6, 0.1),
    rubber: () => std(0x101012, 0.9, 0),
    metal: () => std(0x8d939b, 0.3, 0.85),
    darkMetal: () => std(0x34373c, 0.35, 0.8),
    glass: () => std(0x1a2a4a, 0.05, 0.95),
    sensor: () => std(0x0b0c0e, 0.15, 0.6),
    led: (c) => new THREE.MeshBasicMaterial({ color: c }),
  };
  const FRONT_LED = 0x40ff60, REAR_LED = 0xff3030; // the nose / tail cue of line-of-sight flying

  // ------------------------------------------------------------------ shapes
  function roundRect(w, d, r) {
    const s = new THREE.Shape(), x = w / 2, y = d / 2;
    r = Math.min(r, x, y);
    s.moveTo(-x + r, -y);
    s.lineTo(x - r, -y); s.quadraticCurveTo(x, -y, x, -y + r);
    s.lineTo(x, y - r); s.quadraticCurveTo(x, y, x - r, y);
    s.lineTo(-x + r, y); s.quadraticCurveTo(-x, y, -x, y - r);
    s.lineTo(-x, -y + r); s.quadraticCurveTo(-x, -y, -x + r, -y);
    return s;
  }

  /** A plan shape (x right, y = towards the back) extruded upwards to [h], with rounded edges,
   *  centred on the origin. */
  function slabFrom(shape, h, bevel) {
    bevel = Math.min(bevel, h * 0.45);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(1e-4, h - 2 * bevel), bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel,
      bevelSegments: 2, curveSegments: 6,
    });
    g.rotateX(-Math.PI / 2); // extrusion -> +Y, shape y -> -Z
    g.translate(0, -(h - 2 * bevel) / 2, 0);
    return g;
  }

  /** A rounded box: [w] wide, [h] high, [d] long. */
  const slab = (w, h, d, r = Math.min(w, d) * 0.2, bevel = h * 0.18) => slabFrom(roundRect(w - 2 * Math.min(bevel, h * 0.45), d - 2 * Math.min(bevel, h * 0.45), r), h, bevel);

  /** Narrows a geometry towards its front (-Z): width and height scale to [fx], [fy] at the nose,
   *  and the nose can be lifted by [lift] (a fraction of the height). */
  function taper(g, fx, fy, lift = 0) {
    g.computeBoundingBox();
    const b = g.boundingBox, p = g.attributes.position, zl = b.max.z - b.min.z, h = b.max.y - b.min.y;
    for (let i = 0; i < p.count; i++) {
      const t = (p.getZ(i) - b.min.z) / zl; // 0 at the nose, 1 at the tail
      const k = t * t * (3 - 2 * t);
      p.setX(i, p.getX(i) * (fx + (1 - fx) * k));
      p.setY(i, p.getY(i) * (fy + (1 - fy) * k) + lift * h * (1 - k));
    }
    g.computeVertexNormals();
    return g;
  }

  const mesh = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); return m; };

  /** A bar of [w] x [h] from point [a] to point [b] (arrays). */
  function beam(a, b, w, h, mat) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, A.distanceTo(B)), mat);
    m.position.copy(A).add(B).multiplyScalar(0.5);
    m.lookAt(B); // (a world point: parts are aimed before they join a group, so local = world)
    return m;
  }

  /** A round tube of radius [r] from [a] to [b]. */
  function tube(a, b, r, mat) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, A.distanceTo(B), 10), mat);
    m.position.copy(A).add(B).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    return m;
  }

  /** A camera lens looking forward (-Z): barrel, glass and a bright rim, front face at z = 0. */
  function lens(r, depth, barrelMat) {
    const g = new THREE.Group();
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.15, r * 1.25, depth, 20), barrelMat || M.darkMetal());
    barrel.rotation.x = Math.PI / 2; barrel.position.z = depth / 2; g.add(barrel);
    const glass = new THREE.Mesh(new THREE.CircleGeometry(r, 20), M.glass());
    glass.rotation.y = Math.PI; glass.position.z = -0.0005; g.add(glass);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.07, r * 0.1, 6, 20), M.metal());
    rim.position.z = -0.0003; g.add(rim);
    return g;
  }

  /** A small round sensor window facing [dir] ('front', 'back', 'down'). */
  function sensor(r, x, y, z, dir) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(r, 14), M.sensor());
    m.position.set(x, y, z);
    if (dir === 'front') m.rotation.y = Math.PI;
    else if (dir === 'down') m.rotation.x = Math.PI / 2;
    return m;
  }

  const led = (r, color, x, y, z) => mesh(new THREE.SphereGeometry(r, 8, 6), M.led(color), x, y, z);

  /** Propeller blades (a group spun about Y) and the translucent disc shown while spinning. */
  function propeller(R, n, color, spinDir) {
    const blades = new THREE.Group();
    const chord = R * 0.22, thick = Math.max(0.0012, R * 0.025);
    // blade outline in plan: narrow at the hub, widest at a third, rounded tip, swept back a little
    const st = 9, le = [], te = [];
    for (let i = 0; i <= st; i++) {
      const t = i / st, x = R * (0.13 + 0.87 * t);
      const c = chord * (0.45 + 0.75 * Math.sin(Math.PI * Math.min(1, t * 1.25)) * (1 - 0.55 * t * t)) * (i === st ? 0.6 : 1);
      const sweep = -0.25 * chord * t * t;
      le.push([x, 0.55 * c + sweep]); te.push([x, -0.45 * c + sweep]);
    }
    const s = new THREE.Shape();
    s.moveTo(le[0][0], le[0][1]);
    for (const p of le.slice(1)) s.lineTo(p[0], p[1]);
    s.quadraticCurveTo(R * 1.02, (le[st][1] + te[st][1]) / 2, te[st][0], te[st][1]);
    for (const p of te.slice(0, -1).reverse()) s.lineTo(p[0], p[1]);
    s.closePath();
    const bg = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false, curveSegments: 4 });
    bg.translate(0, 0, -thick / 2);
    bg.rotateX(-Math.PI / 2);
    const bm = std(color, 0.45, 0.05);
    for (let k = 0; k < n; k++) {
      const b = new THREE.Mesh(bg, bm);
      b.rotation.order = 'YXZ';
      b.rotation.y = (2 * Math.PI * k) / n;
      b.rotation.x = spinDir * 0.18; // blade pitch
      blades.add(b);
    }
    blades.add(mesh(new THREE.CylinderGeometry(R * 0.11, R * 0.13, thick * 3.5, 14), std(color, 0.4, 0.2)));
    const disc = new THREE.Mesh(
      new THREE.RingGeometry(R * 0.12, R, 40),
      new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    );
    disc.rotation.x = -Math.PI / 2;
    return { blades, disc };
  }

  /** A brushless motor (stator base, bell, shaft cap) standing on [y]. */
  function motor(r, h, bellMat) {
    const g = new THREE.Group();
    g.add(mesh(new THREE.CylinderGeometry(r * 0.95, r, h * 0.35, 18), M.darkMetal(), 0, h * 0.175, 0));
    g.add(mesh(new THREE.CylinderGeometry(r * 0.92, r * 0.98, h * 0.6, 18), bellMat || M.metal(), 0, h * 0.65, 0));
    g.add(mesh(new THREE.CylinderGeometry(r * 0.3, r * 0.3, h * 0.12, 10), M.darkMetal(), 0, h * 1.0, 0));
    return g;
  }

  // ------------------------------------------------------------------ builders
  // Each returns { g, rotors: [{ x, y, z }] (prop plane per motor), gimbal } with the props still
  // to be added; MOTORS gives the plan positions (x = m[0] * arm, z = m[1] * arm).
  const motorXZ = (p, i) => [MOTORS[i][0] * p.arm, MOTORS[i][1] * p.arm];
  const isFront = (i) => MOTORS[i][1] < 0;

  /** DJI folding camera drone (Mini, Air, Mavic; the Trainer in white): a tapered shell, front
   *  arms high, rear arms low and angled down, a 3-axis gimbal under the nose. */
  function djiCamera(p, preset) {
    const a = p.arm, g = new THREE.Group();
    const L = a * 1.6, W = a * 0.74, H = a * 0.6;
    const shell = std(p.color, 0.45, 0.15), shellDark = std(new THREE.Color(p.color).multiplyScalar(0.72).getHex(), 0.5, 0.15);
    g.add(new THREE.Mesh(taper(slab(W, H, L, W * 0.3, H * 0.2), 0.7, 0.8, 0.05), shell));
    // battery on top (slightly darker, with a grip line)
    g.add(mesh(slab(W * 0.7, H * 0.18, L * 0.5, W * 0.12, H * 0.05), shellDark, 0, H * 0.5, L * 0.12));
    g.add(mesh(new THREE.BoxGeometry(W * 0.5, H * 0.04, L * 0.02), M.black(), 0, H * 0.6, L * 0.3));
    // vision sensors: two in the nose, two at the back, two underneath
    const nz = -L / 2 + a * 0.015;
    for (const sx of [-1, 1]) {
      g.add(sensor(a * 0.045, sx * W * 0.2, H * 0.12, nz - 0.001, 'front'));
      g.add(sensor(a * 0.04, sx * W * 0.22, H * 0.05, L / 2 + 0.001, 'back'));
      g.add(sensor(a * 0.035, sx * W * 0.2, -H / 2 - 0.001, -L * 0.05, 'down'));
    }
    // arms
    const armMat = shellDark, rotors = [];
    const footY = -H * 0.42 - a * 0.06; // level with the rear arms' pads
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i), sx = Math.sign(x), front = isFront(i);
      const root = front ? [sx * W * 0.38, H * 0.18, -L * 0.3] : [sx * W * 0.42, -H * 0.3, L * 0.3];
      const ty = front ? H * 0.22 : -H * 0.42;
      g.add(beam(root, [x, ty, z], a * 0.12, a * 0.07, armMat));
      // motor pod at the arm's end
      g.add(mesh(new THREE.CylinderGeometry(a * 0.15, a * 0.13, a * 0.08, 16), armMat, x, ty, z));
      const mr = a * 0.13, mh = a * 0.1;
      const mo = motor(mr, mh, std(0x2b2d31, 0.35, 0.6)); mo.position.set(x, ty + a * 0.04, z); g.add(mo);
      rotors.push({ x, y: ty + a * 0.04 + mh * 1.08, z });
      if (front) {
        // landing foot under the front motor (the rear arms are the rear feet), and its LED
        g.add(beam([x * 0.93, ty, z * 0.93], [x * 0.93, footY, z * 0.93], a * 0.05, a * 0.05, armMat));
        g.add(mesh(new THREE.SphereGeometry(a * 0.035, 10, 8), M.rubber(), x * 0.93, footY, z * 0.93));
        g.add(led(a * 0.03, FRONT_LED, x, ty - a * 0.045, z));
      } else {
        g.add(mesh(new THREE.BoxGeometry(a * 0.1, a * 0.03, a * 0.12), M.rubber(), x * 0.9, -H * 0.42 - a * 0.045, z * 0.9));
      }
    }
    g.add(led(a * 0.03, REAR_LED, 0, H * 0.15, L / 2 + a * 0.01));
    // gimbal under the nose: a yoke from the body, then the levelled camera head
    const gy = -H * 0.42, gz = -L * 0.46;
    g.add(mesh(new THREE.BoxGeometry(W * 0.25, H * 0.2, a * 0.08), M.black(), 0, -H * 0.38, gz + a * 0.1));
    const gimbal = new THREE.Group(); gimbal.position.set(0, gy, gz); g.add(gimbal);
    const cw = W * 0.5, ch = H * 0.5, cd = a * 0.32;
    gimbal.add(mesh(new THREE.BoxGeometry(cw * 0.12, ch * 0.9, cd * 0.5), M.black(), cw * 0.62, -ch * 0.15, cd * 0.15)); // roll arm
    const head = mesh(slab(cw, ch, cd, cw * 0.25, ch * 0.15), std(0x202124, 0.4, 0.3), 0, -ch * 0.45, 0);
    gimbal.add(head);
    const lenses = { mavic3pro: [[-0.26, 0.1, 0.27], [0.18, 0.18, 0.16], [0.24, -0.22, 0.13]], air3: [[-0.23, 0, 0.2], [0.23, 0, 0.2]] }[preset] || [[0, 0, 0.27]];
    for (const [lx, ly, lr] of lenses) {
      const l = lens(cw * lr, cd * 0.2); l.position.set(lx * cw, -ch * 0.45 + ly * ch, -cd / 2 - 0.0005); gimbal.add(l);
    }
    return { g, rotors, gimbal, blades: 2, propColor: 0x2b2d31 };
  }

  /** DJI Inspire: a long body, carbon arms rising to the motor booms, landing legs under them and
   *  a large gimbal camera under the front. */
  function inspire(p) {
    const a = p.arm, g = new THREE.Group();
    const L = a * 1.3, W = a * 0.5, H = a * 0.36;
    const shell = std(p.color, 0.4, 0.2), light = std(0x8c939b, 0.4, 0.3), carbon = M.carbon();
    g.add(new THREE.Mesh(taper(slab(W, H, L, W * 0.3, H * 0.2), 0.62, 0.75, 0.1), shell));
    g.add(mesh(slab(W * 0.8, H * 0.22, L * 0.6, W * 0.2, H * 0.06), light, 0, H * 0.55, L * 0.05)); // top cover
    g.add(mesh(slab(W * 0.55, H * 0.35, L * 0.32, W * 0.15, H * 0.08), M.black(), 0, H * 0.35, L * 0.42)); // batteries at the back
    for (const sx of [-1, 1]) g.add(sensor(a * 0.04, sx * W * 0.16, H * 0.05, -L / 2 + a * 0.06, 'front'));
    const rotors = [];
    const boomY = H * 1.25, legY = -a * 0.75;
    for (const sx of [-1, 1]) {
      const ex = sx * a;
      // shoulder -> elbow: the arm rises from the body side to the boom
      g.add(tube([sx * W * 0.45, H * 0.1, 0], [ex, boomY, 0], a * 0.04, carbon));
      // boom along the drone, motor to motor
      g.add(tube([ex, boomY, -a], [ex, boomY, a], a * 0.032, carbon));
      // landing leg straight down from the elbow, with a skid
      g.add(tube([ex, boomY, 0], [ex * 1.05, legY, 0], a * 0.035, carbon));
      g.add(tube([ex * 1.05, legY, -a * 0.45], [ex * 1.05, legY, a * 0.45], a * 0.03, carbon));
      g.add(mesh(new THREE.SphereGeometry(a * 0.06, 12, 10), shell, ex, boomY, 0)); // elbow joint
    }
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      const mo = motor(a * 0.1, a * 0.12, std(0x2b2d31, 0.35, 0.6)); mo.position.set(x, boomY + a * 0.02, z); g.add(mo);
      g.add(mesh(new THREE.CylinderGeometry(a * 0.07, a * 0.09, a * 0.06, 14), shell, x, boomY, z));
      rotors.push({ x, y: boomY + a * 0.02 + a * 0.13, z });
      g.add(led(a * 0.025, isFront(i) ? FRONT_LED : REAR_LED, x, boomY - a * 0.05, z));
    }
    // gimbal: a big cinema camera hanging under the front
    g.add(mesh(new THREE.CylinderGeometry(a * 0.06, a * 0.07, a * 0.08, 16), M.black(), 0, -H * 0.55, -L * 0.25));
    const gimbal = new THREE.Group(); gimbal.position.set(0, -H * 0.62, -L * 0.25); g.add(gimbal);
    gimbal.add(mesh(new THREE.BoxGeometry(a * 0.04, a * 0.3, a * 0.12), M.black(), a * 0.15, -a * 0.12, 0));
    gimbal.add(mesh(slab(a * 0.24, a * 0.22, a * 0.3, a * 0.04, a * 0.03), std(0x26282b, 0.35, 0.4), 0, -a * 0.2, 0));
    const l = lens(a * 0.07, a * 0.14); l.position.set(0, -a * 0.2, -a * 0.15 - 0.001); gimbal.add(l);
    return { g, rotors, gimbal, blades: 2, propColor: 0x1d1e21 };
  }

  /** 5" freestyle: a carbon X frame between two plates, an action camera on top, the battery
   *  strapped on, an FPV camera in an orange cage tilted up, tri-blade props. */
  function freestyle(p) {
    const a = p.arm, g = new THREE.Group(), carbon = M.carbon();
    const camTilt = (p.camTilt || 0) * Math.PI / 180;
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      g.add(beam([x * 0.12, 0, z * 0.12], [x, 0, z], a * 0.2, a * 0.06, carbon));
      g.add(mesh(new THREE.CylinderGeometry(a * 0.17, a * 0.17, a * 0.06, 18), carbon, x, 0, z));
    }
    g.add(mesh(slab(a * 0.46, a * 0.06, a * 1.05, a * 0.06, a * 0.01), carbon)); // bottom plate
    const topY = a * 0.4;
    g.add(mesh(slab(a * 0.42, a * 0.04, a * 0.95, a * 0.06, a * 0.008), carbon, 0, topY, 0)); // top plate
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(mesh(new THREE.CylinderGeometry(a * 0.03, a * 0.03, topY, 8), std(0xb04020, 0.3, 0.7), sx * a * 0.16, topY / 2, sz * a * 0.36));
    }
    g.add(mesh(new THREE.BoxGeometry(a * 0.36, a * 0.14, a * 0.36), std(0x1f5e36, 0.6, 0.1), 0, a * 0.12, a * 0.08)); // flight controller stack
    // FPV camera in its orange cage between the plates
    const cage = std(0xff7a1a, 0.6, 0.05);
    for (const sx of [-1, 1]) g.add(mesh(new THREE.BoxGeometry(a * 0.04, a * 0.3, a * 0.28), cage, sx * a * 0.17, a * 0.2, -a * 0.4));
    const fcam = new THREE.Group(); fcam.position.set(0, a * 0.2, -a * 0.42); fcam.rotation.x = camTilt; g.add(fcam);
    fcam.add(mesh(new THREE.BoxGeometry(a * 0.27, a * 0.27, a * 0.24), M.black()));
    const fl = lens(a * 0.07, a * 0.08); fl.position.z = -a * 0.12 - 0.001; fcam.add(fl);
    // battery with a yellow label and a red strap
    const by = topY + a * 0.24;
    g.add(mesh(slab(a * 0.44, a * 0.42, a * 0.9, a * 0.06, a * 0.04), std(0x222428, 0.6, 0.1), 0, by, a * 0.1));
    g.add(mesh(new THREE.BoxGeometry(a * 0.36, a * 0.01, a * 0.6), std(0xf2c230, 0.5, 0.1), 0, by + a * 0.215, a * 0.1));
    g.add(mesh(new THREE.BoxGeometry(a * 0.5, a * 0.47, a * 0.1), std(0xc8202a, 0.7, 0), 0, by, a * 0.1));
    // action camera on the front of the top plate, tilted up
    const gp = new THREE.Group(); gp.position.set(0, topY + a * 0.3, -a * 0.52); gp.rotation.x = camTilt * 0.8; g.add(gp);
    gp.add(mesh(slab(a * 0.78, a * 0.56, a * 0.4, a * 0.08, a * 0.04), std(0x2a2c30, 0.5, 0.2)));
    const gl = lens(a * 0.1, a * 0.08); gl.position.set(-a * 0.18, a * 0.04, -a * 0.2 - 0.001); gp.add(gl);
    // receiver antenna at the back
    g.add(tube([0, topY, a * 0.45], [0, topY + a * 0.45, a * 0.8], a * 0.012, M.black()));
    g.add(mesh(new THREE.CylinderGeometry(a * 0.025, a * 0.025, a * 0.12, 8), std(0xc8202a, 0.6, 0), 0, topY + a * 0.47, a * 0.82));
    g.add(led(a * 0.035, REAR_LED, 0, a * 0.05, a * 0.55));
    g.add(led(a * 0.03, FRONT_LED, 0, a * 0.05, -a * 0.56));
    const rotors = [];
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      const mo = motor(a * 0.17, a * 0.22, std(0xff7a1a, 0.35, 0.6)); mo.position.set(x, a * 0.03, z); g.add(mo);
      rotors.push({ x, y: a * 0.03 + a * 0.25, z });
    }
    return { g, rotors, gimbal: null, blades: 3, propColor: 0xff8a1f };
  }

  /** A one-piece ducted frame: a plate with four round openings, and a duct ring around each prop. */
  function ductFrame(p, mat, depth) {
    const a = p.arm, R = p.propR, Ri = R * 1.06, Ro = R * 1.22;
    const g = new THREE.Group();
    const side = 2 * (a + Ro), plate = roundRect(side, side, Ro);
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i), h = new THREE.Path();
      h.absarc(x, -z, Ri, 0, Math.PI * 2, true);
      plate.holes.push(h);
    }
    g.add(mesh(slabFrom(plate, R * 0.08, R * 0.02), mat, 0, -R * 0.2, 0));
    // duct walls: a thin, rounded-lip ring (lathe profile)
    const prof = [[Ri, -depth * 0.55], [Ri, depth * 0.3], [Ri + R * 0.04, depth * 0.45], [Ro - R * 0.02, depth * 0.42], [Ro, depth * 0.2], [Ro, -depth * 0.55]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    prof.push(prof[0].clone());
    const ring = new THREE.LatheGeometry(prof, 36);
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      g.add(mesh(ring, mat, x, 0, z));
      // motor mount spokes across the duct
      for (const ang of [Math.PI / 4, -Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4]) {
        g.add(beam([x, -R * 0.2, z], [x + Math.cos(ang) * Ri, -R * 0.2, z + Math.sin(ang) * Ri], R * 0.1, R * 0.06, mat));
      }
    }
    return g;
  }

  /** 3" cinewhoop: blue ducted frame, a small pod with the camera, the battery on top. */
  function cinewhoop(p) {
    const a = p.arm, R = p.propR, g = new THREE.Group();
    const camTilt = (p.camTilt || 0) * Math.PI / 180;
    g.add(ductFrame(p, std(p.color, 0.55, 0.05), R * 0.6));
    g.add(mesh(slab(a * 0.62, a * 0.32, a * 1.2, a * 0.1, a * 0.04), M.carbon(), 0, -R * 0.02, 0)); // pod
    g.add(mesh(slab(a * 0.55, a * 0.45, a * 0.95, a * 0.08, a * 0.05), std(0x222428, 0.6, 0.1), 0, a * 0.35, a * 0.1)); // battery
    g.add(mesh(new THREE.BoxGeometry(a * 0.6, a * 0.48, a * 0.08), std(0x2a2a2e, 0.8, 0), 0, a * 0.35, a * 0.1)); // strap
    const cam = new THREE.Group(); cam.position.set(0, a * 0.08, -a * 0.6); cam.rotation.x = camTilt; g.add(cam);
    cam.add(mesh(new THREE.BoxGeometry(a * 0.32, a * 0.3, a * 0.28), M.black()));
    const l = lens(a * 0.09, a * 0.1); l.position.z = -a * 0.14 - 0.001; cam.add(l);
    g.add(led(a * 0.04, FRONT_LED, 0, -a * 0.12, -a * 0.6));
    g.add(led(a * 0.05, REAR_LED, 0, a * 0.05, a * 0.62));
    const rotors = [];
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      const mo = motor(R * 0.3, R * 0.32, std(0x9aa3ad, 0.35, 0.7)); mo.position.set(x, -R * 0.17, z); g.add(mo);
      rotors.push({ x, y: -R * 0.17 + R * 0.36, z });
    }
    return { g, rotors, gimbal: null, blades: 3, propColor: 0x8d96a0 };
  }

  /** DJI Avata 2: a big rounded shell over a ducted frame, the camera on a single-axis gimbal in
   *  the nose, the battery sliding in at the back. */
  function avata(p) {
    const a = p.arm, R = p.propR, g = new THREE.Group();
    const shell = std(p.color, 0.45, 0.15);
    g.add(ductFrame(p, std(new THREE.Color(p.color).multiplyScalar(1.25).getHex(), 0.5, 0.1), R * 0.75));
    g.add(new THREE.Mesh(taper(slab(a * 1.1, a * 0.7, a * 2.0, a * 0.35, a * 0.2), 0.62, 0.7, -0.05), shell)); // body shell
    g.add(mesh(slab(a * 0.85, a * 0.5, a * 0.8, a * 0.15, a * 0.08), std(0x2a2d31, 0.55, 0.1), 0, a * 0.12, a * 0.95)); // battery
    g.add(mesh(new THREE.BoxGeometry(a * 0.5, a * 0.03, a * 0.5), std(0x9aa0a8, 0.4, 0.4), 0, a * 0.36, -a * 0.05)); // top badge
    for (const sx of [-1, 1]) g.add(sensor(a * 0.06, sx * a * 0.2, -a * 0.351, a * 0.1, 'down'));
    // nose camera on a single-axis (tilt) gimbal: it stays level in pitch
    const gimbal = new THREE.Group(); gimbal.position.set(0, -a * 0.02, -a * 1.02); g.add(gimbal);
    gimbal.add(mesh(slab(a * 0.5, a * 0.45, a * 0.4, a * 0.15, a * 0.06), std(0x1c1d20, 0.35, 0.4)));
    const l = lens(a * 0.13, a * 0.08); l.position.z = -a * 0.2 - 0.001; gimbal.add(l);
    g.add(led(a * 0.05, FRONT_LED, 0, -a * 0.3, -a * 0.8));
    g.add(led(a * 0.06, REAR_LED, 0, a * 0.1, a * 1.36));
    const rotors = [];
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i);
      const mo = motor(R * 0.32, R * 0.34, std(0x3a3d42, 0.35, 0.7)); mo.position.set(x, -R * 0.17, z); g.add(mo);
      rotors.push({ x, y: -R * 0.17 + R * 0.38, z });
    }
    return { g, rotors, gimbal, gimbalPitchOnly: true, blades: 3, propColor: 0x2b2d31 };
  }

  /** DJI FPV: a long sleek shell, wide flat arms with LED strips underneath, a grey top cover and
   *  the camera under a cowl in the nose. */
  function djiFpv(p) {
    const a = p.arm, g = new THREE.Group();
    const L = a * 2.1, W = a * 0.78, H = a * 0.55;
    const shell = std(p.color, 0.4, 0.2), cover = std(0x8f969e, 0.4, 0.3);
    g.add(new THREE.Mesh(taper(slab(W, H, L, W * 0.35, H * 0.25), 0.55, 0.7, -0.08), shell));
    g.add(new THREE.Mesh(taper(slab(W * 0.8, H * 0.2, L * 0.65, W * 0.25, H * 0.07), 0.6, 0.9), cover).translateY(H * 0.52).translateZ(-L * 0.02));
    g.add(mesh(slab(W * 0.7, H * 0.55, L * 0.32, W * 0.15, H * 0.1), std(0x26282c, 0.55, 0.1), 0, H * 0.05, L * 0.52)); // battery at the back
    const rotors = [];
    for (let i = 0; i < 4; i++) {
      const [x, z] = motorXZ(p, i), sx = Math.sign(x), front = isFront(i);
      const ty = front ? H * 0.1 : -H * 0.15;
      const root = [sx * W * 0.4, front ? H * 0.05 : -H * 0.12, z * 0.4];
      g.add(beam(root, [x, ty, z], a * 0.2, a * 0.06, shell));
      g.add(beam([root[0] + sx * a * 0.05, root[1] - a * 0.035, root[2]], [x * 0.85, ty - a * 0.035, z * 0.85], a * 0.04, a * 0.01, M.led(front ? FRONT_LED : REAR_LED)));
      g.add(mesh(new THREE.CylinderGeometry(a * 0.16, a * 0.14, a * 0.07, 16), shell, x, ty, z));
      const mo = motor(a * 0.15, a * 0.18, std(0x3a3d42, 0.35, 0.7)); mo.position.set(x, ty + a * 0.035, z); g.add(mo);
      rotors.push({ x, y: ty + a * 0.035 + a * 0.2, z });
      if (front) g.add(mesh(new THREE.BoxGeometry(a * 0.06, H * 0.6, a * 0.06), M.rubber(), x * 0.92, ty - H * 0.3, z * 0.92)); // foot
    }
    for (const sx of [-1, 1]) g.add(sensor(a * 0.05, sx * W * 0.15, -H / 2 - 0.001, -L * 0.15, 'down'));
    // nose camera under its cowl, on a single-axis gimbal
    g.add(mesh(slab(W * 0.6, H * 0.45, a * 0.4, W * 0.15, H * 0.1), shell, 0, H * 0.18, -L * 0.48));
    const gimbal = new THREE.Group(); gimbal.position.set(0, -H * 0.08, -L * 0.5); g.add(gimbal);
    gimbal.add(mesh(slab(W * 0.42, H * 0.42, a * 0.32, W * 0.12, H * 0.08), std(0x1c1d20, 0.35, 0.4)));
    const l = lens(a * 0.08, a * 0.08); l.position.z = -a * 0.16 - 0.001; gimbal.add(l);
    return { g, rotors, gimbal, gimbalPitchOnly: true, blades: 3, propColor: 0x2b2d31 };
  }

  const BUILDERS = {
    trainer: djiCamera, mini4pro: djiCamera, air3: djiCamera, mavic3pro: djiCamera,
    inspire3: inspire, fpv: freestyle, whoop: cinewhoop, avata2: avata, djifpv: djiFpv,
  };

  /** What makes two materials draw the same: meshes with equal keys can share one draw call. */
  function materialKey(m) {
    return [m.type, m.color && m.color.getHexString(), m.emissive && m.emissive.getHexString(), m.roughness, m.metalness,
      m.transparent, m.opacity, m.side, m.depthWrite, m.flatShading].join('|');
  }

  /** Merges the meshes under `root` (not below the `keep` nodes, which move on their own) into one
   *  mesh per distinct material, in root's frame: ~60 parts were ~60 draw calls a frame, twice
   *  with shadows. Positions and normals only (the models use no textures). */
  function mergeStatic(root, keep) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const groups = new Map(), drop = [];
    const visit = (o) => {
      for (const c of o.children) {
        if (keep.has(c)) continue;
        if (c.isMesh) {
          const k = materialKey(c.material);
          if (!groups.has(k)) groups.set(k, { mat: c.material, geos: [], shadow: c.castShadow });
          const g = c.geometry.index ? c.geometry.toNonIndexed() : c.geometry.clone();
          g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld));
          groups.get(k).geos.push(g);
          drop.push(c);
        }
        visit(c);
      }
    };
    visit(root);
    // the merged parts leave (their children - e.g. a gimbal hanging off one - move to root)
    for (const m of drop) {
      for (const c of [...m.children]) root.attach(c);
      m.removeFromParent();
    }
    for (const { mat, geos, shadow } of groups.values()) {
      let n = 0;
      for (const g of geos) n += g.attributes.position.count;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
      let o = 0;
      for (const g of geos) {
        if (!g.attributes.normal) g.computeVertexNormals();
        pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
        o += g.attributes.position.count;
        g.dispose();
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = shadow;
      root.add(mesh);
    }
  }

  function buildDroneModel(preset) {
    const id = Object.prototype.hasOwnProperty.call(BUILDERS, preset) ? preset : 'fpv';
    const p = presetOf(id);
    const b = BUILDERS[id](p, id);
    const props = [];
    for (let i = 0; i < 4; i++) {
      const r = b.rotors[i], dir = MOTORS[i][2];
      const { blades, disc } = propeller(p.propR, b.blades, b.propColor, dir);
      blades.position.set(r.x, r.y, r.z); disc.position.set(r.x, r.y + 0.001, r.z);
      blades.rotation.y = [-0.45, -0.6, -0.95, -0.75][i]; // resting angles: across a front-quarter view, not quite in step
      b.g.add(blades); b.g.add(disc);
      props.push({ disc, blade: blades, dir });
    }
    b.g.traverse((o) => { if (o.isMesh && !o.material.transparent && !o.material.isMeshBasicMaterial) { o.castShadow = true; } });
    // fewer draw calls: the frame, the gimbal's contents and each propeller as one mesh per material
    const moving = new Set(props.flatMap((pr) => [pr.blade, pr.disc]));
    if (b.gimbal) moving.add(b.gimbal);
    mergeStatic(b.g, moving);
    if (b.gimbal) mergeStatic(b.gimbal, new Set());
    for (const pr of props) mergeStatic(pr.blade, new Set());
    // rest the feet on the physics' ground contacts
    const model = new THREE.Group();
    b.g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(b.g);
    b.g.position.y = FOOT - box.min.y;
    model.add(b.g);
    model.userData.props = props;
    model.userData.gimbal = b.gimbal || null;
    model.userData.gimbalPitchOnly = !!b.gimbalPitchOnly;
    return model;
  }

  // the gimbal holds the camera level (a single-axis one only in pitch), whatever the body does
  const _e = new THREE.Euler(), _qy = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
  function levelGimbal(model) {
    const gm = model.userData.gimbal;
    if (!gm) return;
    _e.setFromQuaternion(model.quaternion, 'YXZ');
    if (model.userData.gimbalPitchOnly) {
      gm.rotation.set(Math.max(-1.2, Math.min(1.2, -_e.x)), 0, 0); // (a real one runs out of travel)
      return;
    }
    _qy.setFromAxisAngle(_up, _e.y);
    gm.quaternion.copy(_qi.copy(model.quaternion).invert().multiply(_qy));
  }

  window.QDrone.buildDroneModel = buildDroneModel;
  window.QDrone.levelGimbal = levelGimbal;
})();
