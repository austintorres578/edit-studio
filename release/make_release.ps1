# Publish Release: saves your changes to GitHub and puts a new EditStudio.zip under the repo's Releases.
#
#   Publish Release.bat                        asks what changed, then does everything
#   make_release.ps1 -Notes "Faster renders"   the same, without the question
#   make_release.ps1 -NoUpload                 only builds release\EditStudio.zip (no commit, no push, no release)
#   make_release.ps1 -FromTag v2026.12.07-2    goes back to an older version for everyone: publishes that release's
#                                              code again under a new version number (so every Update now takes it);
#                                              your own files aren't touched
#
# The zip is the installer kit: Install.bat, kit\ (installer + package list), apps\edit-studio (the app's tracked
# files) and home\ (the Claude skills). It never includes ~\.edit-studio, which holds your stock-footage keys.
param(
    [string]$Notes,
    [string]$NotesFile,          # the whole message from a file: a title line, then the details (the app's Publish update)
    [string]$Version,
    [string]$FromTag,
    [switch]$NoUpload
)
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$Here = $PSScriptRoot
$Repo = Split-Path $Here
Set-Location $Repo

function Say($t) { Write-Host "  $t" }
function Step($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }
function Fail($t) { Write-Host ""; Write-Host "  $t" -ForegroundColor Red; exit 1 }

foreach ($tool in 'git', 'gh') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool isn't installed (winget install --id Git.Git / GitHub.cli)." }
}
if (-not $NoUpload) {
    $null = gh auth status 2>&1
    if ($LASTEXITCODE -ne 0) { Fail 'GitHub is not signed in. Run  gh auth login  and try again.' }
}

# ---------- version: v2026.12.07, then v2026.12.07-2, -3 ... for more releases the same day ----------
if (-not $NoUpload -or $FromTag) { git fetch --tags -q origin 2>$null }
$tags = @(git tag)
if (-not $Version) {
    $base = 'v' + (Get-Date -Format 'yyyy.MM.dd')
    $Version = $base; $n = 2
    while ($tags -contains $Version) { $Version = "$base-$n"; $n++ }
} elseif ($tags -contains $Version -and -not $NoUpload) { Fail "There's already a release called $Version." }
if ($FromTag) {
    if ($tags -notcontains $FromTag) { Fail "There's no release called $FromTag." }
    $null = git cat-file -e "$FromTag`:studio_update.py" 2>&1
    if ($LASTEXITCODE -ne 0) { Fail "$FromTag is from before Update now: going back to it would leave everyone unable to update." }
    if (-not $Notes) { $Notes = "Back to $FromTag" }
}

Write-Host ""
Write-Host "  Edit Studio release $Version" -ForegroundColor White
if ($NotesFile) {
    if (-not (Test-Path -LiteralPath $NotesFile)) { Fail "There's no notes file at $NotesFile." }
    $Notes = [IO.File]::ReadAllText($NotesFile, [Text.Encoding]::UTF8).Trim()
}
if (-not $NoUpload -and -not $Notes) {
    $Notes = Read-Host '  What changed in this version? (one line, or Enter to skip)'
}
if (-not $Notes) { $Notes = 'Updates and fixes.' }
# the first line is the title (the commit message, and what the update banner shows); the rest is the details
$Title = (($Notes -split "`r?`n") | Where-Object { $_.Trim() } | Select-Object -First 1).Trim()
Say "What changed: $Title"

# ---------- save the code to GitHub (not when republishing an old version: that code is already there) ----------
if (-not $NoUpload -and -not $FromTag) {
    Step 'Saving your changes to GitHub'
    if (git status --porcelain) {
        git add -A
        $msgFile = Join-Path $env:TEMP 'edit-studio-commit-message.txt'    # a file: quotes in the title survive
        [IO.File]::WriteAllText($msgFile, "$Version`: $Title`n", (New-Object Text.UTF8Encoding($false)))
        git commit -q -F $msgFile
        if ($LASTEXITCODE -ne 0) { Fail 'git commit failed (see above).' }
        Say 'Committed your changes.'
    } else { Say 'No new changes to commit.' }
    git push -q origin HEAD
    if ($LASTEXITCODE -ne 0) { Fail 'git push failed (see above). Nothing was released.' }
    Say 'Pushed.'
}

# ---------- build the kit ----------
Step 'Building EditStudio.zip'
$Build = Join-Path $Here 'build\EditStudio'
if (Test-Path (Join-Path $Here 'build')) { Remove-Item -Recurse -Force (Join-Path $Here 'build') }
New-Item -ItemType Directory -Force -Path "$Build\kit", "$Build\apps\edit-studio", "$Build\home\.claude\skills" | Out-Null

# where the app's files come from: this folder, or the old release's code (git archive) when going back
$Src = $Repo
if ($FromTag) {
    $Src = Join-Path $Here 'build\src'
    git archive --format=zip -o (Join-Path $Here 'build\src.zip') $FromTag
    if ($LASTEXITCODE -ne 0) { Fail "Couldn't get the code of $FromTag (git archive failed)." }
    Expand-Archive (Join-Path $Here 'build\src.zip') $Src
    Say "Using the code of $FromTag."
}

# installer (always the newest: installer fixes still apply), with the package list that goes with the app's code
Copy-Item "$Here\Install.bat", "$Here\README.md" $Build
Copy-Item "$Here\kit\install.ps1", "$Here\kit\copy_progress.ps1" "$Build\kit"
$req = Join-Path $Src 'release\kit\requirements-python315.txt'
if (-not (Test-Path $req)) { $req = "$Here\kit\requirements-python315.txt" }
Copy-Item $req "$Build\kit"

# the app: every file git knows about (or would, if it's new), minus what's only for this PC or this repo
$skip = '^(usb-kit|yt-extractor|release|\.claude)/|^\.gitignore$|^README\.md$|^Publish Release\.bat$'
if ($FromTag) {
    $all = Get-ChildItem $Src -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($Src.Length + 1).Replace('\', '/') }
} else {
    $all = @(git ls-files --cached --others --exclude-standard)
}
$files = $all | Sort-Object -Unique | Where-Object { $_ -notmatch $skip }
$count = 0
foreach ($f in $files) {
    $from = Join-Path $Src $f                     # (not $src: PowerShell names ignore case, it would overwrite $Src)
    if (-not (Test-Path -LiteralPath $from -PathType Leaf)) { continue }    # deleted but not committed yet
    $dst = Join-Path "$Build\apps\edit-studio" $f
    New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
    Copy-Item -LiteralPath $from $dst
    $count++
}
Say "Edit Studio: $count files."

# which version this is and where its updates come from (the app's Update now reads it; the dev copy has none)
$RepoName = (gh repo view --json nameWithOwner -q .nameWithOwner 2>$null)
if (-not $RepoName) { Fail "Couldn't tell which GitHub repo this is (gh repo view failed)." }
[ordered]@{ repo = $RepoName.Trim(); version = $Version } | ConvertTo-Json |
    Set-Content -Encoding ASCII "$Build\apps\edit-studio\update.json"

# the Claude skills (not the account-synced ones or the trash)
Get-ChildItem "$HOME\.claude\skills" -Directory -Force | Where-Object { $_.Name -notin '.trash', 'synced' } | ForEach-Object {
    Copy-Item -Recurse -LiteralPath $_.FullName "$Build\home\.claude\skills\"
    Say "Skill: $($_.Name)"
}
if (Test-Path "$HOME\.agents") { Copy-Item -Recurse -LiteralPath "$HOME\.agents" "$Build\home\" }
Get-ChildItem $Build -Recurse -Directory -Force -Filter '__pycache__' | Remove-Item -Recurse -Force

# what the installer needs to know about this kit (no Python or ffmpeg inside: it downloads them)
$manifest = [ordered]@{
    made          = (Get-Date -Format 'yyyy-MM-dd HH:mm')
    from_pc       = "GitHub release $Version"
    from_home     = $HOME
    from_localapp = $env:LOCALAPPDATA
    pythons       = @('pythoncore-3.15-64')
    ffmpeg        = $true
    library       = $false
    projects      = $false
    recordings    = $false
    size_gb       = 3
}
$manifest | ConvertTo-Json | Set-Content -Encoding ASCII "$Build\kit\manifest.json"

# never ship secrets or this PC's logs
$bad = @(Get-ChildItem $Build -Recurse -File -Force | Where-Object {
    $_.Name -in 'keys.json', '.env', 'settings.local.json' -or $_.Name -like 'studio-activity*' -or
    $_.FullName -like '*\.edit-studio\*' -or $_.FullName -like '*\claude-runs\*'
})
if ($bad) { $bad | ForEach-Object { Say "Should not be in the kit: $($_.FullName)" }; Fail 'Stopped so nothing private gets released.' }

$Zip = Join-Path $Here 'EditStudio.zip'
if (Test-Path $Zip) { Remove-Item -Force $Zip }
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
# entry names with forward slashes (Windows PowerShell's ZipFile.CreateFromDirectory writes backslashes, which some
# unzip tools turn into odd file names instead of folders)
$archive = [System.IO.Compression.ZipFile]::Open($Zip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in Get-ChildItem $Build -Recurse -File -Force) {
        $name = $file.FullName.Substring($Build.Length + 1).Replace('\', '/')
        $null = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name, [System.IO.Compression.CompressionLevel]::Optimal)
    }
} finally { $archive.Dispose() }
Say ("EditStudio.zip: {0:N1} MB" -f ((Get-Item $Zip).Length / 1MB))

if ($NoUpload) {
    Write-Host ""
    Say "Built $Zip (not uploaded)."
    exit 0
}

# ---------- the release ----------
Step "Publishing $Version on GitHub"
$sha = $(if ($FromTag) { (git rev-list -n 1 $FromTag).Trim() } else { (git rev-parse HEAD).Trim() })
$body = "$Notes`n`nTo install: download **EditStudio.zip** below, right-click it, choose **Extract All**, then double-click **Install.bat** in the extracted folder."
# through a file: Windows PowerShell mangles quotes inside arguments it passes to programs
$bodyFile = Join-Path $Here 'build\release-body.md'
[IO.File]::WriteAllText($bodyFile, $body, (New-Object Text.UTF8Encoding($false)))
gh release create $Version $Zip --title "Edit Studio $Version" --notes-file $bodyFile --target $sha
if ($LASTEXITCODE -ne 0) { Fail 'The release was not created (see above). Your code is pushed; run this again to retry.' }
git fetch --tags -q origin 2>$null                    # the release's tag is made on GitHub: have it here too
$url = gh release view $Version --json url -q .url
Write-Host ""
Say "Done: $url"
