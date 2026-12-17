<#
.SYNOPSIS
Builds VeloFiles for Windows with the background NTFS/ReFS indexing service bundled.

.DESCRIPTION
Builds `VeloFilesIndexService.exe` in release mode, runs `nsh package --target windows`,
copies `VeloFilesIndexService.exe` alongside `VeloFiles.exe`, refreshes `VeloFiles.zip`,
compiles the Inno Setup installer (`VeloFiles-setup.exe`) when `ISCC.exe` is available,
and generates the NSH whole-app update manifest (`latest.json`) for GitHub Releases.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$OutDir = ".nsh\out",
  [switch]$SkipServiceBuild,
  [switch]$SkipInstaller,
  [switch]$SkipUpdateManifest,
  [string]$IsccPath = "",
  [string]$ReleaseTag = "",
  [string]$UpdateKeyPath = "",
  [string[]]$PreviousArchives = @()
)

$ErrorActionPreference = "Stop"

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
      "function VeloFilesCleanupShellCommand(const CommandKey, Exe, Parent1, Parent2, Parent3: String): Boolean;"
      "var"
      "  Command: String;"
      "begin"
      "  Result := False;"
      "  if not RegQueryStringValue(HKEY_CURRENT_USER, CommandKey, '', Command) then"
      "    Exit;"
      "  if not VeloFilesCommandMatchesExe(Command, Exe) then"
      "    Exit;"
      "  RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, CommandKey);"
      "  if Parent1 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent1);"
      "  if Parent2 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent2);"
      "  if Parent3 <> '' then"
      "    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, Parent3);"
      "  Result := True;"
      "end;"
      ""
      "procedure VeloFilesUninstallRegistryCleanup;"
      "var"
      "  Command, Exe: String;"
      "  AssocChanged: Boolean;"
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
      "  AssocChanged := False;"
      "  if VeloFilesCleanupShellCommand("
      "    'Software\Classes\Folder\shell\open\command',"
      "    Exe,"
      "    'Software\Classes\Folder\shell\open',"
      "    'Software\Classes\Folder\shell',"
      "    'Software\Classes\Folder'"
      "  ) then"
      "    AssocChanged := True;"
      "  if VeloFilesCleanupShellCommand("
      "    'Software\Classes\Folder\shell\explore\command',"
      "    Exe,"
      "    'Software\Classes\Folder\shell\explore',"
      "    'Software\Classes\Folder\shell',"
      "    'Software\Classes\Folder'"
      "  ) then"
      "    AssocChanged := True;"
      "  if VeloFilesCleanupShellCommand("
      "    'Software\Classes\Directory\shell\open\command',"
      "    Exe,"
      "    'Software\Classes\Directory\shell\open',"
      "    'Software\Classes\Directory\shell',"
      "    'Software\Classes\Directory'"
      "  ) then"
      "    AssocChanged := True;"
      "  if VeloFilesCleanupShellCommand("
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command',"
      "    Exe,"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow',"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell',"
      "    'Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}'"
      "  ) then"
      "    AssocChanged := True;"
      "  if AssocChanged then"
      "    VeloFilesSHChangeNotify(`$08000000, `$0000, 0, 0);"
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
      "    VeloFilesUninstallRegistryCleanup;"
      "  end;"
      "  if CurUninstallStep = usPostUninstall then"
      "    VeloFilesUninstallDataCleanup;"
      ""
    ) -join $nl
    $raw = [regex]::Replace($raw, $stepAnchorPattern, $hookLines + "`$1", 1)
  }

  [System.IO.File]::WriteAllText($IssPath, $raw, $utf8WithBom)
}

Push-Location $repoRoot
try {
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

  Write-Host "[3/5] Bundling VeloFilesIndexService.exe into VeloFiles directory..."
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
    $hasServiceEntry = $false
    foreach ($entry in $zipArchive.Entries) {
      if ($entry.FullName -replace '\\', '/' -eq "VeloFiles/VeloFilesIndexService.exe") {
        $hasServiceEntry = $true
        break
      }
    }
    if (-not $hasServiceEntry) {
      throw "Verification failed: VeloFiles/VeloFilesIndexService.exe missing from '$zipPath'."
    }
  } finally {
    $zipArchive.Dispose()
  }

  $manifest = Get-Content -LiteralPath (Join-Path $repoRoot "nsh.json") -Raw | ConvertFrom-Json
  $appId = [string]$manifest.id

  $issPath = Join-Path $resolvedOutDir "VeloFiles.iss"
  if (Test-Path -LiteralPath $issPath -PathType Leaf) {
    Update-VeloFilesInnoScript -IssPath $issPath -AppId $appId
  }

  $setupPath = Join-Path $resolvedOutDir "VeloFiles-setup.exe"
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
  # Canonical `<name>-<version>-<os>-<arch>.zip` name required by `nsh update-manifest`.
  $versionedZip = Join-Path $releaseDir "VeloFiles-${appVersion}-windows-x86_64.zip"
  Copy-Item -LiteralPath $zipPath -Destination $versionedZip -Force
  $releaseAssets.Add($versionedZip)

  if (Test-Path -LiteralPath $setupPath -PathType Leaf) {
    $versionedSetup = Join-Path $releaseDir "VeloFiles-v${appVersion}-windows-x64-setup.exe"
    Copy-Item -LiteralPath $setupPath -Destination $versionedSetup -Force
    $releaseAssets.Add($versionedSetup)
  }

  if (-not $SkipUpdateManifest -and $null -ne $manifest.updater) {
    $escapedVer = [regex]::Escape($appVersion)
    $sectionPattern = "(?ms)^##\s+\[${escapedVer}\][^\r\n]*\r?\n(.*?)(?=^##\s+\[|\z)"

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $notesPath = $null
    $changelogPath = Join-Path $repoRoot "CHANGELOG.md"
    if (Test-Path -LiteralPath $changelogPath -PathType Leaf) {
      $changelogText = Get-Content -LiteralPath $changelogPath -Raw -Encoding utf8
      $sectionMatch = [regex]::Match($changelogText, $sectionPattern)
      if ($sectionMatch.Success -and -not [string]::IsNullOrWhiteSpace($sectionMatch.Groups[1].Value)) {
        $notesPath = Join-Path $resolvedOutDir "release-notes.md"
        [System.IO.File]::WriteAllText($notesPath, $sectionMatch.Groups[1].Value.Trim(), $utf8NoBom)
      }
    }

    $zhNotesPath = $null
    $zhChangelogPath = Join-Path $repoRoot "CHANGELOG.zh-CN.md"
    if (Test-Path -LiteralPath $zhChangelogPath -PathType Leaf) {
      $zhChangelogText = Get-Content -LiteralPath $zhChangelogPath -Raw -Encoding utf8
      $zhSectionMatch = [regex]::Match($zhChangelogText, $sectionPattern)
      if ($zhSectionMatch.Success -and -not [string]::IsNullOrWhiteSpace($zhSectionMatch.Groups[1].Value)) {
        $zhNotesPath = Join-Path $resolvedOutDir "release-notes.zh.md"
        [System.IO.File]::WriteAllText($zhNotesPath, $zhSectionMatch.Groups[1].Value.Trim(), $utf8NoBom)
      }
    }

    $effectiveKeyPath = if (-not [string]::IsNullOrWhiteSpace($UpdateKeyPath)) {
      $UpdateKeyPath
    } elseif (-not [string]::IsNullOrWhiteSpace($env:NSH_UPDATE_KEY_PATH)) {
      $env:NSH_UPDATE_KEY_PATH
    } else {
      ""
    }

    $requiresSignature = $null -ne $manifest.updater.publicKey -and -not [string]::IsNullOrWhiteSpace([string]$manifest.updater.publicKey)
    if ($requiresSignature -and [string]::IsNullOrWhiteSpace($effectiveKeyPath)) {
      Write-Warning "nsh.json declares updater.publicKey, but neither -UpdateKeyPath nor NSH_UPDATE_KEY_PATH was set; latest.json will be unsigned and rejected by packaged apps."
    }

    # Omit --base-url when updater.source is "runtime" so latest.json stores relative asset/patch/notes
    # URLs that resolve through whichever mirror or GitHub acceleration proxy served latest.json.
    $usesRuntimeFeed = [string]$manifest.updater.source -eq "runtime"
    $baseUrl = if (
      -not $usesRuntimeFeed -and
      $null -ne $manifest.updater.github -and
      -not [string]::IsNullOrWhiteSpace([string]$manifest.updater.github)
    ) {
      "https://github.com/$($manifest.updater.github)/releases/download/$effectiveTag"
    } else {
      ""
    }

    Write-Host "[6/6] Generating NSH update manifest (latest.json)..."
    $umArgs = New-Object System.Collections.Generic.List[string]
    $umArgs.Add("update-manifest")
    $umArgs.Add($versionedZip)
    if (-not [string]::IsNullOrWhiteSpace($baseUrl)) {
      $umArgs.Add("--base-url")
      $umArgs.Add($baseUrl)
    }
    if ($null -ne $notesPath) {
      $umArgs.Add("--notes")
      $umArgs.Add($notesPath)
      if ($null -ne $zhNotesPath) {
        $umArgs.Add("--notes")
        $umArgs.Add("zh=$zhNotesPath")
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($effectiveKeyPath)) {
      $umArgs.Add("--key")
      $umArgs.Add($effectiveKeyPath)
    }
    foreach ($rawEntry in $PreviousArchives) {
      if ([string]::IsNullOrWhiteSpace($rawEntry)) { continue }
      foreach ($prevArchive in $rawEntry.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries)) {
        $trimmedPrev = $prevArchive.Trim()
        if (-not [string]::IsNullOrWhiteSpace($trimmedPrev) -and (Test-Path -LiteralPath $trimmedPrev -PathType Leaf)) {
          $resolvedPrev = (Resolve-Path -LiteralPath $trimmedPrev).Path
          Write-Host "  + delta base archive: $(Split-Path -Leaf $resolvedPrev)"
          $umArgs.Add("--previous")
          $umArgs.Add($resolvedPrev)
        }
      }
    }
    $umArgs.Add("-o")
    $umArgs.Add($releaseDir)

    & nsh @umArgs
    if ($LASTEXITCODE -ne 0) {
      throw "nsh update-manifest failed (exit code $LASTEXITCODE)."
    }

    foreach ($manifestFile in @("latest.json", "latest.json.sig")) {
      $mfPath = Join-Path $releaseDir $manifestFile
      if (Test-Path -LiteralPath $mfPath -PathType Leaf) {
        $releaseAssets.Add($mfPath)
      }
    }
    foreach ($patchFile in (Get-ChildItem -LiteralPath $releaseDir -Filter "*.patch" -File -ErrorAction SilentlyContinue)) {
      $releaseAssets.Add($patchFile.FullName)
    }
    foreach ($localizedNotesFile in (Get-ChildItem -LiteralPath $releaseDir -Filter "notes.*.md" -File -ErrorAction SilentlyContinue)) {
      $releaseAssets.Add($localizedNotesFile.FullName)
    }
  }

  $checksumLines = foreach ($asset in $releaseAssets) {
    $hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $(Split-Path -Leaf $asset)"
  }
  $checksumFile = Join-Path $releaseDir "SHA256SUMS.txt"
  Set-Content -LiteralPath $checksumFile -Value $checksumLines -Encoding ascii
  $releaseAssets.Add($checksumFile)

  Write-Host "Packaged artifacts in ${resolvedOutDir}:"
  foreach ($artifact in @(
    (Join-Path $stageDir "VeloFiles.exe"),
    $bundledService,
    $zipPath,
    $setupPath
  )) {
    if (Test-Path -LiteralPath $artifact -PathType Leaf) {
      $info = Get-Item -LiteralPath $artifact
      $mb = [math]::Round($info.Length / 1MB, 2)
      Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
    }
  }
  Write-Host ""
  Write-Host "Versioned release assets in ${releaseDir}:"
  foreach ($asset in $releaseAssets) {
    $info = Get-Item -LiteralPath $asset
    $mb = [math]::Round($info.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB / {2} B)" -f $info.Name, $mb, $info.Length)
  }
} finally {
  Pop-Location
}
