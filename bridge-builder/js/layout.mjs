// What the build screen and the result window show, worked out without the page (the
// Flutter app's toolbar.dart, side_panel.dart and result_dialog.dart do the same). The
// page's sizes (the one-row toolbar below 1100 px, the panel under the bridge on an upright
// screen, the result's buttons first below 600 px) are media queries in styles.css.

/** Failed tries on a level after which the result window's big button is the hint. */
export const STUCK_AFTER = 3;

/**
 * Whether the status (the clock and "Building", "Trucks on the way"...) has anything to say:
 * not while building with nothing picked (a clock at 0 and "Building" only crowd a child's
 * screen).
 * @param {{ isBuildMode: boolean, selectionInfo?: unknown }} game
 */
export function showsStatus(game) {
  return !game.isBuildMode || Boolean(game.selectionInfo);
}

/**
 * The money as a bar a child can read without the numbers: how full it is, its colour
 * (green while cheap enough for three stars, yellow for two, orange up to the money there is
 * and red past it), and where the star prices are marked on it, each as a share of the money.
 * @param {number} cost
 * @param {{ budget: number, stars: { two: number, three: number } }} level
 * @returns {{ fill: number, color: 'three' | 'two' | 'one' | 'over', three: number, two: number }}
 */
export function moneyBar(cost, { budget, stars }) {
  const at = (/** @type {number} */ money) => budget > 0 ? Math.min(1, Math.max(0, money / budget)) : 0;
  const color = cost > budget ? 'over' : cost <= stars.three ? 'three' : cost <= stars.two ? 'two' : 'one';
  return { fill: at(cost), color, three: at(stars.three), two: at(stars.two) };
}

/**
 * The result window's buttons: one big one for what comes next, the others small under it.
 * A win leads on (to the next level, or to the trophy after the last one); a level that keeps
 * failing (the {@link STUCK_AFTER}th try without a win) leads to the hint; anything else, to
 * trying again.
 * @param {{
 *   win: boolean, next: boolean, ending: boolean,
 *   help: boolean, replay: boolean, tries: number,
 * }} r - win: a success; next: there is a level after it; ending: it finished the game;
 *   help: a hint is on offer; replay: the break can be watched again; tries: tries without a win
 * @returns {{ main: 'next' | 'ending' | 'help' | 'retry', others: ('replay' | 'help' | 'retry')[] }}
 */
export function resultButtons({ win, next, ending, help, replay, tries }) {
  if (win && ending) return { main: 'ending', others: ['retry'] };
  if (win && next) return { main: 'next', others: ['retry'] };
  /** @type {('replay' | 'help' | 'retry')[]} */
  const others = replay ? ['replay'] : [];
  if (!win && help && tries >= STUCK_AFTER) return { main: 'help', others: [...others, 'retry'] };
  if (!win && help) others.push('help');
  return { main: 'retry', others };
}
