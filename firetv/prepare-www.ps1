# Builds the Fire TV page bundle (app/src/main/assets/www) from the desktop app's renderer/ folder:
# same pages, minus Clean Up, with the Electron pieces swapped for the TV ones (tv/bridge-tv.js, tv/tv.js, tv/tv.css).
# Run automatically by build-and-install.ps1; run it alone after changing anything in ..\renderer or .\tv.
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$root = Split-Path $here -Parent
$www = Join-Path $here "app\src\main\assets\www"
$cache = Join-Path $here ".cache"

if (Test-Path $www) { Remove-Item $www -Recurse -Force }
New-Item -ItemType Directory -Force $www | Out-Null
Copy-Item (Join-Path $root "renderer\*") $www -Recurse
Copy-Item (Join-Path $here "tv") (Join-Path $www "tv") -Recurse

function Patch($file, [scriptblock]$edit) {
    $p = Join-Path $www $file
    $t = [IO.File]::ReadAllText($p)
    $n = & $edit $t
    if ($n -eq $t) { throw "Patch changed nothing in $file" }
    [IO.File]::WriteAllText($p, $n, (New-Object Text.UTF8Encoding $false))
}

# ---- no Clean Up on the TV ----
Remove-Item (Join-Path $www "js\views\cleanup.js")
Patch "js\app.js" {
    param($t)
    $t = $t -replace "(?m)^import \{ cleanupHomeView, cleanupMonthView \} from './views/cleanup.js';\r?\n", ""
    $t = $t -replace "(?m)^\s*\['trash', 'Clean Up', '#/cleanup'\],\r?\n", ""
    $t = $t -replace "(?m)^\s*\[/\^#\\/cleanup\$/.*\r?\n", ""
    $t = $t -replace "(?m)^\s*\[/\^#\\/cleanup\\/.*\r?\n", ""
    $t = $t.Replace("img.src.startsWith('immich:')", "img.src.includes('/_immich/')")
    $t = $t.Replace('on this PC', 'on this TV').Replace('Match Windows', 'Match system')
    $t
}
if ((Get-Content (Join-Path $www "js\app.js") -Raw) -match "(?i)cleanup|clean up") { throw "Clean Up is still referenced in app.js" }

# ---- pictures and video come through the app's proxy instead of the immich:// scheme ----
Patch "js\api.js" { param($t) $t.Replace("immich://", "/_immich/") }

# ---- page shell ----
Patch "index.html" {
    param($t)
    $t = $t -replace '(?m)^\s*<meta http-equiv="Content-Security-Policy".*\r?\n', ''
    $t = $t.Replace('../node_modules/', 'node_modules/')
    $t = $t.Replace('width=device-width, initial-scale=1', 'width=1280')
    $t = $t.Replace('<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css">' + "`n  " + '<link rel="stylesheet" href="tv/tv.css">')
    $t = $t.Replace('<script src="node_modules/leaflet/dist/leaflet.js">', '<script src="tv/bridge-tv.js"></script>' + "`n  " + '<script src="node_modules/leaflet/dist/leaflet.js">')
    $t = $t.Replace('</body>', '  <script src="tv/tv.js"></script>' + "`n</body>")
    $t
}

# ---- map libraries (the desktop build ships them from node_modules; fetch the same versions from npm) ----
Add-Type -AssemblyName System.Web.Extensions
$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$ser.MaxJsonLength = [int]::MaxValue
$lock = $ser.DeserializeObject((Get-Content (Join-Path $root "package-lock.json") -Raw))["packages"]
$libs = [ordered]@{
    "leaflet"                           = @("dist/leaflet.js", "dist/leaflet.css", "dist/images/*")
    "leaflet.markercluster"             = @("dist/leaflet.markercluster.js", "dist/MarkerCluster.css")
    "leaflet.heat"                      = @("dist/leaflet-heat.js")
    "maplibre-gl"                       = @("dist/maplibre-gl.js", "dist/maplibre-gl.css")
    "@maplibre/maplibre-gl-leaflet"     = @("leaflet-maplibre-gl.js")
}
New-Item -ItemType Directory -Force $cache | Out-Null
foreach ($name in $libs.Keys) {
    $info = $lock["node_modules/$name"]
    $tgz = Join-Path $cache (($name -replace '[/@]', '_') + "-" + $info["version"] + ".tgz")
    if (-not (Test-Path $tgz)) { Invoke-WebRequest $info["resolved"] -OutFile $tgz }
    $tmp = Join-Path $cache "x"
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    New-Item -ItemType Directory $tmp | Out-Null
    & (Join-Path $env:SystemRoot "System32\tar.exe") -xzf $tgz -C $tmp
    $dest = Join-Path $www "node_modules\$name"
    New-Item -ItemType Directory -Force $dest | Out-Null
    Copy-Item (Join-Path $tmp "package\*") $dest -Recurse
    Remove-Item $tmp -Recurse -Force
}
# leaflet.heat ships its global build under a different name in some versions
$heat = Join-Path $www "node_modules\leaflet.heat\dist"
if (-not (Test-Path (Join-Path $heat "leaflet-heat-global.js"))) {
    $src = Get-ChildItem $heat -Filter "leaflet-heat*.js" | Where-Object { $_.Name -notmatch "\.min\." } | Select-Object -First 1
    if (-not $src) { throw "leaflet.heat build not found" }
    Copy-Item $src.FullName (Join-Path $heat "leaflet-heat-global.js")
}
foreach ($f in @("leaflet\dist\leaflet.js", "leaflet.markercluster\dist\leaflet.markercluster.js", "maplibre-gl\dist\maplibre-gl.js", "@maplibre\maplibre-gl-leaflet\leaflet-maplibre-gl.js")) {
    if (-not (Test-Path (Join-Path $www "node_modules\$f"))) { throw "Missing $f" }
}
Write-Host "Fire TV pages ready: $www"
# keep the APK small: no source maps, dev or CSP builds
Get-ChildItem (Join-Path $www "node_modules") -Recurse -File | Where-Object { $_.Name -match '\.map$|-dev\.|csp|unminified|\.md$|LICENSE|package\.json$' } | Remove-Item -Force
Get-ChildItem (Join-Path $www "node_modules") -Recurse -Directory | Where-Object { $_.Name -in @('src', 'build', 'example', 'spec') -and (Test-Path $_.FullName) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
