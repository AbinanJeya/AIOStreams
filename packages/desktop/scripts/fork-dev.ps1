# Fork only: runs the desktop app straight from this checkout, with no installer and no update.
#
#   ./packages/desktop/scripts/fork-dev.ps1          # rebuilds the page and the app, then runs it
#   ./packages/desktop/scripts/fork-dev.ps1 -NoWeb   # Rust changes only: skips the page build
#   ./packages/desktop/scripts/fork-dev.ps1 -Release # optimised build, as the installer ships
#
# It uses the same settings, sign-ins and mpv.conf as the installed app, and the libmpv, FFmpeg
# and Vulkan DLLs the installed app has (your custom libmpv included), copied into vendor/ once.
# Only one copy of the app runs at a time, so this closes the installed one first.
param(
  [switch]$NoWeb,
  [switch]$Release,
  [switch]$RefreshLibs
)
$ErrorActionPreference = 'Stop'

$desktop = Split-Path -Parent $PSScriptRoot
$repo = Resolve-Path (Join-Path $desktop '../..')
$vendor = Join-Path $desktop 'vendor/x86_64'
$installed = Join-Path $env:LOCALAPPDATA 'aiostreams-desktop/current'

# The DLLs, from the installed app.
if ($RefreshLibs -or -not (Test-Path (Join-Path $vendor 'libmpv-2.dll'))) {
  if (-not (Test-Path (Join-Path $installed 'libmpv-2.dll'))) {
    throw "No installed app at $installed to take libmpv from; install it once, or run fetch-libs.ps1"
  }
  New-Item -ItemType Directory -Force $vendor | Out-Null
  Copy-Item (Join-Path $installed '*.dll') $vendor -Force
  Copy-Item (Join-Path $installed 'vulkan') $vendor -Recurse -Force
  Write-Host "Copied libmpv and friends from $installed into $vendor"
}

# The page, which the debug build finds in packages/web/dist-standalone.
if (-not $NoWeb) {
  Push-Location $repo
  try {
    $env:LEAVE_OUT = 'webgpu-player,wasm'
    if (Get-Command pnpm -ErrorAction SilentlyContinue) {
      pnpm -F '@aiostreams/web' build:standalone
    } else {
      npx -y pnpm@11.28.13 -F '@aiostreams/web' build:standalone
    }
    if ($LASTEXITCODE -ne 0) { throw 'page build failed' }
  } finally {
    Pop-Location
  }
}

# One copy at a time: close the installed app, or an earlier dev run.
Get-Process aiostreams-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

Push-Location $desktop
try {
  $env:AIOSTREAMS_WEB_DIR = Join-Path $repo 'packages/web/dist-standalone'
  if ($Release) {
    $env:AIOSTREAMS_LIBMPV = Join-Path $vendor 'libmpv-2.dll'
    cargo run --release
  } else {
    cargo run
  }
} finally {
  Pop-Location
}
