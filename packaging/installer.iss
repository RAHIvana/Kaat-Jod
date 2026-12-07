; Inno Setup script for the Windows installer. Built by packaging\build.ps1, which passes the version:
;     ISCC.exe /DAppVersion=1.0.1 packaging\installer.iss
; Installs for the current user (no administrator prompt) into %LOCALAPPDATA%\Programs\Kaat-Jod.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppName "Kaat-Jod Zat-Pat"
#define AppExe "Kaat-Jod.exe"

[Setup]
AppId={{6F0B7C2E-4A51-4C3B-9E7A-2B8D4F1A6C93}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Rajul Amin
AppPublisherURL=https://github.com/RAHIvana/Kaat-Jod
AppSupportURL=https://github.com/RAHIvana/Kaat-Jod/issues
AppUpdatesURL=https://github.com/RAHIvana/Kaat-Jod/releases
AppComments=Free, fast video cutter and joiner
DefaultDirName={autopf}\Kaat-Jod
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
LicenseFile=..\LICENSE.md
SetupIconFile=..\videocutter\ui\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
OutputDir=..\dist
OutputBaseFilename=Kaat-Jod-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
VersionInfoVersion={#AppVersion}
VersionInfoProductName={#AppName}
VersionInfoDescription={#AppName} installer

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\dist\Kaat-Jod\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; Comment: "Cut, join and export videos"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Comment: "Cut, join and export videos"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Preview copies can take many gigabytes; they are rebuilt if the app is installed again.
; Projects, exported videos and unsaved-edit recovery copies are kept.
Type: filesandordirs; Name: "{localappdata}\VideoCutter\cache"
Type: filesandordirs; Name: "{localappdata}\VideoCutter\window-chrome"
Type: filesandordirs; Name: "{localappdata}\VideoCutter\window-edge"
