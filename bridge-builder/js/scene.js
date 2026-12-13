import { applyWind } from "./wind.mjs";
import { applyQuake } from "./quake.mjs";
import { Joint } from "./engine/joint.mjs";
import { Link } from "./engine/link.mjs";
import { Grid } from "./grid.mjs";
import { cable } from "./materials/cable.mjs";
import { materials } from "./materials/index.mjs";
import { road } from "./materials/road.mjs";
import { steel } from "./materials/steel.mjs";
import { createVec3F, vec3flen2, vec3fsub } from "./math.js";
import { MIN_LOADED_LINK_LENGTH } from "./game-config.mjs";

const MAX_DT = 0.0005;
/** Fraction of the theoretical stability limit actually used. */
const STABILITY_SAFETY = 0.5;
/**
 * Global velocity drag (1/s). Link damping only acts along links; this settles the slow
 * whole-structure modes (a deck bouncing on its cables) within a few seconds.
 * Terminal falling speed is g / AIR_DRAG.
 */
export const AIR_DRAG = 0.5;

/** Version of the saved-structure JSON format produced by {@link Scene#serialize}. */
export const SAVE_FORMAT_VERSION = 1;

/** Demo bridge: tower tops at this height (deck at y = 10)... */
const DEMO_TOWER_TOP = 25;
/** ...and the main cable's sag below them at mid-span (1/8 of the 80 m span). */
const DEMO_CABLE_SAG = 10;

export class Scene {

  get joints() {
    return this.content.joints;
  }

  get links() {
    return this.content.links;
  }

  content = new CompositeScene();
  preview = new CompositeScene();

  /**
   * Links that broke since the caller last emptied this list (for effects and sound).
   * @type {Link[]}
   */
  breaks = [];

  /**
   * The first member to break in this load test, how (pulled apart or crushed), when, and
   * where its middle was at that moment.
   * @type {{ link: Link, mode: "tension" | "compression", time: number, x: number, y: number } | undefined}
   */
  firstFailure = undefined;

  grid = new Grid();

  constructor() {
    /** Scratch for stableDt: each free joint's stiffness over mass. @type {Map<import("./engine/joint.mjs").Joint, number>} */
    this.__rates = new Map();
    this.loadDefault();
  }

  /** Replaces the structure with the built-in demo suspension bridge. */
  loadDefault() {
    this.content = new CompositeScene();
    const jointAO = new Joint(createVec3F(-50, 10, 0), true);
    const jointAI = new Joint(createVec3F(-40, 10, 0), true);
    this.joints.push(jointAO, jointAI);

    const jointBI = new Joint(createVec3F(40, 10, 0), true);
    const jointBO = new Joint(createVec3F(50, 10, 0), true);
    this.joints.push(jointBI, jointBO);

    // Tower tops, braced back to the outer anchors.
    const jointAH = new Joint(createVec3F(-40, DEMO_TOWER_TOP, 0));
    const jointBH = new Joint(createVec3F(40, DEMO_TOWER_TOP, 0));
    this.joints.push(jointAH, jointBH);

    this.links.push(new Link(jointAI, jointAH, steel));
    this.links.push(new Link(jointBI, jointBH, steel));

    this.links.push(new Link(jointAH, jointAO, steel));
    this.links.push(new Link(jointBH, jointBO, steel));

    // Main cable hung as a parabola: a straight cable can't carry vertical load until it
    // stretches into a sag, and the deck would fail first.
    const ropeJoints = [-30, -20, -10, 0, 10, 20, 30].map(x =>
      // on the 1 m building grid, so a player can put a joint in the same place
      new Joint(createVec3F(x, Math.round(DEMO_TOWER_TOP - DEMO_CABLE_SAG * (1 - (x / 40) ** 2)), 0)));
    const ropeEnds = [jointAH, ...ropeJoints, jointBH];
    const ropeLinks = ropeEnds.slice(1).map((joint, i) => new Link(ropeEnds[i], joint, cable));

    const bridgeJoints = [
      new Joint(createVec3F(-30, 10, 0)),
      new Joint(createVec3F(-20, 10, 0)),
      new Joint(createVec3F(-10, 10, 0)),
      new Joint(createVec3F(0, 10, 0)),
      new Joint(createVec3F(10, 10, 0)),
      new Joint(createVec3F(20, 10, 0)),
      new Joint(createVec3F(30, 10, 0)),
    ];

    const bridgeLinks = [
      new Link(jointAI, bridgeJoints[0], road),
      new Link(bridgeJoints[0], bridgeJoints[1], road),
      new Link(bridgeJoints[1], bridgeJoints[2], road),
      new Link(bridgeJoints[2], bridgeJoints[3], road),
      new Link(bridgeJoints[3], bridgeJoints[4], road),
      new Link(bridgeJoints[4], bridgeJoints[5], road),
      new Link(bridgeJoints[5], bridgeJoints[6], road),
      new Link(bridgeJoints[6], jointBI, road),
    ]

    this.joints.push(...ropeJoints);
    this.links.push(...ropeLinks);
    this.joints.push(...bridgeJoints);
    this.links.push(...bridgeLinks);

    for (let i = 0; i < ropeJoints.length; i++) {
      this.links.push(new Link(ropeJoints[i], bridgeJoints[i], cable));
    }

    this.distributeMass();
  }

  /**
   * Nearest unbroken link whose segment passes within maxDist of pos.
   * @param {import("./math.js").Vec3F} pos
   * @param {number} maxDist
   * @returns {Link | undefined}
   */
  findLink(pos, maxDist) {
    let result = undefined;
    let resultDist2 = maxDist * maxDist;
    for (const link of this.links) {
      if (link.broken) continue;
      const ab = vec3fsub(link.b.position, link.a.position);
      const ap = vec3fsub(pos, link.a.position);
      const len2 = vec3flen2(ab);
      const t = len2 ? Math.max(0, Math.min(1, (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / len2)) : 0;
      const closest = createVec3F(ab.x * t, ab.y * t, ab.z * t);
      const dist2 = vec3flen2(vec3fsub(ap, closest));
      if (dist2 < resultDist2) {
        result = link;
        resultDist2 = dist2;
      }
    }
    return result;
  }

  /**
   * @param {Joint} a
   * @param {Joint} b
   */
  hasLink(a, b) {
    return this.links.some(l => (l.a === a && l.b === b) || (l.a === b && l.b === a));
  }

  /**
   * Removes a link, plus any non-fixed joints left without links.
   * @param {Link} link
   */
  removeLink(link) {
    this.content.links = this.links.filter(l => l !== link);
    this.__removeOrphans([link.a, link.b]);
    this.distributeMass();
  }

  /**
   * Removes a non-fixed joint with all its links (and joints orphaned by that).
   * Fixed anchors cannot be removed.
   * @param {Joint} joint
   * @returns {boolean} true if removed
   */
  removeJoint(joint) {
    if (joint.fixed) return false;
    /** @type {Joint[]} */
    const neighbours = [];
    this.content.links = this.links.filter(l => {
      if (l.a === joint) { neighbours.push(l.b); return false; }
      if (l.b === joint) { neighbours.push(l.a); return false; }
      return true;
    });
    this.content.joints = this.joints.filter(j => j !== joint);
    this.__removeOrphans(neighbours);
    this.distributeMass();
    return true;
  }

  /**
   * @param {Joint[]} candidates
   */
  __removeOrphans(candidates) {
    const orphans = candidates.filter(j => !j.fixed && !this.links.some(l => l.a === j || l.b === j));
    if (orphans.length) {
      this.content.joints = this.joints.filter(j => !orphans.includes(j));
    }
  }

  /**
   * 
   * @param {import("./math.js").Vec3F} pos 
   * @param {number} maxDist 
   * @returns 
   */
  findJoint(pos, maxDist) {
    /**
     * @type {Joint | undefined}
     */
    let result = undefined;
    let resultDist2 = maxDist * maxDist;
    for (const joint of this.joints) {
      const dist2 = vec3flen2(vec3fsub(joint.position, pos));
      if (dist2 < resultDist2) {
        result = joint;
        resultDist2 = dist2;
      }
    }
    return result;
  }

  /**
   * 
 * @param {import("./render-ctx.mjs").RenderCtx} ctx 
   */
  render(ctx) {
    this.grid.render(ctx);
    this.renderStructure(ctx);
  }

  /**
   * The structure and the link preview, without the grid.
   * @param {import("./render-ctx.mjs").RenderCtx} ctx
   */
  /**
   * @param {import("./render-ctx.mjs").RenderCtx} ctx
   * @param {{ stress?: boolean, paint?: { color: string, highlight: string } }} [opts]
   */
  renderStructure(ctx, opts) {
    this.content.render(ctx, opts);
    // the link being placed, see-through
    ctx.ctx.save();
    ctx.ctx.globalAlpha = 0.6;
    this.preview.render(ctx, opts);
    ctx.ctx.restore();
  }

  /** Total price of all links, built from their rest lengths. */
  get cost() {
    let cost = 0;
    for (const link of this.links) cost += link.length * link.material.costPerMeter;
    return cost;
  }

  distributeMass() {
    this.content.distributeMass();
  }

  /**
   * Converts the structure to plain JSON. Positions come from the snapshot, so pass the
   * pre-simulation snapshot to save the structure as built rather than as deformed.
   * @param {SceneSnapshot} [snapshot]
   * @returns {SavedStructure}
   */
  serialize(snapshot = this.snapshot()) {
    /** @type {Map<Joint, number>} */
    const index = new Map();
    const joints = snapshot.joints.map(({ joint, position }, i) => {
      index.set(joint, i);
      /** @type {SavedJoint} */
      const saved = { x: position.x, y: position.y };
      if (joint.fixed) saved.fixed = true;
      return saved;
    });
    const links = snapshot.links.map(({ link }) => ({
      a: /** @type {number} */ (index.get(link.a)),
      b: /** @type {number} */ (index.get(link.b)),
      material: link.material.name,
    }));
    return { version: SAVE_FORMAT_VERSION, joints, links };
  }

  /**
   * Replaces the structure with a saved one. Validates fully before changing anything.
   * @param {unknown} data
   * @throws {Error} if the data is not a valid saved structure
   */
  load(data) {
    const fail = (/** @type {string} */ msg) => { throw new Error(`Invalid structure: ${msg}`); };
    const d = /** @type {any} */ (data);
    if (!d || typeof d !== "object") fail("not an object");
    if (d.version !== SAVE_FORMAT_VERSION) fail(`unsupported version ${d.version}`);
    if (!Array.isArray(d.joints) || !Array.isArray(d.links)) fail("missing joints or links");

    const joints = d.joints.map((/** @type {any} */ j, /** @type {number} */ i) => {
      if (!j || !Number.isFinite(j.x) || !Number.isFinite(j.y)) fail(`joint ${i} has bad coordinates`);
      return new Joint(createVec3F(j.x, j.y, 0), j.fixed === true);
    });
    const links = d.links.map((/** @type {any} */ l, /** @type {number} */ i) => {
      const a = joints[l?.a], b = joints[l?.b];
      if (!Number.isInteger(l?.a) || !Number.isInteger(l?.b) || !a || !b) fail(`link ${i} references a missing joint`);
      if (a === b) fail(`link ${i} connects a joint to itself`);
      const material = Object.hasOwn(materials, l.material) ? materials[l.material] : undefined;
      if (!material) fail(`link ${i} has unknown material "${l.material}"`);
      const length2 = vec3flen2(vec3fsub(a.position, b.position));
      if (length2 === 0) fail(`link ${i} has zero length`);
      // (so short it would slow the test to a standstill: only a damaged link or file has one)
      if (length2 < MIN_LOADED_LINK_LENGTH ** 2) fail(`link ${i} is too short`);
      return new Link(a, b, /** @type {import("./materials/material.mjs").Material} */ (material));
    });

    this.content = new CompositeScene();
    this.content.joints = joints;
    this.content.links = links;
    this.distributeMass();
  }

  /**
   * Captures the built structure so it can be restored after a simulation run.
   * @returns {SceneSnapshot}
   */
  snapshot() {
    return {
      joints: this.joints.map(joint => ({
        joint,
        position: { ...joint.position },
        velocity: { ...joint.velocity },
      })),
      links: this.links.map(link => ({ link, broken: link.broken })),
    };
  }

  /**
   * @param {SceneSnapshot} snapshot
   */
  restore(snapshot) {
    this.content.joints = snapshot.joints.map(({ joint, position, velocity }) => {
      joint.position = { ...position };
      joint.velocity = { ...velocity };
      joint.force = createVec3F(0, 0, 0);
      return joint;
    });
    this.content.links = snapshot.links.map(({ link, broken }) => {
      link.broken = broken;
      link.peakUtilization = 0;
      link.pull = 1;
      link.preEval();
      return link;
    });
    this.distributeMass();
  }

  /**
   * 
   * @param {import("./eval-ctx.mjs").EvalCtx} evalCtx
   * @param {import("./vehicle.mjs").JointLoad[]} [loads] - external forces, e.g. vehicles
   */
  tick(evalCtx, loads = []) {
    this.distributeMass();
    for (const joint of this.joints) {
      joint.force.x = evalCtx.gravity.x * joint.mass;
      joint.force.y = evalCtx.gravity.y * joint.mass;
      joint.force.z = evalCtx.gravity.z * joint.mass;
    }
    for (const load of loads) {
      load.joint.force.x += load.fx;
      load.joint.force.y += load.fy;
    }
    if (evalCtx.wind) applyWind(this.links, evalCtx.wind);
    if (evalCtx.quake) applyQuake(this.joints, evalCtx.quake);
    for (const link of this.links) {
      if (!link.broken) {
        link.preEval();
        const { a, b } = link;

        const force = link.stressForce;
        const fx = link.directionN.x * force;
        const fy = link.directionN.y * force;
        const fz = link.directionN.z * force;
        a.force.x += fx;
        a.force.y += fy;
        a.force.z += fz;
        b.force.x -= fx;
        b.force.y -= fy;
        b.force.z -= fz;
      }
    }

    for (const link of this.links) {
      if (link.broken) continue;
      const { a, b } = link;
      const va = a.velocity;
      const vb = b.velocity;
      const rvx = vb.x - va.x;
      const rvy = vb.y - va.y;
      const rvz = vb.z - va.z;
      const vrel = rvx * link.directionN.x + rvy * link.directionN.y + rvz * link.directionN.z;
      if (vrel === 0 || (!link.material.canCompress && link.strain <= 0)) continue; // slack cables don't damp
      const dampingForce = vrel * link.dampingCoefficient;
      const dfx = link.directionN.x * dampingForce;
      const dfy = link.directionN.y * dampingForce;
      const dfz = link.directionN.z * dampingForce;
      a.force.x += dfx;
      a.force.y += dfy;
      a.force.z += dfz;
      b.force.x -= dfx;
      b.force.y -= dfy;
      b.force.z -= dfz;
    }

    let maxAcc2 = 0;
    for (const joint of this.joints) {
      if (joint.mass && !joint.fixed) {
        const accLength2 = vec3flen2(joint.force) / joint.mass;
        maxAcc2 = Math.max(accLength2, maxAcc2);
      }
    }
    const maxAcc = Math.sqrt(maxAcc2);

    const accDt = maxAcc ? Math.max(50 / maxAcc, 0.00001) : MAX_DT;
    const dt = Math.min(MAX_DT, accDt, this.stableDt());
    evalCtx.time += dt;
    const viscosity = Math.exp(-AIR_DRAG * dt);

    for (const joint of this.joints) {
      if (!joint.fixed && joint.mass) {
        const accX = joint.force.x / joint.mass;
        const accY = joint.force.y / joint.mass;
        const accZ = joint.force.z / joint.mass;
        // Semi-implicit (symplectic) Euler: update velocity, then move with the new velocity.
        joint.velocity.x += accX * dt;
        joint.velocity.y += accY * dt;
        joint.velocity.z += accZ * dt;
        joint.position.x += joint.velocity.x * dt;
        joint.position.y += joint.velocity.y * dt;
        joint.position.z += joint.velocity.z * dt;

        joint.velocity.x *= viscosity;
        joint.velocity.y *= viscosity;
        joint.velocity.z *= viscosity;
      }
    }

    for (const link of this.links) {
      if (link.broken) continue;
      const utilization = link.utilization;
      if (utilization > link.peakUtilization) link.peakUtilization = utilization;
      if (utilization > 1) {
        link.broken = true;
        this.breaks.push(link);
        this.firstFailure ??= {
          link, mode: link.stressForce > 0 ? "tension" : "compression", time: evalCtx.time,
          x: (link.a.position.x + link.b.position.x) / 2, y: (link.a.position.y + link.b.position.y) / 2,
        };
      }
    }
    return dt;
  }

  /**
   * Largest timestep for which explicit integration stays stable. Symplectic Euler is stable
   * for dt < 2/omega, omega the fastest vibration of the whole structure, and omega² is at
   * most the largest row sum of M⁻¹K (Gershgorin): at each free joint, the stiffness of its
   * links (k = E*A/rest length, so a pulled-in winch counts stiffer) over its mass, twice for
   * a link whose other end is free too. Checking link by link instead misses a joint where
   * several short stiff links meet, which then shakes itself apart.
   */
  stableDt() {
    const rates = this.__rates;
    rates.clear();
    for (const link of this.links) {
      if (link.broken) continue;
      const freeA = !link.a.fixed && link.a.mass > 0;
      const freeB = !link.b.fixed && link.b.mass > 0;
      const k = link.stiffness * (freeA && freeB ? 2 : 1);
      if (freeA) rates.set(link.a, (rates.get(link.a) ?? 0) + k / link.a.mass);
      if (freeB) rates.set(link.b, (rates.get(link.b) ?? 0) + k / link.b.mass);
    }
    let maxOmega2 = 0;
    for (const omega2 of rates.values()) maxOmega2 = Math.max(maxOmega2, omega2);
    return maxOmega2 ? STABILITY_SAFETY * 2 / Math.sqrt(maxOmega2) : MAX_DT;
  }
}

/**
 * @typedef {Object} SavedJoint
 * @property {number} x
 * @property {number} y
 * @property {boolean} [fixed]
 */

/**
 * @typedef {Object} SavedStructure
 * @property {number} version
 * @property {SavedJoint[]} joints
 * @property {{ a: number, b: number, material: string }[]} links - a/b are indices into joints
 */

/**
 * @typedef {Object} SceneSnapshot
 * @property {{ joint: Joint, position: import("./math.js").Vec3F, velocity: import("./math.js").Vec3F }[]} joints
 * @property {{ link: Link, broken: boolean }[]} links
 */

/** Drawing order of member kinds, back to front. */
const LAYERS = ["deck", "beam", "cable"];

export class CompositeScene {
  /** @type {Joint[]} */
  joints = [];

  /** @type {Link[]} */
  links = [];

  /**
   * 
 * @param {import("./render-ctx.mjs").RenderCtx} ctx 
   */
  /**
   * Decks first, then steel, then cables, with the joints on top.
   * @param {import("./render-ctx.mjs").RenderCtx} ctx
   * @param {{ stress?: boolean, paint?: { color: string, highlight: string } }} [opts]
   */
  render(ctx, opts) {
    for (const kind of LAYERS) {
      for (const link of this.links) {
        if (!link.broken && link.material.look.kind === kind) link.render(ctx, opts);
      }
    }
    for (const joint of this.joints) {
      if (joint.fixed || joint.mass) {
        joint.render(ctx);
      }
    }
  }

  distributeMass() {
    for (const joint of this.joints) {
      joint.mass = 0;
    }
    for (const link of this.links) {
      if (!link.broken) {
        link.a.mass += link.mass / 2;
        link.b.mass += link.mass / 2;
      }
    }
  }

}