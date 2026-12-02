#if Ver < 0x06070000 || Ver >= 0x07000000
  #error Requires Inno Setup 6.7 or later in the 6.x series (x64 loader)
#endif

[Setup]
AppId={code:PackageId}
UsePreviousLanguage=no
UseSetupLdr=x64
AppName=Shili WeChat Exporter
AppVersion=0.2.0-beta
DefaultDirName={localappdata}\Programs\ShiliWeChatExporter-beta
DefaultGroupName=Shili WeChat Exporter (beta)
PrivilegesRequired=lowest
MinVersion=10.0
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=ShiliWeChatExporter-beta-windows-x64-setup
Compression=lzma2
SolidCompression=yes
AllowNoIcons=yes
CloseApplications=no
Uninstallable=not SmokeMode
CreateUninstallRegKey=not SmokeMode
UninstallDisplayIcon={app}\ShiliWeChatExporter.exe

[Files]
Source: "..\dist\ShiliWeChatExporter-beta-windows-x64.exe"; DestDir: "{app}"; DestName: "ShiliWeChatExporter.exe"; Flags: ignoreversion

[Icons]
Name: "{group}\Shili WeChat Exporter"; Filename: "{app}\ShiliWeChatExporter.exe"; Check: not SmokeMode

[Code]
function SmokeMode: Boolean;
begin
  Result := ExpandConstant('{param:SHILISMOKE|}') <> '';
end;

function PackageId(Param: String): String;
begin
  Result := 'ShiliWeChatExporter-beta';
  if SmokeMode then
    Result := Result + '-smoke-' + ExpandConstant('{param:SHILISMOKE|}');
end;
