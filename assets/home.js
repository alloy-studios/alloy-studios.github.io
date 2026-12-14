/* The front page is the arcade: a featured game and what was just updated,
   rows of games by kind, the leaderboards, then news, what's next and who
   makes them. The full library lives on /all/. Copy comes from site.* in
   games.json. */

const NEWS_URL = '/data/news.json';

// Front-page rows: a heading, the tags that put a game in it, and the tag
// /all/ filters by for "See all".
const ROWS = [
  { title: 'Action',             tags: ['action', 'fighting', 'shooter', 'roguelite', 'roguelike'], link: 'action' },
  { title: 'Idle & incremental', tags: ['idle', 'incremental'],                         link: 'idle' },
  { title: 'Arcade',             tags: ['arcade', 'one-button', 'score-attack'],        link: 'arcade' },
  { title: 'RPG & adventure',    tags: ['rpg', 'adventure', 'open-world'],              link: 'rpg' },
  { title: 'Sim & sandbox',      tags: ['simulation', 'management', 'sandbox'],         link: 'simulation' },
];

const TROPHY = '<svg viewBox="0 0 24 24"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>';
// Only the newest few posts show; the rest sit behind a button so the front
// page doesn't grow with every update.
const NEWS_SHOWN = 4;

function newsHTML(posts, games) {
  if (!posts.length) return '';
  const byId = Object.fromEntries(games.map(g => [g.id, g]));

  const postHTML = p => {
    const g = p.game ? byId[p.game] : null;
    const when = new Date(p.date + 'T00:00:00');
    const stamp = isNaN(when) ? p.date : when.toLocaleDateString(undefined,
      { year: 'numeric', month: 'short', day: 'numeric' });
    return `
      <article class="post">
        <time datetime="${Alloy.esc(p.date)}">${Alloy.esc(stamp)}</time>
        <div>
          <h3>${Alloy.esc(p.title)}</h3>
          <p>${Alloy.esc(p.body)}</p>
          ${g ? `<a class="post-link" href="/${Alloy.esc(g.id)}/">Play ${Alloy.esc(g.title)} &rarr;</a>` : ''}
        </div>
      </article>`;
  };
  const older = posts.slice(NEWS_SHOWN);

  return `
    <section class="news" id="news">
      <div class="section-head"><h2>News</h2>
        <button class="see-all" id="openLog" type="button">Full update log &rarr;</button>
      </div>
      ${posts.slice(0, NEWS_SHOWN).map(postHTML).join('')}
      ${older.length ? `
        <div class="news-older" id="olderNews" hidden>${older.map(postHTML).join('')}</div>
        <button class="btn ghost news-more" id="moreNews" type="button" aria-controls="olderNews" aria-expanded="false">
          Show older news (${older.length})</button>` : ''}
    </section>`;
}

function wireOlderNews() {
  const btn = document.getElementById('moreNews');
  if (!btn) return;
  btn.addEventListener('click', () => {
    document.getElementById('olderNews').hidden = false;
    btn.remove();
  });
}

Alloy.boot(async ({ games, site }) => {
  const main = document.querySelector('main');
  const added = g => Date.parse(g.added || '') || 0;
  const newest = [...games].sort((a, b) => added(b) - added(a));

  // The featured game is the one marked "featured", else the most recently
  // added. Games flagged bugged or being replaced are never put up front.
  const ok = g => !Alloy.statusOf(g);
  const spotlight = games.find(g => g.featured) || newest.find(ok) || newest[0];
  const updated = games.filter(g => g !== spotlight && ok(g))
    .sort((a, b) => Alloy.revTime(b) - Alloy.revTime(a)).slice(0, 4);
  const isNew = spotlight && Alloy.badgeOf(spotlight) === 'new';

  let posts = [];
  try {
    const res = await fetch(NEWS_URL, { cache: 'no-cache' });
    if (res.ok) posts = (await res.json()).posts || [];
  } catch (_) {}

  // Assembled at runtime rather than sitting in the HTML as plain text - it
  // will not stop a determined scraper, but it skips the lazy ones.
  const mail = site.contact ? site.contact.split('@') : null;
  const about = site.about || [];

  const row = (title, list, link) => list.length ? `
    <section class="row">
      <div class="section-head"><h2>${Alloy.esc(title)}</h2>
        ${link ? `<a class="see-all" href="${link}">See all &rarr;</a>` : ''}</div>
      <div class="rail">${list.map(Alloy.cardHTML).join('')}</div>
    </section>` : '';

  main.innerHTML = `
    <div class="wrap">
      ${spotlight ? `
        <section class="home-top">
          <a class="feature" href="/${Alloy.esc(spotlight.id)}/">
            ${Alloy.artHTML(spotlight)}
            <div class="body">
              <div class="eyebrow">${isNew ? 'New release' : 'Featured'}</div>
              <h2>${Alloy.esc(spotlight.title)}</h2>
              <p>${Alloy.esc(spotlight.tagline || spotlight.description || '')}</p>
              <span class="btn play-btn"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>Play now</span>
            </div>
          </a>
          <aside class="feature-side">
            <div class="side-head">Just updated</div>
            ${updated.map(g => `
              <a class="mini" href="/${Alloy.esc(g.id)}/">
                ${Alloy.artHTML(g)}
                <div><b>${Alloy.esc(g.title)}</b><span>${Alloy.badgeOf(g) === 'new' ? 'New game' : 'New update'}</span></div>
              </a>`).join('')}
          </aside>
        </section>` : ''}

      ${site && site.promo && site.promo.url ? `
        <a class="promo-banner" href="${Alloy.esc(site.promo.url)}" target="_blank" rel="noopener">
          <div class="promo-glow"></div>
          <div class="promo-body">
            <span class="promo-tag">${Alloy.esc(site.promo.tag || 'New standalone game')}</span>
            <h2>${Alloy.esc(site.promo.title)}</h2>
            <p>${Alloy.esc(site.promo.text || '')}</p>
          </div>
          <span class="btn play-btn promo-cta"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>${Alloy.esc(site.promo.cta || 'Play now')}</span>
        </a>` : ''}

      ${row('New games', newest.slice(0, 12), '/all/')}

      <a class="lb-banner" href="/leaderboards/">
        <span class="trophy">${TROPHY}</span>
        <div>
          <h2>Climb the leaderboards</h2>
          <p>Monthly and all-time boards for most of our games. Sign in, pick a player name and get your name up there.</p>
        </div>
        <span class="btn ghost">See the leaderboards</span>
      </a>

      ${ROWS.map(r => row(r.title,
        newest.filter(g => (g.tags || []).some(t => r.tags.includes(t))).slice(0, 12),
        '/all/?tag=' + encodeURIComponent(r.link))).join('')}

      <div class="home-cols">
        <div>${newsHTML(posts, games)}</div>
        <div>
          ${(site.roadmap || []).length ? `
            <section class="roadmap">
              <div class="section-head"><h2>What's next</h2></div>
              <ol class="timeline">
                ${site.roadmap.map(step => `
                  <li class="${/^shipped/i.test(step.status || '') ? 'done' : 'wip'}">
                    <span class="status">${Alloy.esc(step.status || '')}</span>
                    <h3>${Alloy.esc(step.title || '')}</h3>
                    <p>${Alloy.esc(step.detail || '')}</p>
                  </li>`).join('')}
              </ol>
            </section>` : ''}
        </div>
      </div>

      ${about.length || mail ? `
        <section class="studio">
          <div class="section-head"><h2>About ${Alloy.esc(site.name || 'Alloy Games')}</h2></div>
          <div class="prose">
            ${site.intro ? `<p>${Alloy.esc(site.intro)}</p>` : ''}
            ${about.map(p => `<p>${Alloy.esc(p)}</p>`).join('')}
          </div>
          ${mail ? `
            <div class="contact-body" id="contact">
              <p>Bug reports, ideas, or just want to say a game broke in an
                 interesting way? Send an email and it will get read.</p>
              <a class="btn" id="mail" href="#">Email us</a>
              <p class="addr"><span id="addr"></span></p>
            </div>` : ''}
        </section>` : ''}
    </div>`;

  if (mail) {
    const address = mail[0] + '@' + mail[1];
    const link = document.getElementById('mail');
    link.href = 'mailto:' + address;
    document.getElementById('addr').textContent = address;
  }

  wireOlderNews();
  wireUpdateLog(games);
});
/* The per-game changelogs are long, so they live behind a button rather than
   on the page. Loaded only when the dialog is first opened. */
function wireUpdateLog(games) {
  const open = document.getElementById('openLog');
  if (!open) return;

  const byId = Object.fromEntries(games.map(g => [g.id, g]));
  let dialog = null;

  open.addEventListener('click', async () => {
    if (!dialog) {
      let entries = [];
      try {
        const res = await fetch('/data/changelog.json', { cache: 'no-cache' });
        if (res.ok) entries = (await res.json()).entries || [];
      } catch (_) {}

      dialog = document.createElement('div');
      dialog.className = 'sheet';
      dialog.innerHTML = `
        <div class="sheet-card" role="dialog" aria-modal="true" aria-label="Update log">
          <header>
            <h2>Update log</h2>
            <button class="icon-btn" id="closeLog" aria-label="Close">
              <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </header>
          <div class="sheet-body">
            ${entries.length ? entries.map(e => {
              const g = byId[e.game];
              return `
                <article class="log-entry">
                  <div class="log-head">
                    <h3>${Alloy.esc(e.title)}</h3>
                    <span class="log-date">${Alloy.esc(e.date || '')}</span>
                  </div>
                  ${e.summary ? `<p class="log-summary">${Alloy.esc(e.summary)}</p>` : ''}
                  ${(e.sections || []).map(s => `
                    <h4>${Alloy.esc(s.heading)}</h4>
                    <ul>${(s.items || []).map(i => `<li>${Alloy.esc(i)}</li>`).join('')}</ul>
                  `).join('')}
                  ${g ? `<a class="post-link" href="/${Alloy.esc(g.id)}/">Play ${Alloy.esc(g.title)} &rarr;</a>` : ''}
                </article>`;
            }).join('') : '<p class="log-summary">No update log yet.</p>'}
          </div>
        </div>`;
      document.body.appendChild(dialog);

      const close = () => { dialog.classList.remove('on'); document.body.style.overflow = ''; };
      dialog.querySelector('#closeLog').addEventListener('click', close);
      dialog.addEventListener('click', e => { if (e.target === dialog) close(); });
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && dialog.classList.contains('on')) close();
      });
    }

    dialog.classList.add('on');
    document.body.style.overflow = 'hidden';
    dialog.querySelector('.sheet-body').scrollTop = 0;
  });
}
