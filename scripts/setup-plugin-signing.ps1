# PowerShell 7 on Windows. Generate once, then reuse the protected key without overwriting it.
[CmdletBinding()]
param(
  [string]$KeyPath = (Join-Path $env:LOCALAPPDATA "VeloFiles/Signing/official-ed25519.dpapi"),
  [switch]$UploadToGitHub
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot/plugin-signing.ps1"
$KeyPath = [IO.Path]::GetFullPath($KeyPath)
$repo = (Resolve-Path "$PSScriptRoot/..").Path
if (!$IsWindows -or $KeyPath -notlike "*.dpapi" -or $KeyPath.StartsWith("$repo\", [StringComparison]::OrdinalIgnoreCase)) {
  throw "Use a .dpapi path outside the checkout on Windows."
}
$signer = Build-PluginSigner
if (!(Test-Path -LiteralPath $KeyPath)) {
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($KeyPath)) | Out-Null
  $bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
  try {
    $protected = [Security.Cryptography.ProtectedData]::Protect(
      $bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $file = [IO.File]::Open($KeyPath, [IO.FileMode]::CreateNew)
    try { $file.Write($protected) } finally { $file.Dispose() }
  } finally { [Array]::Clear($bytes) }
}
$seed = Read-PluginSigningSeed $KeyPath
$publicKey = Get-PluginPublicKey $signer $seed
if ($UploadToGitHub) {
  Assert-OfficialPluginKey $publicKey
  $repository = (Get-Content "$repo/plugin-registry.json" -Raw | ConvertFrom-Json).sourceRepository
  $secret = "VELOFILES_PLUGIN_SIGNING_SEED"
  $names = & gh secret list --repo $repository --json name --jq '.[].name'
  if ($LASTEXITCODE -ne 0) { throw "Could not check repository secrets." }
  if ($names -contains $secret) { throw "Refusing to replace existing $secret." }
  $seed | & gh secret set $secret --repo $repository
  if ($LASTEXITCODE -ne 0) { throw "Could not provision the GitHub Actions secret." }
}
$publicKey
