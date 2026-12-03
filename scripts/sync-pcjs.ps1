<#
.SYNOPSIS
    Fetches the PCjs files this app needs into the (gitignored) pcjs\ folder, from PCjs's official GitHub
    repository (default) or from a local PCjs clone.

.DESCRIPTION
    The file list is derived automatically: every quoted PCjs-native path ("/machines/..." or "/assets/...")
    found in defs\**\*.json is fetched, and every fetched .xml component file is scanned the same way
    (e.g. a video component's font ROM). Adding a machine definition therefore pulls in its ROMs and
    components without editing this script. Only those files are downloaded, not the whole repository.

    From GitHub, the branch or tag given by -Ref is first resolved to a commit, and every file is fetched
    at that commit, so the copy is consistent; SYNCED-FROM.txt records it. Files are fetched into a
    staging folder, and pcjs\ is only replaced when everything succeeded.

    Fixed copies in pcjs-patches\ are overlaid afterwards. Bash equivalent: sync-pcjs.sh.

.EXAMPLE
    .\scripts\sync-pcjs.ps1                          # latest PCjs from https://github.com/jeffpar/pcjs
    .\scripts\sync-pcjs.ps1 -Ref 6b659f965           # a specific commit (or branch/tag)
    .\scripts\sync-pcjs.ps1 -PcjsRepo D:\src\pcjs    # from a local clone instead
#>
[CmdletBinding()]
param(
    # A local PCjs clone; when omitted, files come from GitHub.
    [string]$PcjsRepo,
    [string]$GitHubRepo = 'jeffpar/pcjs',
    # Branch, tag or commit on GitHub.
    [string]$Ref = 'master',
    # Where the files go (default: the repository's pcjs\ folder).
    [string]$Destination
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$defs = Join-Path $root 'defs'
if (-not $Destination) { $Destination = Join-Path $root 'pcjs' }
$staging = "$Destination.sync"

# ---------- Source ----------

if ($PcjsRepo) {
    if (-not (Test-Path -LiteralPath (Join-Path $PcjsRepo 'machines\pcx86') -PathType Container)) {
        throw "'$PcjsRepo' does not look like a PCjs repository (machines\pcx86 is missing)."
    }
    $commit = ''
    try { $commit = (& git -C $PcjsRepo rev-parse --short HEAD 2>$null) } catch { }
    $sourceLabel = $PcjsRepo
}
else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{ 'User-Agent' = 'PCjsManager-sync'; 'Accept' = 'application/vnd.github.sha' }
    try {
        # Windows PowerShell returns this non-JSON response as bytes, PowerShell 7 as text.
        $content = (Invoke-WebRequest -UseBasicParsing -Headers $headers -Uri "https://api.github.com/repos/$GitHubRepo/commits/$Ref").Content
        if ($content -is [byte[]]) { $content = [Text.Encoding]::ASCII.GetString($content) }
        $commit = "$content".Trim()
    }
    catch {
        throw "Could not resolve '$Ref' in https://github.com/$GitHubRepo ($($_.Exception.Message))."
    }
    $sourceLabel = "https://github.com/$GitHubRepo ($Ref)"
    Write-Host "PCjs: $sourceLabel at commit $($commit.Substring(0, [Math]::Min(9, $commit.Length)))"
}

# Copies or downloads one PCjs path ("/machines/...") to a file; returns $false if it doesn't exist.
function Get-PcjsFile([string]$Path, [string]$Target) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Target) | Out-Null
    if ($PcjsRepo) {
        $source = Join-Path $PcjsRepo ($Path.TrimStart('/') -replace '/', '\')
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { return $false }
        Copy-Item -LiteralPath $source -Destination $Target -Force
        return $true
    }
    $url = "https://raw.githubusercontent.com/$GitHubRepo/$commit$Path"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Target
        return $true
    }
    catch {
        $status = $_.Exception.Response.StatusCode.value__
        if ($status -eq 404) { return $false }
        throw "Downloading $url failed: $($_.Exception.Message)"
    }
}

# ---------- Files referenced by the machine definitions ----------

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

if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }

$fetched = 0
$bytes = 0
$missing = @()
while ($queue.Count -gt 0) {
    $path = $queue.Dequeue()
    $target = Join-Path $staging ($path.TrimStart('/') -replace '/', '\')
    if (-not (Get-PcjsFile $path $target)) {
        $missing += $path
        continue
    }
    $fetched++
    $bytes += (Get-Item -LiteralPath $target).Length
    if ($target -like '*.xml') {
        Add-References ([IO.File]::ReadAllText($target))
    }
}

if ($missing.Count -gt 0) {
    Remove-Item -LiteralPath $staging -Recurse -Force
    Write-Warning "These referenced files were not found in $sourceLabel (pcjs\ was left unchanged):"
    $missing | ForEach-Object { Write-Warning "  $_" }
    exit 1
}

# ---------- Fixed copies of PCjs files (pcjs-patches\ mirrors PCjs paths) ----------

$patches = Join-Path $root 'pcjs-patches'
$patched = 0
if (Test-Path -LiteralPath $patches) {
    Get-ChildItem -LiteralPath $patches -Recurse -File | Where-Object { $_.Name -ne 'README.md' } | ForEach-Object {
        $relative = $_.FullName.Substring($patches.Length + 1)
        $target = Join-Path $staging $relative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $target -Force
        $patched++
    }
}

Set-Content -LiteralPath (Join-Path $staging 'SYNCED-FROM.txt') -Encoding UTF8 -Value @(
    "Source:  $sourceLabel",
    "Commit:  $commit",
    "Synced:  $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))",
    "Files:   $fetched",
    "Patched: $patched (from pcjs-patches)"
)

# Everything succeeded: replace the old copy.
if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Recurse -Force }
Move-Item -LiteralPath $staging -Destination $Destination

Write-Host ("Fetched {0} PCjs files ({1:N1} MB) into {2}; applied {3} patched file(s)" -f $fetched, ($bytes / 1MB), $Destination, $patched)
