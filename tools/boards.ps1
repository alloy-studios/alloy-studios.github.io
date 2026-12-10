<#
  Writes every game's leaderboards into data/events.json: for each board
  below, a monthly copy ("repeat": "monthly") and an all-time copy.

      powershell -ExecutionPolicy Bypass -File tools\boards.ps1

  Events in the file that this script did not make (one-off competitions,
  personal or community events) are kept as they are. Board ids must never
  change once live: the scores are stored under them.

  type   leaderboard = best single run (the game calls AA.score)
         race        = total this month / since launch (AA.progress)
         ladder      = where each player stands now, e.g. a ranked mode's RP;
                       it falls as well as rises. "save:<field>" metrics only.
  metric a metric the game reports, declared in its validator's events or in
         firebase/functions/validators/boards.js; or "save:<field>", which the
         server feeds itself from what it saw a player gain between two
         accepted saves (no game code needed, but the field must be one the
         game's validator rate-limits)
  format how the site writes a score (assets/shell.js FORMATS): "e" for a
         power of ten (1eN, like Starsong), "clutch-rank" for Gold II 712 RP
#>

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'lib.ps1')

# id, game, type, metric, title[, format]
$boards = @(
  @('orbit-dash-best',               'orbit-dash',             'leaderboard', 'score',           'Best score'),
  @('cosmic-climb-best',             'cosmic-climb',           'leaderboard', 'score',           'Best score'),
  @('symbiosis-best',                'symbiosis',              'leaderboard', 'score',           'Best score'),
  @('neon-survivor-legends-best',    'neon-survivor-legends',  'leaderboard', 'bosses',          'Most bosses in one run'),
  @('leveling-the-system-best',      'leveling-the-system',    'leaderboard', 'kills',           'Most kills in one run'),
  @('port-vesper-best',              'port-vesper',            'leaderboard', 'driftPoints',     'Best drift'),
  @('port-vesper-cash',              'port-vesper',            'race',        'save:money',      'Most cash earned'),
  @('abyssal-dredging-most',         'abyssal-dredging',       'race',        'dredges',         'Most dredges'),
  @('hardburn-most',                 'hardburn',               'race',        'targets',         'Most runs completed'),
  @('madballs-most',                 'madballs',               'race',        'levelsCleared',   'Most levels cleared'),
  @('redwater-most',                 'redwater',               'race',        'bounties',        'Most bounties'),
  @('redwater-kills',                'redwater',               'race',        'save:kills',      'Most outlaws downed'),
  @('redwater-money',                'redwater',               'race',        'save:money',      'Most money earned'),
  @('speed-simulator-most',          'speed-simulator',        'race',        'prestiges',       'Most prestiges'),
  @('speed-simulator-2-most',        'speed-simulator-2',      'race',        'prestiges',       'Most prestiges'),
  @('speed-simulator-2-wisps',       'speed-simulator-2',      'race',        'save:wisps',      'Most wisps earned'),
  @('tcg-cardshop-simulator-most',   'tcg-cardshop-simulator', 'race',        'customersServed', 'Most customers served'),
  @('starsong-light',                'starsong',               'race',        'save:totalLight', 'Most Light',    'e'),
  @('starsong-supernovas',           'starsong',               'race',        'save:supernovas', 'Most Supernovas'),
  @('project-hero-kills',            'project-hero',           'race',        'save:kills',      'Most enemies defeated'),
  @('project-hero-levels',           'project-hero',           'race',        'save:level',      'Most levels gained'),
  @('project-hero-coins',            'project-hero',           'race',        'save:coins',      'Most coins earned'),
  @('umbra-wins',                    'umbra',                  'race',        'save:stats.wins', 'Most wins'),
  @('umbra-ults',                    'umbra',                  'race',        'save:stats.ults', 'Most ultimates landed'),
  @('clutch-rank',                   'clutch',                 'ladder',      'save:rp',         'Ranked ladder', 'clutch-rank'),
  @('clutch-kills',                  'clutch',                 'race',        'kills',           'Most eliminations'),
  # games with no Alloy code of their own: tools/patch-boards.ps1 adds the reporting
  @('ratswithwings-best',            'ratswithwings',          'leaderboard', 'score',           'Best score'),
  @('aura-fighters-waves',           'aura-fighters',          'race',        'waves',           'Most waves cleared'),
  @('grand-line-kills',              'grand-line',             'race',        'kills',           'Most enemies defeated'),
  @('elementalis-kills',             'elementalis',            'race',        'kills',           'Most monsters slain'),
  @('shoeshopsimulator-days',        'shoeshopsimulator',      'race',        'days',            'Most days survived')
)
# Where each all-time board starts for players who had an account before
# leaderboards existed (seedAllTime in firebase/functions/index.js): a save
# field the game's validator RATE-LIMITS. A "save:" board seeds from its own
# field. Boards missing here start from zero (the save never recorded it).
# Adding a seed? Bump SEED_VERSION in firebase/functions/index.js.
$seeds = @{
  'orbit-dash-best'        = 'best'
  'cosmic-climb-best'      = 'bestScore'
  'symbiosis-best'         = 'best'
  'port-vesper-best'       = 'bestDrift'
  'hardburn-most'          = 'runs'
  'speed-simulator-most'   = 'prestiges'
  'speed-simulator-2-most' = 'prestiges'
}
# Ladders: the most of a player's value, when the server first sees it change,
# that the board believes (a first save could have been typed in): "open", or
# "openPer" x their total on the "openFrom" board if more. Above it, only rises
# the server watched count. Clutch: 600 RP is Gold I, and a win pays at most
# 34 RP, so every win the retired Most matches won race counted vouches for 34.
$opens = @{
  'clutch-rank' = [ordered]@{ open = 600; openFrom = 'clutch-wins-alltime'; openPer = 34 }
}
$since = '2026-12-01T00:00:00Z'
$until = '2100-01-01T00:00:00Z'

$path = Join-Path $Root 'data\events.json'
$kept = @((Get-Content $path -Raw -Encoding utf8 | ConvertFrom-Json).events | Where-Object { -not $_.board })

$q = { param($s) '"' + ($s -replace '\\', '\\' -replace '"', '\"') + '"' }
$rows = @()
foreach ($e in $kept) { $rows += '    ' + ($e | ConvertTo-Json -Compress -Depth 6) }
foreach ($b in $boards) {
  $fmt = if ($b.Count -gt 5) { ", `"format`": $(& $q $b[5])" } else { '' }
  if ($opens.ContainsKey($b[0])) { $fmt += ', ' + (($opens[$b[0]] | ConvertTo-Json -Compress) -replace '^\{|\}$', '' -replace '":', '": ' -replace ',"', ', "') }
  $common = "`"gameId`": $(& $q $b[1]), `"type`": $(& $q $b[2]), `"metric`": $(& $q $b[3]), `"title`": $(& $q $b[4])$fmt, `"board`": true"
  $rows += "    { `"id`": $(& $q $b[0]), $common, `"repeat`": `"monthly`", `"startsAt`": `"$since`", `"endsAt`": `"$until`" }"
  # a ladder is never seeded: it shows where a player stands, from what the server watched
  $seed = if ($b[2] -eq 'ladder') { $null } elseif ($seeds.ContainsKey($b[0])) { $seeds[$b[0]] } elseif ($b[3] -like 'save:*') { $b[3].Substring(5) } else { $null }
  $seedJson = if ($seed) { ", `"seed`": $(& $q $seed)" } else { '' }
  $rows += "    { `"id`": $(& $q ($b[0] + '-alltime')), $common$seedJson, `"startsAt`": `"$since`", `"endsAt`": `"$until`" }"
}
Write-Utf8 $path ("{`n  `"events`": [`n" + ($rows -join ",`n") + "`n  ]`n}`n")
Write-Host "Wrote $($boards.Count) boards ($($boards.Count * 2) events) and kept $($kept.Count) other event(s)." -ForegroundColor Green
