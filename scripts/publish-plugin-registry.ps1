#Requires -Version 7.0
<#
.SYNOPSIS
Append a verified package pair to the source repository's compatibility catalog.
Return the shared, immutable asset location with -Plan before uploading.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Registry,
  [Parameter(Mandatory)][string]$Plugin,
  [switch]$Plan,
  [string]$MirrorTag,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath "$PSScriptRoot/../plugin-registry.json" -Raw | ConvertFrom-Json
$ref = "refs/heads/$($config.branch)"
$leaf = 'plugins-registry.json'
$incoming = Get-Content -LiteralPath $Registry -Raw | ConvertFrom-Json -AsHashtable
if ($incoming.schemaVersion -ne 1 -or !$incoming.plugins.Count) { throw 'Empty or unsupported plugin registry.' }
if ($incoming.plugins.Count -ne 1 -or $incoming.plugins[0].official -isnot [bool] -or
    !$incoming.plugins[0].official -or $incoming.plugins[0].id -cne "official.$Plugin") {
  throw "Expected only official.$Plugin."
}
$item = $incoming.plugins[0]
if ($Plugin -cnotmatch '^[a-z0-9]+(-[a-z0-9]+)*$' -or $item.version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or
    $item.packages.Count -ne 2) { throw 'Invalid plugin version or architectures.' }
$tag = "plugin-$Plugin-v$($item.version)"
foreach ($arch in 'windows-x64','windows-arm64') {
  $asset = $item.packages[$arch]
  $name = "$($item.id)-$arch.vfplugin"
  if ($asset.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $asset.assetName -cne $name -or
      $asset.url -cne "https://github.com/$($config.repository)/releases/download/$tag/$name") {
    throw "Missing or invalid $arch package for $tag."
  }
}

# Never check out the index or force-push. Re-read on concurrent plugin publishes.
$utf8NoBom = [Text.UTF8Encoding]::new($false)
$previousEncoding = [Console]::OutputEncoding
[Console]::OutputEncoding = $utf8NoBom
try {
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
  $prior = @($entries | Where-Object { $_.id -ceq $item.id })
  $same = $prior | Where-Object { $_.version -ceq $item.version } | Select-Object -First 1
  if (!$same -and ($prior | Where-Object { [version]$_.version -gt [version]$item.version })) {
    throw "Cannot release an older version of $Plugin."
  }
  # Older clients only accept VeloFiles URLs and fixed filenames. Share one
  # archive across plugins, moving to the next archive before reusing a name.
  $slot = 1
  foreach ($entry in $prior) {
    if ($entry.packages['windows-x64'].url -cmatch '/releases/download/v0-plugins\.([1-9][0-9]*)/') {
      $slot = [Math]::Max($slot, 1 + [int]$Matches[1])
    }
  }
  $archive = if ($same) { $same.packages['windows-x64'].url.Split('/')[-2] } else { "v0-plugins.$slot" }
  if ($archive -cne $tag -and $archive -cne 'v0.6.0' -and $archive -cnotmatch '^v0-plugins\.[1-9][0-9]*$') {
    throw "Invalid compatibility archive: $archive"
  }
  if ($Plan) { return $archive }
  if (!$CheckOnly -and $archive -cne $MirrorTag) { throw 'Compatibility archive changed. Retry publication.' }
  foreach ($asset in $item.packages.Values) {
    $asset.url = "https://github.com/$($config.sourceRepository)/releases/download/$archive/$($asset.assetName)"
  }
  if ($same) {
    foreach ($arch in 'windows-x64','windows-arm64') {
      if ($same.packages[$arch].sha256 -cne $item.packages[$arch].sha256 -or
          $same.packages[$arch].url -cne $item.packages[$arch].url) {
        throw "$Plugin $($item.version) already exists. Bump the version."
      }
    }
    return
  }
  if ($CheckOnly) { return }
  if ($env:GITHUB_SHA -cmatch '^[a-f0-9]{40}$') { $item.sourceCommit = $env:GITHUB_SHA }
  $entries += $item

  $index = [ordered]@{
    schemaVersion = 1
    generatedAt = [DateTime]::UtcNow.ToString('o')
    plugins = $entries
  }
  $blobFile = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
  try {
    [IO.File]::WriteAllText($blobFile, ($index | ConvertTo-Json -Depth 20 -Compress), $utf8NoBom)
    $blob = git hash-object -w -- $blobFile
    if ($LASTEXITCODE) { throw 'Could not store the registry.' }
  } finally {
    if (Test-Path -LiteralPath $blobFile) { Remove-Item -LiteralPath $blobFile }
  }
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
} finally {
  [Console]::OutputEncoding = $previousEncoding
}
