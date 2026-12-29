# Build the nested signed module before signing the outer .vfplugin archive.
function New-PluginUiPackage {
  param([string]$Directory, [string]$Destination, [string]$Key, [string]$Certificate)
  if (!$Key -or !$Certificate) { throw "Set VELOFILES_UI_KEY_FILE and VELOFILES_UI_CERT_FILE for UI releases." }
  $app = Get-Content -LiteralPath "$PSScriptRoot/../nsh.json" -Raw | ConvertFrom-Json
  $manifest = Get-Content -LiteralPath "$Directory/plugin.json" -Raw | ConvertFrom-Json
  $ui = $manifest.ui
  $entry = Get-Content -LiteralPath "$Directory/ui/nsh.json" -Raw | ConvertFrom-Json
  if ($entry.id -cne "$($app.id).$($manifest.id)" -or $ui.entry -cne 'ui.nshpkg' -or
      $ui.runtime -cne 'nsh-extension' -or $ui.api -cne $app.extensions.api -or $ui.build -lt 1) {
    throw "Invalid UI descriptor for $($manifest.id)"
  }
  & nsh publish "$Directory/ui/Extension.tsx" --extension --host $app.id --api $ui.api `
    --key $Key --cert $Certificate --build $ui.build --app-version $manifest.version -o $Destination
  if ($LASTEXITCODE -ne 0) { throw "UI build failed for $($manifest.id)" }
  $roots = @()
  $arguments = @()
  try {
    foreach ($root in $app.extensions.roots) {
      $file = [IO.Path]::GetTempFileName()
      $roots += $file
      [IO.File]::WriteAllText($file, $root)
      $arguments += @('--root', $file)
    }
    if (!$roots.Count) { throw "Missing trusted UI root." }
    & nsh verify $Destination @arguments
    if ($LASTEXITCODE -ne 0) { throw "Untrusted UI package for $($manifest.id)" }
  } finally {
    foreach ($file in $roots) { Remove-Item -LiteralPath $file -Force }
  }
}
