"use strict";
/**
 * Leaderboard metrics the SITE adds to games, merged into each game's own
 * validator events by index.js (the game's own rules win on a clash).
 *
 * Each is { perSecond, burst }: the fastest an honest player can gain that
 * metric, which the server checks every submission against. Derive it from the
 * game's code, the same way a validator's events are, and write the working
 * down here, because a rule that is too tight silently drops honest scores.
 *
 * The site injects the matching AA.progress / AA.score calls into the game
 * with tools/patches/<game>.ps1, re-applied after every import.
 */
module.exports = {
  // Score at the end of a 120 s round (endGame). A hit scores base x combo,
  // combo capped at 5, and the statue head (600) has no cooldown, so a perfect
  // run is bounded only by ammo: up to about 1,500 a second. A round can't end
  // sooner than 120 s after the last one, so 1,500/s x 120 s + one statue hit
  // at x5 covers any honest round. A leaderboard rejects anything above it.
  "ratswithwings": { score: { perSecond: 1500, burst: 3000 } },

  // One per wave, when the wave's boss falls (+1 after showVictoryBanner).
  // A wave is a boss fight and its adds; even one-shotting everything it takes
  // well over 5 s. Races clamp, so a faster clear loses a sliver, never a run.
  "aura-fighters": { waves: { perSecond: 1 / 5, burst: 3 } },

  // One per enemy (PL.kills++ in killFoe / kill). Area Devil Fruit and spell
  // hits can drop a pack at once, hence the burst; packs respawn slowly.
  "grand-line": { kills: { perSecond: 4, burst: 30 } },
  "elementalis": { kills: { perSecond: 4, burst: 30 } },

  // One per shop day (newDay). A day serves every queued customer by hand,
  // each a click-through, so a day takes well over 10 s.
  "shoeshopsimulator": { days: { perSecond: 1 / 10, burst: 2 } },
};
