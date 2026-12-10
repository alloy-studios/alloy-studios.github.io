"use strict";
/**
 * One validator per game, keyed by the game's id on the site (the folder name
 * under games/). A game without an entry here falls back to the generic
 * validator: its saves still sync, but are stored unverified and it cannot
 * take part in events or leaderboards.
 *
 * Adding a game: drop its validator in this folder, add one line below,
 * redeploy the "alloy" functions codebase.
 */
const { Reject } = require("./lib");
const generic = require("./generic");

const REGISTRY = {
  "orbit-dash": require("./orbit-dash"),
  "speed-simulator": require("./speed-simulator"),
  "meridian": require("./meridian"),
  "redwater": require("./redwater"),
  "leveling-the-system": require("./leveling-the-system"),
  "neon-survivor-legends": require("./neon-survivor-legends"),
  "tcg-cardshop-simulator": require("./tcg-cardshop-simulator"),
  "abyssal-dredging": require("./abyssal-dredging"),
  "umbra": require("./umbra"),
  "port-vesper": require("./port-vesper"),
  "madballs": require("./madballs"),
  "hardburn": require("./hardburn"),
  "cosmic-climb": require("./cosmic-climb"),
  "echoes": require("./echoes"),
  "speed-simulator-2": require("./speed-simulator-2"),
  "project-hero": require("./project-hero"),
  "starsong": require("./starsong"),
  "symbiosis": require("./symbiosis"),
  "clutch": require("./clutch"),
};

// Leaderboard metrics the site adds to a game on top of its own validator's.
// They live in boards.js, which the site owns, so re-importing a game's
// validator never drops them.
const BOARDS = require("./boards");

function validatorFor(gameId) {
  const v = REGISTRY[gameId] || generic;
  const out = { maxBytes: 32 * 1024, events: {}, generic: v === generic, ...v };
  return { ...out, events: { ...(BOARDS[gameId] || {}), ...out.events } };
}

module.exports = { validatorFor, Reject };
