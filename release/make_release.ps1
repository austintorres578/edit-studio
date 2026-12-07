# Publish Release: saves your changes to GitHub and puts a new EditStudio.zip under the repo's Releases.
#
#   Publish Release.bat                        asks what changed, then does everything
#   make_release.ps1 -Notes "Faster renders"   the same, without the question
#   make_release.ps1 -NoUpload                 only builds release\EditStudio.zip (no commit, no push, no release)
#
# The zip is the installer kit: Install.bat, kit\ (installer + package list), apps\edit-studio (the app's tracked
# files) and home\ (the Claude skills). It never includes ~\.edit-studio, which holds your stock-footage keys.
param(
    [string]$Notes,
    [string]$Version,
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
if (-not $NoUpload) { git fetch --tags -q origin 2>$null }
$tags = @(git tag)
if (-not $Version) {
    $base = 'v' + (Get-Date -Format 'yyyy.MM.dd')
    $Version = $base; $n = 2
    while ($tags -contains $Version) { $Version = "$base-$n"; $n++ }
} elseif ($tags -contains $Version -and -not $NoUpload) { Fail "There's already a release called $Version." }

Write-Host ""
Write-Host "  Edit Studio release $Version" -ForegroundColor White
if (-not $NoUpload -and -not $Notes) {
    $Notes = Read-Host '  What changed in this version? (one line, or Enter to skip)'
}
if (-not $Notes) { $Notes = 'Updates and fixes.' }

# ---------- save the code to GitHub ----------
if (-not $NoUpload) {
    Step 'Saving your changes to GitHub'
    if (git status --porcelain) {
        git add -A
        git commit -q -m "$Version`: $Notes"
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

# installer
Copy-Item "$Here\Install.bat", "$Here\README.md" $Build
Copy-Item "$Here\kit\install.ps1", "$Here\kit\copy_progress.ps1", "$Here\kit\requirements-python315.txt" "$Build\kit"

# the app: every file git knows about (or would, if it's new), minus what's only for this PC or this repo
$skip = '^(usb-kit|yt-extractor|release|\.claude)/|^\.gitignore$|^README\.md$|^Publish Release\.bat$'
$files = @(git ls-files --cached --others --exclude-standard) | Sort-Object -Unique | Where-Object { $_ -notmatch $skip }
$count = 0
foreach ($f in $files) {
    $src = Join-Path $Repo $f
    if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { continue }     # deleted but not committed yet
    $dst = Join-Path "$Build\apps\edit-studio" $f
    New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
    Copy-Item -LiteralPath $src $dst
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
$sha = (git rev-parse HEAD).Trim()
$body = "$Notes`n`nTo install: download **EditStudio.zip** below, right-click it, choose **Extract All**, then double-click **Install.bat** in the extracted folder."
gh release create $Version $Zip --title "Edit Studio $Version" --notes $body --target $sha
if ($LASTEXITCODE -ne 0) { Fail 'The release was not created (see above). Your code is pushed; run this again to retry.' }
$url = gh release view $Version --json url -q .url
Write-Host ""
Say "Done: $url"
