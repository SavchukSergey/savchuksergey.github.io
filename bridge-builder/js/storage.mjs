/**
 * What the game keeps in localStorage, and access to it that never throws.
 */

/** Per-level autosave: `${AUTOSAVE_KEY}:${level.id}`. */
export const AUTOSAVE_KEY = "bridge-builder:structure";
export const LEVEL_KEY = "bridge-builder:level";
export const COMPLETED_KEY = "bridge-builder:completed";
/** Best (cheapest) winning cost and stars per level: { [levelId]: { cost, stars } }. */
export const BEST_KEY = "bridge-builder:best";
/** Load tests that ended without a win, per level: { [levelId]: count }. */
export const TRIES_KEY = "bridge-builder:tries";
/** Challenges met in a win, per level: { [levelId]: challengeId[] }. */
export const CHALLENGES_KEY = "bridge-builder:challenges";
export const BADGES_KEY = "bridge-builder:badges";
export const DAILY_KEY = "bridge-builder:daily";
export const DAILY_PICK_KEY = "bridge-builder:daily-pick";
export const FRIEND_KEY = "bridge-builder:friend";
export const GUIDE_OFF_KEY = "bridge-builder:guide-off";
export const LANGUAGE_KEY = "bridge-builder:language";
export const LOOKS_KEY = "bridge-builder:looks";
export const SCORES_KEY = "bridge-builder:scores";
export const PLAYER_KEY = "bridge-builder:player";
export const SOUND_KEY = "bridge-builder:sound";
export const TUTORIAL_KEY = "bridge-builder:tutorial";
/** The last sandbox designed (its level id), to start the next one from. */
export const SANDBOX_KEY = "bridge-builder:sandbox";
export const SPEED_KEY = "bridge-builder:speed";
export const FOLLOW_KEY = "bridge-builder:follow";
export const VOLUME_KEY = "bridge-builder:volume";
export const SHAKE_KEY = "bridge-builder:shake";
/** 'off' once the player asks for every tool; simple controls are the default. */
export const SIMPLE_KEY = "bridge-builder:simple";
/** The controls help folded ('closed') or unfolded ('open') by the player, kept for next time. */
export const HELP_KEY = "bridge-builder:help";
/** The sandbox's autosaves, oldest first: every setting has its own, so they pile up. */
const SANDBOX_SAVES_KEY = "bridge-builder:sandbox-saves";

/**
 * Every key the game keeps, and what "Reset progress" does with it: "progress" is forgotten
 * (levels won, bests, bridges, badges, names, looks), a "setting" is kept (sound, language,
 * how the game is played). A key not listed here fails a test; keys under
 * {@link AUTOSAVE_KEY}`:` (one per level) count as progress.
 * @type {Readonly<Record<string, "progress" | "setting">>}
 */
export const STORAGE_KEYS = Object.freeze({
  [LEVEL_KEY]: "progress",
  [COMPLETED_KEY]: "progress",
  [BEST_KEY]: "progress",
  [TRIES_KEY]: "progress",
  [CHALLENGES_KEY]: "progress",
  [BADGES_KEY]: "progress",
  [DAILY_KEY]: "progress",
  [DAILY_PICK_KEY]: "progress",
  [FRIEND_KEY]: "progress",
  [GUIDE_OFF_KEY]: "progress",
  [LOOKS_KEY]: "progress",
  [SCORES_KEY]: "progress",
  [PLAYER_KEY]: "progress",
  [TUTORIAL_KEY]: "progress",
  [SANDBOX_SAVES_KEY]: "progress",
  [SANDBOX_KEY]: "setting",
  [LANGUAGE_KEY]: "setting",
  [SOUND_KEY]: "setting",
  [SPEED_KEY]: "setting",
  [FOLLOW_KEY]: "setting",
  [VOLUME_KEY]: "setting",
  [SHAKE_KEY]: "setting",
  [SIMPLE_KEY]: "setting",
  [HELP_KEY]: "setting",
});

/** @param {string | null} key @returns {boolean} whether "Reset progress" forgets it */
export function isProgressKey(key) {
  return key !== null && (STORAGE_KEYS[key] === "progress" || key.startsWith(`${AUTOSAVE_KEY}:`));
}

/**
 * localStorage access that never throws (private mode, blocked storage, quota).
 * @param {string} key
 * @returns {string | null}
 */
export function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const SANDBOX_AUTOSAVE = `${AUTOSAVE_KEY}:sandbox-`;
/** How many sandbox bridges are kept: the oldest goes when one more is saved. */
export const KEEP_SANDBOX_SAVES = 8;

/** @param {string} key @param {string} value @returns {boolean} whether it was written */
function write(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** @returns {string[]} */
function sandboxSaves() {
  try {
    const list = JSON.parse(localStorage.getItem(SANDBOX_SAVES_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(k => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** @param {string[]} keys */
function forget(keys) {
  for (const k of keys) {
    try { localStorage.removeItem(k); } catch { /* blocked */ }
  }
}

/** Puts a sandbox save last in the list, and drops the oldest beyond the ones kept. @param {string} key */
function noteSandboxSave(key) {
  const list = [...sandboxSaves().filter(k => k !== key), key];
  forget(list.splice(0, Math.max(0, list.length - KEEP_SANDBOX_SAVES)));
  write(SANDBOX_SAVES_KEY, JSON.stringify(list));
}

/** Told once, the first time something can't be saved (storage full or blocked). @type {(() => void) | undefined} */
let onFailure;
let failed = false;

/** @param {() => void} listener - called once, the first time a save fails */
export function onStorageFailure(listener) {
  onFailure = listener;
}

/**
 * Saves, never throwing. When the storage is full, the other sandbox bridges make room
 * first; when that's not enough (or the storage is blocked), the listener hears of it once.
 * @param {string} key
 * @param {string} value
 */
export function storageSet(key, value) {
  if (key.startsWith(SANDBOX_AUTOSAVE)) noteSandboxSave(key);
  if (write(key, value)) return;
  const others = sandboxSaves().filter(k => k !== key);
  if (others.length) {
    forget(others);
    write(SANDBOX_SAVES_KEY, JSON.stringify(sandboxSaves().filter(k => k === key)));
    if (write(key, value)) return;
  }
  // (not saved after all: not in the list either, where it would hold one bridge's place)
  if (key.startsWith(SANDBOX_AUTOSAVE)) write(SANDBOX_SAVES_KEY, JSON.stringify(sandboxSaves().filter(k => k !== key)));
  if (failed) return;
  failed = true;
  onFailure?.();
}
