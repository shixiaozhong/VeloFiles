# Shared by version editing, packaging and independent release validation (PowerShell 7).
function Get-PluginSource([string]$Name) {
  if ($Name -cnotmatch '\A[a-z0-9]+(-[a-z0-9]+)*\z') { throw "Invalid plugin name: $Name" }
  $dir = Join-Path $PSScriptRoot "../plugins/$Name"
  $utf8 = [Text.UTF8Encoding]::new($false, $true)
  $files = [ordered]@{}
  foreach ($leaf in 'plugin.json','Cargo.toml','Cargo.lock') {
    $path = Join-Path $dir $leaf
    $files[$leaf] = [IO.File]::ReadAllText($path, $utf8)
  }
  $manifest = $files['plugin.json'] | ConvertFrom-Json
  if ($manifest.id -cne "official.$Name" -or $manifest.official -ne $true -or $manifest.runtime -cne 'sidecar') {
    throw "Invalid official plugin '$Name'."
  }
  $version = [string]$manifest.version
  if ($version -cnotmatch '\A(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\z') {
    throw "Expected a major.minor.patch plugin version, got '$version'. Use beta for preview releases."
  }
  if ($manifest.PSObject.Properties['beta'] -and $manifest.beta -isnot [bool]) { throw "beta must be boolean." }
  $escaped = [regex]::Escape($version)
  $patterns = @{
    'plugin.json' = '(?m)^(?<before>[ \t]*"version"\s*:\s*")' + $escaped + '(?=")'
    'Cargo.toml' = '(?m)(?<before>^\[package\]\s+name\s*=\s*"velofiles-' + $Name + '"\s+version\s*=\s*")' + $escaped + '(?=")'
    'Cargo.lock' = '(?m)(?<before>^\[\[package\]\]\s+name = "velofiles-' + $Name + '"\s+version = ")' + $escaped + '(?=")'
  }
  foreach ($leaf in $files.Keys) {
    if ([regex]::Matches($files[$leaf], $patterns[$leaf]).Count -ne 1) {
      throw "Check $Name/$leaf. Its package version must match plugin.json ($version)."
    }
  }
  return [pscustomobject]@{
    Name = $Name; Directory = $dir; Manifest = $manifest; Version = $version
    Files = $files; Patterns = $patterns; Tag = "plugin-$Name-v$version"
  }
}
