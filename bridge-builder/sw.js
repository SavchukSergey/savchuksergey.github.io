// Service worker: lets the game be installed and played offline.
//
// Online, every request goes to the network first (so a new version, or a file being
// edited, is never hidden behind an old copy) and the answer is kept. Offline, the kept
// copy is used, and so is the page's own when the network is too slow to answer within
// NETWORK_WAIT: the answer, when it comes, is still kept for next time. On install, every file the game needs is fetched once, so all of it works
// offline from the first visit, not only the parts already seen.
//
// SHELL must list every file in src/ (a test checks it); bump VERSION when that changes.

const VERSION = 20;
/** How long a slow network may keep the player waiting when a kept copy could answer (ms). */
const NETWORK_WAIT = 3000;
const CACHE = `bridge-builder-v${VERSION}`;

const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "privacy.html",
  "css/styles.css",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "js/audio.mjs",
  "js/badges.mjs",
  "js/challenges.mjs",
  "js/confetti.mjs",
  "js/curve.mjs",
  "js/keys.mjs",
  "js/layout.mjs",
  "js/daily.mjs",
  "js/dialogs.mjs",
  "js/drawbridge.mjs",
  "js/effects.mjs",
  "js/ending.mjs",
  "js/focus.mjs",
  "js/frame-loop.mjs",
  "js/engine/joint.mjs",
  "js/engine/link.mjs",
  "js/eval-ctx.mjs",
  "js/friend.mjs",
  "js/game-config.mjs",
  "js/game-core.mjs",
  "js/game-editing.mjs",
  "js/game-input.mjs",
  "js/game-levels.mjs",
  "js/game-types.mjs",
  "js/game.js",
  "js/grid.mjs",
  "js/guide.mjs",
  "js/guide-ui.mjs",
  "js/hints.mjs",
  "js/i18n.mjs",
  "js/level-preview.mjs",
  "js/level.mjs",
  "js/looks.mjs",
  "js/menu.mjs",
  "js/locales/en.mjs",
  "js/locales/ru.mjs",
  "js/locales/uk.mjs",
  "js/main.js",
  "js/materials/cable.mjs",
  "js/materials/fun.mjs",
  "js/materials/index.mjs",
  "js/materials/material.mjs",
  "js/materials/material.types.mjs",
  "js/materials/road.mjs",
  "js/materials/steel.mjs",
  "js/materials/wood.mjs",
  "js/math.js",
  "js/postcard.mjs",
  "js/quake.mjs",
  "js/real-bridges.mjs",
  "js/render-ctx.mjs",
  "js/sandbox.mjs",
  "js/scene.js",
  "js/scenery.mjs",
  "js/scoreboard.mjs",
  "js/share.mjs",
  "js/solutions.mjs",
  "js/speech.mjs",
  "js/storage.mjs",
  "js/themes.mjs",
  "js/traffic.mjs",
  "js/vehicle-types.mjs",
  "js/vehicle.mjs",
  "js/wind.mjs",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // no-cache: fetch fresh copies, not ones an HTTP cache may hold
    await cache.addAll(SHELL.map(path => new Request(path, { cache: "no-cache" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("bridge-builder-") && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

/**
 * Pages the kept copy answered (a slow network), by client id: their own files come from the
 * kept copy too, so an old page never meets new code that looks for what it lacks.
 * @type {Set<string>}
 */
const keptPages = new Set();

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  const cacheReady = caches.open(CACHE);
  // the kept copy, ignoring ?query (the page is opened with ?r=… and the like)
  const keptCopy = async () => {
    const cache = await cacheReady;
    return await cache.match(request, { ignoreSearch: true })
      ?? (request.mode === "navigate" ? await cache.match("index.html") : undefined);
  };
  /** @type {Promise<unknown>} */
  let kept = Promise.resolve();
  const network = fetch(request).then(response => {
    if (response.ok) {
      // (the copy is taken at once, before the page starts reading the answer; a failed
      // put, say a full disk, must not turn a good answer into a failure)
      const copy = response.clone();
      // (kept without its ?query: lookups ignore it, so one copy per file is enough)
      const key = new URL(request.url);
      key.search = "";
      kept = cacheReady.then(cache => cache.put(key.href, copy)).catch(() => undefined);
    }
    return response;
  });
  // keep the worker alive until the answer is kept, even after a kept copy has answered
  event.waitUntil(network.then(() => kept, () => undefined));
  event.respondWith((async () => {
    // Only the page itself falls back to the kept copy when the network is slow, and then its
    // files come from the kept copy too. Any other file waits for the network: a kept module
    // beside fresh ones, or a kept page beside new code, could break after a new version.
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      if (request.mode !== "navigate") {
        if (keptPages.has(event.clientId)) return (await keptCopy()) ?? await network;
        return await network;
      }
      const slow = new Promise(resolve => { timer = setTimeout(resolve, NETWORK_WAIT); });
      const first = await Promise.race([network, slow.then(async () => ({ kept: await keptCopy() }))]);
      if (first && "kept" in first) {
        if (first.kept) {
          if (event.resultingClientId) keptPages.add(event.resultingClientId);
          return first.kept;
        }
      } else if (first) return first;
      return await network; // slow, and nothing kept: wait for it after all
    } catch (err) {
      const copy = await keptCopy(); // offline
      if (copy) return copy;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })());
});
