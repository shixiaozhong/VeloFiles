#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$render = Join-Path $PSScriptRoot '../scripts/release-notes.ps1'
$tag = 'v1.2.3-rc.1'
$links = [ordered]@{
  'x64 Setup.exe'      = 'VeloFiles-v1.2.3-rc.1-windows-x64-setup.exe'
  'x64 Portable.zip'   = 'VeloFiles-1.2.3-rc.1-windows-x86_64.zip'
  'ARM64 Setup.exe'    = 'VeloFiles-v1.2.3-rc.1-windows-arm64-setup.exe'
  'ARM64 Portable.zip' = 'VeloFiles-1.2.3-rc.1-windows-aarch64.zip'
  'SHA-256'            = 'SHA256SUMS.txt'
}
$assets = @($links.Values) + @('latest.json', 'latest.json.sig', 'VeloFiles-1.2.3-rc.1-windows-x86_64.from-1.2.2.patch')
$notes = & $render -Repository owner/project -Tag $tag -AssetNames $assets
foreach ($label in $links.Keys) {
  $name = $links[$label]
  if (!$notes.Contains("[$label](https://github.com/owner/project/releases/download/$tag/$name)")) {
    throw "Incorrect release link for $label"
  }
  try {
    & $render -Repository owner/project -Tag $tag -AssetNames ($assets -cne $name)
    throw "Accepted a missing asset: $name"
  } catch {
    if ($_.Exception.Message -cne "Missing release asset: $name") { throw }
  }
}
