# Shared by the build and verification jobs. Validate the entire selection before signing.
. "$PSScriptRoot/plugin-version.ps1"

function Get-PluginSelection([string]$Selection) {
  $fields = $Selection | ConvertFrom-Json -AsHashtable
  $names = @()
  foreach ($field in $fields.Keys) {
    if ($field -ceq 'plugin') {
      $names += @(([string]$fields[$field] -split '[,，\s]+') | Where-Object { $_ })
    } elseif ($fields[$field] -eq $true) {
      $names += $field
    }
  }
  if (!$names.Count) { throw 'Select at least one plugin.' }
  $sources = @()
  foreach ($name in $names) {
    if ($name -cnotin $sources.Name) { $sources += Get-PluginSource $name }
  }
  return $sources
}

function New-VerifiedPluginBatch {
  param(
    [Parameter(Mandatory)][string]$Selection,
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Commit,
    [Parameter(Mandatory)]$Catalog
  )
  if ($Tag -cnotmatch '^plugins-[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[1-9][0-9]*$' -or
      $Commit -cnotmatch '^[a-f0-9]{40}$' -or $Catalog.schemaVersion -ne 1 -or !$Catalog.plugins.Count) {
    throw 'Invalid batch tag, revision or published catalog.'
  }
  $repo = (Get-Content "$PSScriptRoot/../plugin-registry.json" -Raw | ConvertFrom-Json).repository
  $sources = @(Get-PluginSelection $Selection)
  $out = '.nsh/verified'
  $null = New-Item -ItemType Directory -Path $out
  $entries = foreach ($source in $sources) {
    $name = $source.Name
    $id = $source.Manifest.id
    $dir = ".nsh/standalone/$name"
    $prior = @($Catalog.plugins | Where-Object { $_.id -ceq $id })
    $existing = $prior | Where-Object { $_.version -ceq $source.Version } | Select-Object -First 1
    if (!$existing -and ($prior | Where-Object { [version]$_.version -gt [version]$source.Version })) {
      throw "Cannot publish an older version of $name."
    }
    if ($existing) {
      # Reuse the original signed bytes, including versions from earlier batches.
      foreach ($arch in 'windows-x64','windows-arm64') {
        $file = "$id-$arch.vfplugin"
        $asset = $existing.packages[$arch]
        $oldTag = $asset.url.Split('/')[-2]
        if (($oldTag -cne $source.Tag -and $oldTag -cne 'v0.6.0' -and
            $oldTag -cnotmatch '^plugins-[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[1-9][0-9]*$') -or
            $asset.url -cne "https://github.com/$repo/releases/download/$oldTag/$file") {
          throw "Invalid prior URL for $file."
        }
        Invoke-WebRequest $asset.url -OutFile "$dir/$file" -MaximumRetryCount 2
      }
    }
    & "$PSScriptRoot/package-plugins.ps1" -Plugin $name -OutDir $dir -RegistryOnly | Out-Host
    $entry = (Get-Content "$dir/plugins-registry.json" -Raw | ConvertFrom-Json -AsHashtable).plugins[0]
    if ($entry.id -cne $id -or $entry.version -cne $source.Version) { throw "Unexpected package for $name." }
    $entry['sourceCommit'] = $Commit
    foreach ($arch in 'windows-x64','windows-arm64') {
      $asset = $entry.packages[$arch]
      if ($existing) {
        if ($asset.sha256 -cne $existing.packages[$arch].sha256) { throw "Published hash mismatch for $name." }
        $asset.url = $existing.packages[$arch].url
      } else {
        $asset.url = "https://github.com/$repo/releases/download/$Tag/$($asset.assetName)"
      }
      Copy-Item -LiteralPath "$dir/$($asset.assetName)" -Destination $out
    }
    $entry
  }
  [ordered]@{ schemaVersion = 1; batchTag = $Tag; plugins = @($entries) } |
    ConvertTo-Json -Depth 20 | Set-Content "$out/plugins-registry.json" -Encoding utf8NoBOM
}
