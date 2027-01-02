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
foreach ($file in 'plugin-version.ps1','bump-plugin.ps1') {
  Copy-Item -LiteralPath "$repo/scripts/$file" -Destination "$root/scripts"
}
function Assert-Rejected([scriptblock]$Action) {
  try { & $Action } catch { return }
  throw "Expected failure: $Action"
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

  $config = Get-Content plugin-registry.json -Raw | ConvertFrom-Json
  if ($config.sourceRepository -cne 'shixiaozhong/VeloFiles' -or $config.repository -cne 'shixiaozhong/VeloFiles-Plugins') {
    throw 'Plugin source and distribution must stay separate.'
  }
  $workflow = Get-Content "$repo/.github/workflows/release-plugin.yml" -Raw
  if ($workflow -match 'contents:\s*write|gh release (create|upload)|git push origin .*plugin-registry' -or
      !$workflow.Contains("repository: $($config.repository)") -or !$workflow.Contains('refs/heads/incoming/')) {
    throw 'Only the distribution repository may publish plugin releases.'
  }
  Write-Host 'Plugin version and distribution boundary tests passed.'
} finally {
  Pop-Location
  $resolved = (Resolve-Path -LiteralPath $root).Path
  if ($resolved -eq $root -and $resolved.StartsWith((Join-Path $repo '.nsh/release-test-')) -and
      !(Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint)) {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
