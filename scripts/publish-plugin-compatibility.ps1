#Requires -Version 7.0
# v0.7 and v0.8 reject packages outside the app repository. Store one copy
# per architecture there, then let VeloFiles-Plugins publish the verified bytes.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Plugin)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/plugin-version.ps1"
$source = Get-PluginSource $Plugin
$config = Get-Content "$PSScriptRoot/../plugin-registry.json" -Raw | ConvertFrom-Json
$repo = $config.sourceRepository
if ($repo -cne $env:GITHUB_REPOSITORY) { throw 'Unexpected source repository.' }
$dir = '.nsh/standalone'
$registry = "$dir/plugins-registry.json"
& "$PSScriptRoot/package-plugins.ps1" -Plugin $Plugin -OutDir $dir -RegistryOnly
$tag = & "$PSScriptRoot/publish-plugin-registry.ps1" -Registry $registry -Plugin $Plugin -Plan
$existing = git ls-remote --tags origin "refs/tags/$tag"
if ($LASTEXITCODE) { throw 'Cannot query compatibility archive.' }
if (!$existing) {
  if ($tag -cnotmatch '^v0-plugins\.[1-9][0-9]*$') { throw "Missing historical release $tag." }
  # Concurrent plugin jobs can race to create the same archive. Never replace it.
  gh release create $tag --repo $repo --prerelease --latest=false --target $env:GITHUB_SHA `
    --title "Plugin compatibility archive $($tag.Split('.')[-1])" `
    --notes "For older VeloFiles clients. Current plugin releases: https://github.com/$($config.repository)/releases"
  if ($LASTEXITCODE) { Start-Sleep -Seconds 3 }
}
function Get-ArchiveAssets {
  $assets = gh release view $tag --repo $repo --json assets --jq '.assets' | ConvertFrom-Json
  if ($LASTEXITCODE) { throw "Cannot read $tag." }
  return $assets
}
$assets = @(Get-ArchiveAssets)
$missing = @()
foreach ($arch in 'windows-x64','windows-arm64') {
  $name = "$($source.Manifest.id)-$arch.vfplugin"
  if ($name -cin $assets.name) {
    # A retry may have rebuilt different bytes. Reverify the published bytes
    # against the selected source manifest before completing a partial upload.
    gh release download $tag --repo $repo --dir $dir --pattern $name --clobber
    if ($LASTEXITCODE) { throw "Cannot recover $name." }
  } else {
    if ($tag -notlike 'v0-plugins.*') { throw "Missing historical package $name." }
    $missing += "$dir/$name"
  }
}
if ($missing.Count -ne 2) {
  & "$PSScriptRoot/package-plugins.ps1" -Plugin $Plugin -OutDir $dir -RegistryOnly
}
& "$PSScriptRoot/publish-plugin-registry.ps1" -Registry $registry -Plugin $Plugin -CheckOnly
if ($missing.Count) {
  gh release upload $tag --repo $repo @missing
  if ($LASTEXITCODE) { throw 'Compatibility archive upload failed.' }
}
$assets = @(Get-ArchiveAssets)
$item = (Get-Content $registry -Raw | ConvertFrom-Json -AsHashtable).plugins[0]
foreach ($package in $item.packages.Values) {
  $asset = $assets | Where-Object name -CEQ $package.assetName
  if ($asset.digest -cne "sha256:$($package.sha256)" -or $asset.size -ne $package.size) {
    throw "Remote package mismatch: $($package.assetName)"
  }
}
& "$PSScriptRoot/publish-plugin-registry.ps1" -Registry $registry -Plugin $Plugin -MirrorTag $tag
"version=$($source.Version)" | Add-Content -LiteralPath $env:GITHUB_OUTPUT
