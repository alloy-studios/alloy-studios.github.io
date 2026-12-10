"use strict";
/**
 * Clutch - Alloy Accounts validator. Game: index.html (built from web/src).
 *
 * A save is the player's progress only: coins, rank, cases, skins and wraps, the
 * loadout, and lifetime stats. Settings stay on each device and never reach the server.
 *
 * HOW FAST AN HONEST PLAYER CAN GO - from web/src/01_data.js (CONFIG, CASES, ranks)
 * and web/src/15_match.js (the match flow):
 *
 *   A ranked match opens with a 3.4 s fly-over, then rounds. A round is a 3 s countdown,
 *   the fight, and a 2.8 s pause after it ends, so a round takes at least 5.8 s. First to
 *   4 rounds wins, so a WIN takes at least 3.4 + 4 x 5.8 = 26.6 s. A match can also be
 *   forfeited at any time (it counts as a loss), so MATCHES can end every few seconds.
 *   => wins 1 per 25 s, matches 1 per 2 s.
 *
 *   KILLS: at most two enemies (2v2 from Diamond up), so two kills a round: 2 per 5.8 s.
 *   => 0.4 a second, burst 8.
 *   DEATHS: one a round => 0.2 a second.
 *   HEADSHOTS count every bullet or pellet that hits a head, not kills. The fastest is the
 *   shotgun: 10 pellets at 72 rpm = 12 a second, all round long at long range where each
 *   pellet does little. => 13 a second.
 *   DAMAGE dealt: the rifle does at most 16 x 1.6 = 25.6 a bullet at 620 rpm = 265 a
 *   second; the shotgun 10 x 13 at 72 rpm = 156. => 300 a second.
 *
 *   RP: a win gives 22 + 3 x (round margin) <= 34 RP, so 34 per 26.6 s. => 1.5 a second.
 *   PEAK rank: 100 RP a division, so at most one division per win. => 1 per 25 s.
 *
 *   COINS from matches: (150 win + 12 a kill + 10 a round) x the tier's multiplier, at
 *   most (150 + 14 x 12 + 4 x 10) x 2.5 = 895 a match. Forfeiting farms 60 x 2.5 = 150
 *   per forfeit, every ~3 s, which is the faster honest route: 50 a second.
 *   Duplicate refunds: a case the player owned and used up can refund up to 1,100 coins
 *   (a duplicate Mythic skin), so each used-up case adds its largest refund. A case
 *   bought with coins costs more than its refund almost always; five Series cases bought
 *   at once only come out ahead with three duplicate Mythics or better, which the burst
 *   covers. Rank-up rewards are exact (below).
 *   => 60 a second, burst 400, plus the rank rewards for divisions newly reached and
 *   the largest refund of every case used up.
 *
 *   CASES come only from the free case (a Wrap Case every 300 s, client timed, so the
 *   server keeps its own 300 s credit in `_fc`), a Wrap Case per win, and rank rewards.
 *
 *   SKINS AND WRAPS come only from opening a case (one item each, or a coin refund for a
 *   duplicate) or from rank rewards. So between two saves the new items are bounded by
 *   the cases used up plus the coins spent (the cheapest case is 80), where coins spent
 *   allows for every coin the player could have earned meanwhile, including the largest
 *   possible refund from each case used up. The five rank-only items need their rank.
 *
 * CLAMP, DON'T REJECT. Only a save that is not an object at all is rejected. Too-fast
 * values are clamped to the cap; unknown ids are dropped; lifetime stats never fall.
 * Over-allowance items are trimmed newest first, so what a player opened first stays.
 *
 * The ID tables below must match web/src/01_data.js.
 */
const { Reject, int, num, grow, gain } = require("./lib");

const WEAPONS = ["AssaultRifle", "Shotgun", "Sniper", "Handgun", "Revolver", "Katana", "DualKatanas", "Knife", "Karambit", "ButterflyKnife", "Grenade"];
const SLOTS = {
  1: ["AssaultRifle", "Shotgun", "Sniper"],
  2: ["Handgun", "Revolver"],
  3: ["Katana", "DualKatanas", "Knife", "Karambit", "ButterflyKnife"],
  4: ["Grenade"],
};
// skin id -> its weapon (every skin, case or rank)
const SKINS = {
  PlasmaCarbine: "AssaultRifle", SplashBlaster: "AssaultRifle", Dragonbreath: "AssaultRifle", Cyclone: "AssaultRifle",
  TwinBarrel: "Shotgun", Frostbite: "Shotgun", Broadside: "Shotgun", Eruption: "Shotgun",
  Longshot: "Sniper", Railgun: "Sniper", VoidLance: "Sniper",
  Zapper: "Handgun", GoldenEagle: "Handgun", NeonPulse: "Handgun", Comet: "Handgun", Basilisk: "Handgun",
  Sheriff: "Revolver", Hexshot: "Revolver", Sovereign: "Revolver", Orrery: "Revolver",
  NeonEdge: "Katana", FrostEdge: "Katana", Inferno: "Katana", ApexReaver: "Katana", Thunderclap: "Katana",
  TwinMoons: "DualKatanas", Eclipse: "DualKatanas",
  Icicle: "Knife", Thornwood: "Knife", Stinger: "Knife",
  Fang: "Karambit", Riptide: "Karambit",
  Glimmer: "ButterflyKnife", Monarch: "ButterflyKnife", Ember: "ButterflyKnife",
  Snowball: "Grenade", GiftBomb: "Grenade", VoidOrb: "Grenade", Blowfish: "Grenade",
};
const WRAPS = [
  "Slate", "Sandstorm", "Olive", "Arctic", "Woodland", "Desert", "Urban", "Crimson", "Cobalt",
  "Carbon", "Tiger", "Checker", "Chrome", "Pulse", "Prism", "Lava", "Galaxy", "Gilded", "Hologram",
  "GoldStandard", "DiamondDust", "ObsidianEdge",
];
// rank-only items -> the rank index that grants them (TIER_REWARDS)
const RANK_ITEMS = { GoldStandard: 6, DiamondDust: 12, ObsidianEdge: 15, ApexReaver: 15, Sovereign: 18 };
// case id -> [price in coins, largest refund a duplicate from it can pay]
const CASES = {
  WrapCase: [80, 90], EliteWrapCase: [180, 200],
  ElementalCase: [725, 1100], CosmicCase: [725, 1100], WildCase: [725, 1100],
  SkinCase: [350, 1100], MythicCase: [1100, 1100],
};
const MIN_PRICE = 80;
const APEX = 18;

// Rank rewards (web/src/01_data.js TIER_REWARDS, divisionReward), by rank index.
const TIER_REWARDS = {
  3: { coins: 400, cases: { WrapCase: 2, ElementalCase: 1 } },
  6: { coins: 600, cases: { EliteWrapCase: 1, CosmicCase: 1 } },
  9: { coins: 900, cases: { WildCase: 1, ElementalCase: 1, EliteWrapCase: 1 } },
  12: { coins: 1300, cases: { CosmicCase: 1, WildCase: 1, ElementalCase: 1 } },
  15: { coins: 1800, cases: { ElementalCase: 1, CosmicCase: 1, WildCase: 1 } },
  18: { coins: 3000, cases: { ElementalCase: 2, CosmicCase: 2, WildCase: 2 } },
};
function rankReward(i) {
  if (TIER_REWARDS[i]) return TIER_REWARDS[i];
  const tier = Math.floor(i / 3);
  return { coins: 60 + 45 * tier, cases: tier >= 3 ? { EliteWrapCase: 1 } : { WrapCase: 1 } };
}

const RATE = {
  matches: 1 / 2, wins: 1 / 25, kills: 0.4, deaths: 0.2, headshots: 13, damage: 300,
  cases: 2, rp: 1.5, peak: 1 / 25, coins: 60,
};
const BURST = {
  matches: 4, wins: 2, kills: 8, deaths: 4, headshots: 60, damage: 1500,
  cases: 15, rp: 70, peak: 1, coins: 400,
};
const FREE_SEC = 300;
const COIN_CAP = 1e9, RP_CAP = 1e6, STAT_CAP = 1e9, CASE_CAP = 1000, TIME_CAP = 1e13;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});

module.exports = {
  maxBytes: 32 * 1024,

  clean(prev, next, ctx) {
    if (!isObj(next)) throw new Reject("A save must be an object.");
    const P = isObj(prev) ? prev : null;
    const first = !P || ctx.first;
    const el = first ? 0 : Math.max(0, Number(ctx.elapsedSec) || 0);
    const pv = (k, max) => (P ? int(P[k], 0, max, 0) : null);

    // ---- rank
    let peak = int(next.peak, 0, APEX, 0);
    let rp = int(next.rp, 0, RP_CAP, 0);
    const prevPeak = P ? int(P.peak, 0, APEX, 0) : 0;
    if (first) peak = Math.max(peak, Math.min(APEX, Math.floor(rp / 100)));
    else peak = grow(prevPeak, peak, RATE.peak, ctx, BURST.peak);
    rp = gain(pv("rp", RP_CAP), rp, RATE.rp, ctx, BURST.rp);
    // the client raises peak whenever rp enters a new division, so rp never runs ahead of it
    if (peak < APEX) rp = Math.min(rp, (peak + 1) * 100 - 1);

    // what the divisions reached since the last save paid out
    const rankCoins = { n: 0 }, rankCases = {};
    if (!first) {
      for (let i = prevPeak + 1; i <= peak; i++) {
        const r = rankReward(i);
        rankCoins.n += r.coins;
        for (const id in r.cases) rankCases[id] = (rankCases[id] || 0) + r.cases[id];
      }
    }

    // ---- lifetime stats: only go up
    const ns = obj(next.stats), ps = P ? obj(P.stats) : {};
    const stat = (k) => {
      const v = int(ns[k], 0, STAT_CAP, 0);
      return first ? v : grow(int(ps[k], 0, STAT_CAP, 0), v, RATE[k], ctx, BURST[k]);
    };
    const stats = {
      matches: stat("matches"), wins: stat("wins"), kills: stat("kills"), deaths: stat("deaths"),
      headshots: stat("headshots"), cases: stat("cases"), damage: stat("damage"),
      streak: int(ns.streak, -STAT_CAP, STAT_CAP, 0),
    };
    stats.wins = Math.min(stats.wins, stats.matches);
    const winsGained = P ? Math.max(0, stats.wins - int(ps.wins, 0, STAT_CAP, 0)) : 0;

    // ---- cases: each kind may rise only by what it could have earned
    let credit = first ? FREE_SEC : Math.min(FREE_SEC, num(P._fc, 0, FREE_SEC, FREE_SEC) + el);
    const nc = obj(next.cases), pc = P ? obj(P.cases) : {};
    const cases = {}, consumed = {};
    for (const id in CASES) {
      const want = int(nc[id], 0, CASE_CAP, 0);
      if (first) { if (want) cases[id] = want; continue; }
      const had = int(pc[id], 0, CASE_CAP, 0);
      let earned = rankCases[id] || 0;
      let free = 0;
      if (id === "WrapCase") { earned += winsGained; free = Math.floor((credit + 30) / FREE_SEC); }
      const up = want - had;
      const fromFree = Math.max(0, Math.min(free, up - earned));
      credit = Math.max(0, credit - fromFree * FREE_SEC);
      const got = up > 0 ? had + Math.min(up, earned + free) : want;
      if (got) cases[id] = got;
      consumed[id] = Math.max(0, had + earned + free - got);
    }

    // ---- coins
    let refunds = 0;
    for (const id in consumed) refunds += consumed[id] * CASES[id][1];
    const coins = gain(pv("coins", COIN_CAP), int(next.coins, 0, COIN_CAP, 0), RATE.coins, ctx, BURST.coins + rankCoins.n + refunds);

    // ---- skins and wraps
    const nInv = obj(next.inv), pInv = P ? obj(P.inv) : {};
    const pSkins = obj(pInv.skins), pWraps = obj(pInv.wraps), pOn = obj(pInv.wrapsOn);
    const ts = (v) => num(v, 0, TIME_CAP, 1);
    const rankOk = (id) => !(id in RANK_ITEMS) || peak >= RANK_ITEMS[id];
    const fresh = [];  // [time, apply] for items new since the last save
    const skins = {}, wraps = {}, wrapsOn = {};
    for (const [id, t] of Object.entries(obj(nInv.skins))) {
      if (!(id in SKINS)) continue;
      if (first || id in pSkins) skins[id] = ts(t);
      else if (id in RANK_ITEMS) { if (rankOk(id)) skins[id] = ts(t); }
      else fresh.push([ts(t), () => { skins[id] = ts(t); }]);
    }
    // weapon-wide wraps: rank rewards, and wraps from before they went per weapon
    for (const [id, t] of Object.entries(obj(nInv.wraps))) {
      if (!WRAPS.includes(id)) continue;
      if (first || id in pWraps || (id in RANK_ITEMS && rankOk(id))) wraps[id] = ts(t);
    }
    for (const [w, m] of Object.entries(obj(nInv.wrapsOn))) {
      if (!WEAPONS.includes(w) || !isObj(m)) continue;
      const had = obj(pOn[w]);
      for (const [id, t] of Object.entries(m)) {
        if (!WRAPS.includes(id) || id in RANK_ITEMS) continue;
        const put = () => { (wrapsOn[w] ||= {})[id] = ts(t); };
        if (first || id in had) put();
        else fresh.push([ts(t), put]);
      }
    }
    if (fresh.length) {
      let allow = Infinity;
      if (!first) {
        let used = 0;
        for (const id in consumed) used += consumed[id];
        const spend = Math.max(0, pv("coins", COIN_CAP) - coins + RATE.coins * el + rankCoins.n + refunds);
        allow = used + Math.floor(spend / MIN_PRICE) + 3;
      }
      fresh.sort((a, b) => a[0] - b[0]).slice(0, allow).forEach(([, put]) => put());
    }

    // ---- loadout and equipped cosmetics
    const nl = obj(next.loadout), loadout = {};
    for (const s in SLOTS) loadout[s] = SLOTS[s].includes(nl[s]) ? nl[s] : SLOTS[s][0];
    const equipped = {};
    for (const [w, e] of Object.entries(obj(next.equipped))) {
      if (!WEAPONS.includes(w) || !isObj(e)) continue;
      const skin = typeof e.skin === "string" && SKINS[e.skin] === w ? e.skin : null;
      const wrap = typeof e.wrap === "string" && WRAPS.includes(e.wrap) ? e.wrap : null;
      equipped[w] = { skin, wrap };
    }

    const out = {
      v: int(next.v, 0, 100, 2),
      coins, rp, peak,
      cases,
      inv: { skins, wraps, wrapsOn },
      equipped, loadout, stats,
      lastFree: num(next.lastFree, 0, TIME_CAP, 0),
      savedAt: num(next.savedAt, 0, TIME_CAP, 0),
      _fc: Math.round(credit),
    };
    if (Number.isFinite(next.seq)) out.seq = int(next.seq, 0, 1e12, 0);
    return out;
  },

  // Metrics Alloy events and leaderboards may track, with their physical rates (above).
  events: {
    kills: { perSecond: RATE.kills, burst: BURST.kills },
    wins: { perSecond: RATE.wins, burst: BURST.wins },
    matches: { perSecond: RATE.matches, burst: BURST.matches },
    headshots: { perSecond: RATE.headshots, burst: BURST.headshots },
  },
};
