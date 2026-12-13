/**
 * The kinds of vehicle a level's convoy can contain: their weight, size, speed and axles,
 * and how each is drawn.
 *
 * Drawing is in the vehicle's own frame: metres, x forward (to the right), y up, origin on
 * the road under the vehicle's centre. The caller has already tilted it to the road.
 */

/**
 * @typedef {"car" | "bus" | "truck" | "hauler" | "locomotive" | "wagon" | "fire" | "icecream" | "schoolbus"
 *   | "balloon" | "elephant" | "buggy" | "dinosaur" | "duck" | "duckling" | "giraffe" | "zebra" | "hippo" | "roadster"
 *   | "kangaroo" | "joey"} VehicleTypeId
 */

/**
 * @typedef {Object} Axle
 * @property {number} dx - offset from the vehicle's centre (m), forward positive
 * @property {number} share - fraction of the weight on this axle; a type's shares sum to 1
 */

/**
 * @typedef {Object} DrawOpts
 * @property {boolean} lost - fell or crashed: drawn greyed out
 * @property {number} paint - index into the paint colours, so a convoy looks varied
 * @property {number} spin - wheel rotation (rad)
 * @property {boolean} lights - headlights on (at night): the lamps glow brighter
 * @property {number} [balloons] - balloons still tied on (a balloon truck)
 * @property {boolean} [thrust] - its thruster is firing (the flying roadster, leaping)
 * @property {boolean} [air] - in the air, mid-hop (a kangaroo)
 */

/**
 * @typedef {Object} VehicleType
 * @property {VehicleTypeId} id
 * @property {string} label - singular, e.g. "truck"
 * @property {string} plural
 * @property {number} mass - kg
 * @property {number} length - m, bumper to bumper
 * @property {number} height - m
 * @property {number} speed - m/s, cruising speed when driving alone
 * @property {number} power - W at the wheels; 0 for a wagon, which is pulled
 * @property {number} driven - fraction of the weight on the driven wheels, which limits how
 *   hard they can pull before they slip
 * @property {number} wheelRadius - m
 * @property {"road" | "rail"} track - what it drives on: road, or rail for trains
 * @property {Axle[]} axles
 * @property {[number, number]} lamp - headlight position in the vehicle's frame
 * @property {number} [balloons] - balloons it starts with (fun mode), each carrying
 *   {@link liftPerBalloon} of its weight
 * @property {number} [liftPerBalloon] - share of the weight one balloon carries
 * @property {number} [leap] - fun mode: on a level with a leap point it fires a thruster there
 *   and leaps, at this speed upwards (m/s) (the flying roadster)
 * @property {boolean} [swims] - floats if it falls in the river, rather than sinking (a duck)
 * @property {number} [hop] - fun mode: it goes by hopping, taking off at this speed upwards
 *   (m/s) each time it lands (a kangaroo); each landing presses on the bridge for a moment
 * @property {boolean} [animal] - an animal (fun mode): walks, so it has no engine and no
 *   headlights; its wheel radius sets the pace of its steps
 * @property {(g: CanvasRenderingContext2D, opts: DrawOpts) => void} draw
 */

/** Body paints, picked per vehicle in a convoy. */
const PAINTS = ["#c0392b", "#1f6fb2", "#e08e0b", "#1e8449", "#7d3c98"];
const LOST_PAINT = "#5e5e5e";
const GLASS = "#a9cde2";
const LOST_GLASS = "#3d4247";

/**
 * @param {CanvasRenderingContext2D} g
 * @param {[number, number][]} pts
 * @param {string} fill
 */
function poly(g, pts, fill) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (const [x, y] of pts.slice(1)) g.lineTo(x, y);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
}

/**
 * A wheel touching the road at x, with spokes so its turning shows.
 * @param {CanvasRenderingContext2D} g
 * @param {number} x
 * @param {number} r
 * @param {number} spin
 */
function wheel(g, x, r, spin) {
  g.beginPath();
  g.arc(x, r, r, 0, 2 * Math.PI);
  g.fillStyle = "#1b1c1e";
  g.fill();
  g.beginPath();
  g.arc(x, r, r * 0.48, 0, 2 * Math.PI);
  g.fillStyle = "#8e959c";
  g.fill();
  g.strokeStyle = "#4b5056";
  g.lineWidth = Math.max(0.03, r * 0.12);
  g.beginPath();
  for (let k = 0; k < 3; k++) {
    const a = spin + k * Math.PI / 3;
    g.moveTo(x + Math.cos(a) * r * 0.45, r + Math.sin(a) * r * 0.45);
    g.lineTo(x - Math.cos(a) * r * 0.45, r - Math.sin(a) * r * 0.45);
  }
  g.stroke();
}

/**
 * A headlight beam ahead of a vehicle, from its lamp at (x, y) in the vehicle's frame.
 * @param {CanvasRenderingContext2D} g
 * @param {number} x
 * @param {number} y
 */
export function drawHeadlight(g, x, y) {
  const reach = 14;
  const beam = g.createLinearGradient(x, y, x + reach, y);
  beam.addColorStop(0, "rgba(255, 236, 170, 0.55)");
  beam.addColorStop(1, "rgba(255, 236, 170, 0)");
  g.fillStyle = beam;
  g.beginPath();
  g.moveTo(x, y + 0.15);
  g.lineTo(x + reach, y + 1.6);
  g.lineTo(x + reach, y - 1.6);
  g.lineTo(x, y - 0.15);
  g.closePath();
  g.fill();
}

/** @param {VehicleType} type @param {CanvasRenderingContext2D} g @param {DrawOpts} o */
function wheels(type, g, o) {
  for (const { dx } of type.axles) wheel(g, dx, type.wheelRadius, o.spin);
}

/** @type {VehicleType} */
const car = {
  id: "car",
  label: "car",
  plural: "cars",
  mass: 1500,
  length: 4.4,
  height: 1.45,
  speed: 7,
  power: 70e3,
  driven: 0.55,
  wheelRadius: 0.32,
  track: "road",
  axles: [{ dx: 1.35, share: 0.55 }, { dx: -1.35, share: 0.45 }],
  lamp: [2.22, 0.68],
  draw(g, o) {
    const paint = o.lost ? LOST_PAINT : PAINTS[(o.paint + 1) % PAINTS.length];
    const glass = o.lost ? LOST_GLASS : GLASS;
    // body: a hatchback with a sloped bonnet
    poly(g, [[-2.2, 0.3], [2.2, 0.3], [2.2, 0.75], [1.9, 0.85], [0.8, 0.9], [-2.2, 0.95]], paint);
    poly(g, [[-2.05, 0.92], [0.75, 0.88], [0.15, 1.42], [-1.75, 1.45]], paint); // cabin
    poly(g, [[0.6, 0.92], [0.1, 1.34], [-0.65, 1.36], [-0.65, 0.92]], glass);
    poly(g, [[-0.8, 0.92], [-0.8, 1.36], [-1.65, 1.38], [-1.9, 0.94]], glass);
    poly(g, [[-2.25, 0.28], [2.25, 0.28], [2.25, 0.42], [-2.25, 0.42]], "#2b2d30"); // bumpers
    poly(g, [[2.1, 0.62], [2.22, 0.62], [2.22, 0.74], [2.1, 0.74]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(car, g, o);
  },
};

/**
 * A flying roadster (fun mode): a low, sleek two-seater with a thruster behind, which
 * leaps it along the bridge. @type {VehicleType}
 */
const roadster = {
  id: "roadster",
  label: "flying roadster",
  plural: "flying roadsters",
  mass: 1300,
  length: 4.1,
  height: 1.15,
  speed: 7,
  power: 200e3,
  driven: 0.6,
  wheelRadius: 0.33,
  track: "road",
  axles: [{ dx: 1.3, share: 0.45 }, { dx: -1.3, share: 0.55 }],
  lamp: [2.0, 0.55],
  leap: 6,
  draw(g, o) {
    const paint = o.lost ? LOST_PAINT : "#d7263d";
    const glass = o.lost ? LOST_GLASS : GLASS;
    if (o.thrust) {
      // the thruster's flame, out of the back
      poly(g, [[-2.05, 0.4], [-3.4, 0.55], [-2.05, 0.75]], "#ffb347");
      poly(g, [[-2.05, 0.48], [-2.8, 0.57], [-2.05, 0.66]], "#fff3b0");
    }
    // body: long and low, the bonnet sloping down to a pointed nose
    poly(g, [[-2.05, 0.3], [2.05, 0.3], [2.05, 0.5], [1.2, 0.72], [-1.9, 0.8], [-2.05, 0.7]], paint);
    poly(g, [[-1.3, 0.78], [0.9, 0.74], [0.1, 1.12], [-0.9, 1.15]], paint); // cabin
    poly(g, [[0.75, 0.76], [0.05, 1.06], [-0.35, 1.08], [-0.35, 0.77]], glass);
    poly(g, [[-0.5, 0.77], [-0.5, 1.08], [-0.85, 1.1], [-1.15, 0.79]], glass);
    poly(g, [[-2.1, 0.28], [2.1, 0.28], [2.1, 0.38], [-2.1, 0.38]], "#2b2d30"); // sills
    poly(g, [[-2.2, 0.42], [-2.05, 0.42], [-2.05, 0.72], [-2.2, 0.72]], o.lost ? "#777" : "#4a4f55"); // thruster
    poly(g, [[1.85, 0.44], [2.05, 0.44], [2.05, 0.5], [1.85, 0.52]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(roadster, g, o);
  },
};

/** @type {VehicleType} */
const bus = {
  id: "bus",
  label: "bus",
  plural: "buses",
  mass: 18000,
  length: 12,
  height: 3.2,
  speed: 5,
  power: 200e3,
  driven: 0.65,
  wheelRadius: 0.5,
  track: "road",
  axles: [{ dx: 3.6, share: 0.35 }, { dx: -2.9, share: 0.65 }],
  lamp: [6.04, 1.3],
  draw(g, o) {
    const paint = o.lost ? LOST_PAINT : PAINTS[(o.paint + 2) % PAINTS.length];
    const glass = o.lost ? LOST_GLASS : GLASS;
    const body = o.lost ? "#8a8a8a" : "#eef0f1";
    poly(g, [[-6, 0.5], [5.8, 0.5], [6, 0.8], [6, 2.9], [5.7, 3.2], [-5.8, 3.2], [-6, 3.0]], body);
    poly(g, [[-6, 0.5], [6, 0.5], [6, 1.1], [-6, 1.1]], paint); // skirt stripe
    poly(g, [[-5.8, 3.0], [5.7, 3.0], [5.7, 3.2], [-5.8, 3.2]], paint); // roof stripe
    // side windows, then the windscreen and the door
    for (let x = -5.5; x < 3.6; x += 1.55) poly(g, [[x, 1.75], [x + 1.35, 1.75], [x + 1.35, 2.75], [x, 2.75]], glass);
    poly(g, [[5.15, 1.6], [5.95, 1.6], [5.95, 2.85], [5.15, 2.85]], glass);
    poly(g, [[4.1, 0.7], [4.95, 0.7], [4.95, 2.85], [4.1, 2.85]], "rgba(0, 0, 0, 0.18)");
    poly(g, [[5.92, 1.2], [6.04, 1.2], [6.04, 1.4], [5.92, 1.4]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(bus, g, o);
  },
};

/** A semi-trailer truck: tractor unit in front, box trailer behind. */
/** @type {VehicleType} */
const truck = {
  id: "truck",
  label: "truck",
  plural: "trucks",
  mass: 40000,
  length: 12,
  height: 3.5,
  speed: 5,
  power: 330e3,
  driven: 0.36,
  wheelRadius: 0.5,
  track: "road",
  // steer axle, two drive axles under the fifth wheel, two trailer axles
  axles: [
    { dx: 4.8, share: 0.14 }, { dx: 3.1, share: 0.18 }, { dx: 2.05, share: 0.18 },
    { dx: -3.6, share: 0.25 }, { dx: -4.7, share: 0.25 },
  ],
  lamp: [6.06, 1.61],
  draw(g, o) {
    const cab = o.lost ? LOST_PAINT : PAINTS[o.paint % PAINTS.length];
    const half = 6, top = 3.5;
    poly(g, [[-half + 0.2, 0.75], [half - 0.1, 0.75], [half - 0.1, 1.15], [-half + 0.2, 1.15]], "#26282b"); // chassis

    // trailer box with panel seams and a stripe
    const t0 = -half, t1 = half - 2.9;
    poly(g, [[t0, 1.2], [t1, 1.2], [t1, top], [t0, top]], o.lost ? "#8a8a8a" : "#eceeef");
    g.strokeStyle = "rgba(0, 0, 0, 0.12)";
    g.lineWidth = 0.05;
    g.beginPath();
    for (let x = t0 + 1.2; x < t1 - 0.2; x += 1.2) {
      g.moveTo(x, 1.25);
      g.lineTo(x, top - 0.05);
    }
    g.stroke();
    poly(g, [[t0, 1.65], [t1, 1.65], [t1, 1.95], [t0, 1.95]], cab);
    poly(g, [[t0, top - 0.12], [t1, top - 0.12], [t1, top], [t0, top]], "rgba(0, 0, 0, 0.15)");

    // tractor: cab with a sloped front, window, bumper, headlight and fuel tank
    const c0 = half - 2.7;
    poly(g, [[c0, 1.0], [half, 1.0], [half, 2.3], [half - 0.3, 3.25], [c0, 3.3]], cab);
    poly(g, [[c0, 3.3], [half - 1.6, 3.3], [half - 1.9, 3.75], [c0, 3.75]], cab); // roof fairing
    poly(g, [[half - 1.15, 2.25], [half - 0.12, 2.25], [half - 0.36, 3.05], [half - 1.15, 3.05]], o.lost ? LOST_GLASS : GLASS);
    poly(g, [[c0 + 0.25, 1.35], [half - 1.4, 1.35], [half - 1.4, 3.0], [c0 + 0.25, 3.0]], "rgba(0, 0, 0, 0.12)"); // door
    poly(g, [[half - 0.15, 0.85], [half + 0.12, 0.85], [half + 0.12, 1.35], [half - 0.15, 1.35]], "#9aa0a6");
    poly(g, [[half - 0.05, 1.5], [half + 0.06, 1.5], [half + 0.06, 1.72], [half - 0.05, 1.72]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    poly(g, [[c0 + 0.2, 0.8], [c0 + 1.3, 0.8], [c0 + 1.3, 1.25], [c0 + 0.2, 1.25]], "#c3c8cc");
    wheels(truck, g, o);
  },
};

/**
 * Heavy haulage (200 t): a three-axle tractor pulling a six-axle low-loader with a transformer on
 * it. Its weight is spread along 22 m, so no single short member takes all of it.
 */
/** @type {VehicleType} */
const hauler = {
  id: "hauler",
  label: "heavy hauler",
  plural: "heavy haulers",
  mass: 200000,
  length: 22,
  height: 4.2,
  speed: 3.5,
  power: 450e3,
  driven: 0.2,
  wheelRadius: 0.45,
  track: "road",
  axles: [
    { dx: 9.6, share: 0.06 }, { dx: 7.7, share: 0.1 }, { dx: 6.6, share: 0.1 },
    ...[-0.8, -2.0, -3.2, -4.4, -5.6, -6.8].map(dx => ({ dx, share: 0.74 / 6 })),
  ],
  lamp: [11.05, 1.72],
  draw(g, o) {
    const cab = o.lost ? LOST_PAINT : "#e08e0b";
    // low-loader deck with a gooseneck up to the tractor
    poly(g, [[-11, 0.75], [4.2, 0.75], [4.6, 1.5], [7.6, 1.5], [7.6, 1.9], [4.3, 1.9], [3.9, 1.15], [-11, 1.15]], "#2c2f33");
    // the load: a ribbed transformer, chained down
    const load = o.lost ? "#7d7d7d" : "#7f8c99";
    poly(g, [[-8.6, 1.15], [1.6, 1.15], [1.6, 3.9], [-8.6, 3.9]], load);
    g.strokeStyle = "rgba(0, 0, 0, 0.18)";
    g.lineWidth = 0.1;
    g.beginPath();
    for (let x = -8.1; x < 1.3; x += 0.7) {
      g.moveTo(x, 1.4);
      g.lineTo(x, 3.6);
    }
    g.stroke();
    poly(g, [[-7.2, 3.9], [-6.4, 3.9], [-6.4, 4.2], [-7.2, 4.2]], "#59636d"); // bushings
    poly(g, [[-0.6, 3.9], [0.2, 3.9], [0.2, 4.2], [-0.6, 4.2]], "#59636d");
    g.strokeStyle = "#c8a23a";
    g.lineWidth = 0.08;
    g.beginPath();
    g.moveTo(-9.3, 1.15); g.lineTo(-8.2, 3.9);
    g.moveTo(2.3, 1.15); g.lineTo(1.2, 3.9);
    g.stroke();
    // tractor: a long-nosed heavy unit
    poly(g, [[5.4, 1.0], [11, 1.0], [11, 2.3], [9.6, 2.45], [9.4, 3.6], [6.0, 3.6], [5.4, 3.3]], cab);
    poly(g, [[8.1, 2.5], [9.25, 2.5], [9.1, 3.35], [8.1, 3.35]], o.lost ? LOST_GLASS : GLASS);
    poly(g, [[10.85, 0.85], [11.15, 0.85], [11.15, 1.4], [10.85, 1.4]], "#9aa0a6");
    poly(g, [[10.9, 1.6], [11.05, 1.6], [11.05, 1.85], [10.9, 1.85]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    poly(g, [[6.3, 3.6], [6.6, 3.6], [6.6, 4.4], [6.3, 4.4]], "#3b3d40"); // exhaust stack
    wheels(hauler, g, o);
  },
};

/** A fire engine: a red truck with a ladder on top and a blue light that flashes as it drives. */
/** @type {VehicleType} */
const fire = {
  id: "fire",
  label: "fire engine",
  plural: "fire engines",
  mass: 16000,
  length: 9.6,
  height: 3.6,
  speed: 6,
  power: 220e3,
  driven: 0.68,
  wheelRadius: 0.5,
  track: "road",
  axles: [{ dx: 3.3, share: 0.32 }, { dx: -1.9, share: 0.34 }, { dx: -3.2, share: 0.34 }],
  lamp: [4.85, 1.2],
  draw(g, o) {
    const red = o.lost ? LOST_PAINT : "#d0281f";
    const glass = o.lost ? LOST_GLASS : GLASS;
    poly(g, [[-4.8, 0.55], [4.8, 0.55], [4.8, 0.95], [-4.8, 0.95]], "#26282b"); // chassis
    poly(g, [[-4.8, 0.95], [2.3, 0.95], [2.3, 2.95], [-4.8, 2.95]], red); // body with lockers
    poly(g, [[2.3, 0.95], [4.8, 0.95], [4.8, 2.1], [4.5, 3.1], [2.3, 3.1]], red); // cab
    poly(g, [[3.55, 2.05], [4.68, 2.05], [4.42, 2.9], [3.55, 2.9]], glass);
    poly(g, [[2.5, 2.05], [3.4, 2.05], [3.4, 2.9], [2.5, 2.9]], glass);
    poly(g, [[-4.8, 1.45], [4.8, 1.45], [4.8, 1.62], [-4.8, 1.62]], o.lost ? "#999" : "#f4f1e8"); // stripe
    g.strokeStyle = "rgba(0, 0, 0, 0.2)";
    g.lineWidth = 0.05;
    g.beginPath();
    for (let x = -3.9; x < 2.2; x += 1.5) { // locker doors
      g.moveTo(x, 1.0);
      g.lineTo(x, 2.9);
    }
    g.stroke();
    // the ladder along the roof
    const rail = o.lost ? "#777" : "#c9ced3";
    poly(g, [[-4.7, 3.05], [3.0, 3.05], [3.0, 3.14], [-4.7, 3.14]], rail);
    poly(g, [[-4.7, 3.38], [3.0, 3.38], [3.0, 3.47], [-4.7, 3.47]], rail);
    g.strokeStyle = rail;
    g.lineWidth = 0.07;
    g.beginPath();
    for (let x = -4.5; x < 3.0; x += 0.5) {
      g.moveTo(x, 3.1);
      g.lineTo(x, 3.42);
    }
    g.stroke();
    // the light bar on the cab: flashes with the wheels' turning, so it's still when parked
    const on = !o.lost && Math.sin(o.spin * 2.5) > 0;
    poly(g, [[3.0, 3.1], [4.2, 3.1], [4.2, 3.32], [3.0, 3.32]], o.lost ? "#666" : on ? "#5fb8ff" : "#1d4f86");
    if (on) {
      g.fillStyle = "rgba(95, 184, 255, 0.35)";
      g.beginPath();
      g.arc(3.6, 3.22, 0.5, 0, 2 * Math.PI);
      g.fill();
    }
    poly(g, [[4.72, 1.1], [4.85, 1.1], [4.85, 1.32], [4.72, 1.32]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(fire, g, o);
  },
};

/** Ice-cream van paints, by paint index. */
const ICE_CREAM_PAINTS = ["#ffd6e7", "#cdeeff", "#fff1b8"];

/** An ice-cream van: light, with a serving window and a big cone on the roof. */
/** @type {VehicleType} */
const icecream = {
  id: "icecream",
  label: "ice-cream van",
  plural: "ice-cream vans",
  mass: 3500,
  length: 6,
  height: 3.65,
  speed: 6,
  power: 90e3,
  driven: 0.55,
  wheelRadius: 0.36,
  track: "road",
  axles: [{ dx: 1.9, share: 0.45 }, { dx: -1.8, share: 0.55 }],
  lamp: [3.0, 0.75],
  draw(g, o) {
    const body = o.lost ? LOST_PAINT : ICE_CREAM_PAINTS[o.paint % ICE_CREAM_PAINTS.length];
    const glass = o.lost ? LOST_GLASS : GLASS;
    poly(g, [[-3, 0.35], [3, 0.35], [3, 1.1], [2.6, 2.3], [-3, 2.4]], body);
    poly(g, [[1.75, 1.35], [2.72, 1.35], [2.45, 2.15], [1.75, 2.18]], glass); // windscreen
    poly(g, [[-2.3, 1.15], [0.9, 1.15], [0.9, 2.05], [-2.3, 2.05]], o.lost ? "#4a4a4a" : "#5a3b2e"); // serving window
    poly(g, [[-2.45, 2.05], [1.05, 2.05], [0.85, 2.3], [-2.25, 2.3]], o.lost ? "#888" : "#ef5b8c"); // awning
    poly(g, [[-3, 0.6], [3, 0.6], [3, 0.82], [-3, 0.82]], o.lost ? "#888" : "#ef5b8c"); // stripe
    // a giant cone standing on the roof: point down, two scoops on top
    poly(g, [[-0.75, 2.4], [-0.38, 2.95], [-1.12, 2.95]], o.lost ? "#777" : "#d9a35b");
    g.fillStyle = o.lost ? "#999" : "#fff7f0";
    g.beginPath();
    g.arc(-0.75, 3.05, 0.4, 0, 2 * Math.PI);
    g.fill();
    g.fillStyle = o.lost ? "#999" : "#f48fb1";
    g.beginPath();
    g.arc(-0.75, 3.38, 0.27, 0, 2 * Math.PI);
    g.fill();
    poly(g, [[2.9, 0.62], [3.0, 0.62], [3.0, 0.82], [2.9, 0.82]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(icecream, g, o);
  },
};

/** A yellow school bus with a long nose. */
/** @type {VehicleType} */
const schoolbus = {
  id: "schoolbus",
  label: "school bus",
  plural: "school buses",
  mass: 14000,
  length: 11,
  height: 3.1,
  speed: 5,
  power: 160e3,
  driven: 0.65,
  wheelRadius: 0.5,
  track: "road",
  axles: [{ dx: 4.3, share: 0.35 }, { dx: -2.9, share: 0.65 }],
  lamp: [5.55, 1.3],
  draw(g, o) {
    const yellow = o.lost ? LOST_PAINT : "#f4c20d";
    const glass = o.lost ? LOST_GLASS : GLASS;
    poly(g, [[-5.5, 0.5], [3.7, 0.5], [3.7, 3.1], [-5.4, 3.1], [-5.5, 2.9]], yellow); // body
    poly(g, [[3.7, 0.5], [5.5, 0.5], [5.5, 1.8], [5.1, 2.0], [3.7, 2.1]], yellow); // the nose
    poly(g, [[-5.5, 0.5], [5.5, 0.5], [5.5, 0.72], [-5.5, 0.72]], "#2b2d30"); // bumper line
    poly(g, [[-5.5, 1.48], [3.7, 1.48], [3.7, 1.6], [-5.5, 1.6]], "#2b2d30"); // black rub rails
    poly(g, [[-5.5, 1.1], [3.7, 1.1], [3.7, 1.2], [-5.5, 1.2]], "#2b2d30");
    for (let x = -5.15; x < 1.5; x += 1.25) poly(g, [[x, 1.95], [x + 1.05, 1.95], [x + 1.05, 2.8], [x, 2.8]], glass);
    poly(g, [[2.7, 1.75], [3.6, 1.75], [3.6, 2.85], [2.7, 2.85]], glass); // windscreen side
    poly(g, [[5.42, 1.2], [5.55, 1.2], [5.55, 1.42], [5.42, 1.42]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(schoolbus, g, o);
  },
};

/**
 * A rail bogie: two small wheels close together, under a frame.
 * @param {CanvasRenderingContext2D} g
 * @param {number} x - bogie centre
 * @param {number} r - wheel radius
 * @param {number} spin
 */
function bogie(g, x, r, spin) {
  poly(g, [[x - 1.55, r * 0.9], [x + 1.55, r * 0.9], [x + 1.4, r * 1.9], [x - 1.4, r * 1.9]], "#2b2d30");
  wheel(g, x - 0.9, r, spin);
  wheel(g, x + 0.9, r, spin);
}

/** Locomotive liveries, by paint index. */
const LIVERIES = [["#b8322a", "#f1c40f"], ["#1f5f99", "#e9eef2"], ["#1e7a4a", "#f0d58c"]];

/** @type {VehicleType} */
const locomotive = {
  id: "locomotive",
  label: "locomotive",
  plural: "locomotives",
  mass: 100000,
  length: 20,
  height: 4.3,
  speed: 6,
  power: 1500e3,
  driven: 1,
  wheelRadius: 0.5,
  track: "rail",
  // two bogies of two axles
  axles: [7.4, 5.6, -5.6, -7.4].map(dx => ({ dx, share: 0.25 })),
  lamp: [10.0, 1.9],
  draw(g, o) {
    const [body, stripe] = o.lost ? [LOST_PAINT, "#888"] : LIVERIES[o.paint % LIVERIES.length];
    const glass = o.lost ? LOST_GLASS : GLASS;
    poly(g, [[-10, 1.0], [10, 1.0], [10, 1.35], [-10, 1.35]], "#26282b"); // frame
    // body with a sloped cab front
    poly(g, [[-9.8, 1.35], [9.0, 1.35], [10, 2.0], [10, 3.0], [8.6, 4.2], [-9.8, 4.2]], body);
    poly(g, [[-9.8, 1.9], [9.6, 1.9], [9.85, 2.3], [-9.8, 2.3]], stripe);
    poly(g, [[8.2, 3.0], [9.75, 3.0], [8.55, 3.95], [8.2, 3.95]], glass); // windscreen
    poly(g, [[6.6, 2.75], [7.8, 2.75], [7.8, 3.75], [6.6, 3.75]], glass); // cab side window
    poly(g, [[-9.8, 4.2], [8.4, 4.2], [8.1, 4.45], [-9.6, 4.45]], "rgba(0, 0, 0, 0.25)"); // roof
    g.strokeStyle = "rgba(0, 0, 0, 0.18)";
    g.lineWidth = 0.06;
    g.beginPath();
    for (let x = -8.6; x < 5.5; x += 1.4) { // engine-room louvres
      g.moveTo(x, 2.7);
      g.lineTo(x, 3.8);
    }
    g.stroke();
    poly(g, [[9.85, 1.55], [10.15, 1.55], [10.15, 1.85], [9.85, 1.85]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    bogie(g, 6.5, locomotive.wheelRadius, o.spin);
    bogie(g, -6.5, locomotive.wheelRadius, o.spin);
  },
};

/** Wagon load colours, by paint index: grain, coal, gravel... */
const LOADS = ["#c9a227", "#2e2f33", "#9a8f80", "#b5651d"];

/** @type {VehicleType} */
const wagon = {
  id: "wagon",
  label: "wagon",
  plural: "wagons",
  mass: 70000,
  length: 15,
  height: 3.6,
  speed: 6,
  power: 0,
  driven: 0,
  wheelRadius: 0.45,
  track: "rail",
  axles: [6.1, 4.5, -4.5, -6.1].map(dx => ({ dx, share: 0.25 })),
  lamp: [7.5, 1.6], // (a wagon has no headlight; see renderLights)
  draw(g, o) {
    const side = o.lost ? LOST_PAINT : "#6b4a33";
    poly(g, [[-7.5, 0.95], [7.5, 0.95], [7.5, 1.25], [-7.5, 1.25]], "#26282b"); // frame
    // an open hopper, heaped with its load
    poly(g, [[-7.2, 3.0], [-6.4, 3.75], [6.4, 3.75], [7.2, 3.0]], o.lost ? "#777" : LOADS[o.paint % LOADS.length]);
    poly(g, [[-7.3, 1.25], [7.3, 1.25], [7.3, 3.25], [-7.3, 3.25]], side);
    g.strokeStyle = "rgba(0, 0, 0, 0.25)";
    g.lineWidth = 0.08;
    g.beginPath();
    for (let x = -5.4; x < 6; x += 1.8) { // ribs
      g.moveTo(x, 1.3);
      g.lineTo(x, 3.2);
    }
    g.stroke();
    poly(g, [[-7.6, 1.05], [-7.3, 1.05], [-7.3, 1.35], [-7.6, 1.35]], "#1b1c1e"); // couplers
    poly(g, [[7.3, 1.05], [7.6, 1.05], [7.6, 1.35], [7.3, 1.35]], "#1b1c1e");
    bogie(g, 5.3, wagon.wheelRadius, o.spin);
    bogie(g, -5.3, wagon.wheelRadius, o.spin);
  },
};

/** Balloon colours, round and round. */
const BALLOON_COLOURS = ["#e74c3c", "#f1c40f", "#3498db", "#2ecc71", "#e67e22", "#9b59b6"];

/** Where balloon i of a balloon truck floats, in the truck's frame (centre of the balloon). */
export function balloonPosition(/** @type {number} */ i) {
  return [-1.6 + (i % 3) * 1.3 + (i >= 3 ? 0.65 : 0), 5.2 + (i >= 3 ? 1.4 : 0) + (i % 2) * 0.3];
}
/** A balloon's radius (m). */
export const BALLOON_RADIUS = 0.62;

/**
 * Fun mode: a flatbed truck held up by balloons. Each carries 13% of its weight; with all
 * six it weighs less than a quarter of what it does, and every pop makes it heavier.
 * @type {VehicleType}
 */
const balloon = {
  id: "balloon",
  label: "balloon truck",
  plural: "balloon trucks",
  mass: 30000,
  length: 7,
  height: 2.8,
  speed: 4,
  power: 250e3,
  driven: 0.6,
  wheelRadius: 0.45,
  track: "road",
  axles: [{ dx: 2.3, share: 0.45 }, { dx: -2.2, share: 0.55 }],
  lamp: [3.52, 1.0],
  balloons: 6,
  liftPerBalloon: 0.13,
  draw(g, o) {
    const paint = o.lost ? LOST_PAINT : "#ff7eb6";
    const glass = o.lost ? LOST_GLASS : GLASS;
    const n = o.balloons ?? 0;
    // the strings, from the flatbed up to each balloon
    g.strokeStyle = o.lost ? "#777" : "#f5f5f5";
    g.lineWidth = 0.05;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const [bx, by] = balloonPosition(i);
      g.moveTo(-1.2 + i * 0.15, 1.25);
      g.quadraticCurveTo(bx + 0.4, (by + 1.25) / 2, bx, by - BALLOON_RADIUS);
    }
    g.stroke();
    poly(g, [[-3.5, 0.55], [1.4, 0.55], [1.4, 1.25], [-3.5, 1.25]], paint); // flatbed
    poly(g, [[1.4, 0.55], [3.5, 0.55], [3.5, 1.55], [3.1, 2.75], [1.4, 2.75]], paint); // cab
    poly(g, [[1.75, 1.75], [2.95, 1.75], [3.2, 2.45], [1.75, 2.45]], glass);
    poly(g, [[3.4, 0.9], [3.52, 0.9], [3.52, 1.1], [3.4, 1.1]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    for (let i = 0; i < n; i++) {
      const [bx, by] = balloonPosition(i);
      g.beginPath();
      g.ellipse(bx, by, BALLOON_RADIUS * 0.9, BALLOON_RADIUS, 0, 0, 2 * Math.PI);
      g.fillStyle = o.lost ? "#999" : BALLOON_COLOURS[i % BALLOON_COLOURS.length];
      g.fill();
      g.beginPath(); // a shine
      g.ellipse(bx - 0.2, by + 0.22, 0.13, 0.2, -0.5, 0, 2 * Math.PI);
      g.fillStyle = "rgba(255, 255, 255, 0.55)";
      g.fill();
    }
    wheels(balloon, g, o);
  },
};

/**
 * Fun mode: an elephant, walking. Its "axles" are its front and back feet; its wheel radius
 * sets the pace of its steps.
 * @type {VehicleType}
 */
const elephant = {
  id: "elephant",
  label: "elephant",
  plural: "elephants",
  mass: 5000,
  length: 5.4,
  height: 3.2,
  speed: 2.5,
  power: 40e3,
  driven: 1,
  wheelRadius: 0.35,
  track: "road",
  axles: [{ dx: 1.2, share: 0.55 }, { dx: -1.4, share: 0.45 }],
  lamp: [2.7, 2.0], // (an elephant has no headlights; see renderLights)
  animal: true,
  draw(g, o) {
    const skin = o.lost ? LOST_PAINT : ["#8f9aa6", "#9b8fa6", "#8fa69b"][o.paint % 3];
    const dark = o.lost ? "#4d4d4d" : "#6c7682";
    // four legs, stepping: each pair swings opposite the other
    const swing = Math.sin(o.spin) * 0.35;
    const leg = (/** @type {number} */ x, /** @type {number} */ s, /** @type {string} */ fill) =>
      poly(g, [[x - 0.32, 1.6], [x + 0.32, 1.6], [x + 0.3 + s, 0], [x - 0.3 + s, 0]], fill);
    leg(1.4, -swing, dark);
    leg(-1.6, swing, dark);
    leg(1.0, swing, skin);
    leg(-1.2, -swing, skin);
    g.beginPath(); // body
    g.ellipse(-0.2, 2.0, 2.1, 1.15, 0, 0, 2 * Math.PI);
    g.fillStyle = skin;
    g.fill();
    g.beginPath(); // head
    g.ellipse(1.85, 2.45, 0.85, 0.75, 0, 0, 2 * Math.PI);
    g.fill();
    g.beginPath(); // ear
    g.ellipse(1.45, 2.4, 0.5, 0.65, 0.2, 0, 2 * Math.PI);
    g.fillStyle = dark;
    g.fill();
    g.strokeStyle = skin; // the trunk, curling up at the end
    g.lineWidth = 0.32;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(2.5, 2.2);
    g.quadraticCurveTo(2.9, 1.3, 2.75, 0.9);
    g.quadraticCurveTo(2.7, 0.6, 2.95, 0.7);
    g.stroke();
    g.beginPath(); // eye
    g.arc(2.15, 2.7, 0.09, 0, 2 * Math.PI);
    g.fillStyle = "#1b1c1e";
    g.fill();
    g.strokeStyle = dark; // tail
    g.lineWidth = 0.08;
    g.beginPath();
    g.moveTo(-2.25, 2.3);
    g.lineTo(-2.55, 1.5);
    g.stroke();
  },
};

/** @type {VehicleType} */
const buggy = {
  id: "buggy",
  label: "moon buggy",
  plural: "moon buggies",
  mass: 2000,
  length: 3.8,
  height: 2.2,
  speed: 5,
  power: 40e3,
  driven: 1,
  wheelRadius: 0.5,
  track: "road",
  axles: [{ dx: 1.3, share: 0.5 }, { dx: -1.3, share: 0.5 }],
  lamp: [1.9, 1.05],
  draw(g, o) {
    const frame = o.lost ? LOST_PAINT : "#c9ccd1";
    const paint = o.lost ? LOST_PAINT : PAINTS[(o.paint + 2) % PAINTS.length];
    // an open frame on big wheels, a seat, a dish aerial and a little flag
    poly(g, [[-1.9, 0.7], [1.9, 0.7], [1.75, 1.0], [-1.75, 1.0]], frame);
    poly(g, [[-1.0, 1.0], [-0.2, 1.0], [-0.2, 1.15], [-1.0, 1.15]], paint);
    poly(g, [[-1.0, 1.0], [-0.85, 1.0], [-0.85, 1.6], [-1.0, 1.6]], paint); // seat back
    poly(g, [[0.6, 1.0], [1.5, 1.0], [1.5, 1.2], [0.6, 1.2]], "#2b2d30"); // console
    poly(g, [[1.2, 1.2], [1.26, 1.2], [1.26, 1.8], [1.2, 1.8]], "#2b2d30"); // aerial
    poly(g, [[0.95, 1.95], [1.55, 1.75], [1.5, 1.9]], o.lost ? "#777" : "#e8e8e8"); // dish
    poly(g, [[-1.75, 1.0], [-1.7, 1.0], [-1.7, 2.2], [-1.75, 2.2]], "#2b2d30"); // flag pole
    poly(g, [[-1.7, 1.75], [-1.1, 1.85], [-1.7, 2.15]], o.lost ? "#777" : "#e74c3c");
    poly(g, [[1.75, 0.82], [1.9, 0.82], [1.9, 0.95], [1.75, 0.95]], o.lost ? "#777" : o.lights ? "#fff6d0" : "#ffe08a");
    wheels(buggy, g, o);
  },
};

/**
 * A leg of a walking animal, from its hip at (x, top) down to its foot on the ground, which
 * has swung s forward.
 * @param {CanvasRenderingContext2D} g @param {number} x @param {number} top
 * @param {number} w - half its width @param {number} s @param {string} fill
 */
function leg(g, x, top, w, s, fill) {
  poly(g, [[x - w, top], [x + w, top], [x + w * 0.9 + s, 0], [x - w * 0.9 + s, 0]], fill);
}

/**
 * A filled ellipse.
 * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} rx
 * @param {number} ry @param {number} rot @param {string} fill
 */
function blob(g, x, y, rx, ry, rot, fill) {
  g.beginPath();
  g.ellipse(x, y, rx, ry, rot, 0, 2 * Math.PI);
  g.fillStyle = fill;
  g.fill();
}

/**
 * A filled circle.
 * @param {CanvasRenderingContext2D} g @param {number} x @param {number} y @param {number} r
 * @param {string} fill
 */
function dot(g, x, y, r, fill) {
  g.beginPath();
  g.arc(x, y, r, 0, 2 * Math.PI);
  g.fillStyle = fill;
  g.fill();
}

const DINO_SKINS = ["#5fa86a", "#4fa39a", "#86ad57"];
const DINO_SPOTS = ["#3f7d4b", "#357a72", "#62853a"];

/**
 * Fun mode: a long-necked dinosaur, very heavy and very slow, its tail swinging as it walks.
 * @type {VehicleType}
 */
const dinosaur = {
  id: "dinosaur",
  label: "dinosaur",
  plural: "dinosaurs",
  mass: 40000,
  length: 9.2,
  height: 6.1,
  speed: 2,
  power: 400e3,
  driven: 1,
  wheelRadius: 0.6,
  track: "road",
  axles: [{ dx: 1.7, share: 0.5 }, { dx: -2.2, share: 0.5 }],
  lamp: [4.5, 5.6],
  animal: true,
  draw(g, o) {
    const skin = o.lost ? LOST_PAINT : DINO_SKINS[o.paint % 3];
    const spots = o.lost ? "#4d4d4d" : DINO_SPOTS[o.paint % 3];
    const swing = Math.sin(o.spin) * 0.45;
    const wag = Math.sin(o.spin * 0.5) * 0.35;
    leg(g, 2.0, 2.6, 0.45, -swing, spots);
    leg(g, -2.0, 2.6, 0.5, swing, spots);
    leg(g, 1.5, 2.6, 0.45, swing, skin);
    leg(g, -2.5, 2.6, 0.5, -swing, skin);
    // the tail, thick at the body and thin at the tip, swinging; and the long neck
    g.strokeStyle = skin;
    g.lineCap = "round";
    g.lineWidth = 0.9;
    g.beginPath();
    g.moveTo(-2.5, 3.0);
    g.quadraticCurveTo(-3.6, 2.6 + wag * 0.5, -4.1, 1.9 + wag);
    g.stroke();
    g.lineWidth = 0.45;
    g.beginPath();
    g.moveTo(-4.0, 2.0 + wag);
    g.quadraticCurveTo(-4.4, 1.5 + wag, -4.6, 1.3 + wag * 1.4);
    g.stroke();
    g.lineWidth = 1.0;
    g.beginPath();
    g.moveTo(1.9, 3.3);
    g.quadraticCurveTo(3.4, 3.8, 3.6, 5.5);
    g.stroke();
    blob(g, -0.3, 3.1, 2.9, 1.55, 0, skin); // body
    blob(g, 3.85, 5.65, 0.75, 0.45, -0.15, skin); // head
    blob(g, -1.2, 3.9, 0.45, 0.25, 0, spots);
    blob(g, 0.2, 4.2, 0.4, 0.22, 0, spots);
    blob(g, 1.3, 3.8, 0.3, 0.18, 0, spots);
    dot(g, 4.05, 5.8, 0.09, "#1b1c1e"); // eye
    g.strokeStyle = "#1b1c1e"; // a smile
    g.lineWidth = 0.06;
    g.beginPath();
    g.moveTo(4.2, 5.45);
    g.quadraticCurveTo(4.4, 5.38, 4.55, 5.5);
    g.stroke();
  },
};

/**
 * A duck, waddling: its feet step, and its body bobs and rocks with them.
 * @param {CanvasRenderingContext2D} g @param {DrawOpts} o @param {string} body @param {string} wing
 */
function drawDuck(g, o, body, wing) {
  const step = Math.sin(o.spin);
  const bob = Math.abs(step) * 0.06;
  const beak = o.lost ? "#777" : "#f0a020";
  for (const [x, s] of [[0.2, step], [-0.2, -step]]) {
    g.strokeStyle = beak;
    g.lineWidth = 0.07;
    g.beginPath();
    g.moveTo(x, 0.45);
    g.lineTo(x + s * 0.1, 0.05);
    g.stroke();
    poly(g, [[x - 0.12 + s * 0.1, 0], [x + 0.2 + s * 0.1, 0], [x + 0.04 + s * 0.1, 0.09]], beak);
  }
  g.save();
  g.translate(0, bob);
  g.rotate(step * 0.05);
  poly(g, [[-0.7, 0.8], [-1.0, 1.1], [-0.62, 1.02]], body); // tail
  blob(g, -0.1, 0.75, 0.75, 0.42, -0.08, body);
  blob(g, 0.42, 1.05, 0.2, 0.32, 0, body); // neck
  blob(g, 0.55, 1.35, 0.3, 0.28, 0, body); // head
  blob(g, -0.2, 0.82, 0.42, 0.22, -0.15, wing);
  poly(g, [[0.78, 1.33], [1.05, 1.27], [0.8, 1.2]], beak);
  dot(g, 0.64, 1.42, 0.05, "#1b1c1e");
  g.restore();
}

const DUCK_BODIES = ["#f4f1ea", "#a9774a"];
const DUCK_WINGS = ["#dcd6c8", "#86592f"];

/** @type {VehicleType} */
const duck = {
  id: "duck",
  label: "duck",
  plural: "ducks",
  mass: 400,
  length: 2.1,
  height: 1.7,
  speed: 2,
  power: 6e3,
  driven: 1,
  wheelRadius: 0.12,
  track: "road",
  axles: [{ dx: 0.3, share: 0.5 }, { dx: -0.3, share: 0.5 }],
  lamp: [1, 1.3],
  animal: true,
  swims: true,
  draw(g, o) {
    drawDuck(g, o, o.lost ? LOST_PAINT : DUCK_BODIES[o.paint % 2], o.lost ? "#4d4d4d" : DUCK_WINGS[o.paint % 2]);
  },
};

/** A duckling: a duck at half the size, fluffy and yellow. @type {VehicleType} */
const duckling = {
  id: "duckling",
  label: "duckling",
  plural: "ducklings",
  mass: 80,
  length: 1.05,
  height: 0.85,
  speed: 2,
  power: 1.5e3,
  driven: 1,
  wheelRadius: 0.06,
  track: "road",
  axles: [{ dx: 0.15, share: 0.5 }, { dx: -0.15, share: 0.5 }],
  lamp: [0.5, 0.65],
  animal: true,
  swims: true,
  draw(g, o) {
    g.save();
    g.scale(0.5, 0.5);
    drawDuck(g, o, o.lost ? LOST_PAINT : "#ffd84a", o.lost ? "#4d4d4d" : "#f2c230");
    g.restore();
  },
};

/**
 * A kangaroo, standing on its big hind feet with its tail behind; mid-hop its feet stretch
 * back and its tail lifts.
 * @param {CanvasRenderingContext2D} g @param {DrawOpts} o @param {string} fur @param {string} belly
 */
function drawKangaroo(g, o, fur, belly) {
  const air = o.air ?? false;
  // tail: on the ground as a prop, lifted behind it in the air
  poly(g, air
    ? [[-0.45, 0.75], [-1.2, 0.55], [-1.18, 0.45], [-0.35, 0.5]]
    : [[-0.45, 0.75], [-1.15, 0.08], [-1.02, 0.02], [-0.3, 0.5]], fur);
  // hind foot: flat on the ground, or stretched down and back
  poly(g, air
    ? [[-0.25, 0.3], [-0.05, -0.25], [0.08, -0.2], [-0.05, 0.35]]
    : [[-0.3, 0.04], [0.48, 0], [0.48, 0.1], [-0.25, 0.22]], fur);
  blob(g, -0.18, 0.55, 0.4, 0.3, 0.35, fur); // thigh
  blob(g, 0.05, 1.05, 0.42, 0.62, -0.35, fur); // body
  blob(g, 0.22, 1.0, 0.2, 0.44, -0.35, belly);
  g.strokeStyle = fur;
  g.lineWidth = 0.09;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(0.33, 1.35);
  g.lineTo(0.55, 1.08); // arm
  g.stroke();
  poly(g, [[0.28, 1.94], [0.2, 2.28], [0.39, 2.0]], fur); // ears
  poly(g, [[0.4, 1.97], [0.4, 2.3], [0.52, 2.0]], fur);
  blob(g, 0.42, 1.8, 0.24, 0.2, -0.2, fur); // head
  blob(g, 0.62, 1.74, 0.15, 0.1, 0, fur); // snout
  dot(g, 0.76, 1.76, 0.035, "#1b1c1e");
  dot(g, 0.5, 1.85, 0.04, "#1b1c1e");
}

const KANGAROO_FURS = ["#c47a3a", "#b56d33"];

/** @type {VehicleType} */
const kangaroo = {
  id: "kangaroo",
  label: "kangaroo",
  plural: "kangaroos",
  mass: 700,
  length: 2.4,
  height: 2.3,
  speed: 4,
  power: 20e3,
  driven: 1,
  wheelRadius: 0.15,
  track: "road",
  axles: [{ dx: 0.35, share: 0.5 }, { dx: -0.35, share: 0.5 }],
  lamp: [0.7, 1.8],
  animal: true,
  hop: 3.2,
  draw(g, o) {
    drawKangaroo(g, o, o.lost ? LOST_PAINT : KANGAROO_FURS[o.paint % 2], o.lost ? "#7a7a7a" : "#e9c79a");
  },
};

/** A joey: a kangaroo at 60% of the size, paler, with smaller hops. @type {VehicleType} */
const joey = {
  id: "joey",
  label: "joey",
  plural: "joeys",
  mass: 200,
  length: 1.45,
  height: 1.4,
  speed: 4,
  power: 5e3,
  driven: 1,
  wheelRadius: 0.08,
  track: "road",
  axles: [{ dx: 0.21, share: 0.5 }, { dx: -0.21, share: 0.5 }],
  lamp: [0.42, 1.08],
  animal: true,
  hop: 2.6,
  draw(g, o) {
    g.save();
    g.scale(0.6, 0.6);
    drawKangaroo(g, o, o.lost ? LOST_PAINT : "#d99a62", o.lost ? "#7a7a7a" : "#f1d6b0");
    g.restore();
  },
};

const GIRAFFE_SKINS = ["#e8b04a", "#e3a23c", "#edbe5e"];

/** Fun mode: a giraffe, tall and spotted. @type {VehicleType} */
const giraffe = {
  id: "giraffe",
  label: "giraffe",
  plural: "giraffes",
  mass: 1800,
  length: 4.2,
  height: 5.8,
  speed: 3,
  power: 20e3,
  driven: 1,
  wheelRadius: 0.4,
  track: "road",
  axles: [{ dx: 1.05, share: 0.55 }, { dx: -1.15, share: 0.45 }],
  lamp: [2.4, 5.2],
  animal: true,
  draw(g, o) {
    const skin = o.lost ? LOST_PAINT : GIRAFFE_SKINS[o.paint % 3];
    const spots = o.lost ? "#4d4d4d" : "#8a5a2b";
    const far = o.lost ? "#555555" : "#c98f35";
    const swing = Math.sin(o.spin) * 0.35;
    leg(g, 1.2, 2.5, 0.14, -swing, far);
    leg(g, -1.0, 2.5, 0.15, swing, far);
    leg(g, 0.9, 2.5, 0.14, swing, skin);
    leg(g, -1.3, 2.5, 0.15, -swing, skin);
    g.strokeStyle = skin; // tail
    g.lineWidth = 0.08;
    g.beginPath();
    g.moveTo(-1.45, 2.95);
    g.lineTo(-1.8, 2.1);
    g.stroke();
    blob(g, -1.82, 2.0, 0.08, 0.15, 0, spots);
    poly(g, [[0.7, 2.8], [1.35, 3.0], [1.85, 5.0], [1.45, 5.15]], skin); // neck
    blob(g, -0.1, 2.85, 1.5, 0.68, -0.06, skin); // body
    g.strokeStyle = skin; // the little horns
    g.lineWidth = 0.09;
    g.beginPath();
    g.moveTo(1.6, 5.3);
    g.lineTo(1.52, 5.7);
    g.moveTo(1.78, 5.3);
    g.lineTo(1.75, 5.7);
    g.stroke();
    dot(g, 1.52, 5.72, 0.08, spots);
    dot(g, 1.75, 5.72, 0.08, spots);
    blob(g, 1.95, 5.2, 0.55, 0.27, -0.3, skin); // head
    blob(g, 1.45, 5.35, 0.18, 0.08, 0.5, far); // ear
    for (const [x, y, rx, ry] of [
      [-0.9, 3.1, 0.25, 0.18], [-0.2, 3.2, 0.28, 0.2], [0.6, 3.0, 0.22, 0.17], [-0.5, 2.55, 0.25, 0.16],
      [0.3, 2.5, 0.2, 0.15], [1.2, 3.6, 0.13, 0.1], [1.45, 4.3, 0.12, 0.09],
    ]) blob(g, x, y, rx, ry, 0, spots);
    dot(g, 2.0, 5.32, 0.06, "#1b1c1e"); // eye
  },
};

/** Fun mode: a zebra, striped. @type {VehicleType} */
const zebra = {
  id: "zebra",
  label: "zebra",
  plural: "zebras",
  mass: 450,
  length: 2.9,
  height: 2.35,
  speed: 4,
  power: 8e3,
  driven: 1,
  wheelRadius: 0.28,
  track: "road",
  axles: [{ dx: 0.65, share: 0.55 }, { dx: -0.75, share: 0.45 }],
  lamp: [1.6, 1.7],
  animal: true,
  draw(g, o) {
    const white = o.lost ? LOST_PAINT : "#f5f5f0";
    const black = o.lost ? "#3d3d3d" : "#26262a";
    const far = o.lost ? "#555555" : "#d6d6d0";
    const swing = Math.sin(o.spin) * 0.3;
    leg(g, 0.75, 1.25, 0.1, -swing, far);
    leg(g, -0.65, 1.25, 0.11, swing, far);
    leg(g, 0.55, 1.25, 0.1, swing, white);
    leg(g, -0.9, 1.25, 0.11, -swing, white);
    g.strokeStyle = white; // tail
    g.lineWidth = 0.06;
    g.beginPath();
    g.moveTo(-1.0, 1.5);
    g.lineTo(-1.25, 0.95);
    g.stroke();
    blob(g, -1.27, 0.88, 0.06, 0.12, 0, black);
    /** @type {[number, number][]} */
    const neck = [[0.45, 1.45], [0.85, 1.35], [1.25, 2.05], [0.95, 2.2]];
    poly(g, neck, white);
    blob(g, -0.05, 1.4, 1.0, 0.43, 0, white); // body
    // stripes, kept inside the body and the neck
    g.save();
    g.beginPath();
    g.ellipse(-0.05, 1.4, 1.0, 0.43, 0, 0, 2 * Math.PI);
    g.moveTo(...neck[0]);
    for (const p of neck.slice(1)) g.lineTo(...p);
    g.closePath();
    g.clip();
    for (const x of [-0.85, -0.55, -0.25, 0.05, 0.35, 0.65, 0.92]) {
      poly(g, [[x - 0.06, 2.3], [x + 0.06, 2.3], [x + 0.14, 0.9], [x + 0.02, 0.9]], black);
    }
    g.restore();
    poly(g, [[0.42, 1.5], [0.92, 2.27], [1.02, 2.2], [0.55, 1.47]], black); // mane
    blob(g, 1.05, 2.22, 0.06, 0.13, 0.3, white); // ear
    blob(g, 1.3, 1.92, 0.42, 0.19, -0.7, white); // head
    blob(g, 1.55, 1.65, 0.14, 0.12, 0, black); // nose
    dot(g, 1.25, 2.0, 0.04, "#1b1c1e"); // eye
  },
};

const HIPPO_SKINS = ["#8e7f9c", "#9a8494", "#7f8a9c"];

/** Fun mode: a hippo, round and heavy on short legs. @type {VehicleType} */
const hippo = {
  id: "hippo",
  label: "hippo",
  plural: "hippos",
  mass: 3000,
  length: 4.4,
  height: 2.1,
  speed: 2,
  power: 30e3,
  driven: 1,
  wheelRadius: 0.25,
  track: "road",
  axles: [{ dx: 1.0, share: 0.5 }, { dx: -1.15, share: 0.5 }],
  lamp: [2.4, 1.5],
  animal: true,
  draw(g, o) {
    const skin = o.lost ? LOST_PAINT : HIPPO_SKINS[o.paint % 3];
    const dark = o.lost ? "#4d4d4d" : "#6a5f78";
    const swing = Math.sin(o.spin) * 0.2;
    leg(g, 1.15, 0.8, 0.24, -swing, dark);
    leg(g, -1.0, 0.8, 0.26, swing, dark);
    leg(g, 0.85, 0.8, 0.24, swing, skin);
    leg(g, -1.35, 0.8, 0.26, -swing, skin);
    g.strokeStyle = dark; // tail
    g.lineWidth = 0.07;
    g.beginPath();
    g.moveTo(-1.85, 1.3);
    g.lineTo(-2.0, 1.0);
    g.stroke();
    blob(g, -0.15, 1.2, 1.75, 0.82, 0, skin); // body
    blob(g, 1.2, 1.88, 0.11, 0.16, 0.3, dark); // ear
    blob(g, 1.55, 1.35, 0.7, 0.55, 0, skin); // head
    blob(g, 1.55, 1.72, 0.15, 0.13, 0, skin); // the bump the eye sits on
    blob(g, 2.05, 1.15, 0.48, 0.42, 0, skin); // snout
    blob(g, 1.7, 1.05, 0.16, 0.08, 0, o.lost ? "#666666" : "#c9a3b5"); // pink cheek
    dot(g, 2.3, 1.38, 0.05, dark); // nostrils
    dot(g, 2.12, 1.42, 0.05, dark);
    dot(g, 1.6, 1.74, 0.07, "#1b1c1e"); // eye
  },
};

/** @type {Record<VehicleTypeId, VehicleType>} */
export const VEHICLE_TYPES = {
  car, bus, truck, hauler, locomotive, wagon, fire, icecream, schoolbus, balloon, elephant, buggy,
  dinosaur, duck, duckling, giraffe, zebra, hippo, roadster, kangaroo, joey,
};
