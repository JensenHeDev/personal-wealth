# Exercise the NSIS installer and the portable launcher only on a disposable hosted runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$IsWindows) {
    throw 'Requires a fresh GitHub-hosted Windows runner'
}
$version = (Get-Content -Raw -LiteralPath "$PSScriptRoot/package.json" | ConvertFrom-Json).version
$dist = Join-Path $PSScriptRoot 'dist'
$install = Join-Path $env:RUNNER_TEMP 'LedgerInstallation'
$setup = Join-Path $dist "Personal-Ledger-Setup-$version.exe"
$portable = Join-Path $dist "Personal-Ledger-Portable-$version.exe"
$installed = Join-Path $install 'Personal Ledger.exe'
$installer = Start-Process -FilePath $setup -ArgumentList "/S /D=$install" -WindowStyle Hidden -Wait -PassThru
if ($installer.ExitCode -ne 0 -or !(Test-Path -LiteralPath $installed)) { throw 'Silent installation failed' }

function Test-LedgerStartup([string]$binary, [string]$flavor) {
    $profileDir = Join-Path $env:RUNNER_TEMP "LedgerProfile-$flavor"
    $launcher = Start-Process -FilePath $binary -ArgumentList "--user-data-dir=`"$profileDir`" --disable-background-networking" -WindowStyle Hidden -PassThru
    $app = $null
    try {
        $deadline = [datetime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Milliseconds 750
            $apps = @(Get-Process -Name 'Personal Ledger' -ErrorAction SilentlyContinue)
            if (!$apps.Count) { continue }
            $listener = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue |
                Where-Object { $_.OwningProcess -in $apps.Id } | Select-Object -First 1
            if ($listener) {
                $app = Get-Process -Id $listener.OwningProcess
                break
            }
        } while ([datetime]::UtcNow -lt $deadline)
        if (!$app) { throw "$flavor did not start a local server" }
        if ((Get-Item -LiteralPath $app.Path).VersionInfo.FileVersion -ne $version) { throw 'Version mismatch' }
        $origin = "http://127.0.0.1:$($listener.LocalPort)"
        $response = Invoke-WebRequest -Uri "$origin/" -TimeoutSec 10 -MaximumRedirection 0
        if ($response.StatusCode -ne 200 -or $response.Content -notmatch 'Personal Ledger') { throw 'Missing home page' }
        $status = Invoke-RestMethod -Uri "$origin/api/auth/status" -TimeoutSec 10 -MaximumRedirection 0
        if ($status.authenticated -ne $false -or !$status.allowRegistration) { throw 'Unexpected auth status' }
        if (!(Test-Path -LiteralPath "$profileDir/data/wealth.db")) { throw 'Missing isolated local database' }
        Write-Output "PASS $flavor $version, loopback home, auth and local SQLite"
    } finally {
        if ($app -and !$app.HasExited) {
            $null = $app.CloseMainWindow()
            if (!$app.WaitForExit(5000)) { $app.Kill($true) }
        }
        if (!$launcher.WaitForExit(10000)) { $launcher.Kill($true) }
    }
}

Test-LedgerStartup $installed 'installed'
Test-LedgerStartup $portable 'portable'
