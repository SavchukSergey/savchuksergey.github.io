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

/** The sandbox's autosaves, oldest first: every setting has its own, so they pile up. */
const SANDBOX_SAVES_KEY = "bridge-builder:sandbox-saves";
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
  if (failed) return;
  failed = true;
  onFailure?.();
}
