// Generated into [Code] by package-windows.ps1. Portable ZIPs never run this hook.
function VeloFilesIndexAction(Installing: Boolean): Boolean;
var
  Helper, Argument: String;
  Code: Integer;
  Launched, Silent: Boolean;
begin
  Result := False;
  Helper := ExpandConstant('{app}\nsh\assets\ext\quick-search\target\release\VeloFilesIndexService.exe');
  if Installing then
  begin
    Argument := '--install-managed';
    Silent := WizardSilent;
  end else
  begin
    Argument := '--uninstall-managed';
    Silent := UninstallSilent;
  end;
  if not FileExists(Helper) then
  begin
    Log('VeloFiles index helper missing.');
    Exit;
  end;
  if IsAdmin then
    Launched := Exec(Helper, Argument, ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, Code)
  else if Silent then
  begin
    Log('Non-elevated silent operation: skipping the machine service.');
    Exit;
  end else
    Launched := ShellExec('runas', Helper, Argument, ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, Code);
  Result := Launched and (Code = 0);
  if not Result then
  begin
    Log('Index service operation failed or declined: ' + IntToStr(Code));
    if not Silent then
    begin
      if Installing then
      begin
        if VeloFilesIsChineseUI then
          MsgBox('索引服务未完成安装或升级。仍可使用本地搜索和文件夹扫描，稍后可在设置的“索引维护”中修复。', mbInformation, MB_OK)
        else
          MsgBox('Index service setup did not finish. Local search and folder scans are available. You can repair the service under Index maintenance.', mbInformation, MB_OK);
      end else if VeloFilesIsChineseUI then
        MsgBox('未能移除索引服务。可重新安装 VeloFiles 后再次卸载。', mbInformation, MB_OK)
      else
        MsgBox('The index service could not be removed. Reinstall VeloFiles to retry removal.', mbInformation, MB_OK);
    end;
  end;
end;

<event('CurStepChanged')>
procedure VeloFilesIndexInstalled(Step: TSetupStep);
begin
  if Step <> ssPostInstall then Exit;
  RegWriteStringValue(HKEY_CURRENT_USER, 'Software\VeloFiles\IndexSetup', 'Directory', ExpandConstant('{app}'));
  RegWriteStringValue(HKEY_CURRENT_USER, 'Software\VeloFiles\IndexSetup', 'Attempt', '@RELEASE@');
  VeloFilesIndexAction(True);
end;

<event('CurUninstallStepChanged')>
procedure VeloFilesIndexRemoving(Step: TUninstallStep);
var
  Dir: String;
begin
  if Step <> usUninstall then Exit;
  if FileExists(ExpandConstant('{commonappdata}\VeloFiles\VeloFilesIndexService.owner')) then
    VeloFilesIndexAction(False);
  if RegQueryStringValue(HKEY_CURRENT_USER, 'Software\VeloFiles\IndexSetup', 'Directory', Dir) then
    if CompareText(Dir, ExpandConstant('{app}')) = 0 then
      RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\VeloFiles\IndexSetup');
end;
