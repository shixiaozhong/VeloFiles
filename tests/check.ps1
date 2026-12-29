#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
Push-Location "$PSScriptRoot/.."
try {
  python scripts/generate-plugin-schema.py
  if ($LASTEXITCODE) { throw 'Invalid plugin schema' }
  git diff --exit-code -- sdk/contracts.ts sdk/MANIFEST.md
  if ($LASTEXITCODE) { throw 'Regenerate the SDK contracts' }
  cargo test --locked --manifest-path sdk/signer/Cargo.toml
  if ($LASTEXITCODE) { throw 'Plugin signer tests failed' }
  ./scripts/sync-plugin-fixtures.ps1
  git diff --exit-code -- integration/overlay/tests/fixtures/plugins.ts
  if ($LASTEXITCODE) { throw 'Please regenerate and commit the integration fixtures' }
  ./tests/plugin-boundaries.ps1
  ./tests/plugin-release.ps1
  ./tests/sdk-isolation.ps1 -Native
} finally { Pop-Location }
