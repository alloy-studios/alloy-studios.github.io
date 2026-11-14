"use strict";
/**
 * Symbiosis — Alloy save validator (copied by the site owner into
 * firebase/functions/validators/symbiosis.js; `require("./lib")` is the shared lib).
 *
 * The save is tiny: { best, bestWave } — the best run score and the furthest
 * wave reached. Both only ever go up, so both use `grow`. Out-of-range or
 * too-fast values are CLAMPED, never rejected (a reachable Reject would lock
 * an honest player out for good).
 *
 * Rates, derived from the game's constants (src/config.js, src/entities/Archetypes.js,
 * src/systems/WaveDirector.js), not guessed:
 *
 *   Spawns  Every enemy comes from the WaveDirector queue, which spawns at most
 *           one enemy per `interval`, and interval >= WAVES.minInterval = 0.6 s.
 *           So enemies enter play at <= 1 / 0.6 = 1.67 per second.
 *
 *   Per enemy, the most score it can ever yield is a kill:
 *           killScore <= 150 (Goliath/Stalker) x chain multiplier <= 3 = 450.
 *           (An enemy you hijack instead gives +25 for the hijack and +100 if
 *           you crit-eject it = 125, and it dies as your host, which is not a
 *           kill.) So kills + hijacks + crits <= 450 x 1.67 = 750 points/s.
 *
 *   Waves   Clearing wave n gives 250 x n. Wave n's budget is 8 + 4(n-1)
 *           points and the most expensive enemy costs 3, so the wave holds at
 *           least (4n + 4) / 3 enemies, spawned >= 0.6 s apart: the wave lasts
 *           >= 0.8 (n + 1) s. Bonus rate <= 250n / (0.8 (n + 1)) < 313 points/s.
 *
 *   Total   < 750 + 313 = 1063 points per second of play. Game time never runs
 *           faster than real time (frame delta is real time, clamped to 50 ms;
 *           hit-stop and the Reflex slow-mo only slow it down). Ceiling with
 *           margin: 1300/s.
 *
 *   bestWave  A wave takes at least 0.6 s (first spawn) + 0.8 (n + 1) s
 *           (spawning) + 1.2 s (WAVES.clearDelay) >= 3.4 s, so at most
 *           0.3 waves per second. Ceiling with margin: 0.4/s.
 */
const { int, grow } = require("./lib");

const MAX_SCORE_PER_SEC = 1300;
const SCORE_BURST = 5000; // timing slack around the end-of-run save
const MAX_WAVES_PER_SEC = 0.4;
const WAVE_BURST = 2;
const MAX_BEST = 50000000;
const MAX_WAVE = 1000;

module.exports = {
  maxBytes: 512,

  clean(prev, next, ctx) {
    const n = next && typeof next === "object" ? next : {};
    const best = int(n.best, 0, MAX_BEST, 0);
    const bestWave = int(n.bestWave, 0, MAX_WAVE, 0);
    const pBest = prev ? int(prev.best, 0, MAX_BEST, 0) : null;
    const pWave = prev ? int(prev.bestWave, 0, MAX_WAVE, 0) : null;
    return {
      best: grow(pBest, best, MAX_SCORE_PER_SEC, ctx, SCORE_BURST),
      bestWave: grow(pWave, bestWave, MAX_WAVES_PER_SEC, ctx, WAVE_BURST),
    };
  },

  // Metrics an Alloy event may track, with their physical maximum rates.
  // The game reports each at the end of a run (src/platform/AlloySync.js).
  events: {
    // A kill consumes one spawned enemy: <= 1.67/s. Burst covers the up to
    // 9 enemies (WAVES.maxConcurrent) already alive when a window opens.
    kills: { perSecond: 1.7, burst: 12 },
    // Waves cleared: at most one per 3.4 s (see bestWave above).
    waves: { perSecond: 0.4, burst: 2 },
    // Run score, same ceiling as `best`.
    score: { perSecond: MAX_SCORE_PER_SEC, burst: SCORE_BURST },
  },
};
