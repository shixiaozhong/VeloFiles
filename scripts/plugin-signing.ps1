# Shared by key provisioning and the release packager. Keep the seed off argv.
function Build-PluginSigner {
  $root = Join-Path $PSScriptRoot "../sdk/signer"
  $targetDir = if (-not [string]::IsNullOrWhiteSpace($env:VELOFILES_SIGNER_TARGET_DIR)) {
    $env:VELOFILES_SIGNER_TARGET_DIR
  } else {
    Join-Path $root "target"
  }
  & cargo build --locked --manifest-path (Join-Path $root "Cargo.toml") --bin sign_plugin --target-dir $targetDir
  if ($LASTEXITCODE -ne 0) { throw "Could not build the plugin signer." }
  return (Resolve-Path -LiteralPath (Join-Path $targetDir "debug/sign_plugin.exe")).Path
}

function Read-PluginSigningSeed([string]$Path) {
  if ($Path.EndsWith(".dpapi", [StringComparison]::OrdinalIgnoreCase)) {
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect(
      [IO.File]::ReadAllBytes($Path), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try { return [Convert]::ToBase64String($bytes) }
    finally { [Array]::Clear($bytes) }
  }
  return [IO.File]::ReadAllText($Path).Trim()
}

function Get-PluginPublicKey([string]$Signer, [string]$Seed) {
  if ($Seed -cnotmatch '\A[A-Za-z0-9+/]{43}=\z') { throw "Expected a Base64 Ed25519 seed." }
  $publicKey = $Seed | & $Signer --public-key
  if ($LASTEXITCODE -ne 0 -or !$publicKey) { throw "Could not derive plugin public key." }
  return $publicKey
}

function Assert-OfficialPluginKey([string]$PublicKey) {
  $trusted = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../official-keys.json") -Raw | ConvertFrom-Json
  if ($PublicKey -cnotin $trusted) {
    throw "Signing key does not match an official publisher pinned by this app."
  }
}
