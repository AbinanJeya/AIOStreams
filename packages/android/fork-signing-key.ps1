# Fork only. Makes the key AIOStreams TV is signed with and gives it to this fork's GitHub
# Actions, once. You pick the password. Keep the key file and the password: installed apps only
# update to builds signed with this same key.
$ErrorActionPreference = 'Stop'
$repo = 'AbinanJeya/AIOStreams'
$key = Join-Path $HOME '.android\aiostreams-tv.keystore'
$alias = 'aiostreams-tv'

$keytool = (Get-Command keytool -ErrorAction SilentlyContinue).Source
if (-not $keytool) { $keytool = 'C:\Program Files\Java\jdk-22\bin\keytool.exe' }
if (-not (Test-Path $keytool)) { throw 'Java (keytool) was not found.' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'The GitHub CLI (gh) was not found.' }

function Read-Password($prompt) {
    $secure = Read-Host $prompt -AsSecureString
    return (New-Object System.Net.NetworkCredential('', $secure)).Password
}

$new = -not (Test-Path $key)
if (-not $new) { Write-Host "Using the key you already have: $key" }
$password = Read-Password $(if ($new) { 'Pick a password (6 or more letters, digits or simple symbols)' } else { 'Its password' })
if ($password -notmatch '^[\x21-\x7E]{6,}$') { throw 'Use 6 or more letters, digits or simple symbols, without spaces.' }
if ($new -and $password -cne (Read-Password 'Type it again')) { throw 'The two passwords differ. Nothing was made.' }

# Through the environment, so the password is in no command line.
$env:TV_KEY_PASSWORD = $password
try {
    if ($new) {
        New-Item -ItemType Directory -Force (Split-Path $key) | Out-Null
        & $keytool -genkeypair -keystore $key -storetype PKCS12 -alias $alias -keyalg RSA -keysize 4096 `
            -validity 36500 -dname 'CN=AIOStreams TV' -storepass:env TV_KEY_PASSWORD
    } else {
        & $keytool -list -keystore $key -alias $alias -storepass:env TV_KEY_PASSWORD | Out-Null
    }
    if ($LASTEXITCODE -ne 0) { throw 'keytool failed. If the key already existed, check its password.' }
} finally {
    Remove-Item Env:TV_KEY_PASSWORD
}

$secrets = [ordered]@{
    ANDROID_KEYSTORE_BASE64   = [Convert]::ToBase64String([IO.File]::ReadAllBytes($key))
    ANDROID_KEYSTORE_PASSWORD = $password
    ANDROID_KEY_ALIAS         = $alias
    ANDROID_KEY_PASSWORD      = $password
}
foreach ($name in $secrets.Keys) {
    $secrets[$name] | gh secret set $name -R $repo
    if ($LASTEXITCODE -ne 0) { throw "GitHub did not take $name." }
}
Write-Host ''
Write-Host "Done. Back up this file and remember its password: $key"
