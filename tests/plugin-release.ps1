#Requires -Version 7.0
# Exercise the real release scripts in an isolated folder with a local-only bare Git origin.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$root = Join-Path $repo ('.nsh/release-test-' + [guid]::NewGuid().ToString('N'))
$dir = Join-Path $root 'plugins/sample'
$null = New-Item -ItemType Directory -Path $dir
$null = New-Item -ItemType Directory -Path "$root/scripts"
Copy-Item -LiteralPath "$repo/plugin-registry.json" -Destination $root
@'
{
  "id": "official.sample",
  "official": true,
  "name": "Release fixture",
  "runtime": "sidecar",
  "version": "0.1.0",
  "beta": true,
  "ui": { "build": 1000 }
}
'@ | Set-Content "$dir/plugin.json" -Encoding utf8NoBOM
'[package]', 'name = "velofiles-sample"', 'version = "0.1.0"' | Set-Content "$dir/Cargo.toml" -Encoding utf8NoBOM
'[[package]]', 'name = "velofiles-sample"', 'version = "0.1.0"' | Set-Content "$dir/Cargo.lock" -Encoding utf8NoBOM
foreach ($file in 'plugin-version.ps1','bump-plugin.ps1','publish-plugin-registry.ps1','publish-plugin-compatibility.ps1') {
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
      assetName = "$id-$arch.vfplugin"; sha256 = 'a' * 64; size = 123
      url = "https://github.com/shixiaozhong/VeloFiles-Plugins/releases/download/plugin-$Name-v$Version/$id-$arch.vfplugin"
    }
  }
  @{schemaVersion = 1; plugins = @(@{id = $id; official = $true; version = $Version; packages = $packages; nameZh = '测试'})} |
    ConvertTo-Json -Depth 10 | Set-Content -LiteralPath input.json -Encoding utf8NoBOM
}

Push-Location -LiteralPath $root
try {
  . ./scripts/plugin-version.ps1
  $original = Get-PluginSource sample
  $initialBuild = $original.Manifest.ui.build
  $major = ([version]$original.Version).Major + 1
  ./scripts/bump-plugin.ps1 sample patch -WhatIf
  if ((Get-PluginSource sample).Version -ne $original.Version) { throw 'WhatIf wrote files.' }
  ./scripts/bump-plugin.ps1 sample major -Beta
  ./scripts/bump-plugin.ps1 sample minor
  ./scripts/bump-plugin.ps1 sample patch
  $source = Get-PluginSource sample
  if ($source.Manifest.ui.build -ne ($initialBuild + 3)) { throw "UI build did not advance alongside each release." }
  if ($source.Version -ne "$major.1.1" -or !$source.Manifest.beta) { throw 'Bump lost the Beta flag.' }
  ./scripts/bump-plugin.ps1 sample "$major.2.0" -Stable
  $source = Get-PluginSource sample
  if ($source.Version -ne "$major.2.0" -or $source.Manifest.beta) { throw 'Stable promotion failed.' }
  Assert-Rejected { ./scripts/bump-plugin.ps1 sample "$major.2.0" }
  Assert-Rejected { ./scripts/bump-plugin.ps1 sample 0.0.1 }
  Assert-Rejected { ./scripts/bump-plugin.ps1 sample patch -Stable -Beta }
  Assert-Rejected { ./scripts/bump-plugin.ps1 ../invalid patch }
  Assert-Rejected { ./scripts/bump-plugin.ps1 sample 1.02.3 }

  git init --quiet --bare local.git
  if ($LASTEXITCODE) { throw 'Cannot create test origin.' }
  git init --quiet
  if ($LASTEXITCODE) { throw 'Cannot create local checkout.' }
  git remote add origin "$root/local.git"
  if ($LASTEXITCODE -or (git remote get-url --push origin) -ne "$root/local.git") { throw 'Expected a local test origin.' }
  New-TestRegistry one 1.0.0
  (Get-Content input.json -Raw).Replace('official.one','thirdparty.one') | Set-Content input.json
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -Plan }
  New-TestRegistry one 1.0.0
  $slot = ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -Plan
  if ($slot -cne 'v0-plugins.1') { throw 'Unexpected first archive.' }
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot
  New-TestRegistry two 0.1.0
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin two -MirrorTag v0-plugins.1
  New-TestRegistry one 1.2.0
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -CheckOnly
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot }
  $slot = ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -Plan
  if ($slot -cne 'v0-plugins.2') { throw 'Would overwrite a historical package.' }
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot
  ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot
  New-TestRegistry one 1.1.0
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot }
  New-TestRegistry one 1.2.0
  (Get-Content input.json -Raw).Replace('a' * 64,'b' * 64) | Set-Content input.json
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot }
  New-TestRegistry one 1.3.0
  (Get-Content input.json -Raw).Replace('plugin-one-v1.3.0','v0.6.1') | Set-Content input.json
  Assert-Rejected { ./scripts/publish-plugin-registry.ps1 -Registry input.json -Plugin one -MirrorTag $slot }
  $data = git --git-dir=local.git show refs/heads/plugin-registry:plugins-registry.json | ConvertFrom-Json
  if ($data.plugins.Count -ne 3 -or $data.plugins[0].nameZh -cne '测试' -or $data.plugins[2].version -ne '1.2.0') {
    throw 'Registry lost prior versions or changed metadata.'
  }
  foreach ($i in 0,1,2) {
    $item = $data.plugins[$i]
    $tag = if ($i -lt 2) { 'v0-plugins.1' } else { 'v0-plugins.2' }
    foreach ($arch in 'windows-x64','windows-arm64') {
      if ($item.packages.$arch.url -cne "https://github.com/shixiaozhong/VeloFiles/releases/download/$tag/$($item.id)-$arch.vfplugin") {
        throw 'Invalid compatibility URL.'
      }
    }
  }
  # Exercise the workflow entry point without signing or contacting GitHub.
  $null = New-Item -ItemType Directory -Path .nsh/standalone
  New-TestRegistry sample $source.Version
  Copy-Item input.json .nsh/standalone/plugins-registry.json
  'param($Plugin,$OutDir,[switch]$RegistryOnly)' | Set-Content scripts/package-plugins.ps1
  $mock = @{ assets = @(); uploads = 0; downloads = 0 }
  function gh {
    switch ($args[1]) {
      create {
        if ($args[2] -cne 'v0-plugins.1' -or '--prerelease' -notin $args -or '--latest=false' -notin $args) {
          throw 'Unexpected release creation.'
        }
        git --git-dir=local.git tag $args[2] refs/heads/plugin-registry
      }
      view { ConvertTo-Json -InputObject $mock.assets }
      upload {
        $mock.uploads++
        foreach ($path in $args[5..6]) {
          $mock.assets += @{ name = [IO.Path]::GetFileName($path); digest = 'sha256:' + ('a' * 64); size = 123 }
        }
      }
      download { $mock.downloads++ }
      default { throw "Unexpected gh arguments: $args" }
    }
  }
  $savedRepo, $savedOutput = $env:GITHUB_REPOSITORY, $env:GITHUB_OUTPUT
  try {
    $env:GITHUB_REPOSITORY = 'shixiaozhong/VeloFiles'
    $env:GITHUB_OUTPUT = "$root/output.txt"
    ./scripts/publish-plugin-compatibility.ps1 -Plugin sample
    ./scripts/publish-plugin-compatibility.ps1 -Plugin sample
    if ($mock.uploads -ne 1 -or $mock.downloads -ne 2) { throw 'Retry did not reuse the published bytes.' }
    $mock.assets[0].digest = 'sha256:' + ('b' * 64)
    Assert-Rejected { ./scripts/publish-plugin-compatibility.ps1 -Plugin sample }
  } finally {
    $env:GITHUB_REPOSITORY, $env:GITHUB_OUTPUT = $savedRepo, $savedOutput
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
