; Inno Setup 脚本：用于 GitHub Actions (windows-latest) 或本机 Windows 打包安装程序
#ifndef AppVersion
  #define AppVersion "1.0.3"
#endif

[Setup]
AppName=Fuck Music
AppVersion={#AppVersion}
AppPublisher=Fuck Music Studio
DefaultDirName={autopf}\Fuck Music
DefaultGroupName=Fuck Music
OutputDir=..\release-artifacts
OutputBaseFilename=FuckMusic-Windows-x64-Setup
Compression=lzma2
SolidCompression=yes
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "..\packages\app\build\windows\x64\runner\Release\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Fuck Music"; Filename: "{app}\fuck_music.exe"
Name: "{autodesktop}\Fuck Music"; Filename: "{app}\fuck_music.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\fuck_music.exe"; Description: "Launch Fuck Music"; Flags: nowait postinstall skipifsilent
