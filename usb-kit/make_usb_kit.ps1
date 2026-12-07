# Make USB Kit: copies Binko Tracker (+ Recorder and Review), Edit Studio, the Python installs they run on, ffmpeg
# and the Claude skills onto a USB drive, with an installer (Install.bat) that sets it all up on another PC.
#
# Double-click "Make USB Kit.bat", or:  powershell -ExecutionPolicy Bypass -File make_usb_kit.ps1 [-Target E:]
# Running it again on the same drive only copies what changed.

param(
    [string]$Target,                                              # a drive (E:) or folder; the kit goes in <Target>\EditStudioKit
    [ValidateSet('ask', 'yes', 'no')][string]$Library = 'ask',    # Edit Studio _library (sound effects, music, B-roll)
    [ValidateSet('ask', 'yes', 'no')][string]$Projects = 'ask',   # every Edit Studio project with its footage
    [ValidateSet('ask', 'yes', 'no')][string]$Recordings = 'ask', # Binko recordings/ and videos/
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'installer\copy_progress.ps1')
$HomeDir = $env:USERPROFILE
$Binko = Join-Path $HomeDir 'binko-tracker'
$Studio = Join-Path $HomeDir 'edit-studio'
$ProjectsDir = Join-Path $HomeDir 'Videos\Edit Studio Projects'
$PyRoot = Join-Path $env:LOCALAPPDATA 'Python'
$Pythons = @('pythoncore-3.15-64', 'pythoncore-3.12-64')

function Write-Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Write-Note($text) { Write-Host "   $text" }
function Write-Warn($text) { Write-Host "   $text" -ForegroundColor Yellow }

function Stop-Kit($text) {
    Write-Host ''
    Write-Host $text -ForegroundColor Red
    if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
    exit 1
}

function Measure-Tree([string]$Path, [string[]]$ExcludeDirs) {
    # total bytes and the biggest file, skipping the excluded folders (full paths)
    $r = @{ Bytes = [int64]0; Max = [int64]0; MaxName = '' }
    if (-not (Test-Path $Path)) { return $r }
    $ex = @($ExcludeDirs | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') + '\' })
    Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $f = $_.FullName
        foreach ($e in $ex) { if ($f.StartsWith($e, [StringComparison]::OrdinalIgnoreCase)) { return } }
        if ($f -match '\\__pycache__\\') { return }
        $r.Bytes += $_.Length
        if ($_.Length -gt $r.Max) { $r.Max = $_.Length; $r.MaxName = $f }
    }
    return $r
}

function Get-Bytes($items) { [int64]$s = 0; foreach ($i in $items) { $s += $i.Bytes }; return $s }

function Format-GB([int64]$b) { '{0:N1} GB' -f ($b / 1GB) }

function Ask-YesNo([string]$Question, [string]$Preset) {
    if ($Preset -eq 'yes') { return $true }
    if ($Preset -eq 'no') { return $false }
    while ($true) {
        $a = (Read-Host "$Question [y/n]").Trim().ToLower()
        if ($a -in @('y', 'yes')) { return $true }
        if ($a -in @('n', 'no')) { return $false }
    }
}

function Find-Ffmpeg {
    $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { return $null }
    $exe = $cmd.Source
    if ($exe -like '*\chocolatey\bin\*') {                       # a Chocolatey shim: find the real program
        $real = Get-ChildItem 'C:\ProgramData\chocolatey\lib\ffmpeg' -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($real) { $exe = $real.FullName }
    }
    $bin = Split-Path $exe
    if (-not (Test-Path (Join-Path $bin 'ffprobe.exe'))) { return $null }
    return $bin
}

Write-Host 'Make USB Kit: Binko Tracker, Binko Recorder, Edit Studio' -ForegroundColor Green

# ---------- what is on this PC ----------
Write-Step 'Checking this PC'
foreach ($p in @($Binko, $Studio)) { if (-not (Test-Path $p)) { Stop-Kit "Not found: $p" } }
foreach ($p in $Pythons) { if (-not (Test-Path (Join-Path $PyRoot "$p\python.exe"))) { Stop-Kit "Python not found: $PyRoot\$p" } }
$FfBin = Find-Ffmpeg
if (-not $FfBin) { Write-Warn 'ffmpeg not found: the kit will not include it (install it on the other PC yourself).' }

$base = @(
    (Measure-Tree $Binko @("$Binko\recordings", "$Binko\videos")),
    (Measure-Tree $Studio @()),
    (Measure-Tree (Join-Path $HomeDir '.claude\skills') @()),
    (Measure-Tree (Join-Path $HomeDir '.agents') @())
) + ($Pythons | ForEach-Object { Measure-Tree (Join-Path $PyRoot $_) @() })
if ($FfBin) { $base += Measure-Tree $FfBin @() }
$small = @('_styles', '_broll') | ForEach-Object { Measure-Tree (Join-Path $ProjectsDir $_) @() }
$sizeLib = Measure-Tree (Join-Path $ProjectsDir '_library') @()
$sizeProj = Measure-Tree $ProjectsDir @("$ProjectsDir\_library", "$ProjectsDir\_styles", "$ProjectsDir\_broll")
$sizeRec = @((Measure-Tree "$Binko\recordings" @()), (Measure-Tree "$Binko\videos" @()))

$appsBytes = (Get-Bytes ($base + $small))
Write-Note ("Apps, Python, ffmpeg, skills, styles:  {0}  (always included)" -f (Format-GB $appsBytes))
Write-Note ("Edit Studio Library (_library):        {0}" -f (Format-GB $sizeLib.Bytes))
Write-Note ("Edit Studio projects and footage:      {0}" -f (Format-GB $sizeProj.Bytes))
Write-Note ("Binko recordings and videos:           {0}" -f (Format-GB (Get-Bytes $sizeRec)))

# ---------- where ----------
Write-Step 'Choosing the USB drive'
if (-not $Target) {
    $sysDrive = $env:SystemDrive.TrimEnd(':')
    $vols = @(Get-Volume | Where-Object { $_.DriveLetter -and $_.DriveLetter -ne $sysDrive -and $_.DriveType -in @('Removable', 'Fixed') -and $_.Size -gt 0 })
    if (-not $vols) { Stop-Kit 'No USB or external drive found. Plug one in and run this again.' }
    foreach ($v in $vols) {
        Write-Note ("{0}:  {1,-20} {2,-6} {3} free of {4}" -f $v.DriveLetter, $v.FileSystemLabel, $v.FileSystem, (Format-GB $v.SizeRemaining), (Format-GB $v.Size))
    }
    while (-not $Target) {
        $l = (Read-Host 'Type the drive letter to use').Trim().TrimEnd(':').ToUpper()
        if ($vols.DriveLetter -contains $l) { $Target = "$($l):\" }
    }
}
$Target = $Target.TrimEnd('\')
if ($Target -match '^[A-Za-z]:$') { $Target += '\' }
$Kit = Join-Path $Target 'EditStudioKit'
Write-Note "The kit goes in $Kit"

# ---------- what ----------
Write-Step 'Choosing what to include'
$incLib = Ask-YesNo ("Include the Edit Studio Library ({0})?" -f (Format-GB $sizeLib.Bytes)) $Library
$incProj = Ask-YesNo ("Include every Edit Studio project with its footage ({0})?" -f (Format-GB $sizeProj.Bytes)) $Projects
$incRec = Ask-YesNo ("Include the Binko recordings and videos ({0})?" -f (Format-GB (Get-Bytes $sizeRec))) $Recordings

$chosen = @($base + $small)
if ($incLib) { $chosen += $sizeLib }
if ($incProj) { $chosen += $sizeProj }
if ($incRec) { $chosen += $sizeRec }
$need = (Get-Bytes $chosen)
$biggest = $chosen | Sort-Object { $_.Max } -Descending | Select-Object -First 1

$drive = $null
if ($Target -match '^([A-Za-z]):') { $drive = Get-Volume -DriveLetter $Matches[1] -ErrorAction SilentlyContinue }
if ($drive) {
    $have = $drive.SizeRemaining + (Measure-Tree $Kit @()).Bytes     # an older kit there gets updated in place
    if ($need -gt $have) {
        Stop-Kit ("Not enough room: the kit needs {0}, the drive has {1}. Run it again and leave some footage out." -f (Format-GB $need), (Format-GB $have))
    }
    if ($drive.FileSystem -eq 'FAT32' -and $biggest.Max -ge 4GB) {
        Stop-Kit ("The drive is FAT32, which can't hold files over 4 GB (e.g. $($biggest.MaxName)). " +
            "Reformat it as exFAT (right-click it in File Explorer > Format, which erases it) or leave that footage out.")
    }
}
Write-Note ("Copying {0}. The first time takes a while; later runs only copy what changed." -f (Format-GB $need))

# ---------- copy ----------
try {
    New-Item -ItemType Directory -Force -Path "$Kit\kit", "$Kit\apps", "$Kit\python", "$Kit\home", "$Kit\data" | Out-Null

    Write-Step 'Saving the Python package lists (to rebuild an environment if ever needed)'
    & "$Binko\.venv\Scripts\python.exe" -m pip freeze 2>$null | Set-Content -Encoding ASCII "$Kit\kit\requirements-binko.txt"
    if (Test-Path "$Binko\.venv-ai\Scripts\python.exe") {
        & "$Binko\.venv-ai\Scripts\python.exe" -m pip freeze 2>$null | Set-Content -Encoding ASCII "$Kit\kit\requirements-binko-ai.txt"
    }
    & "$PyRoot\pythoncore-3.15-64\python.exe" -m pip freeze 2>$null | Set-Content -Encoding ASCII "$Kit\kit\requirements-python315.txt"

    Write-Step 'Clearing footage you left out from the drive (frees its space first)'
    $pk = "$Kit\data\Edit Studio Projects"
    New-Item -ItemType Directory -Force -Path $pk | Out-Null
    if (-not $incProj) {
        Get-ChildItem -LiteralPath $pk -Directory -Force | Where-Object { $_.Name -notin @('_styles', '_broll', '_library') } |
            Remove-Item -Recurse -Force
    }
    if (-not $incLib -and (Test-Path "$pk\_library")) { Remove-Item -LiteralPath "$pk\_library" -Recurse -Force }
    if (-not $incRec) {
        foreach ($n in @('recordings', 'videos')) {
            if (Test-Path "$Kit\apps\binko-tracker\$n") { Remove-Item -LiteralPath "$Kit\apps\binko-tracker\$n" -Recurse -Force }
        }
    }

    Write-Step 'Copying (the progress bar is at the top of this window)'
    $mir = @('/MIR', '/XD', '__pycache__')
    $jobs = @()
    $xd = @(); if (-not $incRec) { $xd = @("$Binko\recordings", "$Binko\videos") }
    $jobs += @{ Label = 'Binko Tracker, Recorder and Review'; From = $Binko; To = "$Kit\apps\binko-tracker"; Options = $mir + $xd }
    $jobs += @{ Label = 'Edit Studio'; From = $Studio; To = "$Kit\apps\edit-studio"; Options = $mir }
    foreach ($p in $Pythons) { $jobs += @{ Label = "Python ($p)"; From = (Join-Path $PyRoot $p); To = "$Kit\python\$p"; Options = $mir } }
    if ($FfBin) { $jobs += @{ Label = 'ffmpeg'; From = $FfBin; To = "$Kit\tools\ffmpeg\bin"; Options = $mir } }
    foreach ($h in @('.claude\skills', '.agents', '.edit-studio')) {
        if (Test-Path "$HomeDir\$h") { $jobs += @{ Label = "Claude skills ($h)"; From = "$HomeDir\$h"; To = "$Kit\home\$h"; Options = $mir } }
    }
    if ($incProj) {
        $xd = @(); if (-not $incLib) { $xd = @("$ProjectsDir\_library") }
        $jobs += @{ Label = 'Edit Studio projects'; From = $ProjectsDir; To = $pk; Options = $mir + $xd }
    } else {
        $shared = @('_styles', '_broll'); if ($incLib) { $shared += '_library' }
        foreach ($n in $shared) {
            if (Test-Path "$ProjectsDir\$n") { $jobs += @{ Label = "Edit Studio $n"; From = "$ProjectsDir\$n"; To = "$pk\$n"; Options = $mir } }
        }
    }
    foreach ($j in $jobs) { if ($j.To -notlike '*\EditStudioKit\*') { throw "Refusing to mirror outside the kit folder: $($j.To)" } }
    Invoke-CopyJobs $jobs 'Making the USB kit'

    Write-Step 'Adding the installer'
    Copy-Item "$PSScriptRoot\installer\install.ps1" "$Kit\kit\install.ps1" -Force
    Copy-Item "$PSScriptRoot\installer\copy_progress.ps1" "$Kit\kit\copy_progress.ps1" -Force
    Copy-Item "$PSScriptRoot\installer\Install.bat" "$Kit\Install.bat" -Force
    Copy-Item "$PSScriptRoot\installer\README.txt" "$Kit\README.txt" -Force

    $manifest = [ordered]@{
        made           = (Get-Date).ToString('yyyy-MM-dd HH:mm')
        from_pc        = $env:COMPUTERNAME
        from_home      = $HomeDir
        from_localapp  = $env:LOCALAPPDATA
        pythons        = $Pythons
        ffmpeg         = [bool]$FfBin
        library        = $incLib
        projects       = $incProj
        recordings     = $incRec
        size_gb        = [math]::Round($need / 1GB, 1)
    }
    $manifest | ConvertTo-Json | Set-Content -Encoding ASCII "$Kit\kit\manifest.json"
} catch {
    Stop-Kit "Stopped: $($_.Exception.Message)"
}

Write-Host ''
Write-Host "Done. The kit is in $Kit" -ForegroundColor Green
Write-Note 'On the other PC: plug in the drive, open EditStudioKit and double-click Install.bat.'
Write-Note 'Eject the drive from the taskbar before unplugging it.'
if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
