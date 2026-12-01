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
module.exports = {};
