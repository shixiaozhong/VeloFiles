#Requires -Version 7.0
# Real Windows loader smoke test. All keys are temporary, with a unique host id.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot/..").Path
$token = [guid]::NewGuid().ToString('N')
$stage = Join-Path $repo ".nsh/ui-test"
$null = New-Item -ItemType Directory -Force -Path $stage
$hostId = "io.github.shixiaozhong.velofiles.test$token"
Push-Location $stage
try {
  function Invoke-TestNsh {
    & nsh @args
    if ($LASTEXITCODE) { throw "NSH failed during $($args[0])" }
  }
  Invoke-TestNsh keygen "$token-root"
  Invoke-TestNsh keygen "$token-release"
  Invoke-TestNsh certify --root "$token-root.secret" --key "$token-release.pub" --apps 'io.github.shixiaozhong.velofiles.*' -o "$token-release.cert"
  $config = @{
    name = 'ExtensionProbe'; id = $hostId; version = '1.0.0'; build = 1
    capabilities = @{ windows = $true; application = $true; fs = @{ read = @($stage); write = @($stage) } }
    extensions = @{api = '1.0'; roots = @((Get-Content "$token-root.pub" -Raw).Trim())}
  }
  $config | ConvertTo-Json -Depth 8 | Set-Content nsh.json -Encoding utf8NoBOM
  $source = Get-Content "$PSScriptRoot/fixtures/windowsExtensionHost.tsx" -Raw
  $entries = Get-ChildItem -Path "$repo/plugins/*/ui/Extension.tsx"
  $names = @($entries | ForEach-Object { $_.Directory.Parent.Name })
  $source = $source.Replace('["__PLUGINS__"]', (ConvertTo-Json -InputObject $names -Compress))
  $source.Replace('result.log', "$token-result.log").Replace('__TEST_ROOT__', $stage.Replace('\','/')) | Set-Content App.tsx -Encoding utf8NoBOM
  'export default function activate() { throw new Error("expected activation failure"); }' |
    Set-Content Broken.tsx -Encoding utf8NoBOM
  foreach ($dir in $entries) {
    $name = $dir.Directory.Parent.Name
    $id = "io.github.shixiaozhong.velofiles.official.$name"
    $common = @('--extension','--host',$hostId,'--api',$config.extensions.api,'--key',"$token-release.secret",'--cert',"$token-release.cert",'--id',$id,'--app-version','1.0.0')
    Invoke-TestNsh publish $dir.FullName @common --build 1 -o "$name.nshpkg"
    if ($name -eq 'image-tools') {
      Invoke-TestNsh publish $dir.FullName @common --build 2 -o upgrade.nshpkg
      Invoke-TestNsh publish Broken.tsx @common --build 3 -o broken.nshpkg
    }
  }
  Invoke-TestNsh package --target windows
  $exe = Get-ChildItem .nsh/out -Recurse -File -Filter ExtensionProbe.exe | Select-Object -First 1
  if (!$exe) { throw 'Missing test host.' }
  foreach ($expected in 'SEEDED','PASS') {
    Remove-Item -LiteralPath "$token-result.log" -Force -ErrorAction SilentlyContinue
    $process = Start-Process -FilePath $exe.FullName -WorkingDirectory $exe.DirectoryName -WindowStyle Hidden -PassThru
    if (!$process.WaitForExit(45000)) { $process.Kill(); throw "Loader timed out in $stage" }
    if ($process.ExitCode -ne 0) { throw "Loader exited with code $($process.ExitCode) during $expected" }
    $result = Get-Content -LiteralPath "$token-result.log" -Raw
    if ($result -ne $expected) { throw $result }
  }
  Write-Host 'Windows extension installation, update, rollback, cleanup and cold re-enable passed.'
} finally {
  Remove-Item -LiteralPath "$stage/$token-root.secret","$stage/$token-release.secret" -Force -ErrorAction SilentlyContinue
  Pop-Location
}
