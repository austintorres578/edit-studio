# Shared by make_usb_kit.ps1 and install.ps1: copies a list of folders with robocopy and shows ONE progress bar over
# all of them (amount copied, speed, time left, the file being copied), plus a line per folder when it's done.
#
# A job is @{ Label = 'Edit Studio'; From = 'C:\...'; To = 'E:\...'; Options = @('/MIR') }.
# First a quick dry run (robocopy /L) works out how much actually needs copying, so the bar is right on a re-run too.

$script:RoboFile = '^\t\s*([^\t]*?)\s*\t\t\s*(\d+)\t(.+)$'     # <tab> New File <tab><tab> 12345 <tab> C:\path

function Format-Size([double]$b) {
    if ($b -ge 1GB) { return '{0:N1} GB' -f ($b / 1GB) }
    if ($b -ge 1MB) { return '{0:N0} MB' -f ($b / 1MB) }
    return '{0:N0} KB' -f ($b / 1KB)
}

function Format-Left([double]$sec) {
    if ($sec -lt 60) { return 'under a minute left' }
    if ($sec -lt 3600) { return ('about {0:N0} min left' -f [math]::Ceiling($sec / 60)) }
    return ('about {0:N0} h {1:N0} min left' -f [math]::Floor($sec / 3600), [math]::Ceiling(($sec % 3600) / 60))
}

function Invoke-CopyJobs([object[]]$Jobs, [string]$Activity) {
    $common = @('/BYTES', '/FP', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1')

    # 1. what needs copying
    $plan = @()
    [int64]$total = 0
    $k = 0
    foreach ($j in $Jobs) {
        Write-Progress -Id 1 -Activity $Activity -Status "Working out what to copy: $($j.Label)" -PercentComplete ([int](100 * $k / [math]::Max(1, $Jobs.Count)))
        $k++
        [int64]$bytes = 0; $files = 0
        & robocopy $j.From $j.To @($j.Options) @common /L /NP | ForEach-Object {
            if ($_ -match $script:RoboFile -and $Matches[1] -notmatch 'EXTRA') { $bytes += [int64]$Matches[2]; $files++ }
        }
        $plan += , @{ Job = $j; Bytes = $bytes; Files = $files }
        $total += $bytes
    }
    Write-Host ('   {0} in {1:N0} files to copy.' -f (Format-Size $total), ($plan | ForEach-Object { $_.Files } | Measure-Object -Sum).Sum)

    # 2. copy, one bar over everything
    [int64]$done = 0
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $lastDraw = -1000
    foreach ($p in $plan) {
        $j = $p.Job
        [int64]$cur = 0; $curName = ''; $pct = 0.0; $errors = @()
        [int64]$jobStart = $done
        $draw = {
            $now = $done + [int64]($cur * $pct / 100)
            $percent = if ($total -gt 0) { [math]::Min(100, [int](100 * $now / $total)) } else { 100 }
            $secs = [math]::Max(0.5, $sw.Elapsed.TotalSeconds)
            $speed = $now / $secs
            $status = '{0}%   {1} of {2}' -f $percent, (Format-Size $now), (Format-Size $total)
            if ($speed -gt 0 -and $secs -gt 3) {
                $status += '   {0}/s   {1}' -f (Format-Size $speed), (Format-Left (($total - $now) / $speed))
            }
            $op = $j.Label
            if ($curName) { $op += ': ' + (Split-Path $curName -Leaf) + ' (' + (Format-Size $cur) + ')' }
            Write-Progress -Id 1 -Activity $Activity -Status $status -CurrentOperation $op -PercentComplete $percent
        }
        & robocopy $j.From $j.To @($j.Options) @common | ForEach-Object {
            $line = $_
            if ($line -match $script:RoboFile) {
                if ($Matches[1] -notmatch 'EXTRA') { $done += $cur; $cur = [int64]$Matches[2]; $curName = $Matches[3]; $pct = 0.0 }
            } elseif ($line -match '^\s*([\d.]+)%') {
                $pct = [double]$Matches[1]
            } elseif ($line -match 'ERROR \d+') {
                $errors += $line.Trim()
            }
            if ($sw.ElapsedMilliseconds - $lastDraw -ge 250) { $lastDraw = $sw.ElapsedMilliseconds; & $draw }
        }
        $rc = $LASTEXITCODE
        $done += $cur; $cur = 0; $curName = ''
        & $draw
        foreach ($e in ($errors | Select-Object -First 5)) { Write-Host "   $e" -ForegroundColor Yellow }
        if ($rc -ge 8) {
            Write-Progress -Id 1 -Activity $Activity -Completed
            throw "Copying $($j.Label) failed (robocopy code $rc)."
        }
        if ($p.Files -gt 0) { Write-Host ('   {0}: {1} copied' -f $j.Label, (Format-Size ($done - $jobStart))) }
        else { Write-Host ('   {0}: already up to date' -f $j.Label) }
    }
    Write-Progress -Id 1 -Activity $Activity -Completed
    $t = $sw.Elapsed
    Write-Host ('   Copied {0} in {1:N0} min {2:N0} s.' -f (Format-Size $done), [math]::Floor($t.TotalMinutes), $t.Seconds)
}
