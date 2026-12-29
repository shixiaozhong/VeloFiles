#Requires -Version 7.0
<#
.SYNOPSIS
  Runs `cargo fmt --check` and clippy (warnings as errors) for every matched crate.
.EXAMPLE
  ./scripts/rust-lint.ps1 -Path ext/*/Cargo.toml
#>
param(
  [Parameter(Mandatory)]
  [string[]]$Path
)
$ErrorActionPreference = 'Stop'
Push-Location "$PSScriptRoot/.."
try {
  $manifests = @(Get-ChildItem -Path $Path -File | Sort-Object FullName)
  if (-not $manifests) { throw "No Cargo.toml matched: $($Path -join ', ')" }

  $unformatted = @()
  foreach ($manifest in $manifests) {
    cargo fmt --manifest-path $manifest.FullName -- --check
    if ($LASTEXITCODE) { $unformatted += (Resolve-Path -Relative $manifest.DirectoryName) }
  }
  if ($unformatted) { throw "cargo fmt needed in: $($unformatted -join ', ')" }

  # too_many_arguments / type_complexity are allowed: the FFI and worker signatures are intentional.
  # --all-features covers host-only code such as the SDK `host` feature and its tests.
  foreach ($manifest in $manifests) {
    $crate = Resolve-Path -Relative $manifest.DirectoryName
    Write-Host "=== cargo clippy $crate ==="
    cargo clippy --manifest-path $manifest.FullName --all-targets --all-features -- -D warnings -A clippy::too_many_arguments -A clippy::type_complexity
    if ($LASTEXITCODE) { throw "clippy failed in $crate" }
  }
} finally { Pop-Location }
