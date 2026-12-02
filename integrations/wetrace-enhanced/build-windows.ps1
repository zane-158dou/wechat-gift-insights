[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$Output
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 required' }
$sourceRoot = (Resolve-Path -LiteralPath $Source).Path
$outputRoot = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $outputRoot) { throw "Output must be a new directory: $outputRoot" }
if ($outputRoot.StartsWith($sourceRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $sourceRoot.StartsWith($outputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $outputRoot -eq $sourceRoot) {
    throw 'Use an output directory separate from the source checkout'
}
function Run-Native {
    param([string]$Executable, [string[]]$Arguments)
    # Windows PowerShell may turn successful native stderr output into error records.
    $ErrorActionPreference = 'Continue'
    & $Executable @Arguments 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed (exit $LASTEXITCODE)" }
}
$manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'snapshot.json') | ConvertFrom-Json
$head = (& git -C $sourceRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $head -ne $manifest.wetrace_base) { throw 'Wrong WeTrace base commit' }
foreach ($item in $manifest.sha256.PSObject.Properties) {
    $file = Join-Path $sourceRoot $item.Name
    if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.Value) {
        throw "Overlay missing or modified: $($item.Name)"
    }
}
foreach ($cmd in @('go','node','npm.cmd','gcc','nuget')) { Get-Command $cmd -ErrorAction Stop | Out-Null }
$env:CGO_ENABLED = '1'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
$package = Join-Path $outputRoot 'WeTrace-Shili-Client'
$runtime = Join-Path $package 'runtime'
$sdk = Join-Path $outputRoot 'sdk'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null

Push-Location $sourceRoot
try {
    $uiTests = @('ui/src/shili/engine.test.mjs','ui/src/shili/model-engine.test.mjs','ui/src/shili/chat-workspace.test.mjs','ui/src/shili/quick-gift.test.mjs','ui/src/components/chat/shiliPanelLifecycle.test.mjs')
    Run-Native 'node' (@('--test') + $uiTests)
    Push-Location 'ui'
    try {
        Run-Native 'npm.cmd' @('ci')
        Run-Native 'npm.cmd' @('run','build')
    } finally { Pop-Location }
    Run-Native 'go' @('test','-count=1','./pkg/wordcloud','./web/export','./web/api','./web')
    Run-Native 'go' @('build','-trimpath','-o',(Join-Path $runtime 'WeTrace-Desktop-Service.exe'),'.')
} finally { Pop-Location }

# Compile the existing .NET Framework host against a pinned WebView2 SDK.
$webviewVersion = '1.0.2903.40'
Run-Native 'nuget' @('install','Microsoft.Web.WebView2','-Version',$webviewVersion,'-Source','https://api.nuget.org/v3/index.json','-OutputDirectory',$sdk,'-ExcludeVersion','-NonInteractive','-DirectDownload')
$wv = Join-Path $sdk 'Microsoft.Web.WebView2'
$core = Get-ChildItem -LiteralPath (Join-Path $wv 'lib') -Recurse -File -Filter 'Microsoft.Web.WebView2.Core.dll' | Where-Object { $_.Directory.Name -match '^net4\d+$' } | Sort-Object FullName -Descending | Select-Object -First 1
if (!$core) { throw 'WebView2 .NET Framework assemblies missing' }
$forms = Join-Path $core.Directory.FullName 'Microsoft.Web.WebView2.WinForms.dll'
if (!(Test-Path -LiteralPath $forms -PathType Leaf)) { throw 'WebView2 WinForms assembly missing' }
$loader = Get-ChildItem -LiteralPath $wv -Recurse -File -Filter 'WebView2Loader.dll' | Where-Object { $_.FullName -match '[\\/]((win-)?x64)[\\/]' } | Select-Object -First 1
if (!$loader) { throw 'WebView2 x64 loader missing' }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $csc)) { throw '.NET Framework C# compiler missing' }
$hostSource = Join-Path $sourceRoot 'desktop\windows'
$exe = Join-Path $package 'WeTrace-Shili-Client.exe'
Run-Native $csc @('/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output',"/out:$exe",("/win32manifest:" + (Join-Path $hostSource 'DesktopHost.manifest')),'/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll',("/reference:" + $core.FullName),("/reference:" + $forms),(Join-Path $hostSource 'DesktopHost.cs'))
Copy-Item -LiteralPath (Join-Path $hostSource 'DesktopHost.exe.config') -Destination "$exe.config"
Copy-Item -LiteralPath $core.FullName,$forms,$loader.FullName -Destination $package
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE-WeTrace.md') -Destination $package
Get-ChildItem -LiteralPath $wv -File | Where-Object { $_.Name -match 'license|notice' } | Copy-Item -Destination $package
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'WINDOWS.md') -Destination $package
$required = @('WeTrace-Shili-Client.exe','WeTrace-Shili-Client.exe.config','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','runtime\WeTrace-Desktop-Service.exe')
foreach ($name in $required) {
    $f = Get-Item -LiteralPath (Join-Path $package $name)
    if ($f.PSIsContainer -or $f.Length -eq 0) { throw "Invalid package file: $name" }
}
$buildInfo = [ordered]@{
    wetrace_base = $head
    shili_engine = $manifest.shili_engine
    shili_commit = $env:GITHUB_SHA
    architecture = 'windows-x64'
    webview2_sdk = $webviewVersion
    validation = 'source checksums, synthetic JS/Go tests, UI/service/host build, package structure'
    signed = $false
    gui_smoke_test = $false
}
$buildInfo | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $package 'build-metadata.json') -Encoding UTF8
$zip = Join-Path $outputRoot 'WeTrace-Shili-Client-beta-windows-x64.zip'
Compress-Archive -Path $package -DestinationPath $zip
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $([IO.Path]::GetFileName($zip))" | Set-Content -LiteralPath "$zip.sha256" -Encoding ASCII
Write-Host "Created $zip"
