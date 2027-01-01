#Requires -Version 7.0
# NSH 0.12.0 compares a short, plain anchor to a verbatim Windows path for
# long cache entries. Keep both sides in std::fs::canonicalize's native form.
# Remove this local build override once the upstream runtime fixes both checks.
param([string]$OutDir = '.nsh/out')
$ErrorActionPreference = 'Stop'
$version = '0.12.0'
$checksum = '4b069620e37d9c854ed7faf003ae52dd8ff105fe61e2f304d774eb34b8fcdfd9'
$homeDir = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$archive = "$homeDir/registry/cache/*/nsh-engine-$version.crate"
if (!(Test-Path $archive)) {
  cargo info "nsh-engine@$version" --registry crates-io | Out-Null
  if ($LASTEXITCODE) { throw 'Cannot fetch the NSH runtime source' }
}
$source = Get-ChildItem -Path $archive -File |
  Where-Object { (Get-FileHash -LiteralPath $_.FullName).Hash -eq $checksum } |
  Select-Object -First 1
if (!$source) { throw 'Unexpected nsh-engine archive checksum' }

$config = Join-Path $PWD '.cargo/config.toml'
if ((Test-Path .cargo/config) -or (Test-Path $config)) {
  throw 'Packaging needs a temporary Cargo override. Refusing to overwrite an existing project .cargo/config file.'
}
$stage = (New-Item -ItemType Directory -Force .nsh/runtime-source).FullName
tar -xf $source.FullName -C $stage
if ($LASTEXITCODE) { throw 'Cannot unpack the NSH runtime source' }
$engine = "$stage/nsh-engine-$version"
$file = "$engine/src/updates.rs"
$code = [IO.File]::ReadAllText($file)
$pattern = '(?m)(let canonical_(?:anchor|cur|file) =\s*)nsh_core::access::canonicalize\('
if ([regex]::Matches($code, $pattern).Count -ne 4) { throw 'Unexpected NSH confinement checks' }
[IO.File]::WriteAllText($file, [regex]::Replace($code, $pattern, '${1}std::fs::canonicalize('))

# NSH can reuse a runner without invoking Cargo after a change to Cargo
# configuration. Invalidate just the Windows package fingerprint.
$cache = '.nsh/rust-describe/.built'
if (Test-Path -LiteralPath $cache) {
  Get-ChildItem -LiteralPath $cache -Filter 'build-*-windows-app-*-runner.json' -File | Remove-Item
}

# Override only this package build. Never edit the user's Cargo registry.
$null = New-Item -ItemType Directory -Force .cargo
$path = $engine.Replace('\','/') | ConvertTo-Json -Compress
$override = "[patch.crates-io]`nnsh-engine = { path = $path }`n"
$null = New-Item -ItemType File -Path $config -Value $override
try {
  & nsh package --target windows -o $OutDir
  if ($LASTEXITCODE) { throw "nsh package failed (exit code $LASTEXITCODE)" }
  # NSH builds the Windows package in the rust-describe workspace. The
  # separate rust workspace is used for development and headless tests.
  $lock = Get-Content -LiteralPath .nsh/rust-describe/Cargo.lock -Raw
  if ($lock -notmatch '(?m)^name = "nsh-engine"\r?\nversion = "0\.12\.0"\r?\ndependencies = \[') {
    throw 'The packaged Windows runner did not resolve the NSH long-path fix'
  }
} finally {
  if ((Test-Path -LiteralPath $config) -and [IO.File]::ReadAllText($config) -ceq $override) {
    Remove-Item -LiteralPath $config
  }
}
