// The page's frame loop: one step per display frame, for as long as the page is open.

/**
 * Makes the frame callback that runs `step` every frame. The next frame is asked for before
 * the step runs, so one that throws (a drawing slip, a sound that won't play) costs that
 * frame only, not the game: it is reported once, and the game goes on.
 * @param {(now: number) => void} step
 * @param {{ request?: (frame: (now: number) => void) => unknown, report?: (...args: unknown[]) => void }} [deps]
 *   the frame scheduler (requestAnimationFrame) and where a failure is told (console.error)
 * @returns {(now?: number) => void} call it once to start
 */
export function frameLoop(step, { request = requestAnimationFrame, report = console.error } = {}) {
  let reported = false;
  /** @param {number} [now] */
  const frame = (now = performance.now()) => {
    request(frame);
    try {
      step(now);
    } catch (err) {
      if (reported) return;
      reported = true;
      report("A frame failed; the game goes on:", err);
    }
  };
  return frame;
}
