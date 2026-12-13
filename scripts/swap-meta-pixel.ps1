# Swap the Meta Pixel ID across the whole site (old disabled pixel -> new pixel).
# Usage:  .\scripts\swap-meta-pixel.ps1 -NewPixelId 1234567890123456
#
# What it does:
#   - Replaces the baked-in pixel literal in every .html page (AVN_META_CFG +
#     fallback snippet), assets/meta-track.js, functions/_middleware.js
#     (DEFAULT_PIXEL) and functions/api/config.js (DEFAULT_PIXEL).
#   - Does NOT touch .md audit docs (historical record) or node_modules/.git.
#
# After running it you must still:
#   1. Set the CAPI secrets (pixel token comes from Events Manager):
#        npx wrangler pages secret put META_PIXEL_ID --project-name avnideep-shilajit-new
#        npx wrangler pages secret put META_ACCESS_TOKEN --project-name avnideep-shilajit-new
#      (type the NEW pixel ID / NEW access token at the prompt)
#   2. Run tests:  npx vitest run tests/tracking.test.js tests/capi.test.js tests/meta-catalog-feed.test.js
#   3. Commit + push (Cloudflare Pages deploys from git), then verify:
#        curl https://avnideepayurveda.in/api/config   -> meta_pixel_id must be the new ID
#        Events Manager > Test Events                   -> PageView/ViewContent/... from the live domain
param(
    [Parameter(Mandatory = $true)][string]$NewPixelId
)
$ErrorActionPreference = "Stop"
$OLD = "41240566452194167"
if ($NewPixelId -notmatch '^\d{8,20}$') { throw "NewPixelId must be 8-20 digits, got: $NewPixelId" }
if ($NewPixelId -eq $OLD) { throw "NewPixelId is the same as the old disabled pixel." }

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$files = Get-ChildItem -LiteralPath $root -Recurse -File -Include *.html, *.js, *.json |
    Where-Object { $_.FullName -notmatch '\\node_modules\\|\\.git\\' }

$changed = @()
foreach ($f in $files) {
    $content = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8
    if ($content.Contains($OLD)) {
        Set-Content -LiteralPath $f.FullName -Value $content.Replace($OLD, $NewPixelId) -Encoding UTF8 -NoNewline
        $changed += $f.FullName.Substring($root.Path.Length + 1)
    }
}
Write-Output "Pixel swapped: $OLD -> $NewPixelId"
Write-Output "Files changed ($($changed.Count)):"
$changed | ForEach-Object { Write-Output "  $_" }
Write-Output ""
Write-Output "NEXT (manual, in order):"
Write-Output "  1) npx wrangler pages secret put META_PIXEL_ID --project-name avnideep-shilajit-new   (value: $NewPixelId)"
Write-Output "     npx wrangler pages secret put META_ACCESS_TOKEN --project-name avnideep-shilajit-new (value: NEW token from Events Manager)"
Write-Output "  2) npx vitest run tests/tracking.test.js tests/capi.test.js tests/meta-catalog-feed.test.js"
Write-Output "  3) git add -A && git commit && git push"
Write-Output "  4) curl https://avnideepayurveda.in/api/config  -> meta_pixel_id should be $NewPixelId"
