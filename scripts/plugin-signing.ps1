# Shared by key provisioning and the release packager. Keep the seed off argv.
function Build-PluginSigner {
  $root = Join-Path $PSScriptRoot "../ext/plugin-host"
  & cargo build --locked --manifest-path (Join-Path $root "Cargo.toml") --example sign_plugin --target-dir (Join-Path $root "target")
  if ($LASTEXITCODE -ne 0) { throw "Could not build the plugin signer." }
  return (Resolve-Path -LiteralPath (Join-Path $root "target/debug/examples/sign_plugin.exe")).Path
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
  $trusted = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../ext/plugin-host/trusted-publishers.json") -Raw | ConvertFrom-Json
  if (!($trusted | Where-Object { $_.namespace -ceq "official." -and $_.name -and $_.key -ceq $PublicKey })) {
    throw "Signing key does not match an official publisher pinned by this app."
  }
}
