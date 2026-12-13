// Where the keyboard focus goes after a control is used.

/**
 * Tells pointer use from keyboard use, to let go of a control's focus only after a click or
 * a tap: the game's shortcut keys then reach the bridge again. A keyboard user keeps their
 * place in the controls (letting go would send the next Tab back to the top of the page).
 * @param {Pick<EventTarget, "addEventListener">} target - where pointers and keys are heard (the window)
 * @returns {(control: { blur(): void }) => void} lets go of `control` if a pointer used it
 */
export function focusReleaser(target) {
  let byPointer = true;
  // (capturing: heard before the control's own handlers run)
  target.addEventListener("pointerdown", () => { byPointer = true; }, true);
  target.addEventListener("keydown", () => { byPointer = false; }, true);
  return (control) => {
    if (byPointer) control.blur();
  };
}
