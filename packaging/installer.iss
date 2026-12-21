; Inno Setup 6 Per-User Installer for Voice Assist for VerseVIEW
; Zero admin rights required (PrivilegesRequired=lowest).
; Bundles portable Node.js + embedded Python with hash-verified wheels.

#ifndef AppVersion
  #define AppVersion "1.0.0-rc.11"
#endif
#ifndef StagingDir
  #define StagingDir "staging"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

[Setup]
AppId={{8D6B4A21-9E3F-4B5D-A123-7C9E4F802D11}
AppName=Voice Assist for VerseVIEW
AppVersion={#AppVersion}
AppPublisher=Joel James (joel-devbox)
AppPublisherURL=https://github.com/joel-devbox
DefaultDirName={localappdata}\Programs\Voice Assist for VerseVIEW
DefaultGroupName=Voice Assist for VerseVIEW
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
SetupIconFile={#StagingDir}\public\app-icon.ico
UninstallDisplayIcon={app}\VoiceAssist.exe
OutputDir={#OutputDir}
OutputBaseFilename=VoiceAssist-for-VerseVIEW-{#AppVersion}-Setup
LicenseFile={#StagingDir}\LICENSE

[Tasks]
Name: "desktopicon"; Description: "Create a &Desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: checkedonce
Name: "downloadmodels"; Description: "Download the English offline speech models now (~800 MB, SHA-256 verified)"; GroupDescription: "Offline speech models (internet needed once; afterwards everything runs offline):"; Flags: checkedonce
Name: "downloadmalayalam"; Description: "Also download the Malayalam (Beta) speech models (~760 MB, SHA-256 verified)"; GroupDescription: "Offline speech models (internet needed once; afterwards everything runs offline):"; Flags: checkedonce
Name: "downloadvocal"; Description: "Also download optional Vocal Isolation for Worship mode (~30 MB, SHA-256 verified)"; GroupDescription: "Offline speech models (internet needed once; afterwards everything runs offline):"; Flags: unchecked

[Files]
Source: "{#StagingDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Voice Assist for VerseVIEW"; Filename: "{app}\VoiceAssist.exe"; IconFilename: "{app}\VoiceAssist.exe"
Name: "{group}\Stop Voice Assist"; Filename: "{app}\Stop Voice Assist.bat"
Name: "{group}\Uninstall Voice Assist for VerseVIEW"; Filename: "{uninstallexe}"
Name: "{userdesktop}\Voice Assist for VerseVIEW"; Filename: "{app}\VoiceAssist.exe"; IconFilename: "{app}\VoiceAssist.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\scripts\download-models.js"""; WorkingDir: "{app}"; StatusMsg: "Downloading English speech models (~800 MB) — see progress window (takes 2–5 min)..."; Tasks: downloadmodels; Flags: waituntilterminated
Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\scripts\download-malayalam-model.js"" --all"; WorkingDir: "{app}"; StatusMsg: "Downloading Malayalam speech models (~760 MB) — see progress window (takes 2–5 min)..."; Tasks: downloadmalayalam; Flags: waituntilterminated
Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\scripts\download-vocal-model.js"""; WorkingDir: "{app}"; StatusMsg: "Downloading optional Vocal Isolation model (~30 MB) — see progress window..."; Tasks: downloadvocal; Flags: waituntilterminated
Filename: "{app}\VoiceAssist.exe"; Description: "Launch Voice Assist for VerseVIEW"; Flags: nowait postinstall skipifsilent

[Code]
procedure StopRunningListener();
var
  ResultCode: Integer;
begin
  Exec('taskkill.exe', '/F /IM VoiceAssist.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('powershell.exe',
    '-NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq ''node.exe'' -and $_.CommandLine -like ''*server.js*'') -or ($_.Name -eq ''python.exe'' -and $_.CommandLine -like ''*stream_asr.py*'') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure RemoveDataDir(DataDir: String);
var
  DeleteExportsAndLogs: Integer;
begin
  if DirExists(DataDir) then
  begin
    DelTree(DataDir + '\models', True, True, True);
    DelTree(DataDir + '\data', True, True, True);
    DelTree(DataDir + '\venv', True, True, True);

    if DirExists(DataDir + '\exports') or DirExists(DataDir + '\logs') then
    begin
      DeleteExportsAndLogs := MsgBox(
        'Do you also want to delete your saved transcript exports and session logs in:' + #13#10 + DataDir + '?',
        mbConfirmation, MB_YESNO or MB_DEFBUTTON2);
      if DeleteExportsAndLogs = IDYES then
      begin
        DelTree(DataDir, True, True, True);
      end;
    end
    else
    begin
      DelTree(DataDir, True, True, True);
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    StopRunningListener();
  end;
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveDataDir(ExpandConstant('{localappdata}\VoiceAssistForVerseVIEW'));
    { legacy (pre-rc.2) data folder name }
    RemoveDataDir(ExpandConstant('{localappdata}\VerseVIEWListener')); { legacy }
  end;
end;
