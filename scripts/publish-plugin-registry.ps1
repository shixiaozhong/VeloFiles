#Requires -Version 7.0
<#
.SYNOPSIS
Append verified releases to the plugin-registry branch. Run in the release checkout.
Use -CheckOnly -Plugin NAME before creating an independent release.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Registry,
  [string]$Plugin,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$ref = 'refs/heads/plugin-registry'
$leaf = 'plugins-registry.json'
$incoming = Get-Content -LiteralPath $Registry -Raw | ConvertFrom-Json -AsHashtable
if ($incoming.schemaVersion -ne 1 -or !$incoming.plugins.Count) { throw 'Empty or unsupported plugin registry.' }
if ($Plugin -and ($incoming.plugins.Count -ne 1 -or $incoming.plugins[0].id -cne "official.$Plugin")) {
  throw "Expected only official.$Plugin."
}
foreach ($item in $incoming.plugins) {
  foreach ($arch in 'windows-x64','windows-arm64') {
    $asset = $item.packages[$arch]
    if ($asset.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $asset.assetName -cne "$($item.id)-$arch.vfplugin") {
      throw "Missing verified $arch package for $($item.id)."
    }
  }
}

# Never check out the index or force-push. Re-read on concurrent app/plugin publishes.
for ($attempt = 1; $attempt -le 5; $attempt++) {
  $head = git ls-remote --heads origin $ref
  if ($LASTEXITCODE) { throw 'Could not query the plugin registry branch.' }
  $parents = @()
  $entries = @()
  if ($head) {
    git fetch --quiet --no-tags --depth=1 origin $ref
    if ($LASTEXITCODE) { throw 'Could not fetch the plugin registry.' }
    $base = git rev-parse FETCH_HEAD
    if ($LASTEXITCODE) { throw 'Could not read the registry commit.' }
    $files = @(git ls-tree --name-only $base)
    if ($LASTEXITCODE -or $files.Count -ne 1 -or $files[0] -cne $leaf) {
      throw "Unexpected plugin registry branch structure: $files"
    }
    $parents = @('-p', $base)
    $raw = git show "$($base):$leaf"
    if ($LASTEXITCODE) { throw 'Could not read the existing registry.' }
    $previous = ($raw -join [Environment]::NewLine) | ConvertFrom-Json -AsHashtable
    if ($previous.schemaVersion -ne 1 -or !$previous.plugins.Count) { throw 'Invalid existing registry.' }
    $entries = @($previous.plugins)
  }
  $before = $entries.Count
  foreach ($item in $incoming.plugins) {
    $prior = @($entries | Where-Object { $_.id -ceq $item.id })
    $same = $prior | Where-Object { $_.version -ceq $item.version } | Select-Object -First 1
    if ($same) {
      # App releases may rebuild unchanged plugins. Preserve the original artifacts.
      if ($Plugin) {
        foreach ($arch in 'windows-x64','windows-arm64') {
          if ($same.packages[$arch].sha256 -cne $item.packages[$arch].sha256 -or
              $same.packages[$arch].url -cne $item.packages[$arch].url) {
            throw "$Plugin $($item.version) already exists. Bump the version."
          }
        }
      }
      continue
    }
    if ($Plugin -and ($prior | Where-Object { [version]$_.version -gt [version]$item.version })) {
      throw "Cannot release an older version of $Plugin."
    }
    $entries += $item
  }
  if ($CheckOnly -or $before -eq $entries.Count) { return }

  $index = [ordered]@{
    schemaVersion = 1
    generatedAt = [DateTime]::UtcNow.ToString('o')
    plugins = $entries
  }
  $blob = $index | ConvertTo-Json -Depth 20 -Compress | git hash-object -w --stdin
  if ($LASTEXITCODE) { throw 'Could not store the registry.' }
  # Pass the filename as an argument; Windows pipelines append a CR to mktree records.
  $savedIndex = $env:GIT_INDEX_FILE
  $scratch = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
  try {
    $env:GIT_INDEX_FILE = $scratch
    git update-index --add --cacheinfo "100644,$blob,$leaf"
    if ($LASTEXITCODE) { throw 'Could not prepare the registry index.' }
    $tree = git write-tree
    if ($LASTEXITCODE) { throw 'Could not create the registry tree.' }
  } finally {
    $env:GIT_INDEX_FILE = $savedIndex
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch }
  }
  $commit = git -c user.name=github-actions -c user.email=41898282+github-actions[bot]@users.noreply.github.com commit-tree $tree @parents -m 'Publish verified plugin versions'
  if ($LASTEXITCODE) { throw 'Could not create the registry commit.' }
  git push origin "$($commit):$ref"
  if (!$LASTEXITCODE) { return }
  Start-Sleep -Seconds $attempt
}
throw 'Could not publish the plugin index after 5 attempts.'
