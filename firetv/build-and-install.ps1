# Builds Librimmich for Fire TV and installs it. Run from this folder:
#   powershell -ExecutionPolicy Bypass -File .\build-and-install.ps1
# Another Fire TV:  ... -File .\build-and-install.ps1 -Ip 192.168.1.13        Build only:  ... -NoInstall
param([string]$Ip = "192.168.0.225", [switch]$NoInstall)
$ErrorActionPreference = "Stop"
$fireTv = "${Ip}:5555"

$jbr = @("C:\Program Files\Android\Android Studio\jbr", "$env:LOCALAPPDATA\Programs\Android Studio\jbr") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $jbr) { throw "Couldn't find Android Studio's Java (jbr folder). Edit this script with its path." }
$env:JAVA_HOME = $jbr

$adb = @("C:\dev\platform-tools\adb.exe", "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1

& (Join-Path $PSScriptRoot "prepare-www.ps1")
Push-Location $PSScriptRoot
try {
    & (Join-Path $PSScriptRoot "gradlew.bat") assembleDebug
    if ($LASTEXITCODE -ne 0) { throw "Build failed, see the errors above." }
} finally { Pop-Location }
$apk = Join-Path $PSScriptRoot "app\build\outputs\apk\debug\app-debug.apk"
Write-Host "APK: $apk"
if ($NoInstall) { return }

if (-not $adb) { throw "Couldn't find adb.exe." }
$out = & $adb connect $fireTv 2>&1 | Out-String
Write-Host $out
if ($out -notmatch "connected to") { throw "Could not connect to the Fire TV. Check that ADB debugging is on." }
& $adb -s $fireTv install -r $apk
if ($LASTEXITCODE -ne 0) { throw "Install failed." }
Write-Host "Done. Open Librimmich on the Fire TV."
