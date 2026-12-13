/**
 * A test vehicle: a moving load that drives along road links.
 *
 * It isn't a rigid body. Each substep every axle finds the road link under it and pushes
 * that link's two joints down with its share of the weight, split by where along the link
 * it is. Driving, falling and crashing follow the vehicle's centre: if no road is under it,
 * it falls; if it falls far enough, the test is lost. How fast it goes (its engine, brakes
 * and driver) is up to traffic.mjs.
 */

import { drawHeadlight, VEHICLE_TYPES } from "./vehicle-types.mjs";
import { trafficStart } from "./drawbridge.mjs";

/** Seconds to wait before driving: the gravity ramp-up in EvalCtx. */
export const VEHICLE_START_DELAY = 2;
/** Highest step (m) the vehicle can climb onto a road surface above it. */
const STEP_UP = 0.5;
/** Largest drop (m) it follows by staying on the road; a bigger drop means falling. */
const STEP_DOWN = 1;
/** Falling this far (m) loses the test, wherever it ends up. */
const FALL_LIMIT = 20;
/** A truck survives landing after falling at most this far (m). */
export const MAX_SAFE_DROP = 4;
/** m/s²: the landing speed is measured against a fall on Earth. */
const EARTH_GRAVITY = 9.81;
/**
 * The steepest road a vehicle can climb, as the sine of its angle: about 35° on tyres, 20°
 * on rails (well past any real road or railway, but a child's ramp can be steeper still).
 */
export const MAX_CLIMB = { road: 0.573576436351046, rail: 0.3420201433256687 }; // sin 35°, sin 20°
/** Seconds a vehicle waits at the foot of a road too steep to climb before the test is lost. */
export const STALL_LIMIT = 3;
/** How fast (m/s) a duck that fell in paddles on towards the far bank. */
const PADDLE_SPEED = 0.8;
/** Positions of a wheel's width tried across a gap under a vehicle's middle. */
const GAP_SAMPLES = 8;
/**
 * Landing after a fall or a leap, a vehicle's springs stop its fall in this many seconds: for
 * that long it presses on the road with its weight plus the force that stops it (its momentum
 * over this time). Coming down from the roadster's leap (6 m/s) that is about 3 times its weight.
 */
export const LANDING_TIME = 0.3;

/**
 * @typedef {"waiting" | "driving" | "falling" | "crossed" | "fell"} VehicleState
 */

/**
 * @typedef {Object} RoadContact
 * @property {import("./engine/link.mjs").Link} link
 * @property {number} t - 0 at link.a, 1 at link.b
 * @property {number} y - road height at the vehicle's x
 */

/**
 * @typedef {Object} JointLoad
 * @property {import("./engine/joint.mjs").Joint} joint
 * @property {number} fx - horizontal force (N), positive is forward (right)
 * @property {number} fy - vertical force (N), negative is down
 */

/**
 * A vehicle has crossed once its front reaches the level's finish line (the flag) and its
 * rear is no more than this short of it: where a 12 m truck's rear is when its centre
 * reaches the line, off the bridge. A long one drives on until its rear is that far; a car
 * still has to reach the flag.
 */
const FINISH_REAR_OFFSET = 6;

/**
 * How many of a truck's `n` balloons have popped by themselves once it is at `x`, on a level
 * where they pop evenly from `over[0]` to `over[1]` (the first at the start, the last at
 * the end).
 * @param {[number, number]} over @param {number} n @param {number} x
 */
export function balloonsPoppedBy(over, n, x) {
  const [x0, x1] = over;
  if (x < x0) return 0;
  if (n <= 1 || x >= x1) return n;
  return Math.min(n, Math.floor((x - x0) / ((x1 - x0) / (n - 1))) + 1);
}

export class Vehicle {
  /** @type {VehicleState} */
  state = "waiting";
  vy = 0;
  /** Height the current fall started from. */
  fallStartY = 0;
  /**
   * Why the truck was lost: fell into the gap, drove into a cliff face, landed too hard, or
   * stood stuck at the foot of a road too steep to climb; or, a duck, fell in and swam.
   * @type {"fell" | "crashed" | "hard landing" | "steep" | "swam" | undefined}
   */
  lostReason = undefined;
  /** Seconds it has stood at the foot of a road too steep to climb. */
  stalled = 0;
  /** The flying roadster: whether it has leapt yet, and whether it is in the air from it. */
  leapt = false;
  leaping = false;
  /** Seconds left of the bump of landing ({@link LANDING_TIME}). */
  bump = 0;
  /** How many times its weight it presses on the road during the {@link bump}. */
  bumpLoad = 1;
  /** @type {RoadContact | undefined} */
  contact = undefined;

  /**
   * @param {import("./level.mjs").Level} level
   * @param {number} [startX] - centre; defaults to the level's start
   * @param {number} [paint] - picks the paint colour, so vehicles in a convoy look different
   * @param {import("./vehicle-types.mjs").VehicleType} [type]
   */
  constructor(level, startX = level.startX, paint = 0, type = VEHICLE_TYPES.truck) {
    this.level = level;
    this.paint = paint;
    this.type = type;
    this.mass = type.mass;
    /** Drawn size (m), bumper to bumper. */
    this.length = type.length;
    this.height = type.height;
    /** The speed the driver wants (m/s); a convoy cruises at its slowest vehicle's. */
    this.cruise = type.speed;
    /** Current speed (m/s), set each substep by driveConvoy in traffic.mjs. */
    this.speed = 0;
    /**
     * Force (N) along the road the deck gives the wheels: positive while the engine pulls,
     * negative while braking. The deck gets it back, the other way.
     */
    this.traction = 0;
    this.x = startX;
    this.y = level.groundAt(startX) ?? 0;
    /** Balloons still tied on (fun mode): each carries part of the weight. */
    this.balloons = type.balloons ?? 0;
  }

  /**
   * The share of its weight the vehicle puts on the road, and falls with: 1, less what its
   * balloons carry. (Exactly 1 for a vehicle without balloons.)
   */
  get weightShare() {
    return 1 - this.balloons * (this.type.liftPerBalloon ?? 0);
  }

  /**
   * Pops one of its balloons, if it has any left: from now on it is that much heavier.
   * @returns {boolean} whether one popped
   */
  popBalloon() {
    if (this.balloons <= 0 || this.state === "fell") return false;
    this.balloons -= 1;
    return true;
  }

  /**
   * A level whose balloons pop by themselves ({@link import("./level.mjs").Level#popOver}):
   * pops the next one if the vehicle has driven past its spot.
   * @param {[number, number]} over
   * @returns {boolean} whether one popped
   */
  popOver(over) {
    const n = this.type.balloons ?? 0;
    return n > 0 && this.balloons > n - balloonsPoppedBy(over, n, this.x) && this.popBalloon();
  }

  /** Whether x is over the river (not over a bank or a rock above the water). @param {number} x */
  __overWater(x) {
    const water = this.level.water;
    if (water === undefined) return false;
    const ground = this.level.groundAt(x);
    return ground === undefined || ground < water;
  }

  /** A duck in the river paddles on, until its beak reaches the far bank. @param {number} dt */
  __paddle(dt) {
    const next = this.x + PADDLE_SPEED * dt;
    if (this.__overWater(next + this.length / 2)) this.x = next;
  }

  get finished() {
    return this.state === "crossed" || this.state === "fell";
  }

  /**
   * Forces the vehicle applies to the structure during the next substep: each axle on a
   * road link pushes that link's joints with its share of the vehicle's weight, square to
   * the road, and of its traction, back along the road. Driving steadily that adds up to its
   * weight, straight down; pulling away shoves the deck back, braking shoves it forward.
   * Axles on the banks put theirs on the ground.
   * @param {import("./eval-ctx.mjs").EvalCtx} evalCtx
   * @param {import("./scene.js").Scene} scene
   * @returns {JointLoad[]}
   */
  loads(evalCtx, scene) {
    if (this.state === "falling" || this.finished) return [];
    const { sin, cos } = this.grade();
    // (N, square to the road; more for a moment as it comes down from a leap)
    const press = -this.mass * evalCtx.gravity.y * cos * this.weightShare * (this.bump > 0 ? this.bumpLoad : 1);
    // into the deck, and back along it: -press × normal - traction × tangent
    const fx = press * sin - this.traction * cos, fy = -press * cos - this.traction * sin;
    const rise = cos > 1e-6 ? sin / cos : 0; // per metre ahead
    /** @type {{ road: RoadContact, share: number }[]} */
    const onRoad = [];
    let held = 0; // the shares of the axles on something: road or bank
    for (const { dx, share } of this.type.axles) {
      const x = this.x + dx;
      // the road under this axle, near the height the slope under the vehicle puts it at
      const expect = this.y + dx * rise;
      const reach = STEP_UP + Math.abs(dx) * 0.3;
      const lowest = expect - reach - STEP_DOWN;
      const road = findRoad(scene, x, expect + reach, this.type.track);
      const ground = this.level.groundAt(x);
      const onBank = ground !== undefined && ground >= lowest && ground <= expect + reach;
      if (road && road.y >= lowest && !(onBank && /** @type {number} */ (ground) > road.y + 1e-6)) {
        onRoad.push({ road, share });
        held += share;
      } else if (onBank) {
        held += share; // (its weight is on the ground)
      }
      // else over a gap: the axles that are on something carry its share
    }
    if (!held && this.contact) {
      // no axle on anything, but the middle is on the road (a short piece under a long vehicle)
      onRoad.push({ road: this.contact, share: 1 });
      held = 1;
    }
    /** @type {JointLoad[]} */
    const out = [];
    for (const { road: { link, t }, share } of onRoad) {
      const a = share / held * (1 - t), b = share / held * t;
      out.push({ joint: link.a, fx: fx * a, fy: fy * a }, { joint: link.b, fx: fx * b, fy: fy * b });
    }
    return out;
  }

  /**
   * Moves the vehicle after the structure has been integrated by dt.
   * @param {import("./scene.js").Scene} scene
   * @param {import("./eval-ctx.mjs").EvalCtx} evalCtx
   * @param {number} dt
   */
  update(scene, evalCtx, dt) {
    if (this.state === "crossed") {
      // Drive on along the far side, clearing the flag for the trucks behind.
      this.x += this.speed * dt;
      this.y = this.level.groundAt(this.x) ?? this.y;
      return;
    }
    if (this.lostReason === "swam") {
      this.__paddle(dt);
      return;
    }
    if (this.finished) return;
    if (this.state === "waiting") {
      // (on a drawbridge, once the boat is through and the road is back down)
      const draw = this.level.drawbridge;
      if (evalCtx.time < (draw ? trafficStart(draw) : VEHICLE_START_DELAY)) return;
      this.state = "driving";
    }

    if (this.bump > 0) this.bump -= dt;
    // along the road: the slope takes its share of the speed
    const step = this.speed * this.grade().cos * dt;
    this.x += step;

    if (this.state === "falling") {
      this.vy += evalCtx.gravity.y * this.weightShare * dt; // (balloons slow the fall)
      const nextY = this.y + this.vy * dt;
      const landing = this.__support(scene, this.y + STEP_UP);
      if (landing && landing.y >= nextY) {
        const speed = this.vy;
        this.y = landing.y;
        this.vy = 0;
        // What counts is how fast it lands, as the height it would have fallen from on Earth.
        // Balloons and the Moon slow the fall and so soften the landing; a balloon popped
        // just above the ground hardly speeds it up.
        if (speed * speed / (2 * EARTH_GRAVITY) > MAX_SAFE_DROP) {
          this.__lose("hard landing");
        } else {
          this.state = "driving";
          this.contact = landing.road;
          this.leaping = false;
          // the springs stop the fall: momentum over LANDING_TIME, on top of its weight
          const weight = -evalCtx.gravity.y * this.weightShare;
          this.bumpLoad = weight > 0 ? 1 + -speed / (weight * LANDING_TIME) : 1;
          this.bump = LANDING_TIME;
        }
      } else if (this.type.swims && this.__overWater(this.x) && nextY <= /** @type {number} */ (this.level.water)) {
        // a duck doesn't sink: it settles on the river (but it hasn't crossed the bridge)
        this.y = /** @type {number} */ (this.level.water);
        this.vy = 0;
        this.__lose("swam");
      } else {
        this.y = nextY;
        this.contact = undefined;
        if (this.y < this.fallStartY - FALL_LIMIT) this.__lose("fell");
      }
      return;
    }

    const ground = this.level.groundAt(this.x);
    if (ground !== undefined && ground > this.y + STEP_UP) {
      this.__lose("crashed"); // drove into a cliff face
      return;
    }

    let support = this.__support(scene, this.y + STEP_UP);
    if (support?.road && slope(support.road.link).sin > MAX_CLIMB[this.type.track]) {
      // too steep to climb: it stays at the foot of it, and in the end the test is lost
      // (unless the bridge gives way first)
      this.x -= step;
      this.speed = 0;
      this.stalled += dt;
      if (this.stalled > STALL_LIMIT) {
        this.__lose("steep");
        return;
      }
      support = this.__support(scene, this.y + STEP_UP);
    } else {
      this.stalled = 0;
    }
    const leapAt = this.level.leapAt;
    if (this.type.leap && leapAt !== undefined && !this.leapt && this.x >= leapAt && support) {
      // the thruster fires: up it goes, to come down further along the bridge
      this.leapt = true;
      this.__takeOff(support.y, this.type.leap);
      return;
    }
    if (!support || support.y < this.y - STEP_DOWN) support = this.__acrossGap(scene) ?? support;
    if (!support || support.y < this.y - STEP_DOWN) {
      this.state = "falling";
      this.fallStartY = this.y;
      this.vy = 0;
      this.contact = undefined;
      return;
    }
    this.y = support.y;
    this.contact = support.road;

    const front = this.x + this.length / 2, rear = this.x - this.length / 2;
    if (front >= this.level.finishX && rear >= this.level.finishX - FINISH_REAR_OFFSET) {
      this.contact = undefined;
      this.state = "crossed";
    } else if (this.type.hop && !this.stalled) {
      // a kangaroo: off again as soon as it lands
      this.__takeOff(this.y, this.type.hop);
    }
  }

  /**
   * Up into the air from a surface at height y, at vy upwards: in the air it still counts as
   * driving ({@link leaping}), and it comes down with a bump.
   * @param {number} y
   * @param {number} vy
   */
  __takeOff(y, vy) {
    this.leaping = true;
    this.state = "falling";
    this.y = this.fallStartY = y;
    this.vy = vy;
    this.contact = undefined;
  }

  /**
   * The slope under the vehicle, as sine and cosine of its angle, positive uphill in the
   * direction it drives. The banks are flat.
   * @returns {{ sin: number, cos: number }}
   */
  grade() {
    return this.contact ? slope(this.contact.link) : { sin: 0, cos: 1 };
  }

  /**
   * @param {"fell" | "crashed" | "hard landing" | "steep" | "swam"} reason
   */
  __lose(reason) {
    this.state = "fell";
    this.lostReason = reason;
    this.contact = undefined;
  }

  /**
   * Under its middle is a gap narrower than its wheels, with road on both sides: it rolls over
   * it (resting halfway between) instead of dropping in. Undefined for a wider gap.
   * @param {import("./scene.js").Scene} scene
   */
  __acrossGap(scene) {
    // a wheel's width, slid across its middle: somewhere both its ends are on something
    const span = 2 * this.type.wheelRadius, maxY = this.y + STEP_UP, lowest = this.y - STEP_DOWN;
    for (let i = 0; i <= GAP_SAMPLES; i++) {
      const back = span * i / GAP_SAMPLES;
      const behind = this.__support(scene, maxY, this.x - back);
      const ahead = this.__support(scene, maxY, this.x - back + span);
      if (behind && ahead && behind.y >= lowest && ahead.y >= lowest) {
        return { y: (behind.y + ahead.y) / 2, road: behind.road ?? ahead.road };
      }
    }
    return undefined;
  }

  /**
   * The highest surface under the truck (at x, its middle unless given), road or ground, no
   * higher than maxY.
   * @param {import("./scene.js").Scene} scene
   * @param {number} maxY
   * @param {number} [x]
   * @returns {{ y: number, road: RoadContact | undefined } | undefined}
   */
  __support(scene, maxY, x = this.x) {
    const road = findRoad(scene, x, maxY, this.type.track);
    const ground = this.level.groundAt(x);
    const groundOk = ground !== undefined && ground <= maxY;
    if (road && (!groundOk || road.y >= /** @type {number} */ (ground))) return { y: road.y, road };
    if (groundOk) return { y: /** @type {number} */ (ground), road: undefined };
    return undefined;
  }

  /**
   * The angle it is drawn at (radians, anticlockwise): with the road under it, nosing down
   * as it falls, and as it last was once lost.
   */
  get tilt() {
    if (this.contact) {
      const { a, b } = this.contact.link;
      const angle = Math.atan2(b.position.y - a.position.y, b.position.x - a.position.x);
      return Math.abs(angle) > Math.PI / 2 ? angle + Math.PI : angle; // (a link drawn right to left)
    }
    if (this.state === "falling") return Math.max(-0.8, Math.min(0.3, this.vy * 0.04));
    return this.state === "fell" && this.lostReason !== "swam" ? this.__tilt : 0;
  }

  /**
   * Draws the vehicle facing right (the way it drives), tilted with the road; it noses down
   * while falling, and its wheels turn as it moves.
   * @param {import("./render-ctx.mjs").RenderCtx} ctx
   * @param {{ lights?: boolean }} [opts] - lights: headlights on
   */
  render(ctx, opts = {}) {
    const g = ctx.ctx;
    const angle = this.__tilt = this.tilt;

    const swimming = this.lostReason === "swam";
    g.save();
    // (a swimming duck sits low in the water, which is drawn over it)
    g.translate(this.x, swimming ? this.y - this.type.height * 0.3 : this.y);
    g.rotate(angle);
    this.type.draw(g, {
      lost: this.state === "fell" && !swimming,
      paint: this.paint,
      spin: -this.x / this.type.wheelRadius,
      lights: opts.lights ?? false,
      balloons: this.balloons,
      thrust: this.leaping && this.vy > 0,
      air: this.leaping,
    });
    g.restore();
  }

  /**
   * The headlight beam, drawn after the night darkening so it lights up the scene. Uses
   * the tilt from the last {@link render}.
   * @param {import("./render-ctx.mjs").RenderCtx} ctx
   */
  renderLights(ctx) {
    if (this.state === "fell" || this.type.id === "wagon" || this.type.animal) return;
    const g = ctx.ctx;
    g.save();
    g.translate(this.x, this.y);
    g.rotate(this.__tilt);
    g.globalCompositeOperation = "lighter";
    drawHeadlight(g, ...this.type.lamp);
    g.restore();
  }

  /** Last drawn tilt, kept when a vehicle comes to rest after falling. */
  __tilt = 0;
}


/**
 * A road piece's slope, as sine and cosine of its angle, positive uphill to the right.
 * @param {import("./engine/link.mjs").Link} link
 * @returns {{ sin: number, cos: number }}
 */
function slope({ a, b }) {
  const dx = b.position.x - a.position.x, dy = b.position.y - a.position.y;
  const len = Math.hypot(dx, dy) * Math.sign(dx); // the link may run right to left
  if (!len) return { sin: 0, cos: 1 }; // (a road piece pushed straight up and down)
  return { sin: dy / len, cos: dx / len };
}

/**
 * The highest deck surface of the given kind (road, or rail for trains) under x that is no
 * higher than maxY.
 * @param {import("./scene.js").Scene} scene
 * @param {number} x
 * @param {number} maxY
 * @param {"road" | "rail"} [track]
 * @returns {RoadContact | undefined}
 */
export function findRoad(scene, x, maxY, track = "road") {
  /** @type {RoadContact | undefined} */
  let best = undefined;
  for (const link of scene.links) {
    if (link.broken || link.material.carries !== track) continue;
    const ax = link.a.position.x, bx = link.b.position.x;
    const dx = bx - ax;
    if (Math.abs(dx) < 1e-9) continue; // vertical: nothing to drive on
    const t = (x - ax) / dx;
    if (t < 0 || t > 1) continue;
    const y = link.a.position.y + (link.b.position.y - link.a.position.y) * t;
    if (y <= maxY && (!best || y > best.y)) best = { link, t, y };
  }
  return best;
}
