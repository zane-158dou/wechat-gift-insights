# Run after packaging/build.py, on Windows. ISCC may point to a custom Inno Setup 6 compiler.
[CmdletBinding()]param()
$ErrorActionPreference = 'Stop'
$dist = (Resolve-Path "$PSScriptRoot\..\dist").Path
$base = 'ShiliWeChatExporter-beta-windows-x64'
$exe = "$dist\$base.exe"
$zip = "$dist\$base-portable.zip"
$setup = "$dist\$base-setup.exe"
$id = [guid]::NewGuid().ToString('N')
$tempBase = if ($env:PI_SCRATCH_DIR) { $env:PI_SCRATCH_DIR } else { [IO.Path]::GetTempPath() }
$tmp = Join-Path $tempBase "shili-smoke-$id"
$report = [ordered]@{status='failed'; compiler=$null; artifacts=@(); tests=[ordered]@{}}

function Get-Artifact($path, [switch]$PE) {
    $a = [ordered]@{file=[IO.Path]::GetFileName($path); bytes=(Get-Item $path).Length; sha256=(Get-FileHash $path).Hash.ToLowerInvariant()}
    if ($PE) {
        $r = [IO.BinaryReader]::new([IO.File]::OpenRead($path))
        try {
            if ($r.ReadUInt16() -ne 0x5a4d) { throw "Not MZ: $path" }
            $r.BaseStream.Position=60; $r.BaseStream.Position=$r.ReadInt32()
            if ($r.ReadUInt32() -ne 0x4550) { throw "Not PE: $path" }
            $a.machine = switch ($r.ReadUInt16()) { 34404 {'x64'} 332 {'x86'} default {throw "Unknown PE architecture: $path"} }
        } finally { $r.Dispose() }
        $a.signature = (Get-AuthenticodeSignature -LiteralPath $path).Status.ToString()
        if ($a.signature -notin 'Valid','NotSigned') { throw "Bad signature ($($a.signature)): $path" }
    }
    $a
}

function Run-Checked($program, $arguments) {
    $p = Start-Process -FilePath $program -ArgumentList $arguments -WorkingDirectory $tmp -PassThru
    if (-not $p.WaitForExit(180000)) { & taskkill /PID $p.Id /T /F | Out-Host; throw "Timeout: $program" }
    if ($p.ExitCode -ne 0) { throw "Exit $($p.ExitCode): $program" }
}

function Test-Payload($kind, $path) {
    if ((Get-FileHash $path).Hash -ne $payload.sha256) { throw "Payload mismatch: $kind" }
    $json = "$tmp\$kind.json"
    Run-Checked $path "--self-test `"$json`""
    $result = Get-Content -Raw -Encoding UTF8 $json | ConvertFrom-Json
    if ($result.status -ne 'pass' -or $result.frozen -ne $true -or $result.architecture -notin 'AMD64','x86_64') { throw "Invalid frozen x64 self-test: $kind" }
    $report.tests[$kind] = $result
    Write-Host "Passed: $kind --self-test"
}

New-Item $tmp -ItemType Directory | Out-Null
Start-Transcript -Path "$dist\windows-beta.log" | Out-Null
try {
    $iscc = $env:ISCC
    if (-not $iscc) {
        $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
        $iscc = @($cmd.Source, "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
    }
    if (-not $iscc) { throw 'Install JRSoftware.InnoSetup (version 6) or set ISCC.' }
    $report.compiler = 'Inno Setup 6'  # windows.iss enforces the major version at compile time.
    Copy-Item "$dist\ShiliWeChatExporter.exe" $exe -Force
    $payload = Get-Artifact $exe -PE
    if ($payload.machine -ne 'x64') { throw 'build.py output is not x64' }
    $report.artifacts += $payload
    Test-Payload portable $exe
    Compress-Archive -LiteralPath $exe -DestinationPath $zip -Force
    Expand-Archive -LiteralPath $zip -DestinationPath "$tmp\portable"
    Test-Payload extracted "$tmp\portable\$base.exe"
    $report.artifacts += Get-Artifact $zip
    & $iscc "$PSScriptRoot\windows.iss" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "ISCC exit $LASTEXITCODE" }
    $installer = Get-Artifact $setup -PE
    if ($installer.machine -ne 'x64') { throw 'Expected an x64 installer loader' }
    $report.artifacts += $installer
    # Unique AppId, fresh destination, no uninstaller/registry entry or shortcuts.
    Run-Checked $setup "/CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOICONS /SHILISMOKE=$id /DIR=`"$tmp\installed`" /LOG=`"$dist\windows-install.log`""
    Test-Payload installed "$tmp\installed\ShiliWeChatExporter.exe"
    if (Get-ChildItem "$tmp\installed\unins*" ) { throw 'Unexpected smoke uninstaller' }
    if (Test-Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ShiliWeChatExporter-beta-smoke-${id}_is1") { throw 'Unexpected smoke registry entry' }
    $report.status='pass'
} catch {
    $report.error=$_.Exception.Message
    Write-Host $report.error
    throw
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force
    [IO.File]::WriteAllText("$dist\windows-smoke.json", ($report | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
    Stop-Transcript | Out-Null
}
