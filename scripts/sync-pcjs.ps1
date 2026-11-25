<#
.SYNOPSIS
    Copies the PCjs files this app needs from a PCjs repository clone into the (gitignored) pcjs\ folder.

.DESCRIPTION
    The file list is derived automatically: every quoted PCjs-native path ("/machines/..." or "/assets/...")
    found in defs\**\*.json is copied, and every copied .xml component file is scanned the same way
    (e.g. a video component's font ROM). Adding a machine definition therefore pulls in its ROMs and
    components without editing this script.

.EXAMPLE
    .\scripts\sync-pcjs.ps1
    .\scripts\sync-pcjs.ps1 -PcjsRepo D:\src\pcjs
#>
[CmdletBinding()]
param(
    [string]$PcjsRepo = 'Z:\Repositories\pcjs'
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$defs = Join-Path $root 'defs'
$destination = Join-Path $root 'pcjs'

if (-not (Test-Path -LiteralPath (Join-Path $PcjsRepo 'machines\pcx86') -PathType Container)) {
    throw "'$PcjsRepo' does not look like a PCjs repository (machines\pcx86 is missing)."
}

$pattern = '["''](/(?:machines|assets)/[^"''\s<>]+\.[A-Za-z0-9]+)["'']'
$queue = New-Object 'System.Collections.Generic.Queue[string]'
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

function Add-References([string]$text) {
    foreach ($match in [regex]::Matches($text, $pattern)) {
        $path = $match.Groups[1].Value
        if ($seen.Add($path)) { $queue.Enqueue($path) }
    }
}

Get-ChildItem -LiteralPath $defs -Recurse -Filter '*.json' | ForEach-Object {
    Add-References ([IO.File]::ReadAllText($_.FullName))
}

if (Test-Path -LiteralPath $destination) {
    Remove-Item -LiteralPath $destination -Recurse -Force
}

$copied = 0
$bytes = 0
$missing = @()
while ($queue.Count -gt 0) {
    $path = $queue.Dequeue()
    $relative = $path.TrimStart('/') -replace '/', '\'
    $source = Join-Path $PcjsRepo $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        $missing += $path
        continue
    }
    $target = Join-Path $destination $relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Force
    $copied++
    $bytes += (Get-Item -LiteralPath $source).Length
    if ($source -like '*.xml') {
        Add-References ([IO.File]::ReadAllText($source))
    }
}

$commit = ''
try { $commit = (& git -C $PcjsRepo rev-parse --short HEAD 2>$null) } catch { }
Set-Content -LiteralPath (Join-Path $destination 'SYNCED-FROM.txt') -Encoding UTF8 -Value @(
    "Source:  $PcjsRepo",
    "Commit:  $commit",
    "Synced:  $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))",
    "Files:   $copied"
)

Write-Host ("Copied {0} PCjs files ({1:N1} MB) into {2}" -f $copied, ($bytes / 1MB), $destination)
if ($missing.Count -gt 0) {
    Write-Warning "These referenced files were not found in the PCjs repository:"
    $missing | ForEach-Object { Write-Warning "  $_" }
    exit 1
}
