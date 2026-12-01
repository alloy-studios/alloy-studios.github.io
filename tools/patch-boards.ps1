<#
  Adds leaderboard reporting to games that have no Alloy account code of
  their own. Their source lives with each game's chat, so a re-import wipes
  the patch: run this after importing any game listed below.

      powershell -ExecutionPolicy Bypass -File tools\patch-boards.ps1

  Each patch puts one call right after an anchor in the game's code, and the
  small AlloyBoards reporter before the page's last </body>. A patched file
  carries the marker ALLOY-BOARDS, so running this twice changes nothing. If
  an anchor is missing or appears twice (the game changed), that game is
  skipped with a warning: find the new spot and update the anchor here.

  The metric each call reports needs a rate in
  firebase/functions/validators/boards.js and a board in tools/boards.ps1.
#>

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'lib.ps1')

# game id, regex anchor (the call goes right after it), call
$patches = @(
  @('ratswithwings',     'ui\.final\.textContent = S\.score;',   "AlloyBoards.report('score', S.score);"),
  @('aura-fighters',     'gameState\.wave \+= 1;',               "AlloyBoards.report('waves', 1);"),
  @('grand-line',        'PL\.kills\+\+;',                        "AlloyBoards.report('kills', 1);"),
  @('elementalis',       'function kill\(m,id\)\{',               "AlloyBoards.report('kills', 1);"),
  @('shoeshopsimulator', 'function newDay\(\)\{\s*S\.day\+\+;',   "AlloyBoards.report('days', 1);")
)

$reporter = @'
<script>
/* ALLOY-BOARDS - added by the Alloy Studios site (tools/patch-boards.ps1), not
   part of the game's own source. Sends this game's leaderboard metrics to every
   live Alloy leaderboard that counts them. Does nothing when signed out or when
   the game is opened anywhere but the site. */
window.AlloyBoards = (function () {
  var GAME = "__GAME__", AA = null, live = [], at = 0;
  try { AA = window.parent !== window ? window.parent.AlloyAccount || null : null; } catch (e) {}
  function refresh() {                       // at most every 5 minutes: a new month brings new boards
    if (!AA || Date.now() - at < 300000) return;
    at = Date.now();
    AA.events(GAME).then(function (l) { live = (l || []).filter(function (e) { return e.live; }); }, function () {});
  }
  refresh();
  return {
    report: function (metric, n) {
      try {
        if (!AA || !AA.user() || !(n > 0)) return;
        live.forEach(function (e) {
          if (e.metric !== metric) return;
          if (e.type === "leaderboard") AA.score(e.id, n); else AA.progress(e.id, n);
        });
        refresh();
      } catch (e) {}
    }
  };
})();
</script>
'@

$done = 0
foreach ($p in $patches) {
  $id, $anchor, $call = $p
  $path = Join-Path $Root "games\$id\index.html"
  $html = [IO.File]::ReadAllText($path)
  if ($html.Contains('ALLOY-BOARDS')) { Write-Host "  = $id (already patched)"; continue }
  $hits = [regex]::Matches($html, $anchor)
  if ($hits.Count -ne 1) {
    Write-Host "  ! $id - anchor found $($hits.Count) times, skipped. Update its anchor in this script." -ForegroundColor Yellow
    continue
  }
  $at = $hits[0].Index + $hits[0].Length
  $html = $html.Insert($at, " /*ALLOY-BOARDS*/ if (window.AlloyBoards) $call ")
  # The last </body>: a home check can contain one inside a string.
  $end = $html.LastIndexOf('</body>')
  $script = $reporter.Replace('__GAME__', $id) + "`n"
  $html = if ($end -ge 0) { $html.Insert($end, $script) } else { $html + "`n" + $script }
  Write-Utf8 $path $html
  Write-Host "  + $id" -ForegroundColor Green
  $done++
}
Write-Host "`nPatched $done game(s)." -ForegroundColor Green
