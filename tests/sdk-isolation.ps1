#Requires -Version 7.0
# No app sources, generated host declarations, private modules or native host crates.
param([switch]$Native)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$api = (Get-Content "$repo/nsh.json" -Raw | ConvertFrom-Json).extensions.api
$stage = "$repo/.nsh/sdk-check-$([guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $stage
foreach ($dir in 'sdk','plugins','shared') {
  & robocopy "$repo/$dir" "$stage/$dir" /E /XD target .nsh .git /XF *.secret /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw "Could not stage $dir" }
}
Push-Location $stage
try {
  '{"name":"PluginContracts","id":"dev.velofiles.contracts","entry":"Check.ts"}' |
    Set-Content nsh.json -Encoding utf8NoBOM
  '{"extends":"./.nsh/tsconfig.json","include":["Check.ts","plugins/**/*.ts","plugins/**/*.tsx","sdk/*.ts"]}' |
    Set-Content tsconfig.json -Encoding utf8NoBOM
  $lines = @('import type { VeloFilesAPI } from "./sdk";')
  $plugins = Get-ChildItem "plugins/*/plugin.json"
  if (!$plugins) { throw 'No plugins found' }
  foreach ($file in $plugins) {
    if (!(Get-Content -Raw -LiteralPath $file.FullName | Test-Json -SchemaFile sdk/manifest.schema.json)) { throw "Bad manifest: $file" }
    $m = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
    $name = $file.Directory.Name
    if (($m.ui.api ?? $m.extensionApi) -cne $api) { throw "Unsupported API for $name" }
    if ($m.ui) {
      $symbol = 'plugin' + $lines.Count
      $lines += "import $symbol from ""./plugins/$name/ui/Extension"";"
      $lines += "const check$($symbol): (host: VeloFilesAPI) => () => void = $symbol;"
    } elseif (Test-Path "plugins/$name/ui/Extension.tsx") { throw "Unregistered UI $name" }
  }
  $lines | Set-Content Check.ts -Encoding utf8NoBOM
  & nsh check Check.ts
  if ($LASTEXITCODE) { throw 'An extension depends on the host project' }
  if ($Native) {
    $target = "$repo/.nsh/sdk-rust-target"
    $manifests = @('sdk/rust/plugin-action','sdk/rust/plugin-process','sdk/rust/plugin-io')
    $manifests += @(Get-ChildItem shared/*/native/Cargo.toml | ForEach-Object { $_.DirectoryName })
    $manifests += @($plugins | Where-Object { Test-Path "$($_.Directory.FullName)/Cargo.toml" } | ForEach-Object { "plugins/$($_.Directory.Name)" })
    foreach ($path in $manifests) {
      $options = @('--manifest-path',"$path/Cargo.toml",'--target-dir',$target)
      if (Test-Path "$path/Cargo.lock") { $options += '--locked' }
      if ($path -in 'sdk/rust/plugin-process','sdk/rust/plugin-io') { $options += @('--features','host') }
      Write-Host "Testing $path"
      & cargo test @options
      if ($LASTEXITCODE) { throw "Rust test failed for $path" }
    }
  }
} finally {
  Pop-Location
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
