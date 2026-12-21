# Fork only: after fetch-libs.ps1, replaces vendor/<arch>/libmpv-2.dll with the custom build
# that fork.pin names. Architectures without a custom build keep the stock one.
param(
  [ValidateSet('x86_64', 'aarch64')]
  [string]$Arch = 'x86_64'
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$pin = @{}
Get-Content (Join-Path $root 'fork.pin') |
  Where-Object { $_ -match '^(\w+)=(\S+)$' } |
  ForEach-Object { $pin[$Matches[1]] = $Matches[2] }

$url = $pin["libmpv_${Arch}_url"]
if (-not $url) { Write-Host "No custom libmpv for $Arch; keeping the stock one"; return }

$dll = Join-Path $root "vendor/$Arch/libmpv-2.dll"
Write-Host "Downloading custom libmpv from $url"
Invoke-WebRequest $url -OutFile $dll
$hash = (Get-FileHash $dll -Algorithm SHA256).Hash.ToLower()
if ($hash -ne $pin["libmpv_${Arch}_sha"]) { throw "custom libmpv has SHA-256 $hash, not the pinned one" }
Set-Content (Join-Path $root "vendor/$Arch/libmpv.version") "custom-$hash"
Write-Host "Custom libmpv ($hash) is in vendor/$Arch"
