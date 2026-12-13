/**
 * Tuning values for the game: input feel, simulation pacing, link limits.
 */

/** Pointer travel (in screen pixels) after which a press counts as a pan, not a click. */
export const DRAG_THRESHOLD_PX = 4;
/** A finger moving less than this (px) during a test is still a tap (to pop a balloon), not a pan. */
export const TAP_SLOP_PX = 16;
/** Default simulated seconds per frame when the caller does not pass the elapsed time. */
export const SIM_TIME_PER_FRAME = 1 / 60;
/**
 * Longest stretch of real time simulated in one frame. Longer gaps (a background tab,
 * a breakpoint) are dropped instead of being caught up in one huge frame.
 */
export const MAX_FRAME_TIME = 0.1;
export const MAX_SUBSTEPS = 1000;
/**
 * Wall-clock time (ms) a frame may spend on physics, leaving the rest of a 60 Hz frame for
 * drawing: a very stiff or very big bridge then runs slower than real time instead of
 * dragging the frame rate down with it. (Results don't change: each substep's length
 * comes from the bridge, not from the frame.) The page and the app set it; tests run
 * without one, frame for frame.
 */
export const FRAME_BUDGET_MS = 10;
/** Simulation speeds the player can pick: simulated seconds per real second. */
export const SPEEDS = [0.5, 1, 2, 4];
/** A hint is offered after this many tests on a level end without a win: at once, for younger players. */
export const HINT_AFTER = 1;
/** Speed of the slow-motion replay of a failure. */
export const REPLAY_SPEED = 0.25;
/** The replay starts this many simulated seconds before the first member breaks. */
export const REPLAY_LEAD = 2;
/** Width of the world (m) the replay shows around the member that broke, at least. */
export const REPLAY_VIEW_M = 36;
/** Wall-clock time per frame (ms) spent fast-forwarding to the start of a replay. */
export const SEEK_BUDGET_MS = 12;
/** How quickly the follow camera catches up with the traffic, per (simulated) second. */
export const FOLLOW_RATE = 2.5;
/** Hit radius (in screen pixels) for snapping to joints and picking links. */
export const PICK_RADIUS_PX = 12;
/** A fingertip (or a pen) covers more than a mouse pointer: pick within this radius. */
export const TOUCH_PICK_RADIUS_PX = 28;
/** While guiding, a click this close (in metres) to a glowing dot lands exactly on it. */
export const GUIDE_SNAP_M = 1.2;
/** Holding a finger still this long deletes what is under it (the touch right-click). */
export const LONG_PRESS_MS = 500;
/** View zoom limits, pixels per metre. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 80;
/** Grid step (in metres) that new joints snap to. */
export const SNAP_STEP = 1;
/** Longest single link (m); longer ones are split into segments when built. */
export const MAX_LINK_LENGTH = 25;
/** A curve's height (or depth) as a share of the distance between its ends: gentle enough to drive on (28° at the ends). */
export const CURVE_RISE = 1 / 8;
/** A curve is built of pieces about this long (m). */
export const CURVE_PIECE = 2.5;
/**
 * Shortest link the editor builds (m): zero-length links would divide by zero in strain, and
 * very short, stiff, light ones shrink the stable time step, so the whole test crawls.
 */
export const MIN_LINK_LENGTH = 0.5;
/** Shortest link a loaded structure may have (m): a link or a file can't freeze the test. */
export const MIN_LOADED_LINK_LENGTH = 0.05;
/** Joints closer than this (m) count as the same point when matching mirror images. */
export const MIRROR_EPS = 1e-3;
export const MAX_UNDO = 100;
