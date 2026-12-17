/* ===========================================================
   Alloy Games - shared shell script
   Loaded by every page. Two responsibilities:
     1. Build the header (logo + search) that every page shares.
     2. Render whichever page it is on, from data/games.json.
   =========================================================== */

/* Other sites sometimes show this whole page inside a frame of their own,
   wrapped in their ads. GitHub Pages can't send the header that forbids that,
   and browsers no longer let a framed page redirect the window by itself — so
   instead the page is replaced with a button that takes the player to the real
   site. The click is what browsers allow to escape the frame. */
const FRAMED_BY_STRANGER = (() => {
  if (window.top === window.self) return false;
  try { return window.top.location.hostname !== location.hostname; }
  catch (_) { return true; }            // can't read the parent: someone else's page
})();

const Alloy = (() => {
  const DATA_URL = '/data/games.json';

  let state = { site: {}, games: [] };

  /* ---------- helpers ---------- */

  // Deterministic colour per game so games without a thumbnail still look
  // distinct and never change between page loads.
  function hueOf(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
    return h;
  }

  function artStyle(game) {
    if (game.accent) {
      return `background:linear-gradient(135deg, ${game.accent}, ${shade(game.accent, -55)})`;
    }
    const h = hueOf(game.id);
    return `background:linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 45) % 360} 72% 32%))`;
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16, (n >> 8) & 255, n & 255]
      .map(v => Math.max(0, Math.min(255, v + amt)));
    return `rgb(${c.join(',')})`;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, m => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
    ));
  }

  function initials(title) {
    const w = title.trim().split(/\s+/);
    return (w.length > 1 ? w[0][0] + w[1][0] : title.slice(0, 2)).toUpperCase();
  }

  // `extra` is markup laid over the art (a card's badge and play button).
  function artHTML(game, extra = '') {
    if (game.thumb) {
      // The colour tile sits behind the image, so a card is never an empty
      // box while its lazy-loaded thumbnail is still on the way.
      return `<div class="art" style="${artStyle(game)}"><img src="${esc(game.thumb)}" alt="" loading="lazy">${extra}</div>`;
    }
    return `<div class="art" style="${artStyle(game)}">
      <div class="mono">${esc(initials(game.title))}</div>${extra}
    </div>`;
  }

  /* "New" for 30 days after a game is added, then "Updated" for 14 days
     after each new build (its rev stamp, YYYYMMDD-HHMM). */
  const DAY = 864e5;
  const revTime = g => {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(g.rev || '');
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : 0;
  };
  function badgeOf(game) {
    const now = Date.now();
    if (now - (Date.parse(game.added || '') || 0) < 30 * DAY) return 'new';
    if (now - revTime(game) < 14 * DAY) return 'upd';
    return '';
  }

  /* A "status" in games.json warns players everywhere the game shows up:
     its card sticker (in place of New / Updated) and a note on its page. */
  const STATUS = {
    bugged:    { cls: 'bug', label: 'Bugged', note: 'has known bugs that we are fixing. It may not play properly until then.' },
    replacing: { cls: 'old', label: 'Being replaced', note: 'is being replaced. You can keep playing it until its replacement is out.' }
  };
  const statusOf = g => STATUS[g && g.status] || null;

  const PLAY = '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>';

  function cardHTML(game) {
    const st = statusOf(game), badge = badgeOf(game);
    const tag = st ? `<span class="badge ${st.cls}">${st.label}</span>`
      : badge ? `<span class="badge ${badge}">${badge === 'new' ? 'New' : 'Updated'}</span>` : '';
    return `<a class="card" href="/${esc(game.id)}/">
      ${artHTML(game, tag + PLAY)}
      <div class="meta">
        <h3>${esc(game.title)}</h3>
        <p>${esc(game.tagline || (game.tags || []).join(', '))}</p>
      </div>
    </a>`;
  }

  /* ---------- leaderboards (the /leaderboards/ page and every game page) ---------- */

  const fmt = n => Math.floor(Number(n) || 0).toLocaleString('en-US');

  // "2026-12" -> "December 2026"; no season means an all-time board.
  function seasonName(season) {
    if (!season) return 'All time';
    const [y, m] = season.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }

  /* How a board writes its scores: its "format" in data/events.json. */
  const CLUTCH_TIERS = [['Bronze', '#d08a55'], ['Silver', '#c4cedc'], ['Gold', '#ffc93c'],
    ['Platinum', '#4fe3c8'], ['Diamond', '#79a8ff'], ['Obsidian', '#a070ff']];
  const FORMATS = {
    // a power of ten: 1e2,590. Past a trillion zeros it is shortened the way Starsong does it (e5.80e15)
    e: v => {
      const n = Number(v) || 0;
      if (n < 1e12) return '1e' + fmt(n);
      const x = Math.floor(Math.log10(n));
      return `e${(n / Math.pow(10, x)).toFixed(2)}e${x}`;
    },
    // Clutch RP with the rank it buys: 100 RP a division, Apex from 1,800 (Clutch web/src/01_data.js)
    'clutch-rank': v => {
      const i = Math.min(18, Math.floor(Math.max(0, Number(v) || 0) / 100));
      const [name, color] = i >= 18 ? ['Apex', '#ff3d6e'] : CLUTCH_TIERS[Math.floor(i / 3)];
      return `<b class="tier" style="color:${color}">${i >= 18 ? name : `${name} ${['I', 'II', 'III'][i % 3]}`}</b> ${fmt(v)} RP`;
    }
  };

  /* One board from AlloyAccount.boards(). `rows` is how many places to show;
     the player's own row is lit using mine.rank. */
  function boardHTML(b, rows = 10) {
    const me = b.mine && b.mine.rank;
    const show = FORMATS[b.format] || fmt;
    const list = b.top.slice(0, rows).map((r, i) => `
      <li class="${i + 1 === me ? 'me' : ''}"><span class="rk">${i + 1}</span>
        <span class="nm">${esc(r.name)}</span><span class="sc">${show(r.score)}</span></li>`).join('');
    let foot;
    const user = window.AlloyAccount && window.AlloyAccount.user();
    if (!user) foot = `<button type="button" class="board-cta" data-board="signin">Sign in</button> to get on the board.`;
    else if (!user.name) foot = `<button type="button" class="board-cta" data-board="name">Choose a player name</button> to get on the board.`;
    else if (!b.mine || !(b.mine.score > 0)) foot = b.phase === 'live' ? 'Play to get on the board.' : 'You didn’t place this time.';
    else if (me > rows) foot = `You: <b>#${me}</b> &middot; ${show(b.mine.score)}`;
    else if (!me) foot = `You: ${show(b.mine.score)} &middot; not in the top 50 yet`;
    else foot = '';
    return `<div class="board">
      <div class="board-head">
        <span class="board-title">${esc(b.title || 'Leaderboard')}</span>
        <span class="board-when">${esc(seasonName(b.season))}${b.phase === 'claiming' ? ' &middot; final' : ''}</span>
      </div>
      ${list ? `<ol class="board-list">${list}</ol>` : '<p class="board-empty">No scores yet. Be the first.</p>'}
      ${foot ? `<p class="board-me">${foot}</p>` : ''}
    </div>`;
  }

  // The sign-in / name buttons inside boards.
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-board]');
    if (!b || !window.AlloyAccount) return;
    if (b.dataset.board === 'signin') window.AlloyAccount.signIn();
    else window.AlloyAccount.chooseName();
  });

  // Ignore spaces, hyphens and case, so "orbitdash", "orbit-dash" and
  // "Orbit Dash" all find the same game.
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function score(game, q) {
    const t = norm(game.title);
    const hay = norm([game.title, game.id, game.tagline, (game.tags || []).join(' ')].join(' '));
    if (t === q) return 100;
    if (t.startsWith(q)) return 80;
    if (t.includes(q)) return 60;
    if (hay.includes(q)) return 30;
    return 0;
  }

  function search(q) {
    q = norm(q);
    if (!q) return [];
    return state.games
      .map(g => ({ g, s: score(g, q) }))
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s || a.g.title.localeCompare(b.g.title))
      .map(x => x.g);
  }

  /* ---------- shared header ---------- */

  const LOGO = '<img src="/assets/brand/logo-sm.webp" alt="" width="128" height="128">';

  function renderHeader() {
    const el = document.createElement('header');
    el.className = 'site-header';
    el.innerHTML = `
      <a class="brand" href="/" aria-label="Alloy Games home">
        ${LOGO}<span><b>Alloy</b> Games</span>
      </a>
      <div class="search-wrap">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input class="search" type="search" placeholder="Search games..."
               autocomplete="off" spellcheck="false" aria-label="Search games">
        <kbd class="kbd-hint">/</kbd>
        <div class="suggest" role="listbox"></div>
      </div>
      <div class="header-spacer"></div>
      <nav class="header-nav">
        <a class="header-link" href="/">Home</a>
        <a class="header-link" href="/all/">All games</a>
        <a class="header-link" href="/leaderboards/">Leaderboards</a>
      </nav>
      <div class="acct" id="acct"></div>`;

    // Mark the tab you are on. Every game page counts as neither.
    const path = location.pathname.replace(/index\.html$/, '');
    for (const link of el.querySelectorAll('.header-nav a')) {
      if (link.getAttribute('href') === path) link.classList.add('on');
    }

    document.body.prepend(el);
    wireSearch(el);
    // account.js (loaded before this file) owns the sign-in button
    if (window.AlloyAccount) window.AlloyAccount._mount(el.querySelector('#acct'));
  }

  function wireSearch(header) {
    const input = header.querySelector('.search');
    const box = header.querySelector('.suggest');
    let results = [], active = -1;

    const paint = () => {
      box.innerHTML = results.slice(0, 7).map((g, i) => `
        <a href="/${esc(g.id)}/" class="${i === active ? 'active' : ''}">
          <span class="sq" style="${artStyle(g)}">${esc(initials(g.title))}</span>
          <span>${esc(g.title)}</span>
          <span class="st">${esc((g.tags || [])[0] || 'game')}</span>
        </a>`).join('');
    };

    input.addEventListener('input', () => {
      results = search(input.value);
      active = -1;
      paint();
    });

    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!results.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
        paint();
      } else if (e.key === 'Enter') {
        const pick = results[active >= 0 ? active : 0];
        if (pick) location.href = '/' + pick.id + '/';
      } else if (e.key === 'Escape') {
        input.value = ''; results = []; paint(); input.blur();
      }
    });

    document.addEventListener('click', e => {
      if (!header.contains(e.target)) { results = []; paint(); }
    });

    // "/" focuses search from anywhere on the page
    document.addEventListener('keydown', e => {
      if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
        e.preventDefault(); input.focus();
      }
    });
  }

  function renderFooter() {
    const f = document.createElement('footer');
    f.className = 'site-footer';
    f.innerHTML = `${LOGO}<span>&copy; ${new Date().getFullYear()} ${esc(state.site.name || 'Alloy Games')}</span>
      <span>&middot;</span><a href="/">Home</a>
      <span>&middot;</span><a href="/all/">All games</a>
      <span>&middot;</span><a href="/leaderboards/">Leaderboards</a>`;
    document.body.appendChild(f);
  }

  /* ---------- motion ---------- */

  const MOTION = !matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Sections fade up the first time they scroll into view. Only what the
  // page rendered at boot takes part; anything painted later (a filter on
  // /all/) just appears. The CSS hides nothing unless html.motion is set.
  function revealOnScroll() {
    if (!MOTION || !('IntersectionObserver' in window)) return;
    const els = document.querySelectorAll(
      'main .section-head, main .prose, main .hero, main .timeline li, main .contact-body, main .post, main .about, main .grid > .card');
    if (!els.length) return;
    document.documentElement.classList.add('motion');
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('in');
        io.unobserve(e.target);
      }
    }, { rootMargin: '0px 0px -40px 0px', threshold: 0.08 });
    els.forEach(el => {
      // Stagger siblings a little: cards in a row, steps in the timeline.
      const sibs = el.parentElement ? [...el.parentElement.children] : [];
      const i = sibs.indexOf(el);
      if (el.matches('.card, .timeline li')) el.style.setProperty('--d', (i % 6) * 0.06 + 's');
      el.classList.add('reveal');
      io.observe(el);
    });
  }

  // A soft light follows the cursor over cards (see .card::after in the CSS).
  function cursorLight() {
    if (!matchMedia('(hover: hover)').matches) return;
    let raf = 0, ev = null;
    document.addEventListener('pointermove', e => {
      ev = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = ev.target.closest && ev.target.closest('.card, .hero');
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', (ev.clientX - r.left) + 'px');
        el.style.setProperty('--my', (ev.clientY - r.top) + 'px');
      });
    }, { passive: true });
  }

  /* ---------- boot ---------- */

  function framedNotice() {
    document.body.innerHTML = `
      <main class="framed">
        <div>
          <h1>You're playing on someone else's site</h1>
          <p>Alloy Games are free, and they live at alloy-studios.github.io.
             This page has been embedded somewhere else, probably to show you their ads.</p>
          <a class="btn" href="${esc(location.href)}" target="_top" rel="noopener">Play at alloy-studios.github.io</a>
        </div>
      </main>`;
  }

  async function boot(render) {
    if (FRAMED_BY_STRANGER) {
      try { window.top.location.replace(location.href); } catch (_) {}   // works in some browsers
      framedNotice();
      return;
    }
    renderHeader();
    try {
      const res = await fetch(DATA_URL, { cache: 'no-cache' });
      state = await res.json();
    } catch (err) {
      console.error('Could not load games.json', err);
      state = { site: {}, games: [] };
    }
    state.games = state.games || [];
    await render(state);
    renderFooter();
    revealOnScroll();
    cursorLight();
  }

  return { boot, cardHTML, artHTML, artStyle, esc, initials, search, boardHTML, seasonName, fmt, revTime, badgeOf, statusOf, PLAY, get state() { return state; } };
})();
