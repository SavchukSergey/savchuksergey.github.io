// The one-row toolbar's menu ("⋮", below 1100 px): what isn't in the row. Each item stands in
// for a control that is still on the page, only put away: a check item ticks its checkbox
// (Snap, Stress view...), any other clicks its button (Restart, Settings...). So the keyboard
// shortcuts, the settings and everything listening to those controls work as before.
//
// A menu button as WAI-ARIA describes it: Enter, Space or Down open it on the first item, Up
// on the last; the arrows, Home and End move; Escape closes it and gives the keys back to the
// button; Tab or a click elsewhere closes it.

/**
 * @param {HTMLButtonElement} button - the "⋮" (aria-haspopup="menu", aria-controls the menu)
 * @param {HTMLElement} menu - role="menu", holding buttons with data-check="<checkbox id>"
 *   (role="menuitemcheckbox") or data-click="<button id>" (role="menuitem")
 */
export function setUpMenu(button, menu) {
  const items = () => /** @type {HTMLButtonElement[]} */ ([...menu.querySelectorAll('.menu-item')])
    .filter(el => !el.disabled && el.getClientRects().length > 0);

  /** @param {string | undefined} id */
  const control = (id) => id ? document.getElementById(id) : null;

  /** Each item as its control is now: ticked or not, there or not, usable or not. */
  function sync() {
    for (const item of /** @type {NodeListOf<HTMLButtonElement>} */ (menu.querySelectorAll('.menu-item'))) {
      const box = control(item.dataset.check);
      if (box instanceof HTMLInputElement) item.setAttribute('aria-checked', String(box.checked));
      const target = control(item.dataset.click);
      if (target instanceof HTMLButtonElement) {
        item.disabled = target.disabled;
        item.hidden = target.hidden;
      }
    }
  }

  /** @param {'first' | 'last'} [focus] */
  function open(focus) {
    sync();
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const list = items();
    if (focus) (focus === 'last' ? list.at(-1) : list[0])?.focus();
  }

  /** @param {boolean} [refocus] - give the keys back to the button */
  function close(refocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (refocus) button.focus();
  }

  button.addEventListener('click', (ev) => {
    if (!menu.hidden) close();
    // (from the keyboard, the first item takes the keys; a click or a tap leaves them)
    else open(ev.detail === 0 ? 'first' : undefined);
  });
  button.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    open(ev.key === 'ArrowUp' ? 'last' : 'first');
  });

  menu.addEventListener('click', (ev) => {
    const item = ev.target instanceof Element ? ev.target.closest('.menu-item') : null;
    if (!(item instanceof HTMLButtonElement) || item.disabled) return;
    // the button keeps the keys: a window the item opens gives them back to it when it closes
    close(true);
    const box = control(item.dataset.check);
    if (box instanceof HTMLInputElement) {
      box.checked = !box.checked;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const target = control(item.dataset.click);
    if (target instanceof HTMLButtonElement) target.click();
  });

  menu.addEventListener('keydown', (ev) => {
    const list = items();
    const at = list.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const go = (/** @type {number} */ i) => list[(i + list.length) % list.length]?.focus();
    switch (ev.key) {
      case 'ArrowDown': go(at + 1); break;
      case 'ArrowUp': go(at - 1); break;
      case 'Home': go(0); break;
      case 'End': go(list.length - 1); break;
      case 'Escape': close(true); break;
      case 'Tab': close(); return; // (Tab goes on from the button, as from any toolbar button)
      default:
        // the game's own shortcuts (1-6, T, M...) don't reach the bridge from in here
        ev.stopPropagation();
        return;
    }
    ev.preventDefault();
    ev.stopPropagation();
  });

  // a click or a tap anywhere else, or the window going wide enough for every button
  document.addEventListener('pointerdown', (ev) => {
    if (ev.target instanceof Node && !menu.contains(ev.target) && !button.contains(ev.target)) close();
  });
  window.addEventListener('resize', () => {
    if (!menu.hidden && button.getClientRects().length === 0) close();
  });
  // focus gone somewhere else (a window opening, a click on the canvas)
  menu.addEventListener('focusout', (ev) => {
    const to = ev.relatedTarget;
    if (to instanceof Node && (menu.contains(to) || to === button)) return;
    if (to) close();
  });

  return { close, sync };
}
