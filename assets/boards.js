/* /leaderboards/ - every game's boards in one place.
   Boards come from data/events.json (type "leaderboard" or "race"); their
   names and scores from the server, through AlloyAccount.boards(). */

Alloy.boot(({ games }) => {
  const main = document.querySelector('main');
  const AA = window.AlloyAccount;

  main.innerHTML = `
    <div class="wrap">
      <div class="page-head">
        <h1>Leaderboards</h1>
        <p>The top players in every game. Monthly boards start fresh on the 1st; all-time boards never reset.
           Sign in and choose a player name to get on them.</p>
      </div>
      <div class="chips" id="chips">
        <button class="chip on" data-view="month">This month</button>
        <button class="chip" data-view="all">All time</button>
      </div>
      <div id="lb"><div class="lb-wait"><div class="spinner"></div></div></div>
    </div>`;

  const lb = document.getElementById('lb');
  let boards = null, view = 'month';

  // Last month's final boards appear under "This month" for their last week,
  // after the live one, so the winners get their moment.
  const inView = b => view === 'all' ? !b.season : !!b.season && (b.phase === 'live' || b.top.length);

  function paint() {
    if (!boards) {
      lb.innerHTML = `<div class="empty"><h2>Leaderboards couldn’t load</h2>
        <p>Check your connection and try again in a minute.</p></div>`;
      return;
    }
    const rows = games.map(g => ({ g, list: boards.filter(b => b.gameId === g.id && inView(b))
      .sort((a, b) => (a.phase === 'live' ? 0 : 1) - (b.phase === 'live' ? 0 : 1)) }))
      .filter(r => r.list.length);
    lb.innerHTML = rows.length ? `<div class="lb-grid">${rows.map(({ g, list }) => `
      <section class="lb-game">
        <a class="lb-head" href="/${Alloy.esc(g.id)}/">
          ${Alloy.artHTML(g)}
          <span><b>${Alloy.esc(g.title)}</b><span class="lb-play">Play &rarr;</span></span>
        </a>
        ${list.map(b => Alloy.boardHTML(b)).join('')}
      </section>`).join('')}</div>`
      : `<div class="empty"><h2>No leaderboards running</h2><p>Check back soon.</p></div>`;
  }

  document.getElementById('chips').addEventListener('click', e => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    document.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === btn));
    view = btn.dataset.view;
    if (boards) paint();
  });

  if (!AA || !AA.boards) { paint(); return; }
  const load = () => AA.boards().then(r => { boards = r && r.boards; paint(); });
  AA.ready.then(() => { load(); AA.onChange(load); });   // a sign-in shows your own rank
});
