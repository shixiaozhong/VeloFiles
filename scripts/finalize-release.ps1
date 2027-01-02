<#
.SYNOPSIS
Generates the unified NSH auto-update manifest (`latest.json`, signature, delta patches)
and `SHA256SUMS.txt` for all release archives in a directory (supports multi-arch Windows x64 + ARM64).
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(Mandatory = $true)]
  [string]$ReleaseDir,
  [string]$ReleaseTag = "",
  [string]$UpdateKeyPath = "",
  [string[]]$PreviousArchives = @(),
  [switch]$NumberedDownloads,
  [switch]$SkipUpdateManifest,
  [switch]$SkipChecksums
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$resolvedReleaseDir = if ([System.IO.Path]::IsPathRooted($ReleaseDir)) {
  $ReleaseDir
} else {
  Join-Path $repoRoot $ReleaseDir
}

if (-not (Test-Path -LiteralPath $resolvedReleaseDir -PathType Container)) {
  throw "Release directory '$resolvedReleaseDir' does not exist."
}

Push-Location $repoRoot
try {
  $manifest = Get-Content -LiteralPath (Join-Path $repoRoot "nsh.json") -Raw | ConvertFrom-Json
  $appVersion = [string]$manifest.version
  $effectiveTag = if (-not [string]::IsNullOrWhiteSpace($ReleaseTag)) {
    $ReleaseTag.Trim()
  } else {
    "v$appVersion"
  }

  $updateArchives = @(
    Get-ChildItem -LiteralPath $resolvedReleaseDir -Filter "*.zip" -File |
      Where-Object { $_.Name -match '^VeloFiles-.+-windows-(x86_64|aarch64)\.zip$' } |
      Sort-Object Name |
      ForEach-Object { $_.FullName }
  )

  if (-not $SkipUpdateManifest -and $null -ne $manifest.updater) {
    if ($updateArchives.Count -eq 0) {
      throw "No canonical NSH update archives (VeloFiles-*-windows-{x86_64,aarch64}.zip) found in '$resolvedReleaseDir'."
    }

    $escapedVer = [regex]::Escape($appVersion)
    $sectionPattern = "(?ms)^##\s+\[${escapedVer}\][^\r\n]*\r?\n(.*?)(?=^##\s+\[|\z)"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $notesTempDir = Join-Path $resolvedReleaseDir ".notes-tmp"
    New-Item -ItemType Directory -Path $notesTempDir -Force | Out-Null

    try {
      $notesPath = $null
      $changelogPath = Join-Path $repoRoot "CHANGELOG.md"
      if (Test-Path -LiteralPath $changelogPath -PathType Leaf) {
        $changelogText = Get-Content -LiteralPath $changelogPath -Raw -Encoding utf8
        $sectionMatch = [regex]::Match($changelogText, $sectionPattern)
        if ($sectionMatch.Success -and -not [string]::IsNullOrWhiteSpace($sectionMatch.Groups[1].Value)) {
          $notesPath = Join-Path $notesTempDir "release-notes.md"
          [System.IO.File]::WriteAllText($notesPath, $sectionMatch.Groups[1].Value.Trim(), $utf8NoBom)
        }
      }

      $zhNotesPath = $null
      $zhChangelogPath = Join-Path $repoRoot "CHANGELOG.zh-CN.md"
      if (Test-Path -LiteralPath $zhChangelogPath -PathType Leaf) {
        $zhChangelogText = Get-Content -LiteralPath $zhChangelogPath -Raw -Encoding utf8
        $zhSectionMatch = [regex]::Match($zhChangelogText, $sectionPattern)
        if ($zhSectionMatch.Success -and -not [string]::IsNullOrWhiteSpace($zhSectionMatch.Groups[1].Value)) {
          $zhNotesPath = Join-Path $notesTempDir "release-notes.zh.md"
          [System.IO.File]::WriteAllText($zhNotesPath, $zhSectionMatch.Groups[1].Value.Trim(), $utf8NoBom)
        }
      }

      $effectiveKeyPath = if (-not [string]::IsNullOrWhiteSpace($UpdateKeyPath)) {
        $UpdateKeyPath
      } elseif (-not [string]::IsNullOrWhiteSpace($env:NSH_UPDATE_KEY_PATH)) {
        $env:NSH_UPDATE_KEY_PATH
      } else {
        ""
      }

      $requiresSignature = $null -ne $manifest.updater.publicKey -and -not [string]::IsNullOrWhiteSpace([string]$manifest.updater.publicKey)
      if ($requiresSignature -and [string]::IsNullOrWhiteSpace($effectiveKeyPath)) {
        Write-Warning "nsh.json declares updater.publicKey, but neither -UpdateKeyPath nor NSH_UPDATE_KEY_PATH was set; latest.json will be unsigned and rejected by packaged apps."
      }

      # Omit --base-url when updater.source is "runtime" so latest.json stores relative asset/patch/notes
      # URLs that resolve through whichever mirror or GitHub acceleration proxy served latest.json.
      $usesRuntimeFeed = [string]$manifest.updater.source -eq "runtime"
      $baseUrl = if (
        -not $usesRuntimeFeed -and
        $null -ne $manifest.updater.github -and
        -not [string]::IsNullOrWhiteSpace([string]$manifest.updater.github)
      ) {
        "https://github.com/$($manifest.updater.github)/releases/download/$effectiveTag"
      } else {
        ""
      }

      Write-Host "Generating NSH update manifest (latest.json) for $($updateArchives.Count) platform archive(s)..."
      $umArgs = New-Object System.Collections.Generic.List[string]
      $umArgs.Add("update-manifest")
      foreach ($archive in $updateArchives) {
        Write-Host "  + archive: $(Split-Path -Leaf $archive)"
        $umArgs.Add($archive)
      }
      if (-not [string]::IsNullOrWhiteSpace($baseUrl)) {
        $umArgs.Add("--base-url")
        $umArgs.Add($baseUrl)
      }
      if ($null -ne $notesPath) {
        $umArgs.Add("--notes")
        $umArgs.Add($notesPath)
        if ($null -ne $zhNotesPath) {
          $umArgs.Add("--notes")
          $umArgs.Add("zh=$zhNotesPath")
        }
      }
      if (-not [string]::IsNullOrWhiteSpace($effectiveKeyPath)) {
        $umArgs.Add("--key")
        $umArgs.Add($effectiveKeyPath)
      }
      foreach ($rawEntry in $PreviousArchives) {
        if ([string]::IsNullOrWhiteSpace($rawEntry)) { continue }
        foreach ($prevArchive in $rawEntry.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries)) {
          $trimmedPrev = $prevArchive.Trim()
          if (-not [string]::IsNullOrWhiteSpace($trimmedPrev) -and (Test-Path -LiteralPath $trimmedPrev -PathType Leaf)) {
            $resolvedPrev = (Resolve-Path -LiteralPath $trimmedPrev).Path
            Write-Host "  + delta base archive: $(Split-Path -Leaf $resolvedPrev)"
            $umArgs.Add("--previous")
            $umArgs.Add($resolvedPrev)
          }
        }
      }
      $umArgs.Add("-o")
      $umArgs.Add($resolvedReleaseDir)

      & nsh @umArgs
      if ($LASTEXITCODE -ne 0) {
        throw "nsh update-manifest failed (exit code $LASTEXITCODE)."
      }
    } finally {
      if (Test-Path -LiteralPath $notesTempDir) {
        Remove-Item -LiteralPath $notesTempDir -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }

  # Keep presentation-only copies out of the signed manifest but include them in SHA256SUMS.
  if ($NumberedDownloads) {
    . "$PSScriptRoot/release-downloads.ps1"
    Add-WindowsDownloads -ReleaseDir $resolvedReleaseDir -Tag $effectiveTag
  }

  $releaseAssets = @(
    Get-ChildItem -LiteralPath $resolvedReleaseDir -File |
      Where-Object { $_.Name -ne "SHA256SUMS.txt" } |
      Sort-Object Name |
      ForEach-Object { $_.FullName }
  )

  if (-not $SkipChecksums) {
    $checksumLines = foreach ($asset in $releaseAssets) {
      $hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
      "$hash  $(Split-Path -Leaf $asset)"
    }
    $checksumFile = Join-Path $resolvedReleaseDir "SHA256SUMS.txt"
    Set-Content -LiteralPath $checksumFile -Value $checksumLines -Encoding ascii
    $releaseAssets += $checksumFile
  }

  Write-Host ""
  Write-Host "Release assets in ${resolvedReleaseDir}:"
  foreach ($asset in $releaseAssets) {
    $info = Get-Item -LiteralPath $asset
    $mb = [math]::Round($info.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
  }
} finally {
  Pop-Location
}
