"use strict";
/**
 * Starsong - Alloy Accounts validator.
 *
 * Big numbers in this game are stored as their base 10 logarithm in a plain number:
 * 1e1400 Light is the number 1400, and "nothing" is ZERO (-1e300). So a save is small
 * and JSON safe however far the player gets, and every Light rule below is in orders of
 * magnitude.
 *
 * ONE LIMIT, THEN EXACT RULES. In-run Light has no useful speed limit: a run climbs
 * about 260 orders of magnitude a second just after a reset, because permanent bonuses
 * make the first planets huge. So only the player's best-ever Light (stats.bestRun) is
 * limited. Until the Final Song that is a plain rate. After it, see LIGHT AFTER THE SONG.
 * Everything else is tied to bestRun by rules that are exact in the game code, so an
 * honest save can never trip them:
 *     light <= runLight <= bestRun              addLight() raises all three together
 *     totalLight <= bestRun + 6                 lifetime Light is a sum of runs
 *     planet level <= what bestRun could buy    levelPrice(), at its very cheapest
 *                     (or Light about to land)
 *     stardust <= stardustTotal <= the most bestRun could have earned   stardustGain()
 *     voidCur + stars bought <= voidTotal <= the last save's Void, plus the most each
 *                                            Collapse since then could have earned   voidGain()
 *
 * LIGHT AFTER THE SONG HAS NO TOP. Void is kept through an Encore, and through the Choir
 * with Cantus Firmus, so every Collapse adds to it for good, and Light follows Void up.
 * Honest players pass 1e1,000,000 Light within an hour of the true ending, and Light
 * grows with about the fifth power of their Collapses from there. Any fixed cap, and any
 * fixed rate, will sooner or later roll an honest player back. This file once had both.
 * So the limit is the game's own formula run backwards: the most Light that the Void in
 * the last save, plus the Collapses since, could give. See lightCeiling(). The one thing
 * a cheat can still do is claim Collapses, and those are rate limited.
 *
 * CLAMP, DON'T REJECT. Nothing here rejects a save the game could send. A missing or
 * garbage value keeps the last accepted one. Run values may always fall, because a
 * Supernova or Collapse resets a run. Lifetime Light is the exception: a save with less
 * of it than the stored one came from a device that is behind, so the stored save stays.
 *
 * Checked by tools/validator-worker.js: active, casual, idle and speedrunner bots played
 * the whole game, through the Encore, the Choir and Rebirth to the true ending and 3
 * hours past it, and not one field of one save was changed. tools/late-worker.js does the
 * same for players who carry on long after that, and then tries to cheat.
 * The ID tables below must match js/data.js. That same check fails if they drift.
 */
const { Reject, int, num, bool, oneOf, gain } = require("./lib");

const ZERO = -1e300;

// Absolute caps. These only keep the arithmetic finite. None is a limit on honest play:
// lightCeiling(), voidTotal's rule and levelCeiling() are what hold those values.
// Each must stay far past anything the one before it can lead to: 1e100 here is a number
// of zeros, its Void is about 1e180, and its planets about level 1e52.
const LIGHT_CAP = 1e100;
const VOID_CAP = 1e250;
const LEVEL_CAP = 1e60;
const COUNT_CAP = 1e9;
const BIG_CAP = 1e308;
const SONG_REQ = 1400;   // data.js: Light needed for the ending, and for every Encore
const TRUE_REQ = 10000;  // data.js: Light needed for the First Note, the true ending

/*
 * After the Final Song (data.js BAL). Each layer's currency has an exact ceiling, from
 * best-ever Light, because each is a formula of the layer below:
 *   Echoes from one Encore   echoMult * 10 ^ ((run - 1400) / 300), echoMult at most 450
 *                            (Echo of Echoes x3, Antiphon x5, Minor x10, Sympathy x3)
 *   Voices from one Choir    sqrt(Echoes earned / 500,000) * voiceMult, at most 27
 *                            (Seventh x3, Polyphony x3, Sympathy x3)
 *   Resonance from Rebirth   (log10(Voices earned) - 2) ^ 2
 * Each is multiplied by how many times it could have been earned.
 */
const ECHO_SCALE = 300, ECHO_MULT = 450, VOICE_REQ = 5e5, VOICE_MULT = 27, RES_LOG = 2;
function echoCeiling(best, encores) {
  // The game itself stops one Encore at 1e300 Echoes, but they still add up
  const one = Math.min(300, Math.log10(ECHO_MULT) + Math.max(best - SONG_REQ, 0) / ECHO_SCALE);
  return Math.pow(10, Math.min(308, one + Math.log10(encores + 1)));
}
function voiceCeiling(echoes, choirs) {
  return Math.min(BIG_CAP, Math.sqrt(echoes / VOICE_REQ) * VOICE_MULT * (choirs + 1));
}
function resonanceCeiling(voices, rebirths) {
  const x = Math.max(Math.log10(Math.max(voices, 1)) - RES_LOG, 0);
  return Math.ceil(x * x * (rebirths + 1));
}

/*
 * RATES - derived from js/game.js and js/ui.js, and measured with the bots.
 *
 * bestRun, up to the Final Song: no physical limit, so this comes from measurement. The
 *   fastest honest rise was 36 orders of magnitude a second across a 4.6 s save gap (165
 *   in that gap) and 8 a second across a 20 s gap (160). 15 a second plus a burst of 300
 *   allows 369 in the 4.6 s gap and 600 in the 20 s gap, over twice the honest peak in
 *   both. Being too tight costs an honest player progress, so this errs wide. It still
 *   stops a save jumping straight from early game to the ending.
 *
 * time: tick() adds real seconds only, and a hidden tab still ticks in real time.
 *   Offline payouts add no time. => 1 a second, burst 60 for network delay.
 *
 * supernovas: runSupernova() holds a lock for its 750 ms timer. => 1 / 0.75 a second.
 * collapses, encores: Pull of Gravity and Plainsong do these for the player, with no
 *   timer, whenever runAutomation() runs. That is every 0.4 s, so 2.5 a second. => 3.
 * crescendos: one lasts crescLen, at least 10 s, and cannot restart early. => 1 / 10.
 * grands: one per 48 beats. Tempo is capped at 150 BPM and a Crescendo adds 25%, so
 *   3.125 beats a second at most. => 48 beats takes 15.36 s, so 1 / 15.
 * comets: the fastest timer is a shower at 1.2 s divided by cometRate, at most x12
 *   (Comet Lure x2, Comet Watch x1.5, Binary x4), and a shower is 5 comets. => 2 a second.
 * taps: tap() has no limiter, so this only stops absurd values. => 30 a second.
 */
const RATE = {
  bestRun: 15, time: 1, supernovas: 1 / 0.75, collapses: 3,
  crescendos: 1 / 10, grands: 1 / 15, comets: 2, taps: 30,
  // The Choir and Rebirth each need a dialog and two clicks
  encores: 3, choirs: 2, rebirths: 2,
  // Once the Final Song is sung, a new Law or a big Rebirth can lift a run by over a
  // thousand orders of magnitude in seconds. The fastest honest rise measured was 301 a
  // second across a 5 s save gap (1,507). 300 a second plus 3,000 allows 4,500 there.
  // This covers everything except Void, which is allowed for on top. See bestAfterSong().
  bestRunAfterSong: 300,
};
const BURST = {
  bestRun: 300, time: 60, supernovas: 3, collapses: 5,
  crescendos: 2, grands: 2, comets: 10, taps: 120,
  encores: 5, choirs: 3, rebirths: 3, bestRunAfterSong: 3000,
};

// js/data.js NODES: id -> highest level
const NODE_MAX = {
  root: 1, forge1: 1, forge2: 1, forge3: 1, forge4: 1, forge5: 1, forge6: 1, forge7: 1, core: 500,
  lyre1: 1, lyre2: 1, lyre3: 1, lyre4: 1, lyre5: 1, lyre6: 1, lyre7: 1, lyre8: 40,
  hand1: 1, hand2: 1, hand3: 1, hand4: 1, hand5: 1, hand6: 1, hand7: 1,
  crown1: 1, crown2: 1, crown3: 1, crown4: 1, crown5: 1, crown6: 1, crown7: 1, heavy: 500,
  comet1: 1, comet2: 1, comet3: 1, comet4: 1, comet5: 1, comet6: 1, comet7: 1,
  hour1: 1, hour2: 1, hour3: 1, hour4: 1, hour5: 1, hour6: 1, hour7: 1,
};
// js/data.js SKY: id -> Void cost
const SKY_COST = {
  vega: 1, sirius: 2, altair: 4, rigel: 8, deneb: 14, antares: 22,
  capella: 34, polaris: 50, spica: 70, aldebaran: 100, betelgeuse: 140, procyon: 200,
};
const TUNINGS = [
  "touch1", "tempo1", "chorus1", "chord1", "align1", "sustain1", "chorus2", "touch2", "tempo2", "lure1",
  "chorus3", "overtone1", "tempo3", "chorus4", "align2", "crown1", "chorus5", "tempo4", "chorus6",
  "chorus7", "chorus8", "chorus9", "chorus10",
  "p0_0", "p0_1", "p0_2", "p0_3", "p1_0", "p1_1", "p1_2", "p1_3", "p2_0", "p2_1", "p2_2", "p2_3",
  "p3_0", "p3_1", "p3_2", "p3_3", "p4_0", "p4_1", "p4_2", "p4_3", "p5_0", "p5_1", "p5_2", "p5_3",
  "p6_0", "p6_1", "p6_2", "p6_3", "p7_0", "p7_1", "p7_2", "p7_3",
];
const DEEDS = [
  "spark", "orbit", "intime", "metronome", "perfectionist", "duet", "quartet", "octet", "octave",
  "centurion", "fivehundred", "million", "billion", "dawnbreak", "crescendo", "crescendo25", "grand",
  "grand8", "catch", "catch50", "nova1", "nova10", "nova50", "fastnova", "chart5", "chart25", "chartall",
  "class", "allclass", "trial1", "trialall", "e50", "collapse1", "sky3", "sky12", "e500", "song",
  "encore1", "encore10", "score8", "scoreall", "e3000", "choir1", "chordall", "hymnall", "rebirth1", "rebirth3",
  "e7000", "firstnote",
];
// js/data.js SCORE, CHORDS, HYMNAL and LAWS
const SCORE = [
  "dacapo", "memory", "gravity", "ghosts", "bright", "reverb", "overtone", "orbits",
  "keychange", "fermata", "echoes2", "orbits2", "grandecho", "perpetual", "path", "assembly",
];
const CHORDS = ["major", "minor", "sus", "seventh"];
const HYMNAL = ["prelude", "choral", "antiphon", "cantus", "spheres", "descant", "plainsong", "theme", "polyphony", "grandchoir", "allthings"];
const LAWS = ["constant", "inertia", "conservation", "sympathy", "expansion", "firstnote"];
const TRIALS = ["silence", "three", "molasses", "bare", "gravity", "flat", "drought", "requiem"];
const CLASSES = ["main", "giant", "dwarf", "pulsar", "binary"];
const STAGE_MAX = 5;
const AUTO_EVERY = [0, 5, 15, 30, 60, 300];      // js/ui.js AUTO_EVERY
const AUTO_SHARE = [1, 0.5, 0.25, 0.1];          // js/ui.js AUTO_SHARE

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
// The game's NaN arrives here as null, and Number(null) is 0, which would quietly wipe a
// balance. Only a real number counts. Anything else keeps the last accepted value.
const log = (v, was) => num(isNum(v) ? v : was, ZERO, LIGHT_CAP, ZERO);
const whole = (v, was, cap = COUNT_CAP) => int(isNum(v) ? v : was, 0, cap, 0);
// A ceiling worked out here and a total added up over hours in the game round differently
// in the last digit, and that digit is worth thousands once numbers pass 1e16. A value
// that close to its ceiling is honest and is kept exactly as it was sent.
const SLACK = 1e-9;
const atMost = (v, ceiling) => (v <= ceiling + Math.abs(ceiling) * SLACK ? v : ceiling);

/** A map of known ids that are simply owned. */
function owned(v, ids) {
  const out = {};
  if (isObj(v)) for (const id of ids) if (v[id] === true) out[id] = true;
  return out;
}

/** Highest planet level a best-ever Light could have paid for. Uses the cheapest price
 *  any planet can have: Cinder's 10, less 2 orders of magnitude from the Three Bodies
 *  reward, at the 1.12 growth floor, plus the climb above level 300 (levelPrice):
 *      price = -1 + level * step + (level - 300)^2 * 0.00005
 *  solved for the level, since searching level by level would never end at these sizes. */
function levelCeiling(best) {
  const step = Math.log10(1.12), climb = 0.00005;
  const budget = Math.max(best + Math.abs(best) * SLACK + 2, 0);   // the -1, and one to spare
  const past = budget - 300 * step;                                // what is left at level 300
  const lv = past <= 0 ? budget / step : 300 + (Math.sqrt(step * step + 4 * climb * past) - step) / (2 * climb);
  return Math.min(Math.floor(lv + 1e-6) + 1, LEVEL_CAP);
}

/** Most lifetime Stardust a best-ever Light could have earned. stardustGain() is
 *  ((run - 12) * sdExp + log10(4) + sdMult) * sdPow, at the best sdExp (0.39), sdPow
 *  (1.08 twice) and sdMult (x2 node, requiem's +3, and 3x per Heavy Elements level),
 *  then log10 of how many gains there could have been. After the Final Song, Stardust
 *  Memory (1e50), Overtones (1e100) and the Suspended chord (1e100) add 250 more. */
function stardustCeiling(best, heavy, gains, post) {
  const run = Math.max(best - 12, 0);
  return (run * 0.39 + 0.61 + 0.31 + 3 + heavy * 0.4772 + (post ? 250 : 0)) * 1.1664 + Math.log10(gains + 10) + 1;
}

/** Most Void that many Collapses could earn: voidGain() at the best voidMult (x3, then x5
 *  from Long Reverb and x10 from the Suspended chord after the Final Song). */
function voidGains(best, collapses, post) {
  return Math.ceil(collapses * Math.pow(Math.max(best, 0) / 100, 1.8) * (post ? 150 : 3));
}

/**
 * The most Light a run could reach after the Final Song, from the game's own formula.
 * A run levels off at about lightPow * yieldAll, and yieldAll is a sum (rebuild() in
 * js/game.js), so its largest possible value is a sum too:
 *   flat      every fixed bonus at once. Choruses 10, the chart 360 (Luminous Core 350),
 *             Score 380, Hymnal 450, Laws 300, Major chord 80, the rest under 60
 *   void      2 * sqrt(Void), where Void is the last save's plus every Collapse since
 *   stardust  0.7 * the most Stardust a run this bright could have given
 *   echoes    15 * digits, and 25 for each Refrain, which cost ten times more each time
 *   voices    40 * digits. Resonance is 150 * digits
 *   levels    x3 every 20 levels
 * Harmony, comets, a Crescendo and time spent add at most 100 without the power.
 *
 * Brighter runs give more Void, Stardust and Echoes, so Light is on both sides. The right
 * side climbs more slowly than Light itself, so there is exactly one point where they
 * meet, and nothing past it can be reached. With `voidOnly` the fixed bonuses, Echoes,
 * Voices and Resonance are left out, which gives the part that Void alone explains.
 */
const LIGHT_POW = Math.pow(1.05, 5) * 1.1;   // Sirius, Antares, Betelgeuse, Bright Echo, Choral Light, Constant of Light
const FLAT = 1700, MOMENT = 100;
function lightCeiling(c, voidOnly) {
  const reach = (L) => {
    let y = 2 * Math.sqrt(c.voidBefore + voidGains(L, c.collapses, true)) + levelCeiling(L) / 20 * Math.log10(3);
    if (voidOnly) return LIGHT_POW * (y + 0.7 * 0.39 * 1.1664 * L);
    const echoes = Math.log10(echoCeiling(L, c.encores));
    const voices = Math.log10(voiceCeiling(Math.pow(10, echoes), c.choirs) + 1);
    y += FLAT + 0.7 * stardustCeiling(L, NODE_MAX.heavy, c.novas, true);
    y += 15 * (echoes + 0.31) + 25 * Math.max(echoes - 8, 0) + 40 * voices;
    y += 150 * Math.log10(1 + resonanceCeiling(Math.pow(10, voices), c.rebirths));
    return LIGHT_POW * y + MOMENT;
  };
  let hi = 1000;
  while (hi < LIGHT_CAP && reach(hi) > hi) hi *= 2;
  if (hi >= LIGHT_CAP) return LIGHT_CAP;
  let lo = hi > 1000 ? hi / 2 : 0;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (reach(mid) > mid) lo = mid; else hi = mid; }
  return hi;
}

/** Highest bestRun to accept once the Final Song has been sung. Two limits, both wide:
 *  what is possible at all, and what is possible since the last save. The second is the
 *  measured rate for everything but Void, plus all the Light that Void could explain. */
function bestAfterSong(was, c, ctx) {
  const possible = lightCeiling(c, false);
  const rise = RATE.bestRunAfterSong * Math.max(ctx.elapsedSec || 0, 0) + BURST.bestRunAfterSong;
  return Math.max(was, Math.min(possible, was + rise + lightCeiling(c, true)));
}

function cleanNodes(v) {
  const out = {};
  if (!isObj(v)) return out;
  for (const id of Object.keys(NODE_MAX)) {
    const lv = int(v[id], 0, NODE_MAX[id], 0);
    if (lv > 0) out[id] = lv;
  }
  return out;
}

/** Before the Choir, Void is never reset, so every star ever relit was paid for out of
 *  lifetime Void. Joining the Choir and Rebirth reset the Void but never the sky, so from
 *  then on the stars already accepted stay, and only newly relit ones need paying for. */
function cleanSky(v, voidTotal, was, movedOn) {
  const out = {};
  let spent = 0;
  if (isObj(v)) {
    for (const id of Object.keys(SKY_COST)) {
      if (v[id] !== true) continue;
      if (movedOn && isObj(was) && was[id] === true) { out[id] = true; continue; }
      if (spent + SKY_COST[id] <= voidTotal) { out[id] = true; spent += SKY_COST[id]; }
    }
  }
  return { sky: out, spent };
}

function cleanStory(v) {
  const out = {};
  if (!isObj(v)) return out;
  for (const k of Object.keys(v).slice(0, 64)) {
    if (/^[A-Za-z0-9]{1,24}$/.test(k)) out[k] = num(v[k], -1, 1e14, 0);
  }
  return out;
}

function cleanAuto(a) {
  const v = isObj(a) ? a : {};
  const on = Array.isArray(v.planetOn) ? v.planetOn : [];
  const out = { planetOn: [] };
  for (let i = 0; i < 8; i++) out.planetOn.push(on[i] !== false);
  for (const k of ["planets", "savePlanet", "saveTuning", "tunings", "cresc", "keeper"]) out[k] = v[k] !== false;
  for (const k of ["supernova", "open", "collapse", "encore"]) out[k] = bool(v[k]);
  out.every = oneOf(v.every, AUTO_EVERY, 0);
  out.share = oneOf(v.share, AUTO_SHARE, 1);
  out.snTarget = num(v.snTarget, 0.1, 1e6, 2);
  out.voidTarget = num(v.voidTarget, 0.1, 1e6, 1);
  out.echoTarget = num(v.echoTarget, 0.1, 1e6, 1);
  return out;
}

/** What lightCeiling() needs to know: the last save's Void, and what was done since. */
function since(p, next, count) {
  const ps = isObj(p.stats) ? p.stats : {}, st = isObj(next.stats) ? next.stats : {};
  return {
    voidBefore: whole(p.voidTotal, 0, VOID_CAP),
    collapses: Math.max(count(next.collapses, "collapses", p.collapses) - whole(p.collapses, 0), 0),
    novas: count(next.supernovas, "supernovas", p.supernovas) + count(st.comets, "comets", ps.comets),
    encores: count(next.encores, "encores", p.encores),
    choirs: count(next.choirs, "choirs", p.choirs),
    rebirths: count(next.rebirths, "rebirths", p.rebirths),
  };
}

module.exports = {
  // A finished save is about 3.4 KB. Going over this fails the save outright, so it is wide.
  maxBytes: 16 * 1024,

  clean(prev, next, ctx) {
    if (!isObj(next)) throw new Reject("save must be an object");
    const p = isObj(prev) ? prev : {};
    const ps = isObj(p.stats) ? p.stats : {};
    const st = isObj(next.stats) ? next.stats : {};
    const now = Number.isFinite(ctx.now) ? ctx.now : Date.now();

    // Lifetime Light never falls within one save, so a lower figure means this came from
    // a device that is behind, like a school laptop left open while the player went on at
    // home. Keep what is stored. The reply then hands that device the newer progress.
    if (isNum(next.totalLight) && isNum(p.totalLight) && next.totalLight < p.totalLight - 1e-6) {
      return { ...p, seq: whole(next.seq, 0, 1e15) };
    }

    const count = (v, key, was) => gain(whole(was, 0), whole(v, was), RATE[key], ctx, BURST[key]);

    // Counts first, since they say how much Void, and so how much Light, could be new
    const supernovas = count(next.supernovas, "supernovas", p.supernovas);
    const collapses = count(next.collapses, "collapses", p.collapses);
    const comets = count(st.comets, "comets", ps.comets);
    const reach = since(p, next, count);

    // Best-ever Light next, because nearly everything else hangs off it
    const wasBest = log(ps.bestRun);
    const sentBest = log(st.bestRun, wasBest);

    let best, coming = 0;   // coming: Light that could be about to land
    if (ctx.first) {
      // Nothing was seen being made, so only what is possible at all can be asked for
      coming = lightCeiling(reach, false);
      best = atMost(sentBest, coming);
    } else if (p.ended === true) {
      coming = bestAfterSong(wasBest, reach, ctx);
      best = atMost(sentBest, coming);
    } else {
      // ZERO is -1e300, and adding an allowance to that changes nothing, so count from 1
      best = gain(Math.max(wasBest, 0), sentBest, RATE.bestRun, ctx, BURST.bestRun);
    }

    const runLight = Math.min(log(next.runLight, p.runLight), best);
    const light = Math.min(log(next.light, p.light), runLight);
    const totalLight = atMost(log(next.totalLight, p.totalLight), best + 6);

    const taps = count(st.taps, "taps", ps.taps);
    const grands = count(st.grands, "grands", ps.grands);

    // After the Final Song. Nothing up here exists before it.
    const ended = bool(next.ended) && best >= SONG_REQ;
    const big = (v, was) => num(isNum(v) ? v : was, 0, BIG_CAP, 0);
    const encores = ended ? reach.encores : 0;
    const choirs = ended ? reach.choirs : 0;
    const rebirths = ended ? reach.rebirths : 0;
    const echoCap = ended ? echoCeiling(best, encores) : 0;
    const voiceCap = voiceCeiling(echoCap, choirs);
    const resCap = resonanceCeiling(voiceCap, rebirths);
    const echoesEarned = Math.min(big(next.echoesEarned, p.echoesEarned), echoCap);
    const voicesEarned = choirs ? Math.min(big(next.voicesEarned, p.voicesEarned), voiceCap) : 0;
    const resonanceTotal = rebirths ? Math.min(whole(next.resonanceTotal, p.resonanceTotal), resCap) : 0;
    const laws = rebirths ? owned(next.laws, LAWS) : {};

    const nodes = cleanNodes(next.nodes);
    const sdCap = stardustCeiling(best, nodes.heavy || 0, supernovas + comets, ended);
    const stardustTotal = atMost(log(next.stardustTotal, p.stardustTotal), sdCap);
    const stardust = Math.min(log(next.stardust, p.stardust), stardustTotal);

    // Void only ever comes from a Collapse, so it is the last save's plus the new ones.
    // Until the Final Song every Collapse may count instead, for a player whose browser
    // save was made before signing in and is not a later copy of the account's.
    let voidCap = reach.voidBefore + voidGains(best, reach.collapses, ended);
    if (p.ended !== true) voidCap = Math.max(voidCap, voidGains(best, collapses, ended));
    const voidTotal = atMost(whole(next.voidTotal, p.voidTotal, VOID_CAP), voidCap);
    const { sky, spent } = cleanSky(next.sky, voidTotal, p.sky, choirs + rebirths > 0);
    const voidCur = atMost(whole(next.voidCur, p.voidCur, VOID_CAP), Math.max(voidTotal - spent, 0));

    // When income dwarfs a price, the auto-buyer takes the level a moment before the Light
    // for it lands, so a save in between holds levels that bestRun cannot explain yet
    const levelMax = levelCeiling(Math.max(best, coming));
    const sentLevels = Array.isArray(next.planets) ? next.planets : [];
    const wasLevels = Array.isArray(p.planets) ? p.planets : [];
    const planets = [];
    for (let i = 0; i < 8; i++) planets.push(Math.min(whole(sentLevels[i], wasLevels[i], LEVEL_CAP), levelMax));

    return {
      seq: whole(next.seq, 0, 1e15),
      light, runLight, totalLight, planets,
      tunings: owned(next.tunings, TUNINGS),
      stage: whole(next.stage, p.stage, STAGE_MAX),
      runTime: num(isNum(next.runTime) ? next.runTime : p.runTime, 0, 1e10, 0),
      stardust, stardustTotal, nodes,
      supernovas,
      starClass: oneOf(next.starClass, CLASSES, "main"),
      nextClass: oneOf(next.nextClass, CLASSES, "main"),
      trial: oneOf(next.trial, TRIALS, null),
      trialsDone: owned(next.trialsDone, TRIALS),
      voidCur, voidTotal, collapses, sky,
      collapseBase: Math.min(whole(next.collapseBase, p.collapseBase), collapses),
      ended,
      encores,
      encoresHere: Math.min(whole(next.encoresHere, p.encoresHere), encores),
      echoes: Math.min(big(next.echoes, p.echoes), echoesEarned),
      echoesEarned,
      score: ended ? owned(next.score, SCORE) : {},
      refrain: ended ? whole(next.refrain, p.refrain, 300) : 0,
      choirs,
      voices: Math.min(big(next.voices, p.voices), voicesEarned),
      voicesEarned,
      hymnal: choirs ? owned(next.hymnal, HYMNAL) : {},
      chord: choirs ? oneOf(next.chord, CHORDS, null) : null,
      rebirths,
      resonance: Math.min(whole(next.resonance, p.resonance), resonanceTotal),
      resonanceTotal,
      laws,
      trueEnd: bool(next.trueEnd) && ended && best >= TRUE_REQ && laws.firstnote === true,
      deeds: owned(next.deeds, DEEDS),
      story: cleanStory(next.story),
      auto: cleanAuto(next.auto),
      stats: {
        time: gain(num(ps.time, 0, 1e10, 0), num(isNum(st.time) ? st.time : ps.time, 0, 1e10, 0), RATE.time, ctx, BURST.time),
        taps,
        perfects: Math.min(whole(st.perfects, ps.perfects), taps),
        goods: Math.min(whole(st.goods, ps.goods), taps),
        bestStreak: Math.min(whole(st.bestStreak, ps.bestStreak), taps),
        crescendos: count(st.crescendos, "crescendos", ps.crescendos),
        grands,
        grand8: Math.min(whole(st.grand8, ps.grand8), grands),
        comets,
        bestRun: best,
        fastestNova: num(isNum(st.fastestNova) ? st.fastestNova : ps.fastestNova, 0, 1e308, 1e308),
        classesPlayed: owned(st.classesPlayed, CLASSES),
        created: int(isNum(st.created) ? st.created : ps.created, 0, now, now),
        echoes: Math.min(big(st.echoes, ps.echoes), echoCap),
        voices: choirs ? Math.min(big(st.voices, ps.voices), voiceCap) : 0,
        chordsSung: choirs ? owned(st.chordsSung, CHORDS) : {},
      },
      lastSeen: int(isNum(next.lastSeen) ? next.lastSeen : p.lastSeen, 0, now, now),
    };
  },

  // For tools/late-worker.js, to see how near honest players come to the limit
  lightCeiling: (p, next) => lightCeiling(since(p, next, (v, key, was) => whole(v, was)), false),

  // No events yet. These stats have honest ceilings if the owner wants one later:
  // crescendos (1 per 10 s), grands (1 per 15 s) and supernovas (1 per 0.75 s). The game
  // would also need to report them with AA.progress. Light and Stardust compound without
  // limit, so they can never be event metrics.
  events: {},
};
