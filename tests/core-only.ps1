#Requires -Version 7.0
# Build the real entrypoint in a source tree without plugin projects or release indexes.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$stage = "$repo/.nsh/core-only"
$null = New-Item -ItemType Directory -Force "$stage/tests/fixtures"
if ((Test-Path "$stage/plugins") -or (Test-Path "$stage/.nsh/plugins")) { throw 'Unexpected plugins in test workspace' }
# Mirror only the generated source trees. Stale Rust examples can invalidate a clean host build.
foreach ($path in "$repo/.nsh", $stage) {
  if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "Unexpected link in test workspace: $path"
  }
}
foreach ($name in 'src','sdk','ext','assets','locales') {
  $dest = Join-Path $stage $name
  if ((Test-Path -LiteralPath $dest) -and
      (((Get-Item -LiteralPath $dest -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
       (Get-ChildItem -LiteralPath $dest -Recurse -Force -Attributes ReparsePoint))) {
    throw "Unexpected link in $dest"
  }
  & robocopy "$repo/$name" $dest /E /PURGE /XD target .nsh .git signer /XF *.secret /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw "Copy failed: $name" }
}
# A source edit made during a previous cold build can predate Cargo's artifact.
# Refresh the staged crate roots so generated bindings describe this snapshot.
foreach ($entry in Get-ChildItem -Path "$stage/ext/*/src/lib.rs","$stage/sdk/rust/*/src/lib.rs","$stage/ext/*/build.rs" -File) {
  $entry.LastWriteTimeUtc = [DateTime]::UtcNow
}
# NSH can also skip Cargo entirely on a matching source fingerprint.
# Invalidate only generated metadata in the isolated test copy, keeping dependencies.
foreach ($profile in 'rust','rust-describe') {
  $cache = "$stage/.nsh/$profile"
  if (Test-Path "$cache/.built") {
    Get-ChildItem -LiteralPath "$cache/.built" -File -Filter 'build-*.json' | Remove-Item
  }
  if (Test-Path "$cache/description.json") { Remove-Item -LiteralPath "$cache/description.json" }
}
foreach ($file in 'nsh.json','nsh.lock','App.tsx','plugin-registry.json','official-keys.json','tsconfig.json','tests/plugin-boundaries.ps1','tests/testHelpers.ts','tests/viewsAndTabs.test.tsx','tests/fileOps.test.tsx') {
  Copy-Item -LiteralPath "$repo/$file" -Destination "$stage/$file" -Force
}
'import "../../App";' | Set-Content "$stage/tests/fixtures/Explorer.tsx" -Encoding utf8NoBOM
$oldIndex = $env:VELOFILES_PLUGIN_REGISTRY
Push-Location $stage
try {
  $env:VELOFILES_PLUGIN_REGISTRY = $null
  & nsh check
  if ($LASTEXITCODE) { throw 'Core check failed' }
  & nsh build
  if ($LASTEXITCODE) { throw 'Core build failed' }
  ./tests/plugin-boundaries.ps1
  $catalogs = Get-ChildItem target -Recurse -File -Filter catalog.json | Where-Object { $_.FullName -match '[\\/]plugin-host[\\/]' }
  if (!$catalogs) { throw 'Missing host catalog output' }
  foreach ($file in $catalogs) {
    if ((Get-Content $file.FullName -Raw).Trim() -ne '[]') { throw 'Unexpected embedded plugins' }
  }
  foreach ($case in @(@('viewsAndTabs','toggles Dual Pane'),@('fileOps','undo and redo for rename and copy'))) {
    $lines = & nsh test "tests/$($case[0]).test.tsx" --filter $case[1] 2>&1 | Tee-Object -FilePath "./.nsh/$($case[0]).log"
    $lines | Where-Object { $_ -notmatch '^warn' } | Select-Object -Last 8
    if ($LASTEXITCODE -or !($lines -match '1 passed')) { throw "Core smoke test failed: $case" }
  }
  if (Test-Path plugins) { throw 'Unexpected plugin source tree' }
  Write-Host "PASS standalone explorer startup, panes, rename, copy, undo and redo"
} finally { $env:VELOFILES_PLUGIN_REGISTRY = $oldIndex; Pop-Location }
