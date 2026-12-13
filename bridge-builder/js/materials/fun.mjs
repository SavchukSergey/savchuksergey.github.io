import { Material } from "./material.mjs";

// The fun park's own materials (docs/fun-mode.md): only the fun levels that name them in
// `materials` offer them, and they take the place of road, steel and cable there.

/** Snakes, lying head to tail: a road the cars drive on, cheaper and stretchier than concrete. */
export const snake = new Material({
  name: "snake",
  label: "Snake",
  density: 1000,
  crossSectionalArea: 0.2,
  youngModulus: 4000e6,
  tensileStrength: 4e6,
  compressionStrength: 3e6,
  costPerMeter: 150,
  carries: "road",
  fun: true,
  look: { kind: "deck", color: "#5fae3c", surface: "#3f8a2a", width: 1.3, minPx: 9, pattern: "snake" },
});

/** A slab of jelly: a wobbly road that is very cheap and not very strong. */
export const jelly = new Material({
  name: "jelly",
  label: "Jelly",
  density: 1100,
  crossSectionalArea: 0.2,
  youngModulus: 1500e6,
  tensileStrength: 1.5e6,
  compressionStrength: 1.2e6,
  costPerMeter: 80,
  carries: "road",
  fun: true,
  look: { kind: "deck", color: "rgba(232, 62, 108, 0.72)", surface: "rgba(255, 140, 170, 0.9)", width: 0.8, minPx: 6, pattern: "jelly" },
});

/** Candy canes: striped sticks for posts and triangles, cheap, and as strong as wood. */
export const candy = new Material({
  name: "candy",
  label: "Candy cane",
  density: 1500,
  crossSectionalArea: 0.04,
  youngModulus: 8000e6,
  tensileStrength: 25e6,
  compressionStrength: 18e6,
  costPerMeter: 40,
  fun: true,
  look: { kind: "beam", color: "#fbf6ef", highlight: "#e8343c", width: 0.45, minPx: 3, pattern: "candy" },
});

/** Spaghetti: a thin dry noodle, almost free and very weak, enough for a duck. */
export const spaghetti = new Material({
  name: "spaghetti",
  label: "Spaghetti",
  density: 1500,
  crossSectionalArea: 0.006,
  youngModulus: 5000e6,
  tensileStrength: 30e6,
  compressionStrength: 20e6,
  costPerMeter: 5,
  fun: true,
  look: { kind: "beam", color: "#e9c46a", highlight: "#f6dd97", width: 0.16, minPx: 1.6, pattern: "spaghetti" },
});

/** Licorice laces: a rope that pulls but cannot push, stretchier and weaker than cable. */
export const licorice = new Material({
  name: "licorice",
  label: "Licorice",
  density: 1300,
  crossSectionalArea: 0.004,
  youngModulus: 2000e6,
  tensileStrength: 60e6,
  compressionStrength: 60e6,
  canCompress: false,
  costPerMeter: 15,
  fun: true,
  look: { kind: "cable", color: "#7a1020", highlight: "#c2324a", width: 0.18, minPx: 2, pattern: "licorice" },
});
