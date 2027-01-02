# Compile the real hooks. Only execute the second, isolated installer with
# the elevated operations replaced by a log and a disposable registry key.
[CmdletBinding()]
param([string]$Compiler = "")
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../scripts/package-windows.ps1"
$iscc = Resolve-IsccExecutable $Compiler
if (!$iscc) { throw "Inno Setup 6 is required" }
$id = [guid]::NewGuid().ToString('N')
$work = (New-Item -ItemType Directory -Path (Join-Path $repoRoot ".nsh\index-installer-test-$id")).FullName
try {
$iss = Join-Path $work 'fixture.iss'
$app = Join-Path $work 'Test App'
$mockKey = "Software\VeloFilesIndexTest-$id"
$log = Join-Path $work 'actions.txt'
$utf8 = New-Object System.Text.UTF8Encoding($true)
$helperPath = Join-Path $app 'nsh\assets\ext\quick-search\target\release\VeloFilesIndexService.exe'
$source = @"
[Setup]
AppName=IndexTest$id
AppVersion=1
PrivilegesRequired=lowest
DefaultDirName=$app
UsePreviousAppDir=no
CreateUninstallRegKey=no
OutputDir=.
OutputBaseFilename=compile-only
[Files]
Source: "sample.txt"; DestDir: "{app}"
[Code]
function VeloFilesIsChineseUI: Boolean;
begin
  Result := False;
end;

procedure VeloFilesPromptUninstallOptions;
begin
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usUninstall then
    Exit;
end;
"@
[IO.File]::WriteAllText((Join-Path $work 'sample.txt'),$helperPath)
# Compile alongside the existing Explorer cleanup with the same NSH
# callback signatures. Never execute this unmodified setup.
$complete = $source.Replace('compile-only','integration-compile-only')
$complete = $complete.Substring(0,$complete.IndexOf('function VeloFilesIsChineseUI')) + @"
function NshProgram(const Command: String): String;
begin
  Result := Command;
end;
function NshExpand(const Command: String): String;
begin
  Result := Command;
end;
"@ + [Environment]::NewLine + $complete.Substring($complete.IndexOf('procedure CurUninstallStepChanged'))
[IO.File]::WriteAllText($iss,$complete,$utf8)
Update-VeloFilesInnoScript $iss "test.$id"
& $iscc /Qp $iss *> (Join-Path $work 'integration.log')
if ($LASTEXITCODE) { Get-Content (Join-Path $work 'integration.log') -Tail 10; throw 'Combined installation hook compilation failed' }
[IO.File]::WriteAllText($iss,$source,$utf8)
Update-VeloFilesInnoScript $iss "test.$id"
Update-VeloFilesInnoScript $iss "test.$id"
$code = [IO.File]::ReadAllText($iss)
if ([regex]::Matches($code,'procedure VeloFilesIndexInstalled\(').Count -ne 1 -or $code.Contains('@RELEASE@')) {throw 'Installer patch failed'}
& $iscc /Qp $iss *> (Join-Path $work 'compile.log')
if ($LASTEXITCODE) { Get-Content (Join-Path $work 'compile.log') -Tail 9; throw 'Installer hook compilation failed' }
$start = $code.IndexOf('  if not FileExists(Helper)')
$end = $code.IndexOf('  Result := Launched')
if ($start -lt 0 -or $end -le $start) { throw 'Missing mock insertion points' }
$mock = "  Launched := SaveStringToFile('$log', Argument + #13#10, True);"+[Environment]::NewLine+"  Code := 0;"+[Environment]::NewLine
$code = $code.Substring(0,$start) + $mock + $code.Substring($end)
$code = $code.Replace('Software\VeloFiles\IndexSetup',$mockKey).Replace('compile-only','simulated')
$code = $code.Replace('{commonappdata}\VeloFiles\VeloFilesIndexService.owner','{app}\sample.txt')
if ($code -match 'Exec\(|commonappdata|Software\\VeloFiles\\|runas|DelTree\(') {throw 'Unisolated setup code'}
[IO.File]::WriteAllText($iss,$code,$utf8)
& $iscc /Qp $iss *> (Join-Path $work 'simulated.log')
if ($LASTEXITCODE) { throw 'Simulated installer compilation failed' }
function Invoke-IndexFixture([string]$Path) {
  $process = Start-Process -FilePath $Path -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-' -WindowStyle Hidden -Wait -PassThru
  if ($process.ExitCode -ne 0) {throw "Installer fixture returned $($process.ExitCode)"}
}
Invoke-IndexFixture (Join-Path $work 'simulated.exe')
$managed=Get-ItemProperty -LiteralPath "HKCU:\$mockKey"
$release = (Get-Content -LiteralPath (Join-Path $repoRoot "ext/quick-search/service-release.txt") -Raw).Trim()
if ($managed.Directory -ne $app -or $managed.Attempt -ne "service-$release") {throw 'Missing managed update marker'}
Invoke-IndexFixture (Join-Path $work 'simulated.exe')
Invoke-IndexFixture (Join-Path $app 'unins000.exe')
if ((Get-Content $log) -join ',' -ne '--install-managed,--install-managed,--uninstall-managed') {throw 'Wrong hook order'}
if ((Test-Path -LiteralPath "HKCU:\$mockKey") -or (Test-Path -LiteralPath (Join-Path $app 'sample.txt'))) {throw 'Fixture cleanup failed'}
"PASS: compiled Inno hooks, simulated install/upgrade/uninstall, verified cleanup"
} finally {
  Remove-Item -LiteralPath "HKCU:\$mockKey" -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
