<#
.SYNOPSIS
Builds VeloFiles for Windows with the background NTFS/ReFS indexing service bundled.

.DESCRIPTION
Builds `VeloFilesIndexService.exe` in release mode, runs `nsh package --target windows`,
copies `VeloFilesIndexService.exe` alongside `VeloFiles.exe`, refreshes `VeloFiles.zip`,
and compiles the Inno Setup installer (`VeloFiles-setup.exe`) when `ISCC.exe` is available.
#>
param(
  [string]$OutDir = ".nsh\out",
  [switch]$SkipServiceBuild,
  [switch]$SkipInstaller,
  [string]$IsccPath = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$resolvedOutDir = if ([System.IO.Path]::IsPathRooted($OutDir)) {
  $OutDir
} else {
  Join-Path $repoRoot $OutDir
}

function Resolve-IsccExecutable([string]$ExplicitPath) {
  $candidates = New-Object System.Collections.Generic.List[string]
  if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
    $candidates.Add($ExplicitPath)
  }
  $onPath = Get-Command "ISCC.exe" -ErrorAction SilentlyContinue
  if ($null -ne $onPath) {
    $candidates.Add($onPath.Source)
  }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"))
  }
  $candidates.Add("C:\Program Files (x86)\Inno Setup 6\ISCC.exe")
  $candidates.Add("C:\Program Files\Inno Setup 6\ISCC.exe")

  foreach ($candidate in $candidates) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  return $null
}

Push-Location $repoRoot
try {
  if (-not $SkipServiceBuild) {
    Write-Host "[1/5] Building VeloFilesIndexService (release)..."
    & cargo build --release --manifest-path "ext\quick-search\Cargo.toml" --bin "VeloFilesIndexService"
    if ($LASTEXITCODE -ne 0) {
      throw "cargo build failed for VeloFilesIndexService (exit code $LASTEXITCODE)."
    }
  } else {
    Write-Host "[1/5] Skipping VeloFilesIndexService build (-SkipServiceBuild)."
  }

  $serviceSrc = Join-Path $repoRoot "ext\quick-search\target\release\VeloFilesIndexService.exe"
  if (-not (Test-Path -LiteralPath $serviceSrc -PathType Leaf)) {
    throw "Missing service binary at '$serviceSrc'. Run without -SkipServiceBuild first."
  }

  Write-Host "[2/5] Packaging VeloFiles desktop app with nsh..."
  & nsh package --target windows -o $resolvedOutDir
  if ($LASTEXITCODE -ne 0) {
    throw "nsh package failed (exit code $LASTEXITCODE)."
  }

  $stageDir = Join-Path $resolvedOutDir "VeloFiles"
  if (-not (Test-Path -LiteralPath $stageDir -PathType Container)) {
    throw "Expected packaged directory at '$stageDir'."
  }

  Write-Host "[3/5] Bundling VeloFilesIndexService.exe into VeloFiles directory..."
  $bundledService = Join-Path $stageDir "VeloFilesIndexService.exe"
  Copy-Item -LiteralPath $serviceSrc -Destination $bundledService -Force

  Write-Host "[4/5] Rebuilding portable ZIP with bundled service binary..."
  $zipPath = Join-Path $resolvedOutDir "VeloFiles.zip"
  if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
  }
  Add-Type -AssemblyName "System.IO.Compression.FileSystem"
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stageDir,
    $zipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $true
  )

  $zipArchive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    $hasServiceEntry = $false
    foreach ($entry in $zipArchive.Entries) {
      if ($entry.FullName -replace '\\', '/' -eq "VeloFiles/VeloFilesIndexService.exe") {
        $hasServiceEntry = $true
        break
      }
    }
    if (-not $hasServiceEntry) {
      throw "Verification failed: VeloFiles/VeloFilesIndexService.exe missing from '$zipPath'."
    }
  } finally {
    $zipArchive.Dispose()
  }

  $issPath = Join-Path $resolvedOutDir "VeloFiles.iss"
  $setupPath = Join-Path $resolvedOutDir "VeloFiles-setup.exe"
  if (-not $SkipInstaller) {
    $iscc = Resolve-IsccExecutable $IsccPath
    if ($null -ne $iscc -and (Test-Path -LiteralPath $issPath -PathType Leaf)) {
      Write-Host "[5/5] Compiling Inno Setup installer using '$iscc'..."
      & $iscc "/O$resolvedOutDir" $issPath
      if ($LASTEXITCODE -ne 0) {
        throw "ISCC.exe failed (exit code $LASTEXITCODE)."
      }
    } else {
      Write-Warning "Inno Setup 6 (ISCC.exe) not found or VeloFiles.iss missing; skipped installer build."
    }
  } else {
    Write-Host "[5/5] Skipping Inno Setup installer build (-SkipInstaller)."
  }

  Write-Host ""
  $manifest = Get-Content -LiteralPath (Join-Path $repoRoot "nsh.json") -Raw | ConvertFrom-Json
  $appVersion = [string]$manifest.version
  $releaseDir = Join-Path $resolvedOutDir "release"
  if (Test-Path -LiteralPath $releaseDir) {
    Remove-Item -LiteralPath $releaseDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null

  $releaseAssets = New-Object System.Collections.Generic.List[string]
  $versionedZip = Join-Path $releaseDir "VeloFiles-v${appVersion}-windows-x64-portable.zip"
  Copy-Item -LiteralPath $zipPath -Destination $versionedZip -Force
  $releaseAssets.Add($versionedZip)

  if (Test-Path -LiteralPath $setupPath -PathType Leaf) {
    $versionedSetup = Join-Path $releaseDir "VeloFiles-v${appVersion}-windows-x64-setup.exe"
    Copy-Item -LiteralPath $setupPath -Destination $versionedSetup -Force
    $releaseAssets.Add($versionedSetup)
  }

  $checksumLines = foreach ($asset in $releaseAssets) {
    $hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $(Split-Path -Leaf $asset)"
  }
  $checksumFile = Join-Path $releaseDir "SHA256SUMS.txt"
  Set-Content -LiteralPath $checksumFile -Value $checksumLines -Encoding ascii
  $releaseAssets.Add($checksumFile)

  Write-Host "Packaged artifacts in ${resolvedOutDir}:"
  foreach ($artifact in @(
    (Join-Path $stageDir "VeloFiles.exe"),
    $bundledService,
    $zipPath,
    $setupPath
  )) {
    if (Test-Path -LiteralPath $artifact -PathType Leaf) {
      $info = Get-Item -LiteralPath $artifact
      $mb = [math]::Round($info.Length / 1MB, 2)
      Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
    }
  }
  Write-Host ""
  Write-Host "Versioned release assets in ${releaseDir}:"
  foreach ($asset in $releaseAssets) {
    $info = Get-Item -LiteralPath $asset
    $mb = [math]::Round($info.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
  }
} finally {
  Pop-Location
}
