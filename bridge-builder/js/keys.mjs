/**
 * Keyboard shortcuts by letter, whatever the keyboard layout: on a Russian or Ukrainian
 * layout Ctrl+Z types "я", so a key that isn't a Latin letter is read by where it sits.
 */

/**
 * The shortcut letter (lower case) or bracket a key press means; otherwise its key, lower case.
 * @param {Pick<KeyboardEvent, "key" | "code">} ev
 * @returns {string}
 */
export function shortcutKey(ev) {
  const key = (ev.key ?? "").toLowerCase();
  if (/^[a-z]$/.test(key) || key === "[" || key === "]") return key;
  const code = ev.code ?? "";
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1].toLowerCase();
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  return key;
}
