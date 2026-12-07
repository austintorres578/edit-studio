# Edit Studio Kit installer: puts Binko Tracker (+ Recorder and Review), Edit Studio, their Python installs, ffmpeg
# and the Claude skills on this PC, makes the shortcuts and checks that everything starts. Works without internet.
# Started by Install.bat on the USB drive.
#
# Never overwrites a newer file already on this PC, so running it on a PC that has the apps only fills in what's
# missing or older.

param(
    [switch]$Yes,               # don't ask before installing
    [string]$HomeOverride,      # testing: install into this folder as if it were the user folder (no PATH changes)
    [switch]$SkipOnline,        # don't offer the internet extras (Node.js, Claude Code, Visual C++ runtime)
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$Kit = Split-Path $PSScriptRoot
$Testing = [bool]$HomeOverride
if ($Testing) {
    $NewHome = $HomeOverride.TrimEnd('\')
    $LocalApp = Join-Path $NewHome 'AppData\Local'
    $Desktop = Join-Path $NewHome 'Desktop'
    $StartMenu = Join-Path $NewHome 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs'
} else {
    $NewHome = $env:USERPROFILE
    $LocalApp = $env:LOCALAPPDATA
    $Desktop = [Environment]::GetFolderPath('Desktop')
    $StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
}
$Py315 = Join-Path $LocalApp 'Python\pythoncore-3.15-64'
$Py312 = Join-Path $LocalApp 'Python\pythoncore-3.12-64'
$FfDest = Join-Path $LocalApp 'Programs\ffmpeg\bin'
$Binko = Join-Path $NewHome 'binko-tracker'
$Studio = Join-Path $NewHome 'edit-studio'
$ProjectsDir = Join-Path $NewHome 'Videos\Edit Studio Projects'

function Write-Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Write-Note($text) { Write-Host "   $text" }
function Write-Warn($text) { Write-Host "   $text" -ForegroundColor Yellow }

function Stop-Install($text) {
    Write-Host ''
    Write-Host $text -ForegroundColor Red
    if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
    exit 1
}

function Ask-YesNo([string]$Question) {
    if ($Yes) { return $true }
    while ($true) {
        $a = (Read-Host "$Question [y/n]").Trim().ToLower()
        if ($a -in @('y', 'yes')) { return $true }
        if ($a -in @('n', 'no')) { return $false }
    }
}

. (Join-Path $PSScriptRoot 'copy_progress.ps1')

function Replace-Prefixes([string]$Text, [string[][]]$Swaps) {
    # swap old folder prefixes written as C:\Users\x, C:\\Users\\x (JSON) or C:/Users/x, ignoring case, in ONE pass
    # (longest first), so a new path that happens to contain an old one is never rewritten twice
    $map = @{}                                                  # PowerShell hashtables ignore case
    foreach ($s in $Swaps) {
        if ($s[0] -eq $s[1]) { continue }
        $map[$s[0]] = $s[1]
        $map[$s[0].Replace('\', '\\')] = $s[1].Replace('\', '\\')
        $map[$s[0].Replace('\', '/')] = $s[1].Replace('\', '/')
    }
    if ($map.Count -eq 0) { return $Text }
    # whole folder names only (C:\Users\alex must not match C:\Users\alex2)
    $pattern = '(?:' + (($map.Keys | Sort-Object Length -Descending | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')(?![\w.\-])'
    $rx = New-Object regex ($pattern, 'IgnoreCase')
    $evaluator = {
        param($m)
        $new = $map[$m.Value]
        # already the new path (a second run, or a new folder inside the old one): leave it
        if ($Text.Length -ge $m.Index + $new.Length -and
            [string]::Compare($Text.Substring($m.Index, $new.Length), $new, $true) -eq 0) { return $m.Value }
        return $new
    }.GetNewClosure()
    return $rx.Replace($Text, $evaluator)
}

function Update-TextFile([string]$File, [string[][]]$Swaps) {
    $bytes = [IO.File]::ReadAllBytes($File)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($File)
    $new = Replace-Prefixes $text $Swaps
    if ($new -ne $text) {
        [IO.File]::WriteAllText($File, $new, (New-Object Text.UTF8Encoding($bom)))
        return $true
    }
    return $false
}

function Update-Paths([string]$Root, [string[][]]$Swaps) {
    # rewrite the old user folder in notes, settings and project files (not in footage, Python or caches)
    if (-not (Test-Path $Root)) { return 0 }
    $skip = '\\(recordings|videos|source|proxy|media|\.venv|\.venv-ai|__pycache__|node_modules|site-packages|\.git)\\'
    $n = 0
    Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object {
        $_.Length -lt 2MB -and $_.FullName -notmatch $skip -and
        (($_.Extension -in @('.md', '.json', '.txt', '.cfg', '.jsonl')) -or ($_.Name -like '.*' -and $_.Extension -eq $_.Name))
    } | ForEach-Object {
        try { if (Update-TextFile $_.FullName $Swaps) { $n++ } } catch { }
    }
    return $n
}

function Add-UserPath([string[]]$Dirs) {
    $cur = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @($cur -split ';' | Where-Object { $_ })
    $add = @($Dirs | Where-Object { $parts -notcontains $_ })
    if ($add) {
        [Environment]::SetEnvironmentVariable('Path', (($add + $parts) -join ';'), 'User')
        Write-Note ("Added to your PATH: " + ($add -join ', '))
    }
    $env:Path = (($Dirs) + ($env:Path -split ';')) -join ';'
}

function New-Shortcut([string]$Path, [string]$Exe, [string]$Script, [string]$Icon) {
    $ws = New-Object -ComObject WScript.Shell
    $l = $ws.CreateShortcut($Path)
    $l.TargetPath = $Exe
    $l.Arguments = '"' + $Script + '"'
    $l.WorkingDirectory = Split-Path $Script
    if (Test-Path $Icon) { $l.IconLocation = "$Icon,0" }
    $l.Save()
}

function Test-Run([string]$Label, [string]$Exe, [string]$Arguments) {
    $ok = $false; $why = 'not installed'
    if (Test-Path $Exe) {
        try {
            $psi = New-Object Diagnostics.ProcessStartInfo
            $psi.FileName = $Exe; $psi.Arguments = $Arguments
            $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
            $p = [Diagnostics.Process]::Start($psi)
            $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEnd()
            $p.WaitForExit()
            $ok = $p.ExitCode -eq 0
            $why = (($err + $out.Result).Trim() -split "`n" | Select-Object -Last 1)
        } catch { $why = $_.Exception.Message }
    }
    if ($ok) { Write-Host ("   OK    {0}" -f $Label) -ForegroundColor Green }
    else { Write-Host ("   FAIL  {0}: {1}" -f $Label, $why) -ForegroundColor Red }
    return [pscustomobject]@{ Label = $Label; Ok = $ok; Why = $why }
}

function Test-All {
    $r = @()
    $r += Test-Run 'Edit Studio and Binko Review (Python 3.15)' "$Py315\python.exe" '-c "import cv2, numpy, yt_dlp, PIL, requests"'
    $r += Test-Run 'Binko Recorder (.venv)' "$Binko\.venv\Scripts\python.exe" '-c "import cv2, numpy, sounddevice"'
    if (Test-Path "$Binko\.venv-ai") {
        $r += Test-Run 'Binko speech tools (.venv-ai, Python 3.12)' "$Binko\.venv-ai\Scripts\python.exe" '-c "import faster_whisper, cv2"'
    }
    if ($manifest.ffmpeg) { $r += Test-Run 'ffmpeg' "$FfDest\ffmpeg.exe" '-version' }
    return $r
}

function Test-VCRuntime {
    $k = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    return ($k -and $k.Installed -eq 1)
}

# ---------- start ----------
Write-Host 'Edit Studio Kit installer: Binko Tracker, Binko Recorder, Edit Studio' -ForegroundColor Green
$mf = Join-Path $PSScriptRoot 'manifest.json'
if (-not (Test-Path $mf)) { Stop-Install "This doesn't look like a complete kit (no $mf). Make it again with Make USB Kit." }
$manifest = Get-Content $mf -Raw | ConvertFrom-Json
$OldHome = $manifest.from_home.TrimEnd('\')
$OldLocal = $manifest.from_localapp.TrimEnd('\')

Write-Note "Kit made $($manifest.made) on $($manifest.from_pc) ($($manifest.size_gb) GB)."
Write-Note "Installs into $NewHome"
Write-Note ("Footage in this kit: Library {0}, projects {1}, Binko recordings {2}" -f
    $(if ($manifest.library) { 'yes' } else { 'no' }), $(if ($manifest.projects) { 'yes' } else { 'no' }), $(if ($manifest.recordings) { 'yes' } else { 'no' }))
foreach ($p in @($Binko, $Studio)) {
    if (Test-Path $p) { Write-Warn "$p is already here: newer files on this PC are kept, only missing or older ones are added." }
}

$sysDrive = (Split-Path $NewHome -Qualifier).TrimEnd(':')
$free = (Get-Volume -DriveLetter $sysDrive -ErrorAction SilentlyContinue).SizeRemaining
if ($free -and ($free / 1GB) -lt ($manifest.size_gb + 2)) {
    Stop-Install ("Not enough room on {0}: the kit needs about {1} GB, there is {2:N1} GB free." -f $sysDrive, ($manifest.size_gb + 2), ($free / 1GB))
}
if (-not (Ask-YesNo 'Install now?')) { Stop-Install 'Nothing was installed.' }

try {
    Write-Step 'Copying onto this PC (the progress bar is at the top of this window)'
    # add what's missing and update older files; a newer file already on this PC is kept (/XO); nothing is deleted
    $keep = @('/E', '/XO')
    $jobs = @()
    foreach ($p in $manifest.pythons) { $jobs += @{ Label = "Python ($p)"; From = "$Kit\python\$p"; To = (Join-Path $LocalApp "Python\$p"); Options = $keep } }
    if ($manifest.ffmpeg) { $jobs += @{ Label = 'ffmpeg'; From = "$Kit\tools\ffmpeg\bin"; To = $FfDest; Options = $keep } }
    $jobs += @{ Label = 'Binko Tracker, Recorder and Review'; From = "$Kit\apps\binko-tracker"; To = $Binko; Options = $keep }
    $jobs += @{ Label = 'Edit Studio'; From = "$Kit\apps\edit-studio"; To = $Studio; Options = $keep }
    $jobs += @{ Label = 'Edit Studio projects'; From = "$Kit\data\Edit Studio Projects"; To = $ProjectsDir; Options = $keep }
    foreach ($h in @('.claude\skills', '.agents', '.edit-studio')) {
        $jobs += @{ Label = "Claude skills ($h)"; From = "$Kit\home\$h"; To = (Join-Path $NewHome $h); Options = $keep }
    }
    Invoke-CopyJobs @($jobs | Where-Object { Test-Path $_.From }) 'Installing Edit Studio Kit'
    New-Item -ItemType Directory -Force -Path "$Binko\recordings", $ProjectsDir | Out-Null

    Write-Step 'Pointing the Binko environments at this PC'
    $swaps = @(, @($OldLocal, $LocalApp)) + @(, @($OldHome, $NewHome))
    foreach ($v in @("$Binko\.venv", "$Binko\.venv-ai")) {
        $cfg = Join-Path $v 'pyvenv.cfg'
        if (Test-Path $cfg) { Update-TextFile $cfg $swaps | Out-Null; Write-Note "Updated $cfg" }
    }

    if ($OldHome -ne $NewHome) {
        Write-Step "Changing $OldHome to $NewHome in notes and settings"
        $n = 0
        foreach ($root in @($Binko, $Studio, (Join-Path $NewHome '.claude\skills'), (Join-Path $NewHome '.agents'), $ProjectsDir)) {
            $n += Update-Paths $root $swaps
        }
        Write-Note "$n files updated."
    }

    if (-not $Testing) {
        Write-Step 'Adding Python and ffmpeg to your PATH'
        $dirs = @($Py315, "$Py315\Scripts")
        if ($manifest.ffmpeg) { $dirs += $FfDest }
        Add-UserPath $dirs
    }

    Write-Step 'Making the shortcuts (desktop and Start menu)'
    New-Item -ItemType Directory -Force -Path $Desktop, $StartMenu | Out-Null
    foreach ($dir in @($Desktop, $StartMenu)) {
        New-Shortcut "$dir\Edit Studio.lnk" "$Py315\pythonw.exe" "$Studio\Edit Studio.pyw" "$Studio\studio.ico"
        New-Shortcut "$dir\Binko Recorder.lnk" "$Binko\.venv\Scripts\pythonw.exe" "$Binko\launch_binko.pyw" "$Binko\brand\binko.ico"
        New-Shortcut "$dir\Binko Review.lnk" "$Py315\pythonw.exe" "$Binko\Binko Review.pyw" "$Binko\brand\binko-review.ico"
    }
    Write-Note 'Edit Studio, Binko Recorder, Binko Review'
    # the shortcut kept in the tracker folder points at the old PC; refresh it
    New-Shortcut "$Binko\Binko Recorder.lnk" "$Binko\.venv\Scripts\pythonw.exe" "$Binko\launch_binko.pyw" "$Binko\brand\binko.ico"
} catch {
    Stop-Install "Stopped: $($_.Exception.Message)"
}

Write-Step 'Checking that everything starts'
$results = Test-All

if (-not $Testing -and -not $SkipOnline) {
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    $dllTrouble = @($results | Where-Object { -not $_.Ok -and $_.Why -match 'DLL|dll' }).Count -gt 0
    if ($winget -and ($dllTrouble -or -not (Test-VCRuntime))) {
        Write-Step 'Microsoft Visual C++ runtime'
        Write-Note 'OpenCV and the speech tools need it, and this PC does not have it.'
        if (Ask-YesNo 'Install it now (needs internet)?') {
            & winget install --id Microsoft.VCRedist.2015+.x64 -e --accept-source-agreements --accept-package-agreements
            Write-Step 'Checking again'
            $results = Test-All
        }
    }
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
        Write-Step 'Claude Code (for Ask Claude in Edit Studio and the video skills)'
        if ($winget -and (Ask-YesNo 'Install Node.js and Claude Code now (needs internet)?')) {
            if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
                & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
                $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
            }
            $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
            if ($npm) {
                & $npm.Source install -g '@anthropic-ai/claude-code'
                Write-Note 'Then open a terminal, type  claude  and sign in.'
            } else { Write-Warn 'Node.js did not finish installing: restart the PC and run Install.bat again.' }
        } elseif (-not $winget) {
            Write-Warn 'Install Node.js from nodejs.org, then run:  npm install -g @anthropic-ai/claude-code'
        }
    }
}

$failed = @($results | Where-Object { -not $_.Ok })
Write-Host ''
if ($failed) {
    Write-Host 'Installed, but some checks failed (above).' -ForegroundColor Yellow
    Write-Note 'A Python environment can be rebuilt from the lists in the kit (needs internet), e.g.:'
    Write-Note "  `"$Py315\python.exe`" -m venv --clear `"$Binko\.venv`""
    Write-Note "  `"$Binko\.venv\Scripts\python.exe`" -m pip install -r `"$Kit\kit\requirements-binko.txt`""
} else {
    Write-Host 'Done. Everything is installed and starts.' -ForegroundColor Green
}
Write-Note 'Open Edit Studio, Binko Recorder or Binko Review from the desktop or the Start menu.'
if (-not $Testing) { Write-Note 'Open a new terminal window to use python / ffmpeg there (PATH changes start in new windows).' }
if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
