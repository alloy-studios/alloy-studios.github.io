/**
 * ALLOY ACCOUNTS — server
 *
 * One account for every Alloy Studios game. The browser never reads or writes
 * the database directly (firestore.rules denies all of it). Everything goes
 * through these functions, and they decide what is plausible.
 *
 * What this protects: nobody can store progress, scores or rewards the server
 * did not accept, and event windows run on the server's clock.
 * What it cannot do: stop someone reading game code in DevTools. The per-game
 * validators bound how much reading it is worth.
 *
 * Deployed as its own codebase ("alloy") so deploying it never touches Speed
 * Simulator's getGame / saveProgress functions in the same project, and
 * deploying those never touches these.
 */
"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { validatorFor, Reject } = require("./validators");

admin.initializeApp();
const db = admin.firestore();
const { FieldValue, Timestamp, FieldPath } = admin.firestore;

const REGION = "us-central1";
// maxInstances caps how far a bug or an attack can scale the bill.
const CALL = { region: REGION, enforceAppCheck: true, maxInstances: 10, memory: "256MiB" };

// Events live in the website repo so they can be shown to guests for free and
// added with a git push. The server reads the same file, so what players see
// is exactly what the server enforces.
const EVENTS_URL = "https://alloy-studios.github.io/data/events.json";

const MIN_SAVE_GAP_MS = 4000;
const MIN_PROGRESS_GAP_MS = 3000;
const SHARDS = 10;          // community totals are split so writes never queue on one doc
const TOP_N = 50;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
// Speed Simulator's pre-Alloy saves live in users/{uid}. While its old build is
// live those docs keep changing, so they are mirrored into Alloy every session.
// Set LEGACY_FROZEN = true once the Alloy build of Speed Simulator is live: the
// legacy docs can no longer change, so each player is mirrored one last time and
// then skipped. Never remove the mirroring itself — a player who has not visited
// since the switch still needs their old save carried across.
const LEGACY_FROZEN = true;   // Speed Simulator moved to Alloy on 2026-09-27

// One-off gifts: reward ids granted to a specific player on their next session,
// keyed by the SHA-256 of their trimmed, lower-cased sign-in email so no address
// sits in this public repo. Idempotent — granted once, never duplicated.
const GIFTS = {
  // Speed Simulator's gift account — the SHINOBI chassis (decided by Fatih).
  "1dd9c872d0a9e2fda0e754a8e53d73ef91e8cc975b63d3478838c788d02d4820": { "speed-simulator": ["shinobi"] },
};
const RESERVED = ["admin", "alloy", "moderator", "staff", "official", "support", "system"];

// ---------------------------------------------------------------- helpers ---

function uidOf(req) {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
  return uid;
}

function gameIdOf(id) {
  if (typeof id !== "string" || !/^[a-z0-9-]{2,40}$/.test(id)) {
    throw new HttpsError("invalid-argument", "Unknown game.");
  }
  return id;
}

const playerRef = (uid) => db.collection("players").doc(uid);

function emailHash(email) {
  if (typeof email !== "string" || !email) return "";
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}
const ms = (ts) => (ts && typeof ts.toMillis === "function" ? ts.toMillis() : 0);

// ----------------------------------------------------------------- events ---

let eventsCache = { at: 0, raw: [] };

/** The events file, expanded for this moment: a monthly entry becomes this
 *  month's and last month's copies (see expandMonthly). The file is cached;
 *  the expansion is not, so a new month starts on the dot. */
async function loadEvents() {
  const now = Date.now();
  return (await loadRawEvents()).flatMap((e) => expandMonthly(e, now)).map(normaliseEvent).filter(Boolean);
}

/**
 * "repeat": "monthly" turns one entry into a fresh event every calendar month
 * (UTC), from its startsAt until its endsAt, with the month added to the id:
 * "orbit-dash-best" runs as "orbit-dash-best-2026-12", then "-2027-01"...
 * Last month's copy stays listed so its final board can be shown and claimed.
 * assets/account.js expands it the same way, so games see the same ids.
 */
function expandMonthly(e, now) {
  if (!e || e.repeat !== "monthly") return [e];
  const from = Date.parse(e.startsAt), until = Date.parse(e.endsAt);
  if (!Number.isFinite(from) || !Number.isFinite(until)) return [];
  const d = new Date(now);
  const out = [];
  for (const back of [1, 0]) {
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1);
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back + 1, 1);
    if (end <= from || start >= until) continue;
    const season = new Date(start).toISOString().slice(0, 7);
    out.push({ ...e, id: `${e.id}-${season}`, season,
      startsAt: new Date(Math.max(start, from)).toISOString(), endsAt: new Date(Math.min(end, until)).toISOString() });
  }
  return out;
}

async function loadRawEvents() {
  if (Date.now() - eventsCache.at < 5 * 60 * 1000) return eventsCache.raw;
  try {
    const res = await fetch(EVENTS_URL, { headers: { "Cache-Control": "no-cache" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const json = await res.json();
    eventsCache = { at: Date.now(), raw: Array.isArray(json.events) ? json.events : [] };
  } catch (e) {
    // Keep serving the last good copy; try again in about a minute.
    console.warn("events fetch failed:", e.message);
    eventsCache.at = Date.now() - 4 * 60 * 1000;
  }
  return eventsCache.raw;
}

/** "race" ranks players by their total over the event (most prestiges this
 *  month); "leaderboard" by their single best score; "ladder" by where they
 *  stand now (a ranked mode's RP), which can fall as well as rise. All three
 *  keep a public top. */
const BOARD_TYPES = ["leaderboard", "race", "ladder"];

function normaliseEvent(e) {
  if (!e || typeof e.id !== "string" || !/^[a-z0-9-]{3,60}$/.test(e.id)) return null;
  if (!["personal", "community", ...BOARD_TYPES].includes(e.type)) return null;
  // a ladder follows a save field (feedSaveLadders); games never submit to one
  if (e.type === "ladder" && !String(e.metric || "").startsWith("save:")) return null;
  const start = Date.parse(e.startsAt);
  const end = Date.parse(e.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const tiers = (Array.isArray(e.tiers) ? e.tiers : [])
    .filter((t) => t && Number.isFinite(Number(t.at)) && t.reward && typeof t.reward.id === "string")
    .map((t) => ({
      at: Number(t.at),
      reward: { id: String(t.reward.id).slice(0, 60), label: String(t.reward.label || t.reward.id).slice(0, 80) },
    }));
  return {
    id: e.id,
    gameId: String(e.gameId || ""),
    type: e.type,
    metric: String(e.metric || ""),
    title: String(e.title || "").slice(0, 80),
    season: e.season || null,
    // how the site writes a score (assets/shell.js FORMATS): "e" for Starsong's 1eN, "clutch-rank" for Gold II · 712 RP
    format: typeof e.format === "string" && /^[a-z0-9-]{1,30}$/.test(e.format) ? e.format : null,
    seed: typeof e.seed === "string" ? e.seed : null,   // save field an all-time board starts from (seedAllTime)
    // ladder: the most of a player's starting value it trusts (feedSaveLadders)
    open: Math.max(0, Number(e.open) || 0),
    openFrom: typeof e.openFrom === "string" && /^[a-z0-9-]{3,60}$/.test(e.openFrom) ? e.openFrom : null,
    openPer: Math.max(0, Number(e.openPer) || 0),
    start,
    end,
    claimUntil: end + (Number(e.claimDays) || 7) * 864e5,
    tiers,
  };
}

/** Puts a player's score on a board's top 50. Only touches the shared doc when
 *  it actually changes, so most submissions cost no write to it. */
function putOnBoard(tx, stateRef, st, uid, name, score) {
  const top = (st && st.exists && st.data().top) || [];
  const mineOnBoard = top.find((r) => r.uid === uid);
  const qualifies = top.length < TOP_N || score > top[top.length - 1].score;
  if (!qualifies || (mineOnBoard && score <= mineOnBoard.score)) return;
  const next = top.filter((r) => r.uid !== uid);
  next.push({ uid, name, score });
  next.sort((a, b) => b.score - a.score);
  tx.set(stateRef, { top: next.slice(0, TOP_N) }, { merge: true });
}

/** A ladder's top 50 follows each player down as well as up. */
function setOnBoard(tx, stateRef, st, uid, name, score) {
  const top = (st && st.exists && st.data().top) || [];
  const i = top.findIndex((r) => r.uid === uid);
  if (i < 0 && !(score > 0 && (top.length < TOP_N || score > top[top.length - 1].score))) return;
  if (i >= 0 && top[i].score === score && top[i].name === name) return;
  const next = top.filter((r) => r.uid !== uid);
  if (score > 0) next.push({ uid, name, score });
  next.sort((a, b) => b.score - a.score);
  tx.set(stateRef, { top: next.slice(0, TOP_N) }, { merge: true });
}

function phase(ev, now) {
  if (now < ev.start) return "upcoming";
  if (now < ev.end) return "live";
  if (now < ev.claimUntil) return "claiming";
  return "closed";
}

async function findEvent(id) {
  const ev = (await loadEvents()).find((e) => e.id === id);
  if (!ev) throw new HttpsError("not-found", "No such event.");
  return ev;
}

// ---------------------------------------------------------------- session ---

/**
 * Called once per page load for a signed-in player. Creates their profile on
 * first visit, keeps their Speed Simulator save mirrored into Alloy while that
 * game is mid-migration, and stamps sessionStart — the earliest moment any
 * score this session can have started.
 */
exports.alloySession = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const ref = playerRef(uid);
  const now = Date.now();
  const snap = await ref.get();
  const p = snap.exists ? snap.data() : {};

  const update = { lastSeen: Timestamp.fromMillis(now), sessionStart: Timestamp.fromMillis(now) };
  if (!snap.exists) update.createdAt = Timestamp.fromMillis(now);

  // Keep the Alloy copy of an old Speed Simulator save in step with the legacy
  // doc (not a one-time snapshot), until the game saves through Alloy itself.
  if (!p.speedSimDone) {
    const saveRef = ref.collection("saves").doc("speed-simulator");
    const [legacy, cur] = await Promise.all([db.collection("users").doc(uid).get(), saveRef.get()]);
    const curD = cur.exists ? cur.data() : null;
    const alloyOwned = curD && !curD.migratedFrom;   // written by alloySave: the game has moved
    if (legacy.exists && !alloyOwned) {
      const legacyAt = legacy.data().updatedAt || Timestamp.fromMillis(now);
      if (!curD || ms(legacyAt) > ms(curD.updatedAt)) {
        const data = { ...legacy.data() };
        delete data.updatedAt;
        // Already validated by the old saveProgress function when it was written.
        await saveRef.set({ data, rev: ((curD && curD.rev) || 0) + 1, verified: true, updatedAt: legacyAt, migratedFrom: "users" });
      }
    }
    if (LEGACY_FROZEN || alloyOwned) update.speedSimDone = true;
  }

  const gift = GIFTS[emailHash(req.auth.token && req.auth.token.email)];
  if (gift) {
    for (const [gameId, ids] of Object.entries(gift)) {
      const have = ((p.rewards || {})[gameId]) || [];
      const missing = ids.filter((id) => !have.includes(id));
      if (missing.length) {
        update.rewards = update.rewards || {};
        update.rewards[gameId] = FieldValue.arrayUnion(...missing);
      }
    }
  }

  try { if (await seedAllTime(uid, p, now)) update.boardsSeeded = SEED_VERSION; }
  catch (e) { console.warn("all-time seeding failed:", e.message); }

  await ref.set(update, { merge: true });
  return { uid, name: p.name || null, serverTime: now };
});

/**
 * All-time boards include what players did before leaderboards existed. The
 * first visit after a board is added fills that player's all-time boards from
 * their stored saves: each board's "seed" field (prestiges, best, stats.wins).
 * Only accounts made before BOARDS_SINCE are seeded: their first save predates
 * any reason to forge one, and every save since was witnessed. Only fields the
 * game's validator rate-limits are used as seeds (tools/boards.ps1). Seeding
 * never lowers anything, so running it again is harmless.
 * Bump SEED_VERSION whenever tools/boards.ps1 gains a board with a seed.
 */
const BOARDS_SINCE = Date.parse("2026-12-01T00:00:00Z");
const SEED_VERSION = 1;

/**
 * Seeds every existing player, not just the ones who come back: walks the
 * players collection 100 at a time, remembering where it got to in
 * meta/boardSeeding, until everyone is done for this SEED_VERSION. After that
 * each run is one read. A player with no name yet is passed over here and
 * seeded by alloySession once they choose one.
 */
exports.alloySeedBoards = onSchedule(
  { schedule: "every 10 minutes", region: REGION, maxInstances: 1, timeoutSeconds: 300 },
  async () => {
    const metaRef = db.collection("meta").doc("boardSeeding");
    const meta = (await metaRef.get()).data() || {};
    if (meta.version === SEED_VERSION && meta.done) return;
    let cursor = meta.version === SEED_VERSION ? meta.cursor || null : null;
    const stopAt = Date.now() + 240 * 1000;
    while (Date.now() < stopAt) {
      let q = db.collection("players").orderBy(FieldPath.documentId()).limit(100);
      if (cursor) q = q.startAfter(cursor);
      const page = await q.get();
      if (page.empty) { await metaRef.set({ version: SEED_VERSION, done: true, cursor: null }); return; }
      for (const d of page.docs) {
        try {
          if (await seedAllTime(d.id, d.data(), Date.now())) await d.ref.set({ boardsSeeded: SEED_VERSION }, { merge: true });
        } catch (e) { console.warn("seeding", d.id, "failed:", e.message); }
        cursor = d.id;
      }
      await metaRef.set({ version: SEED_VERSION, done: false, cursor });
    }
  });

/** Returns true once this player is done (seeded, or nothing to seed). */
async function seedAllTime(uid, p, now) {
  if ((p.boardsSeeded || 0) >= SEED_VERSION) return false;
  if (!p.name) return false;                              // boards show names: wait until they pick one
  const created = ms(p.createdAt);
  if (!created || created >= BOARDS_SINCE) return true;
  const boards = (await loadEvents())
    .filter((e) => e.seed && !e.season && (e.type === "race" || e.type === "leaderboard") && phase(e, now) === "live");
  if (!boards.length) return true;

  const saves = {};
  (await playerRef(uid).collection("saves").get()).forEach((d) => { saves[d.id] = d.data().data; });
  const todo = boards
    .map((ev) => ({ ev, value: Number(fieldOf(saves[ev.gameId], ev.seed)) }))
    .filter((t) => Number.isFinite(t.value) && t.value >= 1);
  if (!todo.length) return true;

  await db.runTransaction(async (tx) => {
    const mineRefs = todo.map((t) => playerRef(uid).collection("events").doc(t.ev.id));
    const stateRefs = todo.map((t) => db.collection("eventstate").doc(t.ev.id));
    const snaps = await tx.getAll(...mineRefs, ...stateRefs);
    todo.forEach((t, i) => {
      const mine = snaps[i].exists ? snaps[i].data() : {};
      const key = t.ev.type === "race" ? "progress" : "best";
      const value = Math.max(mine[key] || 0, t.ev.type === "race" ? t.value : Math.floor(t.value));
      tx.set(mineRefs[i], { [key]: value }, { merge: true });
      putOnBoard(tx, stateRefs[i], snaps[todo.length + i], uid, p.name, Math.floor(value));
    });
  });
  return true;
}

/** Public player name: 3-16 letters, digits or _, unique, never a real name. */
exports.alloySetName = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const name = String((req.data || {}).name || "").trim();
  if (!NAME_RE.test(name)) {
    throw new HttpsError("invalid-argument", "Names are 3-16 letters, numbers or _.");
  }
  const key = name.toLowerCase();
  if (RESERVED.some((r) => key.includes(r))) {
    throw new HttpsError("invalid-argument", "That name is reserved.");
  }

  await db.runTransaction(async (tx) => {
    const nameRef = db.collection("names").doc(key);
    const [taken, me] = await Promise.all([tx.get(nameRef), tx.get(playerRef(uid))]);
    if (taken.exists && taken.data().uid !== uid) {
      throw new HttpsError("already-exists", "That name is taken.");
    }
    const old = me.exists && me.data().name;
    if (old && old.toLowerCase() !== key) tx.delete(db.collection("names").doc(old.toLowerCase()));
    tx.set(nameRef, { uid });
    tx.set(playerRef(uid), { name }, { merge: true });
  });
  return { name };
});

// ------------------------------------------------------------------ saves ---

exports.alloyLoad = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const gameId = gameIdOf((req.data || {}).gameId);
  const [s, p] = await Promise.all([
    playerRef(uid).collection("saves").doc(gameId).get(),
    playerRef(uid).get(),
  ]);
  const rewards = ((p.exists && p.data().rewards) || {})[gameId] || [];
  if (!s.exists) return { data: null, rewards };
  const d = s.data();
  return { data: d.data, rev: d.rev || 0, verified: !!d.verified, rewards };
});

/**
 * The only way anything reaches a player's save. The game proposes; its
 * validator decides; the cleaned result is stored and sent back so the game
 * can adopt any correction.
 */
exports.alloySave = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const gameId = gameIdOf((req.data || {}).gameId);
  const data = (req.data || {}).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpsError("invalid-argument", "A save must be an object.");
  }
  const v = validatorFor(gameId);
  const bytes = Buffer.byteLength(JSON.stringify(data), "utf8");
  if (bytes > v.maxBytes) throw new HttpsError("invalid-argument", `Save too large (${bytes} bytes).`);

  const ref = playerRef(uid).collection("saves").doc(gameId);
  const now = Date.now();

  const result = await db.runTransaction(async (tx) => {
    const [s, p] = await Promise.all([tx.get(ref), tx.get(playerRef(uid))]);
    const prev = s.exists ? s.data() : null;
    const last = prev ? ms(prev.updatedAt) : 0;
    if (prev && !prev.migratedFrom && now - last < MIN_SAVE_GAP_MS) {
      throw new HttpsError("resource-exhausted", "Saving too often.");
    }
    // A save copied in from a legacy system was never part of a chain of saves
    // this server witnessed, and may be months stale. Comparing against it would
    // clamp an honest player back to it — or, with a hard jump check, reject
    // every save they ever make, since a rejected save never replaces it. So the
    // game's first native save is treated as a first save: absolute caps only.
    const witnessed = prev && !prev.migratedFrom ? prev : null;
    const ctx = {
      now,
      first: !witnessed,
      elapsedSec: witnessed ? (now - last) / 1000 : 0,
      rewards: ((p.exists && p.data().rewards) || {})[gameId] || [],
    };

    let clean;
    try {
      clean = v.clean(witnessed ? witnessed.data : null, data, ctx);
    } catch (e) {
      if (e instanceof Reject) throw new HttpsError("invalid-argument", e.message);
      throw e;
    }

    const rev = ((prev && prev.rev) || 0) + 1;
    tx.set(ref, { data: clean, rev, verified: !v.generic, updatedAt: Timestamp.fromMillis(now) });
    return { ok: true, data: clean, rev, before: witnessed ? witnessed.data : null };
  });

  const { before, ...reply } = result;
  if (before && !v.generic) {
    // A board must never cost a player their save, so its failure is only logged.
    try { await feedSaveRaces(uid, gameId, before, reply.data, now); }
    catch (e) { console.warn("save races failed:", gameId, e.message); }
    try { await feedSaveLadders(uid, gameId, before, reply.data, now); }
    catch (e) { console.warn("save ladders failed:", gameId, e.message); }
  }
  return reply;
});

/**
 * Races on a save field ("metric": "save:stats.wins") count what the server saw
 * a player gain between two accepted saves. The validator has already
 * rate-limited that gain, and only a witnessed save counts: a first save (or
 * one copied from a legacy system) is progress the server never saw being made,
 * so it adds nothing. Falls (a spend, a New Game) are ignored, not subtracted.
 * Games never submit these; alloyProgress refuses them (no such validator metric).
 */
const fieldOf = (obj, path) => path.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);

async function feedSaveRaces(uid, gameId, before, after, now) {
  const gains = (await loadEvents())
    .filter((e) => e.gameId === gameId && e.type === "race" && e.metric.startsWith("save:") && phase(e, now) === "live")
    .map((ev) => {
      const path = ev.metric.slice(5);
      const a = Number(fieldOf(before, path)), b = Number(fieldOf(after, path));
      return { ev, gain: Number.isFinite(a) && Number.isFinite(b) ? b - a : 0 };
    })
    .filter((g) => g.gain > 0);
  if (!gains.length) return;

  await db.runTransaction(async (tx) => {
    const mineRefs = gains.map((g) => playerRef(uid).collection("events").doc(g.ev.id));
    const stateRefs = gains.map((g) => db.collection("eventstate").doc(g.ev.id));
    const snaps = await tx.getAll(playerRef(uid), ...mineRefs, ...stateRefs);
    const p = snaps[0], mines = snaps.slice(1, 1 + gains.length), states = snaps.slice(1 + gains.length);
    const name = p.exists && p.data().name;
    gains.forEach((g, i) => {
      const progress = ((mines[i].exists && mines[i].data().progress) || 0) + g.gain;
      tx.set(mineRefs[i], { progress, lastAt: Timestamp.fromMillis(now) }, { merge: true });
      if (name) putOnBoard(tx, stateRefs[i], states[i], uid, name, Math.floor(progress));
    });
  });
}

/**
 * Ladders ("type": "ladder", "metric": "save:rp") rank players by where they
 * stand now, so they follow the field down as well as up. The server trusts
 * only what it watched change: a player's ladder value starts from the field's
 * value at that point, but at most the board's "open" (a first save is checked
 * against absolute caps only, so anything above that could have been typed
 * in), or "openPer" times their total on the "openFrom" board if that is more
 * (Clutch: 34 RP, the most a win pays, for every win the old Most matches won
 * race counted), then moves by each change between two accepted saves. It never shows
 * more than the save itself holds. There is one value per game and field
 * (players/{uid}/ladders/{gameId}), shared by the monthly and all-time boards,
 * so a new month starts everyone where they really stand. Only a change puts a
 * player on a board, so a ladder fills as people finish ranked matches.
 */
async function feedSaveLadders(uid, gameId, before, after, now) {
  const changes = (await loadEvents())
    .filter((e) => e.gameId === gameId && e.type === "ladder" && phase(e, now) === "live")
    .map((ev) => {
      const path = ev.metric.slice(5);
      return { ev, key: path.replace(/\./g, "_"), a: Number(fieldOf(before, path)), b: Number(fieldOf(after, path)) };
    })
    .filter((c) => Number.isFinite(c.a) && Number.isFinite(c.b) && c.a !== c.b);
  if (!changes.length) return;

  const trustRef = playerRef(uid).collection("ladders").doc(gameId);
  await db.runTransaction(async (tx) => {
    const mineRefs = changes.map((c) => playerRef(uid).collection("events").doc(c.ev.id));
    const stateRefs = changes.map((c) => db.collection("eventstate").doc(c.ev.id));
    const snaps = await tx.getAll(playerRef(uid), trustRef, ...stateRefs);
    const name = snaps[0].exists && snaps[0].data().name;
    const had = snaps[1].exists ? snaps[1].data() : {};
    const states = snaps.slice(2);
    const openOf = {};   // ladder id -> the most of a first-seen value to believe
    for (const c of changes) {
      if (Number.isFinite(had[c.key])) continue;
      let open = c.ev.open;
      if (c.ev.openFrom && c.ev.openPer) {
        const s = await tx.get(playerRef(uid).collection("events").doc(c.ev.openFrom));
        open = Math.max(open, c.ev.openPer * ((s.exists && s.data().progress) || 0));
      }
      openOf[c.ev.id] = open;
    }
    const trust = {};
    changes.forEach((c, i) => {
      if (!(c.key in trust)) {
        const from = Number.isFinite(had[c.key]) ? had[c.key] : Math.min(c.a, openOf[c.ev.id]);
        trust[c.key] = Math.floor(Math.max(0, Math.min(c.b, from + (c.b - c.a))));
      }
      const value = trust[c.key];
      tx.set(mineRefs[i], { value, lastAt: Timestamp.fromMillis(now) }, { merge: true });
      if (name) setOnBoard(tx, stateRefs[i], states[i], uid, name, value);
    });
    tx.set(trustRef, trust, { merge: true });
  });
}

// ----------------------------------------------------------------- events ---

/** Live state for events: community totals, leaderboard tops, my progress. */
exports.alloyEvents = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const now = Date.now();
  const gameId = (req.data || {}).gameId;
  const list = (await loadEvents()).filter((e) => {
    const ph = phase(e, now);
    return (ph === "live" || ph === "claiming") && (!gameId || e.gameId === gameId);
  });

  const out = await Promise.all(list.map(async (ev) => {
    const [state, mine] = await Promise.all([
      ev.type === "personal" ? null : db.collection("eventstate").doc(ev.id).get(),
      playerRef(uid).collection("events").doc(ev.id).get(),
    ]);
    const st = state && state.exists ? state.data() : {};
    const my = mine.exists ? mine.data() : {};
    return {
      id: ev.id,
      phase: phase(ev, now),
      total: st.total || 0,
      top: (st.top || []).slice(0, 10).map((r) => ({ name: r.name, score: r.score })),
      progress: my.progress || 0,
      best: my.best || 0,
      value: my.value || 0,
      claimed: my.claimed || [],
    };
  }));
  return { serverTime: now, events: out };
});

/**
 * Public leaderboards, for guests too: the top 25 of every board that is live
 * or just finished, and (signed in) where I stand. Each board is one document,
 * kept for a minute per instance, so a busy leaderboards page costs a handful
 * of reads rather than one per visitor.
 */
const boardCache = new Map();   // eventId -> { at, top }
const BOARD_TTL_MS = 60 * 1000;

exports.alloyBoards = onCall(CALL, async (req) => {
  const now = Date.now();
  const gameId = (req.data || {}).gameId;
  const uid = req.auth && req.auth.uid;
  const list = (await loadEvents()).filter((e) => {
    const ph = phase(e, now);
    return BOARD_TYPES.includes(e.type) && (ph === "live" || ph === "claiming") && (!gameId || e.gameId === gameId);
  });
  if (!list.length) return { serverTime: now, boards: [] };

  const stale = list.filter((e) => !(boardCache.has(e.id) && now - boardCache.get(e.id).at < BOARD_TTL_MS));
  if (stale.length) {
    const snaps = await db.getAll(...stale.map((e) => db.collection("eventstate").doc(e.id)));
    snaps.forEach((s, i) => boardCache.set(stale[i].id, { at: now, top: (s.exists && s.data().top) || [] }));
  }
  const mine = {};
  if (uid) {
    const snaps = await db.getAll(...list.map((e) => playerRef(uid).collection("events").doc(e.id)));
    snaps.forEach((s, i) => { if (s.exists) mine[list[i].id] = s.data(); });
  }

  return {
    serverTime: now,
    boards: list.map((e) => {
      const top = boardCache.get(e.id).top;
      const board = {
        id: e.id, gameId: e.gameId, type: e.type, metric: e.metric, title: e.title, season: e.season, format: e.format,
        phase: phase(e, now), endsAt: e.end,
        top: top.slice(0, 25).map((r) => ({ name: r.name, score: r.score })),
      };
      if (uid) {
        const m = mine[e.id] || {};
        board.mine = {
          score: e.type === "race" ? Math.floor(m.progress || 0) : e.type === "ladder" ? (m.value || 0) : (m.best || 0),
          rank: top.findIndex((r) => r.uid === uid) + 1,   // 0: not in the top 50
        };
      }
      return board;
    }),
  };
});

/**
 * Event progress. For personal and community events `amount` is an increment;
 * for leaderboards it is a run's score. Either way it is checked against the
 * game's physical rate for that metric over real server time since this
 * player's last submission (or since their session began).
 */
exports.alloyProgress = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const amount = Number((req.data || {}).amount);
  const ev = await findEvent((req.data || {}).eventId);
  const now = Date.now();

  if (phase(ev, now) !== "live") throw new HttpsError("failed-precondition", "That event is not running.");
  const rule = (validatorFor(ev.gameId).events || {})[ev.metric];
  if (!rule) throw new HttpsError("failed-precondition", "This event has no verified metric yet.");
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpsError("invalid-argument", "Bad amount.");

  const mineRef = playerRef(uid).collection("events").doc(ev.id);
  const stateRef = db.collection("eventstate").doc(ev.id);

  const result = await db.runTransaction(async (tx) => {
    const reads = [tx.get(mineRef), tx.get(playerRef(uid))];
    if (BOARD_TYPES.includes(ev.type)) reads.push(tx.get(stateRef));
    const [m, p, st] = await Promise.all(reads);
    const mine = m.exists ? m.data() : {};
    const pd = p.exists ? p.data() : {};

    const lastAt = ms(mine.lastAt);
    if (now - lastAt < MIN_PROGRESS_GAP_MS) throw new HttpsError("resource-exhausted", "Too fast.");
    const since = Math.max(lastAt, pd.sessionStart ? ms(pd.sessionStart) : now, ev.start);
    const cap = (rule.perSecond * Math.max(0, now - since)) / 1000 + (rule.burst || 0);

    if (ev.type === "leaderboard") {
      if (!pd.name) throw new HttpsError("failed-precondition", "Choose a player name to enter leaderboards.");
      if (amount > cap) throw new HttpsError("invalid-argument", "Score rejected as implausible.");
      const score = Math.floor(amount);
      const best = Math.max(mine.best || 0, score);
      tx.set(mineRef, { best, lastAt: Timestamp.fromMillis(now) }, { merge: true });
      putOnBoard(tx, stateRef, st, uid, pd.name, best);
      return { best };
    }

    // Clamp rather than reject: an autoclicker earns the human maximum, not zero,
    // and an honest player whose rate was mis-tuned loses a sliver, not a session.
    const accepted = Math.min(amount, cap);
    const progress = (mine.progress || 0) + accepted;
    tx.set(mineRef, { progress, lastAt: Timestamp.fromMillis(now) }, { merge: true });
    // A race counts for everyone, but only a named player shows on its board.
    if (ev.type === "race" && pd.name) putOnBoard(tx, stateRef, st, uid, pd.name, Math.floor(progress));
    return { progress, accepted };
  });

  if (ev.type === "community" && result.accepted > 0) {
    const shard = String(Math.floor(Math.random() * SHARDS));
    await db.collection("eventstate").doc(ev.id).collection("shards").doc(shard)
      .set({ n: FieldValue.increment(result.accepted) }, { merge: true });
  }
  return result;
});

/** Claim a reward tier. The server records it; games honour it via alloyLoad. */
exports.alloyClaim = onCall(CALL, async (req) => {
  const uid = uidOf(req);
  const ev = await findEvent((req.data || {}).eventId);
  const i = Number((req.data || {}).tier);
  const now = Date.now();
  const ph = phase(ev, now);
  if (ph !== "live" && ph !== "claiming") throw new HttpsError("failed-precondition", "Rewards for this event have closed.");
  const tier = Number.isInteger(i) ? ev.tiers[i] : null;
  if (!tier) throw new HttpsError("invalid-argument", "No such reward.");

  const mineRef = playerRef(uid).collection("events").doc(ev.id);
  return db.runTransaction(async (tx) => {
    const reads = [tx.get(mineRef)];
    if (ev.type === "community") reads.push(tx.get(db.collection("eventstate").doc(ev.id)));
    const [m, st] = await Promise.all(reads);
    const mine = m.exists ? m.data() : {};
    if ((mine.claimed || []).includes(i)) return { reward: tier.reward, already: true };

    const value = ev.type === "personal" || ev.type === "race" ? (mine.progress || 0)
      : ev.type === "leaderboard" ? (mine.best || 0)
      : ev.type === "ladder" ? (mine.value || 0)
      : ((st && st.exists && st.data().total) || 0);
    if (ev.type === "community" && !(mine.progress > 0)) {
      throw new HttpsError("failed-precondition", "Contribute to the event to claim its rewards.");
    }
    if (value < tier.at) throw new HttpsError("failed-precondition", "Not unlocked yet.");

    tx.set(mineRef, { claimed: FieldValue.arrayUnion(i) }, { merge: true });
    tx.set(playerRef(uid), { rewards: { [ev.gameId]: FieldValue.arrayUnion(tier.reward.id) } }, { merge: true });
    return { reward: tier.reward };
  });
});

/**
 * Sums community-event shards into one total every 10 minutes, so showing a
 * total costs one read instead of ten. Does nothing (and reads nothing) while
 * no community event is running.
 */
exports.alloyRollup = onSchedule({ schedule: "every 10 minutes", region: REGION, maxInstances: 1 }, async () => {
  const now = Date.now();
  const live = (await loadEvents()).filter((e) => e.type === "community" && now >= e.start && now < e.end + 30 * 60 * 1000);
  for (const ev of live) {
    const shards = await db.collection("eventstate").doc(ev.id).collection("shards").get();
    let total = 0;
    shards.forEach((d) => { total += d.data().n || 0; });
    await db.collection("eventstate").doc(ev.id).set({ total, updatedAt: Timestamp.fromMillis(now) }, { merge: true });
  }
});
