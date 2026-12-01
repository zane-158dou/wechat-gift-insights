[Setup]
AppId=ShiliWeChatExporter
AppName=Shili WeChat Exporter
AppVersion=0.2.0
DefaultDirName={localappdata}\Programs\ShiliWeChatExporter
DefaultGroupName=Shili WeChat Exporter
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=ShiliWeChatExporter-Setup-x64
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\ShiliWeChatExporter.exe
[Files]
Source: "..\dist\ShiliWeChatExporter.exe"; DestDir: "{app}"; Flags: ignoreversion
[Icons]
Name: "{group}\Shili WeChat Exporter"; Filename: "{app}\ShiliWeChatExporter.exe"
