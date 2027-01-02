#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$scripts = Join-Path $PSScriptRoot '../scripts'
$dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
try {
  $tag = 'v1.2.3-rc.1'
  $copies = [ordered]@{
    '01-VeloFiles-1.2.3-rc.1-x64-Setup.exe'      = "VeloFiles-$tag-windows-x64-setup.exe"
    '02-VeloFiles-1.2.3-rc.1-x64-Portable.zip'   = 'VeloFiles-1.2.3-rc.1-windows-x86_64.zip'
    '03-VeloFiles-1.2.3-rc.1-ARM64-Setup.exe'    = "VeloFiles-$tag-windows-arm64-setup.exe"
    '04-VeloFiles-1.2.3-rc.1-ARM64-Portable.zip' = 'VeloFiles-1.2.3-rc.1-windows-aarch64.zip'
  }
  $originals = @($copies.Values) + @('latest.json', 'latest.json.sig', 'VeloFiles-1.2.3-rc.1-windows-x86_64.from-1.2.2.patch')
  foreach ($name in $originals) {
    Set-Content -LiteralPath "$dir/$name" -Value $name -NoNewline
  }
  & "$scripts/finalize-release.ps1" -ReleaseDir $dir.FullName -ReleaseTag $tag -SkipUpdateManifest -NumberedDownloads
  $names = @(Get-ChildItem -LiteralPath $dir.FullName -File -Name | Sort-Object)
  if (($names[0..3] -join ',') -cne ($copies.Keys -join ',')) { throw 'Unexpected download order' }
  $notes = & "$scripts/release-notes.ps1" -Repository owner/project -Tag $tag -AssetNames $names
  $sums = Get-Content -LiteralPath "$dir/SHA256SUMS.txt"
  foreach ($name in $originals) {
    if ((Get-Content -LiteralPath "$dir/$name" -Raw) -cne $name) { throw "Changed original: $name" }
  }
  foreach ($name in $copies.Keys) {
    $hash = (Get-FileHash -LiteralPath "$dir/$($copies[$name])").Hash.ToLowerInvariant()
    if ("$hash  $name" -cnotin $sums) { throw "Wrong checksum: $name" }
    if (!$notes.Contains("](https://github.com/owner/project/releases/download/$tag/$name)")) { throw "Missing link: $name" }
  }
  foreach ($arch in 'x86_64', 'aarch64') {
    if (@($names -match "^VeloFiles-.+-windows-$arch\.zip$").Count -ne 1) { throw "Ambiguous delta base: $arch" }
  }
  try {
    & "$scripts/release-notes.ps1" -Repository owner/project -Tag $tag -AssetNames $names[1..($names.Count - 1)]
    throw 'Accepted a missing installer'
  } catch {
    if ($_.Exception.Message -notlike 'Missing release asset:*') { throw }
  }
} finally {
  Remove-Item -LiteralPath $dir.FullName -Recurse -Force
}
