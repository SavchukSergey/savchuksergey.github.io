/**
 * How fast the vehicles go: each has an engine, brakes and a driver.
 *
 * A driver wants the cruising speed and pulls away from rest towards it. The engine's pull
 * is limited by its power (pull × speed) and by the grip of the driven wheels, so a heavy
 * vehicle slows on a climb it can't power up. Downhill the driver lets gravity speed it up,
 * braking only past {@link OVERSPEED} times the cruising speed. On the road each driver
 * also keeps far enough behind the vehicle ahead to stop in time. A train is one unit:
 * the locomotive pulls the whole train, and every wagon brakes.
 */

/** Grip (friction coefficient) between driven wheels and the deck: tyre on road, steel on rail. */
const GRIP = { road: 0.7, rail: 0.3 };
/** Rolling resistance coefficient. */
const ROLLING = { road: 0.01, rail: 0.002 };
/** Hardest braking (m/s²). */
export const BRAKING = { road: 4, rail: 1 };
/** The most a driver speeds up by on purpose (m/s²); the engine may give less. */
export const DRIVER_ACCEL = 1.5;
/** How quickly (s) a driver closes the difference to the speed they want. */
const RESPONSE = 1;
/** How quickly (s) a driver brakes away speed over the limit: sooner. */
const BRAKE_RESPONSE = 0.25;
/** Downhill, drivers brake only beyond this multiple of their cruising speed. */
export const OVERSPEED = 1.3;
/**
 * Slowest a driving vehicle goes (m/s), crawling in its lowest gear, so a ramp too steep for
 * it to power up holds it up rather than stopping the test for good.
 */
export const CRAWL = 0.5;
/** Gap (m) a driver leaves behind the vehicle ahead; reacting late to its braking eats a little. */
const MIN_GAP = 2;

/**
 * Sets each moving vehicle's speed for the next dt seconds. Waiting vehicles stay at rest;
 * falling ones keep their speed, with nothing to push on, except a kangaroo mid-hop: it is
 * hardly ever on the ground, and each push-off sets its pace.
 * @param {import("./vehicle.mjs").Vehicle[]} vehicles - the convoy, front first
 * @param {number} gravity - m/s², positive (the EvalCtx's, which ramps up at the start)
 * @param {number} dt
 */
export function driveConvoy(vehicles, gravity, dt) {
  if (!vehicles.length) return;
  const moving = (/** @type {import("./vehicle.mjs").Vehicle} */ v) =>
    v.state === "driving" || v.state === "crossed" || (v.leaping && Boolean(v.type.hop));
  if (vehicles[0].type.track === "rail") {
    const train = vehicles.filter(moving);
    if (!train.length) return;
    nextSpeed(train, vehicles[0].cruise, Infinity, gravity, dt);
    return;
  }
  const minGap = Math.min(MIN_GAP, vehicles[0].level.vehicleGap);
  /** @type {import("./vehicle.mjs").Vehicle | undefined} */
  let ahead = undefined;
  for (const v of vehicles) {
    if (moving(v)) {
      let safe = Infinity;
      if (ahead) {
        // slow enough to stop behind the one ahead even if it braked as hard as it can,
        // braking only half as hard: the rest is in hand for the driver's slow reactions
        const gap = (ahead.x - ahead.length / 2) - (v.x + v.length / 2) - minGap;
        safe = Math.sqrt(Math.max(0, BRAKING.road * gap + ahead.speed ** 2 / 2));
      }
      nextSpeed([v], v.cruise, safe, gravity, dt);
    }
    if (v.state !== "fell") ahead = v;
  }
}

/**
 * Sets the speed after dt of vehicles moving together (one, or a whole train), and the
 * traction of each: the force its wheels get from the deck, which the deck feels in reverse.
 * @param {import("./vehicle.mjs").Vehicle[]} group
 * @param {number} cruise - the speed the driver wants
 * @param {number} safe - fastest that keeps a safe distance to the vehicle ahead
 * @param {number} gravity
 * @param {number} dt
 */
function nextSpeed(group, cruise, safe, gravity, dt) {
  const v = group[0].speed;
  let mass = 0, resist = 0, pull = 0, brake = 0;
  const units = group.map(u => {
    const { track, power, driven } = u.type;
    const { sin, cos } = u.grade();
    const weight = u.mass * gravity * u.weightShare; // (balloons carry some of it)
    const unit = {
      rolling: weight * ROLLING[track] * cos,
      pull: Math.min(power / Math.max(v, 1e-3), GRIP[track] * driven * weight * cos),
      brake: u.mass * BRAKING[track],
    };
    mass += u.mass;
    resist += weight * sin + unit.rolling; // uphill and rolling; negative downhill
    pull += unit.pull;
    brake += unit.brake;
    return unit;
  });
  const want = Math.min(cruise, safe);
  const limit = Math.min(cruise * OVERSPEED, safe);
  const throttle = clamp(mass * Math.min((want - v) / RESPONSE, DRIVER_ACCEL) + resist, 0, pull);
  // brakes on as the speed nears the limit, enough to hold it there
  const braking = clamp(throttle - resist - mass * (limit - v) / BRAKE_RESPONSE, 0, brake);
  const next = Math.max(0, v + (throttle - braking - resist) / mass * dt);
  const speed = Math.max(next, Math.min(CRAWL, want));
  group.forEach((u, i) => {
    const { pull: p, brake: b, rolling } = units[i];
    u.speed = speed;
    u.traction = (pull > 0 ? throttle * p / pull : 0) - braking * b / brake - rolling;
  });
}

/** @param {number} x @param {number} lo @param {number} hi */
function clamp(x, lo, hi) {
  return Math.min(Math.max(x, lo), hi);
}
