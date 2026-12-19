<#
.SYNOPSIS
Builds all official VeloFiles plugins under `plugins/*/` (both native sidecar Rust crates
and cross-platform JS script plugins) into `.vfplugin` packages and generates a unified
`plugins-registry.json` for GitHub Releases or local Marketplace testing.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$OutDir = ".nsh\plugins",
  [string]$Arch = "",
  [string]$ReleaseTag = "",
  [string]$KeyFile = $env:VELOFILES_PLUGIN_KEY_FILE,
  [switch]$RegistryOnly
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot/plugin-signing.ps1"
# Never pass the Actions secret through to cargo or plugin build scripts.
$signingSeed = $env:VELOFILES_PLUGIN_SIGNING_SEED
$env:VELOFILES_PLUGIN_SIGNING_SEED = $null
$env:VELOFILES_PLUGIN_KEY_FILE = $null
if (!$RegistryOnly -and !$signingSeed -and !$KeyFile) {
  throw "Official plugins require VELOFILES_PLUGIN_SIGNING_SEED or -KeyFile."
}
$signer = Build-PluginSigner
if (!$RegistryOnly) {
  if ($signingSeed -and $KeyFile) { throw "Provide only one plugin signing key." }
  if ($KeyFile) { $signingSeed = Read-PluginSigningSeed (Resolve-Path -LiteralPath $KeyFile).Path }
  $signingSeed = $signingSeed.Trim()
  Assert-OfficialPluginKey (Get-PluginPublicKey $signer $signingSeed)
}
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Resolve-PluginArch([string]$ExplicitArch) {
  $raw = if (-not [string]::IsNullOrWhiteSpace($ExplicitArch)) {
    $ExplicitArch.Trim()
  } elseif (-not [string]::IsNullOrWhiteSpace($env:PROCESSOR_ARCHITEW6432)) {
    $env:PROCESSOR_ARCHITEW6432
  } else {
    $env:PROCESSOR_ARCHITECTURE
  }
  switch ($raw.ToLowerInvariant()) {
    "amd64"   { return @{ Short = "x64"; RustTarget = "x86_64-pc-windows-msvc" } }
    "x64"     { return @{ Short = "x64"; RustTarget = "x86_64-pc-windows-msvc" } }
    "x86_64"  { return @{ Short = "x64"; RustTarget = "x86_64-pc-windows-msvc" } }
    "arm64"   { return @{ Short = "arm64"; RustTarget = "aarch64-pc-windows-msvc" } }
    "aarch64" { return @{ Short = "arm64"; RustTarget = "aarch64-pc-windows-msvc" } }
    default   { throw "Unsupported architecture '$raw'. Expected x64 or arm64." }
  }
}

function New-VfPluginZip([string]$StageDir, [string]$ArchivePath) {
  $signingSeed | & $signer --stdin $StageDir
  if ($LASTEXITCODE -ne 0) { throw "Plugin signing failed." }
  if (Test-Path -LiteralPath $ArchivePath) {
    Remove-Item -LiteralPath $ArchivePath -Force
  }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($StageDir, $ArchivePath)
}

function Get-VerifiedPackageHash([string]$Archive, [string]$Manifest) {
  & $signer --verify $Archive $Manifest
  if ($LASTEXITCODE -ne 0) { throw "Official plugin verification failed for $Archive" }
  return (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
}

$archInfo = Resolve-PluginArch $Arch
$shortArch = $archInfo.Short
$rustTarget = $archInfo.RustTarget

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$resolvedOutDir = if ([System.IO.Path]::IsPathRooted($OutDir)) {
  $OutDir
} else {
  Join-Path $repoRoot $OutDir
}
New-Item -ItemType Directory -Force -Path $resolvedOutDir | Out-Null

$appManifest = Get-Content -LiteralPath (Join-Path $repoRoot "nsh.json") -Raw | ConvertFrom-Json
$tag = if (-not [string]::IsNullOrWhiteSpace($ReleaseTag)) {
  $ReleaseTag.Trim()
} else {
  "v$($appManifest.version)"
}

$pluginsRoot = Join-Path $repoRoot "plugins"
$pluginDirs = Get-ChildItem -LiteralPath $pluginsRoot -Directory | Sort-Object Name

$registryEntries = @()

foreach ($dir in $pluginDirs) {
  $pluginManifestPath = Join-Path $dir.FullName "plugin.json"
  if (-not (Test-Path -LiteralPath $pluginManifestPath -PathType Leaf)) {
    continue
  }
  $manifest = Get-Content -LiteralPath $pluginManifestPath -Raw | ConvertFrom-Json
  $pluginId = [string]$manifest.id
  $runtime = [string]$manifest.runtime
  $entryFile = [string]$manifest.entry
  if ($pluginId -cne "official.$($dir.Name)" -or $runtime -cnotin @("sidecar", "script") -or
      !$entryFile -or [IO.Path]::GetFileName($entryFile) -cne $entryFile) {
    throw "Invalid official plugin manifest in $($dir.Name)."
  }

  if (-not $RegistryOnly) {
    if ($runtime -eq "sidecar") {
      $cargoToml = Join-Path $dir.FullName "Cargo.toml"
      if (-not (Test-Path -LiteralPath $cargoToml -PathType Leaf)) {
        throw "Sidecar plugin '$pluginId' is missing Cargo.toml in $($dir.FullName)"
      }
      Write-Host "Building $pluginId ($rustTarget)..."
      & cargo build --locked --release --manifest-path $cargoToml --target $rustTarget
      if ($LASTEXITCODE -ne 0) {
        throw "cargo build failed for $pluginId ($rustTarget)."
      }

      $exePath = Join-Path $dir.FullName "target\$rustTarget\release\$entryFile"
      if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        throw "Expected sidecar binary not found at $exePath"
      }

      $stageDir = Join-Path $resolvedOutDir "_stage_$($dir.Name)_$shortArch"
      if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
      Copy-Item -LiteralPath $pluginManifestPath -Destination (Join-Path $stageDir "plugin.json") -Force
      Copy-Item -LiteralPath $exePath -Destination (Join-Path $stageDir $entryFile) -Force

      $assetName = "$pluginId-windows-$shortArch.vfplugin"
      New-VfPluginZip $stageDir (Join-Path $resolvedOutDir $assetName)
      Remove-Item -LiteralPath $stageDir -Recurse -Force
    } elseif ($runtime -eq "script") {
      Write-Host "Packaging $pluginId (cross-platform script)..."
      $entryPath = Join-Path $dir.FullName $entryFile
      if (-not (Test-Path -LiteralPath $entryPath -PathType Leaf)) {
        throw "Script entry '$entryFile' not found for $pluginId"
      }
      $stageDir = Join-Path $resolvedOutDir "_stage_$($dir.Name)_any"
      if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
      Copy-Item -LiteralPath $pluginManifestPath -Destination (Join-Path $stageDir "plugin.json") -Force
      Copy-Item -LiteralPath $entryPath -Destination (Join-Path $stageDir $entryFile) -Force

      $assetName = "$pluginId-any.vfplugin"
      New-VfPluginZip $stageDir (Join-Path $resolvedOutDir $assetName)
      Remove-Item -LiteralPath $stageDir -Recurse -Force
    }
  }

  $packages = [ordered]@{}
  if ($runtime -eq "sidecar") {
    foreach ($candidateArch in @("x64", "arm64")) {
      $candAsset = "$pluginId-windows-$candidateArch.vfplugin"
      $candPath = Join-Path $resolvedOutDir $candAsset
      if (Test-Path -LiteralPath $candPath -PathType Leaf) {
        $candHash = Get-VerifiedPackageHash $candPath $pluginManifestPath
        $candSize = (Get-Item -LiteralPath $candPath).Length
        $packages["windows-$candidateArch"] = [ordered]@{
          assetName = $candAsset
          url       = "https://github.com/shixiaozhong/VeloFiles/releases/download/$tag/$candAsset"
          sha256    = $candHash
          size      = $candSize
        }
      } elseif ($RegistryOnly -or $candidateArch -eq $shortArch) {
        throw "Missing official plugin package $candAsset"
      }
    }
  } else {
    $candAsset = "$pluginId-any.vfplugin"
    $candPath = Join-Path $resolvedOutDir $candAsset
    if (Test-Path -LiteralPath $candPath -PathType Leaf) {
      $candHash = Get-VerifiedPackageHash $candPath $pluginManifestPath
      $candSize = (Get-Item -LiteralPath $candPath).Length
      $packages["any"] = [ordered]@{
        assetName = $candAsset
        url       = "https://github.com/shixiaozhong/VeloFiles/releases/download/$tag/$candAsset"
        sha256    = $candHash
        size      = $candSize
      }
    } else { throw "Missing official plugin package $candAsset" }
  }

  $extensions = [System.Collections.Generic.List[string]]::new()
  if ($manifest.contributes -and $manifest.contributes.previewers) {
    foreach ($pr in $manifest.contributes.previewers) {
      if ($pr.extensions) {
        foreach ($ext in @($pr.extensions)) {
          $norm = [string]$ext
          if ($norm -and -not $extensions.Contains($norm)) {
            $extensions.Add($norm)
          }
        }
      }
    }
  }

  $tags = [System.Collections.Generic.List[string]]::new()
  if ($manifest.tags) {
    foreach ($tVal in @($manifest.tags)) {
      if ($tVal) { $tags.Add([string]$tVal) }
    }
  }
  $perms = [System.Collections.Generic.List[string]]::new()
  if ($manifest.permissions) {
    foreach ($pVal in @($manifest.permissions)) {
      if ($pVal) { $perms.Add([string]$pVal) }
    }
  }
  $category = if ($manifest.category) { [string]$manifest.category } else { "automation" }

  $actionsCount = if ($manifest.contributes -and $manifest.contributes.actions) { @($manifest.contributes.actions).Count } else { 0 }
  $previewersCount = if ($manifest.contributes -and $manifest.contributes.previewers) { @($manifest.contributes.previewers).Count } else { 0 }

  $registryEntries += [ordered]@{
    id              = $pluginId
    name            = [string]$manifest.name
    nameZh          = [string]$manifest.nameZh
    version         = [string]$manifest.version
    author          = [string]$manifest.author
    description     = [string]$manifest.description
    descriptionZh   = [string]$manifest.descriptionZh
    icon            = [string]$manifest.icon
    category        = $category
    tags            = $tags
    official        = $true
    minAppVersion   = [string]$manifest.minAppVersion
    runtime         = $runtime
    permissions     = $perms
    extensions      = $extensions
    actionsCount    = $actionsCount
    previewersCount = $previewersCount
    packages        = $packages
  }
}

if (!$registryEntries.Count) { throw "No official plugins found." }
$listedAssets = foreach ($item in $registryEntries) {
  foreach ($package in $item.packages.Values) { $package.assetName }
}
foreach ($archive in Get-ChildItem -LiteralPath $resolvedOutDir -File -Filter "*.vfplugin") {
  if ($archive.Name -cnotin $listedAssets) { throw "Unexpected plugin package $($archive.Name)" }
}
$registryPath = Join-Path $resolvedOutDir "plugins-registry.json"
$registry = [ordered]@{
  schemaVersion = 1
  generatedAt   = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  plugins       = $registryEntries
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText(
  $registryPath,
  ($registry | ConvertTo-Json -Depth 10),
  $utf8NoBom
)

Write-Host "Updated $registryPath ($($registryEntries.Count) plugin(s))"
