# Edit Studio Kit installer: puts Binko Tracker (+ Recorder and Review), Edit Studio, their Python installs, ffmpeg
# and the Claude skills on this PC, makes the shortcuts and checks that everything starts. Works without internet.
# Started by Install.bat on the USB drive.
#
# A copy without Python, ffmpeg or the Binko environments (the GitHub copy: they're too big for it) downloads them
# instead: Python through the Python install manager, ffmpeg from gyan.dev, the packages from the lists in kit\.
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
# Windows PowerShell 5.1 on an older Windows 10 may not offer TLS 1.2, which python.org and PyPI require: without it
# every download fails and the check below reports "no internet"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
# everything this window shows also goes in install-log.txt (next to Install.bat, or in %TEMP%): send it when asking for help
$Log = $null
foreach ($f in @((Join-Path $Kit 'install-log.txt'), (Join-Path $env:TEMP 'edit-studio-install-log.txt'))) {
    try { Start-Transcript -Path $f -Append -ErrorAction Stop | Out-Null; $Log = $f; break } catch { }
}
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
    if ($Log) { Write-Host "   (Everything above is saved in $Log)"; try { Stop-Transcript | Out-Null } catch { } }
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
    $r += Test-Run "$StudioLabel (Python 3.15)" "$Py315\python.exe" '-c "import cv2, numpy, yt_dlp, PIL, requests"'
    if ($HasBinko) { $r += Test-Run 'Binko Recorder (.venv)' "$Binko\.venv\Scripts\python.exe" '-c "import cv2, numpy, sounddevice"' }
    if ($HasBinko -and (Test-Path "$Binko\.venv-ai")) {
        $r += Test-Run 'Binko speech tools (.venv-ai, Python 3.12)' "$Binko\.venv-ai\Scripts\python.exe" '-c "import faster_whisper, cv2"'
    }
    if ($manifest.ffmpeg) { $r += Test-Run 'ffmpeg' "$FfDest\ffmpeg.exe" '-version' }
    return $r
}

function Test-VCRuntime {
    $k = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    return ($k -and $k.Installed -eq 1)
}

# ---------- downloading what the kit leaves out (a GitHub copy has no Python, ffmpeg or Binko environments) ----------
$FfmpegZipUrl = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'   # the build the USB kit carries

function Test-Online {
    try { $null = Invoke-WebRequest 'https://pypi.org/simple/pip/' -UseBasicParsing -Method Head -TimeoutSec 15; return $true }
    catch { return $false }
}

function Find-PyManager {
    # the Python install manager (python.org's installer for 3.14 and later); not the old py.exe launcher
    $c = Get-Command pymanager.exe -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pymanager.exe'
    if (Test-Path $alias) { return $alias }
    return $null
}

$PyFtp = 'https://www.python.org/ftp/python/'

function Get-PythonZipUrl([string]$Tag) {
    # the newest <Tag>.N that python.org has the Windows package for: python-3.15.N-amd64.zip, the same zip the Python
    # install manager downloads and unpacks into %LOCALAPPDATA%\Python\pythoncore-3.15-64. x64 on ARM PCs too: the
    # packages (OpenCV, mediapipe) are x64 builds, and Windows on ARM runs them
    try { $list = (Invoke-WebRequest $PyFtp -UseBasicParsing -TimeoutSec 30).Content }
    catch { Write-Warn "Could not reach python.org: $($_.Exception.Message)"; return $null }
    $vers = [regex]::Matches($list, 'href="(' + [regex]::Escape($Tag) + '\.\d+)/"') | ForEach-Object { $_.Groups[1].Value } |
        Sort-Object { [version]$_ } -Descending
    foreach ($v in $vers) {                                     # a folder can hold only pre-releases so far: skip those
        $url = "$PyFtp$v/python-$v-amd64.zip"
        try { $null = Invoke-WebRequest $url -UseBasicParsing -Method Head -TimeoutSec 30; return $url } catch { }
    }
    Write-Warn "python.org has no Windows package for Python $Tag."
    return $null
}

function Install-PythonZip([string]$Tag, [string]$Dest) {
    # straight from python.org: no winget, Microsoft Store, admin rights or questions, so it works where those are
    # missing, blocked or broken (school and work PCs, older Windows 10, App Installer never updated)
    $ErrorActionPreference = 'Continue'
    $url = Get-PythonZipUrl $Tag
    if (-not $url) { return $false }
    $zip = Join-Path $env:TEMP ('edit-studio-' + [IO.Path]::GetFileName($url))
    $tmp = Join-Path $env:TEMP 'edit-studio-python'
    Write-Note "Downloading Python from python.org ($url)"
    $got = $false
    if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
        & curl.exe -L --fail --progress-bar -o $zip $url
        $got = ($LASTEXITCODE -eq 0) -and (Test-Path $zip)
    }
    if (-not $got) {
        try { Invoke-WebRequest $url -UseBasicParsing -OutFile $zip -TimeoutSec 600; $got = Test-Path $zip }
        catch { Write-Warn "Python did not download: $($_.Exception.Message)" }
    }
    if (-not $got) { return $false }
    try {
        if (Test-Path $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
        # python.exe at the top of the zip, or inside one folder
        $top = Get-ChildItem -LiteralPath $tmp -Recurse -Filter python.exe | Sort-Object { $_.FullName.Length } | Select-Object -First 1
        if (-not $top) { Write-Warn 'The Python download had no python.exe in it.'; return $false }
        New-Item -ItemType Directory -Force -Path $Dest | Out-Null
        Copy-Item -Path (Join-Path $top.DirectoryName '*') -Destination $Dest -Recurse -Force
    } catch {
        Write-Warn "Could not unpack Python: $($_.Exception.Message)"
        return $false
    } finally {
        Remove-Item -LiteralPath $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    $exe = Join-Path $Dest 'python.exe'
    & $exe -c "import sys" 2>$null
    if ($LASTEXITCODE -ne 0) { Write-Warn "Python unpacked, but $exe does not start."; return $false }
    return $true
}

function Install-PythonManager([string]$Tag, [string]$Exe) {
    # the old way, now only the fallback: winget -> the Python install manager -> pymanager install
    $ErrorActionPreference = 'Continue'
    $pm = Find-PyManager
    if (-not $pm) {
        if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
            Write-Warn "winget isn't on this PC either, so the Python install manager can't be installed from here."
            return
        }
        Write-Note 'Trying the Python install manager instead (through winget)'
        & winget install --id Python.PythonInstallManager -e --accept-source-agreements --accept-package-agreements
        $pm = Find-PyManager
        if (-not $pm) { Write-Warn 'The Python install manager did not finish installing.'; return }
    }
    $env:PYTHON_MANAGER_CONFIRM = 'false'                      # no questions from the install manager
    & $pm install -y $Tag
    if (-not (Test-Path $Exe)) { & $pm install $Tag }
}

function Install-Python([string]$Folder) {
    $ErrorActionPreference = 'Continue'                        # curl, pip and winget write progress to stderr; don't stop on it
    # pythoncore-3.15-64 -> 3.15; it goes in %LOCALAPPDATA%\Python\pythoncore-3.15-64, where the install manager puts it
    $tag = $Folder -replace '^pythoncore-', '' -replace '-64$', ''
    $dest = Join-Path $LocalApp "Python\$Folder"
    $exe = Join-Path $dest 'python.exe'
    Write-Note "Installing Python $tag"
    if (-not (Install-PythonZip $tag $dest)) { Install-PythonManager $tag $exe }
    if (Test-Path $exe) { Write-Note "Python $tag is in $dest" }
    else {
        Write-Warn "Python $tag did not install (expected $exe)."
        Write-Warn "Fix: download python-$tag.N-amd64.zip from https://www.python.org/ftp/python/ (the newest $tag.N folder),"
        Write-Warn "unzip it into $dest so python.exe is directly inside, then run Install.bat again."
    }
}

function Install-Ffmpeg {
    $ErrorActionPreference = 'Continue'                        # curl, pip and winget write progress to stderr; don't stop on it
    $zip = Join-Path $env:TEMP 'edit-studio-ffmpeg.zip'
    $tmp = Join-Path $env:TEMP 'edit-studio-ffmpeg'
    Write-Note "Downloading ffmpeg ($FfmpegZipUrl)"
    & curl.exe -L --fail --progress-bar -o $zip $FfmpegZipUrl
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $zip)) { Write-Warn 'ffmpeg did not download.'; return }
    if (Test-Path $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
    $bin = Get-ChildItem -LiteralPath $tmp -Recurse -Filter ffmpeg.exe | Select-Object -First 1
    if ($bin) {
        New-Item -ItemType Directory -Force -Path $FfDest | Out-Null
        Copy-Item (Join-Path $bin.DirectoryName '*.exe') $FfDest -Force
        Write-Note "ffmpeg is in $FfDest"
    } else { Write-Warn 'The ffmpeg download had no ffmpeg.exe in it.' }
    Remove-Item -LiteralPath $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

function Install-Packages([string]$Python, [string]$List, [string]$Label) {
    $ErrorActionPreference = 'Continue'                        # curl, pip and winget write progress to stderr; don't stop on it
    if (-not (Test-Path $List)) { Write-Warn "No package list for $Label ($List)."; return }
    Write-Note "Installing the packages for $Label (a few minutes)"
    & $Python -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('pip') else 1)"
    if ($LASTEXITCODE -ne 0) { & $Python -m ensurepip --upgrade | Out-Null }
    & $Python -m pip install --disable-pip-version-check -r $List
    if ($LASTEXITCODE -ne 0) {
        # an exact version from the main PC can be gone (or not built for this Python yet): take the newest instead
        Write-Warn 'Some exact versions were not available; trying the newest versions instead.'
        $loose = Join-Path $env:TEMP ('edit-studio-' + [IO.Path]::GetFileName($List))
        Get-Content $List | ForEach-Object { ($_ -split '==')[0].Trim() } | Where-Object { $_ } | Set-Content -Encoding ASCII $loose
        & $Python -m pip install --disable-pip-version-check -r $loose
        Remove-Item -LiteralPath $loose -ErrorAction SilentlyContinue
    }
}

function New-Venv([string]$BasePy, [string]$Venv, [string]$List, [string]$Label) {
    $ErrorActionPreference = 'Continue'                        # curl, pip and winget write progress to stderr; don't stop on it
    $exe = Join-Path $BasePy 'python.exe'
    if (-not (Test-Path $exe)) { Write-Warn "$Label skipped: its Python is missing ($exe)."; return }
    Write-Note "Making the $Label environment ($Venv)"
    & $exe -m venv $Venv
    if ($LASTEXITCODE -ne 0) { Write-Warn "Could not make $Venv."; return }
    Install-Packages (Join-Path $Venv 'Scripts\python.exe') $List $Label
}

# ---------- start ----------
Write-Host 'Edit Studio Kit installer' -ForegroundColor Green
$mf = Join-Path $PSScriptRoot 'manifest.json'
if (-not (Test-Path $mf)) { Stop-Install "This doesn't look like a complete kit (no $mf). Make it again with Make USB Kit." }
$manifest = Get-Content $mf -Raw | ConvertFrom-Json
$OldHome = $manifest.from_home.TrimEnd('\')
$OldLocal = $manifest.from_localapp.TrimEnd('\')
# a copy can be Edit Studio only (the GitHub copy): then Binko and the Python 3.12 it alone uses are skipped
$HasBinko = Test-Path "$Kit\apps\binko-tracker"
$Pythons = @($manifest.pythons | Where-Object { $HasBinko -or $_ -ne 'pythoncore-3.12-64' })
$StudioLabel = $(if ($HasBinko) { 'Edit Studio and Binko Review' } else { 'Edit Studio' })
if (-not $HasBinko) { Write-Note 'This copy is Edit Studio only (no Binko Tracker).' }

Write-Note "Kit made $($manifest.made) on $($manifest.from_pc) ($($manifest.size_gb) GB)."
Write-Note "Installs into $NewHome"
Write-Note ("Footage in this kit: Library {0}, projects {1}, Binko recordings {2}" -f
    $(if ($manifest.library) { 'yes' } else { 'no' }), $(if ($manifest.projects) { 'yes' } else { 'no' }), $(if ($manifest.recordings) { 'yes' } else { 'no' }))
foreach ($p in @($Binko, $Studio)) {
    if (Test-Path $p) { Write-Warn "$p is already here: newer files on this PC are kept, only missing or older ones are added." }
}
$kitLacks = @($Pythons | Where-Object { -not (Test-Path "$Kit\python\$_") })
if ($manifest.ffmpeg -and -not (Test-Path "$Kit\tools\ffmpeg\bin\ffmpeg.exe")) { $kitLacks += 'ffmpeg' }
if ($HasBinko -and -not (Test-Path "$Kit\apps\binko-tracker\.venv")) { $kitLacks += 'Binko packages' }
if ($kitLacks) {
    Write-Warn ("This copy doesn't include " + ($kitLacks -join ', ') + ": they are downloaded during the install (needs internet, about " +
        $(if ($HasBinko) { '2 GB' } else { '1 GB' }) + ').')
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
    foreach ($p in $Pythons) { $jobs += @{ Label = "Python ($p)"; From = "$Kit\python\$p"; To = (Join-Path $LocalApp "Python\$p"); Options = $keep } }
    if ($manifest.ffmpeg) { $jobs += @{ Label = 'ffmpeg'; From = "$Kit\tools\ffmpeg\bin"; To = $FfDest; Options = $keep } }
    $jobs += @{ Label = 'Binko Tracker, Recorder and Review'; From = "$Kit\apps\binko-tracker"; To = $Binko; Options = $keep }
    $jobs += @{ Label = 'Edit Studio'; From = "$Kit\apps\edit-studio"; To = $Studio; Options = $keep }
    $jobs += @{ Label = 'Edit Studio projects'; From = "$Kit\data\Edit Studio Projects"; To = $ProjectsDir; Options = $keep }
    foreach ($h in @('.claude\skills', '.agents', '.edit-studio')) {
        $jobs += @{ Label = "Claude skills ($h)"; From = "$Kit\home\$h"; To = (Join-Path $NewHome $h); Options = $keep }
    }
    Invoke-CopyJobs @($jobs | Where-Object { Test-Path $_.From }) 'Installing Edit Studio Kit'
    New-Item -ItemType Directory -Force -Path $ProjectsDir | Out-Null
    if ($HasBinko) { New-Item -ItemType Directory -Force -Path "$Binko\recordings" | Out-Null }

    # a copy without Python, ffmpeg or the Binko environments (from GitHub): download them
    $needPy = @($Pythons | Where-Object { -not (Test-Path (Join-Path $LocalApp "Python\$_\python.exe")) })
    $needFf = $manifest.ffmpeg -and -not (Test-Path "$FfDest\ffmpeg.exe")
    $needBase = -not (Test-Path "$Kit\python\pythoncore-3.15-64")          # Edit Studio's packages go in Python 3.15 itself
    $needVenv = $HasBinko -and -not (Test-Path "$Binko\.venv\Scripts\python.exe")
    $needAi = $HasBinko -and (Test-Path "$PSScriptRoot\requirements-binko-ai.txt") -and -not (Test-Path "$Binko\.venv-ai\Scripts\python.exe")
    if ($needPy -or $needFf -or $needBase -or $needVenv -or $needAi) {
        Write-Step 'Downloading what this copy does not include (Python, ffmpeg, packages)'
        if ($Testing -or $SkipOnline) {
            Write-Warn 'Skipped (testing or -SkipOnline): the checks below will fail until these are installed.'
        } elseif (-not (Test-Online)) {
            Write-Warn 'No internet connection: connect to the internet and run Install.bat again.'
        } else {
            foreach ($p in $needPy) { Install-Python $p }
            if ($needFf) { Install-Ffmpeg }
            if ($needBase -and (Test-Path "$Py315\python.exe")) {
                Install-Packages "$Py315\python.exe" "$PSScriptRoot\requirements-python315.txt" $StudioLabel
            }
            if ($needVenv) { New-Venv $Py315 "$Binko\.venv" "$PSScriptRoot\requirements-binko.txt" 'Binko Recorder' }
            if ($needAi) { New-Venv $Py312 "$Binko\.venv-ai" "$PSScriptRoot\requirements-binko-ai.txt" 'Binko speech tools' }
        }
    }

    $swaps = @(, @($OldLocal, $LocalApp)) + @(, @($OldHome, $NewHome))
    if ($HasBinko) {
        Write-Step 'Pointing the Binko environments at this PC'
        foreach ($v in @("$Binko\.venv", "$Binko\.venv-ai")) {
            $cfg = Join-Path $v 'pyvenv.cfg'
            if (Test-Path $cfg) { Update-TextFile $cfg $swaps | Out-Null; Write-Note "Updated $cfg" }
        }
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
        if ($HasBinko) {
            New-Shortcut "$dir\Binko Recorder.lnk" "$Binko\.venv\Scripts\pythonw.exe" "$Binko\launch_binko.pyw" "$Binko\brand\binko.ico"
            New-Shortcut "$dir\Binko Review.lnk" "$Py315\pythonw.exe" "$Binko\Binko Review.pyw" "$Binko\brand\binko-review.ico"
        }
    }
    if ($HasBinko) {
        Write-Note 'Edit Studio, Binko Recorder, Binko Review'
        # the shortcut kept in the tracker folder points at the old PC; refresh it
        New-Shortcut "$Binko\Binko Recorder.lnk" "$Binko\.venv\Scripts\pythonw.exe" "$Binko\launch_binko.pyw" "$Binko\brand\binko.ico"
    } else { Write-Note 'Edit Studio' }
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
    if ($HasBinko) {
        Write-Note 'A Python environment can be rebuilt from the lists in the kit (needs internet), e.g.:'
        Write-Note "  `"$Py315\python.exe`" -m venv --clear `"$Binko\.venv`""
        Write-Note "  `"$Binko\.venv\Scripts\python.exe`" -m pip install -r `"$Kit\kit\requirements-binko.txt`""
    } else {
        Write-Note 'Connect to the internet and run Install.bat again: it only fills in what is missing.'
    }
} else {
    Write-Host 'Done. Everything is installed and starts.' -ForegroundColor Green
}
if ($HasBinko) { Write-Note 'Open Edit Studio, Binko Recorder or Binko Review from the desktop or the Start menu.' }
else { Write-Note 'Open Edit Studio from the desktop or the Start menu.' }
if (-not $Testing) { Write-Note 'Open a new terminal window to use python / ffmpeg there (PATH changes start in new windows).' }
if ($Log) {
    if ($failed) { Write-Note "Everything above is saved in $($Log): send that file if you need help." }
    try { Stop-Transcript | Out-Null } catch { }
}
if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
