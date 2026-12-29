#Requires -Version 7.0
param([Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Name,
      [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$project = "$repo/plugins/$Name"
if (!(Test-Path "$project/plugin.json")) { throw "Unknown plugin $Name" }
if (Test-Path $Destination) { throw 'Choose a new directory' }
$null = New-Item -ItemType Directory -Path $Destination
$target = (Resolve-Path $Destination).Path
$folders = @('sdk',"plugins/$Name")
if (Test-Path "$project/project.json") {
  foreach ($lib in (Get-Content "$project/project.json" -Raw | ConvertFrom-Json).libraries) {
    if ($lib -cnotmatch '^[a-z0-9-]+$' -or (Test-Path "$repo/shared/$lib/plugin.json")) { throw 'Invalid library dependency' }
    $folders += "shared/$lib"
  }
}
foreach ($folder in $folders) {
  & robocopy "$repo/$folder" "$target/$folder" /E /XD target .nsh .git dist /XF *.secret *.dpapi *.pfx *.pem .env /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw "Cannot copy $folder" }
}
# The signer and UI packager need the host identity and official roots, not its dependencies.
$app = Get-Content "$repo/nsh.json" -Raw | ConvertFrom-Json
@{id = $app.id; version = $app.version; extensions = $app.extensions} |
  ConvertTo-Json -Depth 8 | Set-Content "$target/nsh.json" -Encoding utf8NoBOM
Copy-Item "$repo/official-keys.json","$repo/plugin-registry.json","$repo/LICENSE","$repo/.gitignore" $target
$null = New-Item -ItemType Directory -Path "$target/scripts"
foreach ($tool in 'package-plugins','plugin-signing','plugin-ui','plugin-version') {
  Copy-Item "$repo/scripts/$tool.ps1" "$target/scripts"
}
$ui = "$target/plugins/$Name/ui"
if ((Test-Path "$ui/Extension.tsx") -and !(Test-Path "$ui/tsconfig.json")) {
  '{"extends":"./.nsh/tsconfig.json","include":["**/*.ts","**/*.tsx"]}' |
    Set-Content "$ui/tsconfig.json" -Encoding utf8NoBOM
}
$global:LASTEXITCODE = 0
