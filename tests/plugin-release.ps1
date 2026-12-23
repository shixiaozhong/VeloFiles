#Requires -Version 7.0
# Exercise the real release scripts in an isolated folder with a local-only bare Git origin.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$root = Join-Path $repo ('.nsh/release-test-' + [guid]::NewGuid().ToString('N'))
$dir = Join-Path $root 'plugins/smart-collections'
$null = New-Item -ItemType Directory -Path $dir
$null = New-Item -ItemType Directory -Path "$root/scripts"
foreach ($file in 'Cargo.toml','Cargo.lock','plugin.json') {
  Copy-Item -LiteralPath "$repo/plugins/smart-collections/$file" -Destination $dir
}
foreach ($file in 'plugin-version.ps1','bump-plugin.ps1','publish-plugin-registry.ps1') {
  Copy-Item -LiteralPath "$repo/scripts/$file" -Destination "$root/scripts"
}
function Assert-Rejected([scriptblock]$Action) {
  try { & $Action } catch { return }
  throw "Expected failure: $Action"
}
function New-TestRegistry([string]$Name, [string]$Version) {
  $id = "official.$Name"
  $packages = @{}
  foreach ($arch in 'windows-x64','windows-arm64') {
    $packages[$arch] = @{
      assetName = "$id-$arch.vfplugin"; sha256 = 'a' * 64
      url = "https://github.com/shixiaozhong/VeloFiles/releases/download/plugin-$Name-v$Version/$id-$arch.vfplugin"
    }
  }
  @{schemaVersion = 1; plugins = @(@{id = $id; version = $Version; packages = $packages; nameZh = '测试'})} |
    ConvertTo-Json -Depth 10 | Set-Content -LiteralPath input.json -Encoding utf8NoBOM
}

Push-Location -LiteralPath $root
try {
  . ./scripts/plugin-version.ps1
  $original = Get-PluginSource smart-collections
  $major = ([version]$original.Version).Major + 1
  ./scripts/bump-plugin.ps1 smart-collections patch -WhatIf
  if ((Get-PluginSource smart-collections).Version -ne $original.Version) { throw 'WhatIf wrote files.' }
  ./scripts/bump-plugin.ps1 smart-collections major -Beta
  ./scripts/bump-plugin.ps1 smart-collections minor
  ./scripts/bump-plugin.ps1 smart-collections patch
  $source = Get-PluginSource smart-collections
  if ($source.Version -ne "$major.1.1" -or !$source.Manifest.beta) { throw 'Bump lost the Beta flag.' }
  ./scripts/bump-plugin.ps1 smart-collections "$major.2.0" -Stable
  $source = Get-PluginSource smart-collections
  if ($source.Version -ne "$major.2.0" -or $source.Manifest.beta) { throw 'Stable promotion failed.' }
  Assert-Rejected { ./scripts/bump-plugin.ps1 smart-collections "$major.2.0" }
  Assert-Rejected { ./scripts/bump-plugin.ps1 smart-collections 0.0.1 }
  Assert-Rejected { ./scripts/bump-plugin.ps1 smart-collections patch -Stable -Beta }
  Assert-Rejected { ./scripts/bump-plugin.ps1 ../invalid patch }
  Assert-Rejected { ./scripts/bump-plugin.ps1 smart-collections 1.02.3 }

  git init --quiet --bare local.git
  if ($LASTEXITCODE) { throw 'Cannot create test origin.' }
  git init --quiet
  if ($LASTEXITCODE) { throw 'Cannot create local checkout.' }
  git remote add origin "$root/local.git"
  if ($LASTEXITCODE -or (git remote get-url --push origin) -ne "$root/local.git") { throw 'Expected a local test origin.' }
  New-TestRegistry one 1.0.0
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one
  New-TestRegistry two 0.1.0
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin two
  New-TestRegistry one 1.2.0
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -CheckOnly
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one
  New-TestRegistry one 1.1.0
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one }
  New-TestRegistry one 1.2.0
  (Get-Content input.json -Raw).Replace('a' * 64,'b' * 64) | Set-Content input.json
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one }
  New-TestRegistry one 1.3.0
  (Get-Content input.json -Raw).Replace('plugin-one-v1.3.0','v0.6.1') | Set-Content input.json
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one }
  $data = git --git-dir=local.git show refs/heads/plugin-registry:plugins-registry.json | ConvertFrom-Json
  if ($data.plugins.Count -ne 3 -or $data.plugins[0].nameZh -cne '测试' -or $data.plugins[2].version -ne '1.2.0') {
    throw 'Registry lost prior versions or changed metadata.'
  }
  Write-Host 'Plugin version and registry tests passed.'
} finally {
  Pop-Location
  $resolved = (Resolve-Path -LiteralPath $root).Path
  if ($resolved -eq $root -and $resolved.StartsWith((Join-Path $repo '.nsh/release-test-')) -and
      !(Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint)) {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
