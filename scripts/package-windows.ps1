<#
.SYNOPSIS
Builds VeloFiles for Windows with the indexing service and isolated script plugin host.

.DESCRIPTION
Builds `VeloFilesIndexService.exe` in release mode, runs `nsh package --target windows`,
copies both `VeloFilesPluginHost.exe` and the service alongside `VeloFiles.exe`, refreshes `VeloFiles.zip`,
compiles the Inno Setup installer (`VeloFiles-setup.exe`) when `ISCC.exe` is available,
and generates the NSH whole-app update manifest (`latest.json`) for GitHub Releases.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$OutDir = ".nsh\out",
  [string]$Arch = "",
  [switch]$SkipServiceBuild,
  [switch]$SkipInstaller,
  [switch]$SkipUpdateManifest,
  [switch]$SkipChecksums,
  [string]$IsccPath = "",
  [string]$ReleaseTag = "",
  [string]$UpdateKeyPath = "",
  [string[]]$PreviousArchives = @()
)

$ErrorActionPreference = "Stop"

function Resolve-TargetArch([string]$ExplicitArch) {
  $raw = if (-not [string]::IsNullOrWhiteSpace($ExplicitArch)) {
    $ExplicitArch.Trim()
  } elseif (-not [string]::IsNullOrWhiteSpace($env:PROCESSOR_ARCHITEW6432)) {
    $env:PROCESSOR_ARCHITEW6432
  } else {
    $env:PROCESSOR_ARCHITECTURE
  }
  switch ($raw.ToLowerInvariant()) {
    "amd64"   { return @{ Installer = "x64"; Updater = "x86_64" } }
    "x64"     { return @{ Installer = "x64"; Updater = "x86_64" } }
    "x86_64"  { return @{ Installer = "x64"; Updater = "x86_64" } }
    "arm64"   { return @{ Installer = "arm64"; Updater = "aarch64" } }
    "aarch64" { return @{ Installer = "arm64"; Updater = "aarch64" } }
    default   { throw "Unsupported Windows architecture '$raw'. Expected x64/x86_64 or arm64/aarch64." }
  }
}

$archInfo = Resolve-TargetArch $Arch
$installerArch = $archInfo.Installer
$updaterArch = $archInfo.Updater

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$resolvedOutDir = if ([System.IO.Path]::IsPathRooted($OutDir)) {
  $OutDir
} else {
  Join-Path $repoRoot $OutDir
}

function Resolve-IsccExecutable([string]$ExplicitPath) {
  $candidates = New-Object System.Collections.Generic.List[string]
  if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
    $candidates.Add($ExplicitPath)
  }
  $onPath = Get-Command "ISCC.exe" -ErrorAction SilentlyContinue
  if ($null -ne $onPath) {
    $candidates.Add($onPath.Source)
  }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"))
  }
  $candidates.Add("C:\Program Files (x86)\Inno Setup 6\ISCC.exe")
  $candidates.Add("C:\Program Files\Inno Setup 6\ISCC.exe")

  foreach ($candidate in $candidates) {
    if (
      -not [string]::IsNullOrWhiteSpace($candidate) -and
      $candidate.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase) -and
      (Test-Path -LiteralPath $candidate -PathType Leaf)
    ) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  return $null
}

function Update-VeloFilesInnoScript([string]$IssPath, [string]$AppId) {
  # Inno Setup 6 requires a UTF-8 BOM to decode non-ASCII characters consistently across
  # English CI runners (CP1252) and localized Windows machines.
  $utf8WithBom = New-Object System.Text.UTF8Encoding($true)
  $raw = [System.IO.File]::ReadAllText($IssPath, [System.Text.Encoding]::UTF8)
  $nl = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }

  # Remove unconditional [UninstallDelete] lines for paths that are now controlled by the
  # interactive uninstall checkboxes (while keeping nsh.json's windows.removeOnUninstall as a
  # safe fallback for raw `nsh package --target windows` invocations).
  $controlledPaths = @(
    "{userappdata}\$AppId\updates"
    "{userappdata}\$AppId\logs"
    "{localappdata}\$AppId"
    "{localappdata}\VeloFiles\logs"
    "{localappdata}\VeloFiles"
  )
  foreach ($ctrlPath in $controlledPaths) {
    $escaped = [regex]::Escape($ctrlPath)
    $raw = [regex]::Replace(
      $raw,
      "(?m)^Type:\s*(?:filesandordirs|dirifempty);\s*Name:\s*`"$escaped`"\r?\n?",
      ""
    )
  }
  # Drop an empty [UninstallDelete] section header if all its lines were moved into [Code].
  $raw = [regex]::Replace($raw, '(?m)^\[UninstallDelete\]\r?\n(?=\r?\n*\[|\z)', "")

  $cleanupMarker = "procedure VeloFilesPromptUninstallOptions;"
  if (-not $raw.Contains($cleanupMarker)) {
    $helperCode = @(
      "var"
      "  VeloFilesCleanCache: Boolean;"
      "  VeloFilesCleanUserData: Boolean;"
      ""
      "procedure VeloFilesSHChangeNotify(wEventId: Integer; uFlags: Cardinal; dwItem1, dwItem2: Cardinal);"
      "  external 'SHChangeNotify@shell32.dll stdcall';"
      ""
      "function VeloFilesIsChineseUI: Boolean;"
      "begin"
      "  Result := (GetUILanguage and `$3FF) = `$04;"
      "end;"
      ""
      "procedure VeloFilesPromptUninstallOptions;"
      "var"
      "  Form: TSetupForm;"
      "  PromptLabel: TNewStaticText;"
      "  CacheCheck: TNewCheckBox;"
      "  CacheDesc: TNewStaticText;"
      "  UserDataCheck: TNewCheckBox;"
      "  UserDataDesc: TNewStaticText;"
      "  OkButton: TNewButton;"
      "  KeepButton: TNewButton;"
      "  IsZh: Boolean;"
      "begin"
      "  // Safe defaults for silent uninstalls (/SILENT, /VERYSILENT): clean disposable caches,"
      "  // keep personal settings (storage.json)."
      "  VeloFilesCleanCache := True;"
      "  VeloFilesCleanUserData := False;"
      "  if UninstallSilent then"
      "    Exit;"
      ""
      "  IsZh := VeloFilesIsChineseUI;"
      "  Form := CreateCustomForm(ScaleX(460), ScaleY(224), False, True);"
      "  try"
      "    if IsZh then"
      "      Form.Caption := '卸载 VeloFiles - 数据清理选项'"
      "    else"
      "      Form.Caption := 'Uninstall VeloFiles - Data Cleanup';"
      ""
      "    PromptLabel := TNewStaticText.Create(Form);"
      "    PromptLabel.Parent := Form;"
      "    PromptLabel.Left := ScaleX(16);"
      "    PromptLabel.Top := ScaleY(16);"
      "    PromptLabel.Width := Form.ClientWidth - ScaleX(32);"
      "    PromptLabel.Height := ScaleY(22);"
      "    PromptLabel.AutoSize := False;"
      "    PromptLabel.WordWrap := True;"
      "    if IsZh then"
      "      PromptLabel.Caption := '请选择卸载 VeloFiles 时要一并清理的数据：'"
      "    else"
      "      PromptLabel.Caption := 'Choose which data to remove when uninstalling VeloFiles:';"
      ""
      "    CacheCheck := TNewCheckBox.Create(Form);"
      "    CacheCheck.Parent := Form;"
      "    CacheCheck.Left := ScaleX(16);"
      "    CacheCheck.Top := ScaleY(46);"
      "    CacheCheck.Width := Form.ClientWidth - ScaleX(32);"
      "    CacheCheck.Height := ScaleY(20);"
      "    CacheCheck.Checked := True;"
      "    if IsZh then"
      "      CacheCheck.Caption := '清理应用缓存、日志与预览临时文件'"
      "    else"
      "      CacheCheck.Caption := 'Remove app caches, logs, and preview temp files';"
      ""
      "    CacheDesc := TNewStaticText.Create(Form);"
      "    CacheDesc.Parent := Form;"
      "    CacheDesc.Left := ScaleX(34);"
      "    CacheDesc.Top := ScaleY(68);"
      "    CacheDesc.Width := Form.ClientWidth - ScaleX(50);"
      "    CacheDesc.Height := ScaleY(30);"
      "    CacheDesc.AutoSize := False;"
      "    CacheDesc.WordWrap := True;"
      "    if IsZh then"
      "      CacheDesc.Caption := '包括更新下载缓存、运行日志、图片/WebView2 缓存及预览临时目录。'"
      "    else"
      "      CacheDesc.Caption := 'Includes update downloads, logs, image/WebView2 caches, and temp previews.';"
      ""
      "    UserDataCheck := TNewCheckBox.Create(Form);"
      "    UserDataCheck.Parent := Form;"
      "    UserDataCheck.Left := ScaleX(16);"
      "    UserDataCheck.Top := ScaleY(106);"
      "    UserDataCheck.Width := Form.ClientWidth - ScaleX(32);"
      "    UserDataCheck.Height := ScaleY(20);"
      "    UserDataCheck.Checked := False;"
      "    if IsZh then"
      "      UserDataCheck.Caption := '同时删除个人设置与数据'"
      "    else"
      "      UserDataCheck.Caption := 'Also delete personal settings and data';"
      ""
      "    UserDataDesc := TNewStaticText.Create(Form);"
      "    UserDataDesc.Parent := Form;"
      "    UserDataDesc.Left := ScaleX(34);"
      "    UserDataDesc.Top := ScaleY(128);"
      "    UserDataDesc.Width := Form.ClientWidth - ScaleX(50);"
      "    UserDataDesc.Height := ScaleY(30);"
      "    UserDataDesc.AutoSize := False;"
      "    UserDataDesc.WordWrap := True;"
      "    if IsZh then"
      "      UserDataDesc.Caption := '包括偏好设置、书签、文件标签与自定义快捷键（storage.json）。'"
      "    else"
      "      UserDataDesc.Caption := 'Includes preferences, bookmarks, file tags, and custom shortcuts (storage.json).';"
      ""
      "    OkButton := TNewButton.Create(Form);"
      "    OkButton.Parent := Form;"
      "    OkButton.Width := ScaleX(96);"
      "    OkButton.Height := ScaleY(26);"
      "    OkButton.Left := Form.ClientWidth - ScaleX(216);"
      "    OkButton.Top := Form.ClientHeight - ScaleY(40);"
      "    OkButton.Default := True;"
      "    OkButton.ModalResult := mrOk;"
      "    if IsZh then"
      "      OkButton.Caption := '确定'"
      "    else"
      "      OkButton.Caption := 'OK';"
      ""
      "    KeepButton := TNewButton.Create(Form);"
      "    KeepButton.Parent := Form;"
      "    KeepButton.Width := ScaleX(96);"
      "    KeepButton.Height := ScaleY(26);"
      "    KeepButton.Left := Form.ClientWidth - ScaleX(112);"
      "    KeepButton.Top := Form.ClientHeight - ScaleY(40);"
      "    KeepButton.Cancel := True;"
      "    KeepButton.ModalResult := mrCancel;"
      "    if IsZh then"
      "      KeepButton.Caption := '全部保留'"
      "    else"
      "      KeepButton.Caption := 'Keep All';"
      ""
      "    Form.FlipAndCenterIfNeeded(True, UninstallProgressForm, False);"
      "    if Form.ShowModal = mrOk then"
      "    begin"
      "      VeloFilesCleanCache := CacheCheck.Checked;"
      "      VeloFilesCleanUserData := UserDataCheck.Checked;"
      "    end"
      "    else"
      "    begin"
      "      VeloFilesCleanCache := False;"
      "      VeloFilesCleanUserData := False;"
      "    end;"
      "  finally"
      "    Form.Free;"
      "  end;"
      "end;"
      ""
      "function VeloFilesCommandMatchesExe(const Command, Exe: String): Boolean;"
      "begin"
      "  Result := (CompareText(NshProgram(Command), Exe) = 0)"
      "    or (CompareText(NshProgram(NshExpand(Command)), Exe) = 0);"
      "end;"
      ""
      "procedure VeloFilesCleanupShellCommand(const CommandKey, Exe, Parent1, Parent2, Parent3: String; var Changed, Failed: Boolean);"
      "var"
      "  Command, Delegate: String;"
      "begin"
      "  if not RegQueryStringValue(HKEY_CURRENT_USER, CommandKey, '', Command) then"
      "  begin"
      "    if RegValueExists(HKEY_CURRENT_USER, CommandKey, '') then"
      "    begin"
      "      Failed := True;"
      "      Log('Cannot read shell command: ' + CommandKey);"
      "    end;"
      "    Exit;"
      "  end;"
      "  if not VeloFilesCommandMatchesExe(Command, Exe) then"
      "    Exit;"
      "  // Remove only our two values. Keep the command for retry if clearing the delegate fails."
      "  if RegQueryStringValue(HKEY_CURRENT_USER, CommandKey, 'DelegateExecute', Delegate) and (Delegate = '') then"
      "  begin"
      "    if not RegDeleteValue(HKEY_CURRENT_USER, CommandKey, 'DelegateExecute') then"
      "    begin"
      "      Failed := True;"
      "      Log('Could not clear DelegateExecute: ' + CommandKey);"
      "      Exit;"
      "    end;"
      "    Changed := True;"
      "  end;"
      "  if not RegDeleteValue(HKEY_CURRENT_USER, CommandKey, '') then"
      "  begin"
      "    Failed := True;"
      "    Log('Could not clear shell command: ' + CommandKey);"
      "    Exit;"
      "  end;"
      "  Changed := True;"
      "  RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, CommandKey);"
      "  if Parent1 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent1);"
      "  if Parent2 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent2);"
      "  if Parent3 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent3);"
      "end;"
      ""
      "procedure VeloFilesUninstallRegistryCleanup;"
      "var"
      "  Command, Exe: String;"
      "begin"
      "  Exe := ExpandConstant('{app}') + '\VeloFiles.exe';"
      ""
      "  if RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'VeloFiles', Command) then"
      "  begin"
      "    if VeloFilesCommandMatchesExe(Command, Exe) then"
      "    begin"
      "      RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'VeloFiles');"
      "      RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'VeloFiles');"
      "    end;"
      "  end;"
      ""
      "  if RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', '$AppId', Command) then"
      "  begin"
      "    if VeloFilesCommandMatchesExe(Command, Exe) then"
      "      RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', '$AppId');"
      "  end;"
      ""
      "end;"
      ""
      "procedure VeloFilesRestoreExplorer(FinalPass: Boolean);"
      "var"
      "  Exe: String;"
      "  AssocChanged, Failed: Boolean;"
      "begin"
      "  Exe := ExpandConstant('{app}') + '\VeloFiles.exe';"
      "  AssocChanged := False;"
      "  Failed := False;"
      "  VeloFilesCleanupShellCommand("
      "    'Software\Classes\Folder\shell\open\command',"
      "    Exe,"
      "    'Software\Classes\Folder\shell\open',"
      "    'Software\Classes\Folder\shell',"
      "    'Software\Classes\Folder', AssocChanged, Failed);"
      "  VeloFilesCleanupShellCommand("
      "    'Software\Classes\Folder\shell\explore\command',"
      "    Exe,"
      "    'Software\Classes\Folder\shell\explore',"
      "    'Software\Classes\Folder\shell',"
      "    'Software\Classes\Folder', AssocChanged, Failed);"
      "  VeloFilesCleanupShellCommand("
      "    'Software\Classes\Directory\shell\open\command',"
      "    Exe,"
      "    'Software\Classes\Directory\shell\open',"
      "    'Software\Classes\Directory\shell',"
      "    'Software\Classes\Directory', AssocChanged, Failed);"
      "  VeloFilesCleanupShellCommand("
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command',"
      "    Exe,"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow',"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell',"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}', AssocChanged, Failed);"
      "  if AssocChanged then"
      "    VeloFilesSHChangeNotify(`$08000000, `$0000, 0, 0);"
      "  if Failed and FinalPass and not UninstallSilent then"
      "  begin"
      "    if VeloFilesIsChineseUI then"
      "      MsgBox('未能完全恢复文件夹或 Win+E 的打开方式。请确认使用的是原 Windows 账户和原安装目录。如仍无法打开资源管理器，请在 VeloFiles 的 GitHub 仓库反馈。', mbError, MB_OK)"
      "    else"
      "      MsgBox('Could not restore all File Explorer shortcuts. Check that you used the original Windows account and installation folder. If Explorer still fails to open, report the issue on the VeloFiles GitHub repository.', mbError, MB_OK);"
      "  end;"
      "end;"
      ""
      "procedure VeloFilesUninstallDataCleanup;"
      "var"
      "  AppDataDir, LocalAppDataDir, TempDir: String;"
      "begin"
      "  AppDataDir := ExpandConstant('{userappdata}\$AppId');"
      "  LocalAppDataDir := ExpandConstant('{localappdata}');"
      ""
      "  if VeloFilesCleanCache then"
      "  begin"
      "    DelTree(AppDataDir + '\updates', True, True, True);"
      "    DelTree(AppDataDir + '\logs', True, True, True);"
      "    DelTree(LocalAppDataDir + '\$AppId', True, True, True);"
      "    DelTree(LocalAppDataDir + '\VeloFiles\logs', True, True, True);"
      "    RemoveDir(LocalAppDataDir + '\VeloFiles');"
      ""
      "    TempDir := Trim(GetEnv('TEMP'));"
      "    if TempDir = '' then"
      "      TempDir := Trim(GetEnv('TMP'));"
      "    if TempDir <> '' then"
      "    begin"
      "      TempDir := AddBackslash(TempDir);"
      "      DelTree(TempDir + 'nsh-file-preview-pdf', True, True, True);"
      "      DelTree(TempDir + 'nsh-file-preview-svg', True, True, True);"
      "      DelTree(TempDir + 'nsh-file-preview-3mf', True, True, True);"
      "      DelTree(TempDir + 'nsh-file-preview-entries', True, True, True);"
      "      DelTree(TempDir + 'nsh-file-preview-open', True, True, True);"
      "    end;"
      "  end;"
      ""
      "  if VeloFilesCleanUserData then"
      "    DelTree(AppDataDir, True, True, True);"
      "end;"
      ""
      ""
    ) -join $nl

    $procAnchor = "procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);"
    if (-not $raw.Contains($procAnchor)) {
      throw "Failed to locate '$procAnchor' in '$IssPath'."
    }
    $raw = $raw.Replace($procAnchor, $helperCode + $procAnchor)

    $stepAnchorPattern = '(?m)^([ \t]*if CurUninstallStep <> usUninstall then\r?\n[ \t]*Exit;\r?\n)'
    if ($raw -notmatch $stepAnchorPattern) {
      throw "Failed to locate usUninstall guard in CurUninstallStepChanged in '$IssPath'."
    }
    $hookLines = @(
      "  if CurUninstallStep = usUninstall then"
      "  begin"
      "    VeloFilesPromptUninstallOptions;"
      "    VeloFilesRestoreExplorer(False);"
      "    VeloFilesUninstallRegistryCleanup;"
      "  end;"
      "  if CurUninstallStep = usPostUninstall then"
      "  begin"
      "    VeloFilesRestoreExplorer(True);"
      "    VeloFilesUninstallDataCleanup;"
      "  end;"
      ""
    ) -join $nl
    $raw = [regex]::Replace($raw, $stepAnchorPattern, $hookLines + "`$1", 1)
  }

  [System.IO.File]::WriteAllText($IssPath, $raw, $utf8WithBom)
}

# Let the regression test reuse compiler discovery without rebuilding the app.
if ($MyInvocation.InvocationName -eq '.') { return }

Push-Location $repoRoot
try {
  Write-Host "[1/5] Building VeloFilesPluginHost (release)..."
  & cargo build --release --manifest-path "ext\plugin-host\Cargo.toml" --bin "VeloFilesPluginHost"
  if ($LASTEXITCODE -ne 0) {
    throw "cargo build failed for VeloFilesPluginHost (exit code $LASTEXITCODE)."
  }
  $pluginHostSrc = Join-Path $repoRoot "ext\plugin-host\target\release\VeloFilesPluginHost.exe"
  if (-not $SkipServiceBuild) {
    Write-Host "[1/5] Building VeloFilesIndexService (release)..."
    & cargo build --release --manifest-path "ext\quick-search\Cargo.toml" --bin "VeloFilesIndexService"
    if ($LASTEXITCODE -ne 0) {
      throw "cargo build failed for VeloFilesIndexService (exit code $LASTEXITCODE)."
    }
  } else {
    Write-Host "[1/5] Skipping VeloFilesIndexService build (-SkipServiceBuild)."
  }

  $serviceSrc = Join-Path $repoRoot "ext\quick-search\target\release\VeloFilesIndexService.exe"
  if (-not (Test-Path -LiteralPath $serviceSrc -PathType Leaf)) {
    throw "Missing service binary at '$serviceSrc'. Run without -SkipServiceBuild first."
  }

  if (Test-Path -LiteralPath $resolvedOutDir -PathType Leaf) {
    throw "Output directory '$resolvedOutDir' points to an existing file."
  }
  if (Test-Path -LiteralPath $resolvedOutDir -PathType Container) {
    Remove-Item -LiteralPath $resolvedOutDir -Recurse -Force
  }

  Write-Host "[2/5] Packaging VeloFiles desktop app with nsh..."
  & nsh package --target windows -o $resolvedOutDir
  if ($LASTEXITCODE -ne 0) {
    throw "nsh package failed (exit code $LASTEXITCODE)."
  }

  $stageDir = Join-Path $resolvedOutDir "VeloFiles"
  if (-not (Test-Path -LiteralPath $stageDir -PathType Container)) {
    throw "Expected packaged directory at '$stageDir'."
  }

  Write-Host "[3/5] Bundling the plugin host and indexing service..."
  Copy-Item -LiteralPath $pluginHostSrc -Destination $stageDir -Force
  $bundledService = Join-Path $stageDir "VeloFilesIndexService.exe"
  Copy-Item -LiteralPath $serviceSrc -Destination $bundledService -Force

  Write-Host "[4/5] Rebuilding portable ZIP with bundled service binary..."
  $zipPath = Join-Path $resolvedOutDir "VeloFiles.zip"
  if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
  }
  Add-Type -AssemblyName "System.IO.Compression.FileSystem"
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stageDir,
    $zipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $true
  )

  $zipArchive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    $entries = $zipArchive.Entries.FullName -replace '\\', '/'
    foreach ($file in @("VeloFilesIndexService.exe", "VeloFilesPluginHost.exe")) {
      if ($entries -notcontains "VeloFiles/$file") {
        throw "Verification failed: VeloFiles/$file missing from '$zipPath'."
      }
    }
  } finally {
    $zipArchive.Dispose()
  }

  $manifest = Get-Content -LiteralPath (Join-Path $repoRoot "nsh.json") -Raw | ConvertFrom-Json
  $appId = [string]$manifest.id
  # NSH also writes an update ZIP before the helper executables are staged.
  $nshArchive = Join-Path $resolvedOutDir "VeloFiles-$($manifest.version)-windows-${updaterArch}.zip"
  if (Test-Path -LiteralPath $nshArchive -PathType Leaf) {
    Copy-Item -LiteralPath $zipPath -Destination $nshArchive -Force
  }

  $issPath = Join-Path $resolvedOutDir "VeloFiles.iss"
  if (Test-Path -LiteralPath $issPath -PathType Leaf) {
    Update-VeloFilesInnoScript -IssPath $issPath -AppId $appId
  }

  $setupPath = Join-Path $resolvedOutDir "VeloFiles-setup.exe"
  # The initial NSH installer lacks both helper executables. Only distribute
  # an installer compiled from the final staging directory, even with -SkipInstaller.
  if (Test-Path -LiteralPath $setupPath -PathType Leaf) {
    Remove-Item -LiteralPath $setupPath -Force
  }
  if (-not $SkipInstaller) {
    $iscc = Resolve-IsccExecutable $IsccPath
    if ($null -ne $iscc -and (Test-Path -LiteralPath $issPath -PathType Leaf)) {
      Write-Host "[5/5] Compiling Inno Setup installer using '$iscc'..."
      & $iscc "/O$resolvedOutDir" $issPath
      if ($LASTEXITCODE -ne 0) {
        throw "ISCC.exe failed (exit code $LASTEXITCODE)."
      }
    } else {
      Write-Warning "Inno Setup 6 (ISCC.exe) not found or VeloFiles.iss missing; skipped installer build."
    }
  } else {
    Write-Host "[5/5] Skipping Inno Setup installer build (-SkipInstaller)."
  }

  Write-Host ""
  $appVersion = [string]$manifest.version
  $effectiveTag = if (-not [string]::IsNullOrWhiteSpace($ReleaseTag)) {
    $ReleaseTag.Trim()
  } else {
    "v$appVersion"
  }
  $releaseDir = Join-Path $resolvedOutDir "release"
  if (Test-Path -LiteralPath $releaseDir) {
    Remove-Item -LiteralPath $releaseDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null

  $releaseAssets = New-Object System.Collections.Generic.List[string]
  # Canonical `<name>-<version>-<os>-<arch>.zip` name required by `nsh update-manifest`
  # (`windows-x86_64` on x64, `windows-aarch64` on ARM64).
  $versionedZip = Join-Path $releaseDir "VeloFiles-${appVersion}-windows-${updaterArch}.zip"
  Copy-Item -LiteralPath $zipPath -Destination $versionedZip -Force
  $releaseAssets.Add($versionedZip)

  if (Test-Path -LiteralPath $setupPath -PathType Leaf) {
    $versionedSetup = Join-Path $releaseDir "VeloFiles-v${appVersion}-windows-${installerArch}-setup.exe"
    Copy-Item -LiteralPath $setupPath -Destination $versionedSetup -Force
    $releaseAssets.Add($versionedSetup)
  }

  Write-Host "Packaged artifacts ($installerArch / $updaterArch) in ${resolvedOutDir}:"
  foreach ($artifact in @(
    (Join-Path $stageDir "VeloFiles.exe"),
    $bundledService,
    (Join-Path $stageDir "VeloFilesPluginHost.exe"),
    $zipPath,
    $setupPath
  )) {
    if (Test-Path -LiteralPath $artifact -PathType Leaf) {
      $info = Get-Item -LiteralPath $artifact
      $mb = [math]::Round($info.Length / 1MB, 2)
      Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
    }
  }

  $finalizeArgs = @{
    ReleaseDir         = $releaseDir
    ReleaseTag         = $effectiveTag
    UpdateKeyPath      = $UpdateKeyPath
    PreviousArchives   = $PreviousArchives
    SkipUpdateManifest = [bool]$SkipUpdateManifest
    SkipChecksums      = [bool]$SkipChecksums
  }
  & (Join-Path $PSScriptRoot "finalize-release.ps1") @finalizeArgs
  if ($LASTEXITCODE -ne 0) {
    throw "finalize-release.ps1 failed (exit code $LASTEXITCODE)."
  }
} finally {
  Pop-Location
}
