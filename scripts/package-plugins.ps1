<#
.SYNOPSIS
Builds one independent plugin release, or all official plugins for local testing.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$OutDir = "",
  [string]$Plugin = "",
  [string]$Arch = "",
  [string]$KeyFile = $env:VELOFILES_PLUGIN_KEY_FILE,
  [string]$UiKey = $env:VELOFILES_UI_KEY_FILE,
  [string]$UiCert = $env:VELOFILES_UI_CERT_FILE,
  [switch]$RegistryOnly
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot/plugin-signing.ps1"
# Never pass the Actions secret through to cargo or plugin build scripts.
$signingSeed = $env:VELOFILES_PLUGIN_SIGNING_SEED
$env:VELOFILES_PLUGIN_SIGNING_SEED = $null
$env:VELOFILES_PLUGIN_KEY_FILE = $null
$env:VELOFILES_UI_KEY_FILE = $null
$env:VELOFILES_UI_CERT_FILE = $null
. "$PSScriptRoot/plugin-ui.ps1"
. "$PSScriptRoot/plugin-version.ps1"
$pluginsRoot = Join-Path $PSScriptRoot "../plugins"
if ($Plugin) {
  $source = Get-PluginSource $Plugin
  if (!$OutDir) { $OutDir = ".nsh/plugin-releases/$($source.Tag)" }
} else {
  if (!$OutDir) { $OutDir = ".nsh/plugins" }
  foreach ($dir in Get-ChildItem -LiteralPath $pluginsRoot -Directory) {
    if (Test-Path -LiteralPath (Join-Path $dir.FullName 'plugin.json')) {
      $null = Get-PluginSource $dir.Name
    }
  }
}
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

$pluginDirs = Get-ChildItem -LiteralPath $pluginsRoot -Directory |
  Where-Object { !$Plugin -or $_.Name -ceq $Plugin } | Sort-Object Name

# Source manifests supply the metadata and independent release URLs.
$repository = (Get-Content -LiteralPath "$repoRoot/plugin-registry.json" -Raw | ConvertFrom-Json).repository
$selection = @()
if ($Plugin) { $selection += $Plugin }
$catalog = @(& $signer --catalog $pluginsRoot $repository @selection | ConvertFrom-Json -AsHashtable)
$devCatalog = ConvertTo-Json -InputObject $catalog -Depth 20
if ($LASTEXITCODE -ne 0 -or !$catalog) { throw "Could not read the built-in plugin catalog." }
if ($Plugin) {
  $catalog = @($catalog | Where-Object { $_.id -ceq "official.$Plugin" })
  if ($catalog.Count -ne 1) { throw "Missing plugin $Plugin in compiled catalog." }
}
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
  if ($pluginId -cne "official.$($dir.Name)" -or $runtime -cnotin "sidecar","nsh-extension" -or
      !$entryFile -or [IO.Path]::GetFileName($entryFile) -cne $entryFile) {
    throw "Invalid official plugin manifest in $($dir.Name)."
  }

  if (-not $RegistryOnly) {
    if ($runtime -ceq "sidecar") {
      $cargoToml = Join-Path $dir.FullName "Cargo.toml"
      if (-not (Test-Path -LiteralPath $cargoToml -PathType Leaf)) {
        throw "Sidecar plugin '$pluginId' is missing Cargo.toml in $($dir.FullName)"
      }
      $nativeTargetDir = if (-not [string]::IsNullOrWhiteSpace($env:VELOFILES_PLUGIN_NATIVE_TARGET_DIR)) {
        $env:VELOFILES_PLUGIN_NATIVE_TARGET_DIR
      } else {
        "$repoRoot/.nsh/native"
      }
      Write-Host "Building $pluginId ($rustTarget)..."
      & cargo build --locked --release --manifest-path $cargoToml --target $rustTarget --target-dir $nativeTargetDir
      if ($LASTEXITCODE -ne 0) {
        throw "cargo build failed for $pluginId ($rustTarget)."
      }

      $exePath = Join-Path $nativeTargetDir "$rustTarget\release\$entryFile"
      if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        throw "Expected sidecar binary not found at $exePath"
      }
    }

    $stageDir = Join-Path $resolvedOutDir "_stage_$($dir.Name)_$shortArch"
    if (Test-Path -LiteralPath $stageDir) { throw "Staging path already exists: $stageDir" }
    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    try {
      Copy-Item -LiteralPath $pluginManifestPath -Destination (Join-Path $stageDir "plugin.json") -Force
      if ($runtime -ceq "sidecar") {
        Copy-Item -LiteralPath $exePath -Destination (Join-Path $stageDir $entryFile) -Force
      }
      if ($manifest.ui) {
        New-PluginUiPackage -Directory $dir.FullName -Destination (Join-Path $stageDir 'ui.nshpkg') -Key $UiKey -Certificate $UiCert
      }

      $assetName = "$pluginId-windows-$shortArch.vfplugin"
      New-VfPluginZip $stageDir (Join-Path $resolvedOutDir $assetName)
    } finally {
      if (Test-Path -LiteralPath $stageDir) {
        $resolvedStage = (Resolve-Path -LiteralPath $stageDir).Path
        if ((Split-Path $resolvedStage -Parent) -eq (Resolve-Path -LiteralPath $resolvedOutDir).Path) {
          Remove-Item -LiteralPath $resolvedStage -Recurse -Force
        }
      }
    }
  }

  $item = $catalog | Where-Object { $_.id -ceq $pluginId }
  if (!$item -or $item.version -cne $manifest.version -or [bool]$item.beta -ne [bool]$manifest.beta) {
    throw "Missing or outdated catalog entry for $pluginId"
  }
  $packages = [ordered]@{}
  foreach ($candidateArch in @("x64", "arm64")) {
    $candAsset = "$pluginId-windows-$candidateArch.vfplugin"
    $candPath = Join-Path $resolvedOutDir $candAsset
    if (Test-Path -LiteralPath $candPath -PathType Leaf) {
      $candHash = Get-VerifiedPackageHash $candPath $pluginManifestPath
      $candSize = (Get-Item -LiteralPath $candPath).Length
      $packages["windows-$candidateArch"] = [ordered]@{
        assetName = $candAsset
        url       = $item.packages["windows-$candidateArch"].url
        sha256    = $candHash
        size      = $candSize
      }
    } elseif ($RegistryOnly -or $candidateArch -eq $shortArch) {
      throw "Missing official plugin package $candAsset"
    }
  }

  $item.packages = $packages
  $registryEntries += $item
}

if ($registryEntries.Count -ne $catalog.Count) { throw "Plugin catalog does not match the source manifests." }
$listedAssets = foreach ($item in $registryEntries) {
  foreach ($package in $item.packages.Values) { $package.assetName }
}
# Older developer builds may still have signed script archives in the local cache.
# Never include these in a registry. Release staging remains strict about extra files.
$localCache = !$RegistryOnly -and !$Plugin -and
  ([IO.Path]::GetFullPath($resolvedOutDir) -eq [IO.Path]::GetFullPath((Join-Path $repoRoot ".nsh/plugins")))
foreach ($archive in Get-ChildItem -LiteralPath $resolvedOutDir -File -Filter "*.vfplugin") {
  if ($localCache -and $archive.Name -cmatch '^official\.[a-z0-9-]+-any\.vfplugin$') {
    Write-Warning "Ignoring retired local script package $($archive.Name)"
    continue
  }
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

if ($localCache) { [IO.File]::WriteAllText("$resolvedOutDir/catalog.dev.json", $devCatalog, $utf8NoBom) }
Write-Host "Updated $registryPath ($($registryEntries.Count) plugin(s))"
