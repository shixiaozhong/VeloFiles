#Requires -Version 7.0
# Sign only inside a disposable test checkout. Production trust settings stay untouched.
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$stage = (New-Item -ItemType Directory -Path $Destination).FullName
$keys = Join-Path $stage '.nsh/test-keys'
$null = New-Item -ItemType Directory -Force -Path $keys
foreach ($sub in 'sdk','scripts','tests','plugins','shared') {
  if (!(Test-Path "$repo/$sub")) { continue }
  robocopy "$repo/$sub" "$stage/$sub" /E /XD target .nsh .git dist /XF *.secret *.dpapi /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw "Copy failed: $sub" }
}
Copy-Item "$repo/plugin-registry.json","$repo/LICENSE" $stage
Push-Location $stage
try {
  $app = Get-Content "$repo/nsh.json" -Raw | ConvertFrom-Json -AsHashtable
  & nsh keygen "$keys/root"
  if ($LASTEXITCODE) { throw 'Root key generation failed' }
  & nsh keygen "$keys/ui"
  if ($LASTEXITCODE) { throw 'UI key generation failed' }
  & nsh certify --root "$keys/root.secret" --key "$keys/ui.pub" --apps "$($app.id).*" -o "$keys/ui.cert"
  if ($LASTEXITCODE) { throw 'Certification failed' }
  $app.extensions.roots = @((Get-Content "$keys/root.pub" -Raw).Trim())
  $app | ConvertTo-Json -Depth 20 | Set-Content nsh.json -Encoding utf8NoBOM
  ConvertTo-Json -InputObject $app.extensions.roots | Set-Content official-keys.json -Encoding utf8NoBOM
  $env:VELOFILES_PLUGIN_SIGNING_SEED = $null
  ./scripts/package-plugins.ps1 -KeyFile "$keys/root.secret" -UiKey "$keys/ui.secret" -UiCert "$keys/ui.cert"
  # A broken unrelated project must not block a selected plugin release.
  $invalid = New-Item -ItemType Directory -Path plugins/invalid-fixture
  try {
    'invalid' | Set-Content "$invalid/plugin.json"
    ./scripts/package-plugins.ps1 -Plugin dev-snippets -KeyFile "$keys/root.secret" -OutDir .nsh/single
    $index = Get-Content .nsh/single/plugins-registry.json -Raw | ConvertFrom-Json
    if ($index.plugins.Count -ne 1 -or $index.plugins[0].id -cne 'official.dev-snippets') {
      throw 'Single plugin release included other projects'
    }
  } finally {
    Remove-Item -LiteralPath "$invalid/plugin.json"
    Remove-Item -LiteralPath $invalid.FullName
  }
  $catalog = Get-Content .nsh/plugins/catalog.dev.json -Raw | ConvertFrom-Json
  if (!$catalog -or $catalog.Count -ne @(Get-ChildItem plugins/*/plugin.json).Count) { throw 'Incomplete plugin catalog' }
} finally {
  Pop-Location
  foreach ($name in 'root.secret','ui.secret') {
    $file = Join-Path $keys $name
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
}
