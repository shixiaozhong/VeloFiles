# The original names are used by the updater, delta generation and the website.
# Numbered copies sort first in GitHub's collapsed Assets list.
function Get-WindowsDownloads([string]$Tag) {
  if ($Tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+[-a-zA-Z0-9.+]*$') { throw "Invalid release tag: $Tag" }
  $version = $Tag.Substring(1)
  [ordered]@{
    X64Setup = @{ Source = "VeloFiles-$Tag-windows-x64-setup.exe"; Name = "01-VeloFiles-$version-x64-Setup.exe" }
    X64Zip   = @{ Source = "VeloFiles-$version-windows-x86_64.zip"; Name = "02-VeloFiles-$version-x64-Portable.zip" }
    ArmSetup = @{ Source = "VeloFiles-$Tag-windows-arm64-setup.exe"; Name = "03-VeloFiles-$version-ARM64-Setup.exe" }
    ArmZip   = @{ Source = "VeloFiles-$version-windows-aarch64.zip"; Name = "04-VeloFiles-$version-ARM64-Portable.zip" }
  }
}

function Add-WindowsDownloads([string]$ReleaseDir, [string]$Tag) {
  foreach ($download in (Get-WindowsDownloads $Tag).Values) {
    $source = Join-Path $ReleaseDir $download.Source
    $target = Join-Path $ReleaseDir $download.Name
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing release asset: $source" }
    if (!(Test-Path -LiteralPath $target)) {
      Copy-Item -LiteralPath $source -Destination $target -ErrorAction Stop
    }
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
      throw "Download copy differs from original: $target"
    }
  }
}
