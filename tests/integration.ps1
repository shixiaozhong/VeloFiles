#Requires -Version 7.0
# Explicit system test only. Never write to the host checkout.
param(
  [Parameter(Mandatory)][string]$SignedStage,
  [string]$Suite
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$signed = (Resolve-Path -LiteralPath $SignedStage).Path
if (!(Test-Path "$repo/ext/plugin-host/Cargo.toml") -or !(Test-Path "$signed/.nsh/plugins/catalog.dev.json")) {
  throw 'Provide a completed test-release.ps1 directory'
}
$app = Get-Content "$repo/nsh.json" -Raw | ConvertFrom-Json -AsHashtable
$testApp = Get-Content "$signed/nsh.json" -Raw | ConvertFrom-Json
if ($app.id -cne $testApp.id -or $app.extensions.api -cne $testApp.extensions.api) { throw 'Host/API mismatch' }
$stage = "$repo/.nsh/integration"
$null = New-Item -ItemType Directory -Force "$stage/tests/fixtures"
function Copy-Tree($From,$To,[switch]$Purge) {
  $mode = if ($Purge) { '/MIR' } else { '/E' }
  robocopy $From $To $mode /XD target .nsh .git dist /XF *.secret *.dpapi /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw "Copy failed: $From" }
}
foreach ($folder in 'src','ext','sdk','assets','locales','plugins','shared') { Copy-Tree "$repo/$folder" "$stage/$folder" -Purge }
foreach ($file in 'App.tsx','README.md','tsconfig.json','nsh.lock','plugin-registry.json','tests/testHelpers.ts') {
  Copy-Item -LiteralPath "$repo/$file" -Destination "$stage/$file" -Force
}
Copy-Tree "$repo/integration/overlay" $stage
Copy-Tree "$signed/.nsh/plugins" "$stage/.nsh/plugins" -Purge
# A new disposable signing identity must invalidate previously cached native bindings.
if (!(Test-Path "$stage/official-keys.json") -or
    (Get-FileHash "$signed/official-keys.json").Hash -ne (Get-FileHash "$stage/official-keys.json").Hash) {
  Copy-Item "$signed/official-keys.json" "$stage/official-keys.json" -Force
  (Get-Item "$stage/ext/plugin-host/src/lib.rs").LastWriteTimeUtc = [DateTime]::UtcNow
}
$app.extensions.roots = $testApp.extensions.roots
$app | ConvertTo-Json -Depth 32 | Set-Content "$stage/nsh.json" -Encoding utf8NoBOM
& "$repo/scripts/sync-plugin-fixtures.ps1" -Destination "$stage/tests/fixtures/plugins.ts"
$previous = $env:VELOFILES_PLUGIN_REGISTRY
Push-Location $stage
try {
  $env:VELOFILES_PLUGIN_REGISTRY = $null
  $suites = @(Get-ChildItem "$repo/integration/overlay" -File -Recurse -Filter '*.test.tsx' |
    ForEach-Object { [IO.Path]::GetRelativePath("$repo/integration/overlay", $_.FullName) } |
    Where-Object { !$Suite -or [IO.Path]::GetFileName($_) -eq "$Suite.test.tsx" })
  if (!$suites) { throw 'No matching integration tests' }
  foreach ($test in $suites) {
    & nsh test $test
    if ($LASTEXITCODE) { throw "Failed: $test" }
  }
} finally { Pop-Location; $env:VELOFILES_PLUGIN_REGISTRY = $previous }
