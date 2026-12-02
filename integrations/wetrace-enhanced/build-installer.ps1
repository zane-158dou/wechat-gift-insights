[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Package,
    [Parameter(Mandatory=$true)][string]$Output,
    [Parameter(Mandatory=$true)][string]$WixBin
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 required' }

$packageRoot = (Get-Item -LiteralPath $Package).FullName
$outputRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if (Test-Path -LiteralPath $outputRoot) { throw "Output must be a new directory: $outputRoot" }
if ($outputRoot.StartsWith($packageRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Output must not be inside the portable package'
}
$wixRoot = (Resolve-Path -LiteralPath $WixBin).Path
$candle = Join-Path $wixRoot 'candle.exe'
$light = Join-Path $wixRoot 'light.exe'
foreach ($tool in @($candle,$light)) {
    if (!(Test-Path -LiteralPath $tool -PathType Leaf)) { throw "WiX 3.14 tool missing: $tool" }
}

# Validate only the explicit payload in the WiX source, never harvest a directory.
$source = Join-Path $PSScriptRoot 'installer.wxs'
[xml]$wxs = Get-Content -Raw -LiteralPath $source
$ns = New-Object System.Xml.XmlNamespaceManager($wxs.NameTable)
$ns.AddNamespace('w', 'http://schemas.microsoft.com/wix/2006/wi')
foreach ($folder in @($packageRoot, (Join-Path $packageRoot 'runtime'))) {
    $item = Get-Item -LiteralPath $folder
    if (!$item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular portable package directory: $folder"
    }
}
foreach ($file in $wxs.SelectNodes('//w:File', $ns)) {
    $name = $file.GetAttribute('Source') -replace '^\$\(var\.PackageDir\)\\', ''
    $item = Get-Item -LiteralPath (Join-Path $packageRoot $name)
    if ($item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or $item.Length -eq 0) {
        throw "Invalid portable package file: $name"
    }
}
$metadata = Get-Content -Raw -LiteralPath (Join-Path $packageRoot 'build-metadata.json') | ConvertFrom-Json
if ($metadata.architecture -cne 'windows-x64' -or $metadata.signed -isnot [bool] -or $metadata.signed) {
    throw 'Expected an unsigned Windows x64 portable build'
}

New-Item -ItemType Directory -Path $outputRoot | Out-Null
$obj = Join-Path $outputRoot 'installer.wixobj'
$msi = Join-Path $outputRoot 'WeTrace-Shili-Client-beta-windows-x64.msi'
try {
    & $candle -nologo -arch x64 "-dPackageDir=$packageRoot" -out $obj $source
    if ($LASTEXITCODE -ne 0) { throw "WiX candle failed (exit $LASTEXITCODE)" }
    # ICE91 warns about LocalAppData in a per-machine install; this MSI forbids that scope.
    & $light -nologo -out $msi -spdb -sice:ICE91 $obj
    if ($LASTEXITCODE -ne 0) { throw "WiX light failed (exit $LASTEXITCODE)" }
    $hash = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $([IO.Path]::GetFileName($msi))" | Set-Content -LiteralPath "$msi.sha256" -Encoding ASCII
} finally {
    if (Test-Path -LiteralPath $obj) { Remove-Item -LiteralPath $obj }
}
Write-Host "Created unsigned beta MSI: $msi"
