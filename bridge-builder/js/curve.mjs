/**
 * Curvy pieces (fun mode): where the joints of an arch or a dip go.
 */

import { CURVE_RISE, CURVE_PIECE } from "./game-config.mjs";
import { createVec3F } from "./math.js";

/**
 * The joints inside a curve from a to b (not a and b themselves): points on the circular arc
 * through a and b whose height above the straight line between them is
 * {@link CURVE_RISE} of its length, bulging up for an arch and down for a dip (sideways, for
 * a curve straight up and down), in pieces of about {@link CURVE_PIECE}.
 * @param {import("./math.js").Vec3F} a
 * @param {import("./math.js").Vec3F} b
 * @param {"arch" | "dip"} kind
 * @returns {import("./math.js").Vec3F[]}
 */
export function curvePoints(a, b, kind) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  const tx = dx / chord, ty = dy / chord;
  // the side it bulges to: up for an arch, down for a dip
  let nx = -ty, ny = tx;
  if (ny < 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  if (kind === "dip") {
    nx = -nx;
    ny = -ny;
  }
  const rise = chord * CURVE_RISE;
  const radius = (chord * chord / 4 + rise * rise) / (2 * rise);
  const half = Math.asin(chord / (2 * radius)); // half the angle the arc spans
  const cx = (a.x + b.x) / 2 - nx * (radius - rise), cy = (a.y + b.y) / 2 - ny * (radius - rise);
  const pieces = Math.max(2, Math.ceil(2 * radius * half / CURVE_PIECE));
  /** @type {import("./math.js").Vec3F[]} */
  const points = [];
  for (let i = 1; i < pieces; i++) {
    const phi = -half + 2 * half * i / pieces;
    points.push(createVec3F(
      cx + radius * (Math.cos(phi) * nx + Math.sin(phi) * tx),
      cy + radius * (Math.cos(phi) * ny + Math.sin(phi) * ty),
      0,
    ));
  }
  return points;
}
