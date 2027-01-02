#Requires -Version 7.0
# Exercise version editing in an isolated folder and check the distribution boundary.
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
foreach ($file in 'plugin-version.ps1','bump-plugin.ps1','plugin-batch.ps1') {
  Copy-Item -LiteralPath "$repo/scripts/$file" -Destination "$root/scripts"
}
function Assert-Rejected([scriptblock]$Action) {
  try { & $Action } catch { return }
  throw "Expected failure: $Action"
}
Push-Location -LiteralPath $root
try {
  . ./scripts/plugin-batch.ps1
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

  $config = Get-Content plugin-registry.json -Raw | ConvertFrom-Json
  if ($config.sourceRepository -cne 'shixiaozhong/VeloFiles' -or $config.repository -cne 'shixiaozhong/VeloFiles-Plugins') {
    throw 'Plugin source and distribution must stay separate.'
  }
  $workflow = Get-Content "$repo/.github/workflows/release-plugin.yml" -Raw
  foreach ($manifest in Get-ChildItem "$repo/plugins/*/plugin.json") {
    if (!$workflow.Contains("      $($manifest.Directory.Name):")) { throw "Missing checkbox for $manifest." }
  }
  if ($workflow -match 'contents:\s*write|gh release (create|upload)|git push origin .*plugin-registry' -or
      !$workflow.Contains("repository: $($config.repository)") -or !$workflow.Contains('refs/heads/incoming/')) {
    throw 'Only the distribution repository may publish plugin releases.'
  }
  $null = New-Item -ItemType Directory plugins/other
  @{id='official.other'; official=$true; runtime='nsh-extension'; version='0.3.0'; beta=$true} | ConvertTo-Json |
    Set-Content plugins/other/plugin.json
  Assert-Rejected { Get-PluginSelection '{"plugin":"","sample":false}' }
  Assert-Rejected { Get-PluginSelection '{"plugin":"sample,../invalid"}' }
  $selection = '{"sample":true,"plugin":"sample, other","other":true}'
  if (@(Get-PluginSelection $selection).Count -ne 2 -or (Get-PluginSelection '{"plugin":"sample"}').Name -ne 'sample') {
    throw 'Incorrect single or combined plugin selection.'
  }
  # Provide the pair normally emitted by the native package verifier.
  @'
param($Plugin, $OutDir, [switch]$RegistryOnly)
$source = Get-PluginSource $Plugin
$item = $source.Manifest
$packages = @{}
$null = New-Item -ItemType Directory -Force $OutDir
foreach ($arch in 'windows-x64','windows-arm64') {
  $file = "$($item.id)-$arch.vfplugin"
  $file | Set-Content "$OutDir/$file"
  $packages[$arch] = @{assetName = $file; url = 'local'; sha256 = 'a' * 64}
}
$item | Add-Member -NotePropertyName packages -NotePropertyValue $packages
@{plugins = @($item)} | ConvertTo-Json -Depth 10 | Set-Content "$OutDir/plugins-registry.json"
'@ | Set-Content scripts/package-plugins.ps1
  $catalog = @{ schemaVersion = 1; plugins = @(@{id = 'official.other'; version = '0.2.0'}) }
  $tag = 'plugins-2027.01.02-42'
  New-VerifiedPluginBatch -Selection $selection -Tag $tag -Commit ('c' * 40) -Catalog $catalog
  $batch = Get-Content .nsh/verified/plugins-registry.json -Raw | ConvertFrom-Json -AsHashtable
  if ($batch.batchTag -cne $tag -or $batch.plugins.Count -ne 2 -or
      @(Get-ChildItem .nsh/verified/*.vfplugin).Count -ne 4) { throw 'Incomplete batch.' }
  foreach ($item in $batch.plugins) {
    foreach ($arch in 'windows-x64','windows-arm64') {
      $url = "https://github.com/$($config.repository)/releases/download/$tag/$($item.id)-$arch.vfplugin"
      if ($item.packages[$arch].url -cne $url) { throw "Wrong batch URL for $arch." }
    }
  }
  Write-Host 'Plugin selection, version and batch tests passed.'
} finally {
  Pop-Location
  $resolved = (Resolve-Path -LiteralPath $root).Path
  if ($resolved -eq $root -and $resolved.StartsWith((Join-Path $repo '.nsh/release-test-')) -and
      !(Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint)) {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
