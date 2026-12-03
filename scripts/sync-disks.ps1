<#
.SYNOPSIS
    Clones or updates local mirrors of the official PCjs disk image repositories (GitHub), and downloads
    the prepared hard disk images, into a disks folder next to the PCjs Manager site.

.DESCRIPTION
    Layout (matches the paths PCjs uses for its disk servers):

        <Destination>\diskettes\    <- https://github.com/jeffpar/pcjs-diskettes
        <Destination>\gamedisks\    <- https://github.com/jeffpar/pcjs-gamedisks
        <Destination>\miscdisks\    <- https://github.com/jeffpar/pcjs-miscdisks
        <Destination>\pcsigdisks\   <- https://github.com/jeffpar/pcjs-pcsigdisks
        <Destination>\harddisks\    <- https://harddisks.pcjs.org (no public repository; individual downloads)

    -SourceUrl/-Owner can point a single run at another copy of the repositories; nothing is remembered
    between runs, and every run points existing clones at the source it uses (so clones made from
    another mirror switch back to GitHub on the next normal run).

    Repositories are shallow clones (latest files only). Updating fetches the latest commit and resets
    to it, so a mirror always matches its source and never accumulates history; local changes inside
    these folders are discarded.

    The hard disk image list is read from the site's machine definitions (<site>\defs\machines\*.json,
    where <site> is the destination's parent folder), so it follows the machines PCjs Manager offers.

    At the end, index.json is written: the inventory PCjs Manager reads to load mirrored disks locally.

    Bash equivalent: sync-disks.sh.

.PARAMETER Destination
    Folder that receives the mirrors. Default: the script's own folder when it is named "disks"
    (copy the script into <site>\disks and run it there).

.EXAMPLE
    .\sync-disks.ps1                                   # clone or update everything from GitHub
    .\sync-disks.ps1 -Repos diskettes -SkipHardDisks   # one repository only
    .\sync-disks.ps1 -Destination D:\www\pcjs\disks    # script kept elsewhere
#>
[CmdletBinding()]
param(
    [string]$SourceUrl = 'https://github.com',
    [string]$Owner = 'jeffpar',
    [string]$HardDiskUrl = 'https://harddisks.pcjs.org',
    [string]$Destination,
    # Repository suffixes (pcjs-<name>); each is cloned into a folder of the same name.
    [string[]]$Repos = @('diskettes', 'gamedisks', 'miscdisks', 'pcsigdisks'),
    [switch]$SkipRepos,
    [switch]$SkipHardDisks,
    # Re-download hard disk images that already exist.
    [switch]$ForceHardDisks
)

$ErrorActionPreference = 'Stop'

# Windows PowerShell's Set-Content -Encoding UTF8 adds a byte-order mark, which some JSON readers reject.
function Write-Utf8File([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

if (-not $Destination) {
    if ((Split-Path -Leaf $PSScriptRoot) -ne 'disks') {
        throw "Give -Destination (the site's disks folder), or copy this script into that folder and run it there."
    }
    $Destination = $PSScriptRoot
}
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$Destination = (Resolve-Path -LiteralPath $Destination).Path

$SourceUrl = $SourceUrl.TrimEnd('/')
$HardDiskUrl = $HardDiskUrl.TrimEnd('/')
Write-Host "Source: $SourceUrl/$Owner"
if (Test-Path -LiteralPath (Join-Path $Destination 'sync-disks.config.json')) {
    Write-Warning "sync-disks.config.json is no longer used (the source is GitHub unless given on the command line); you can delete it."
}

$failures = New-Object System.Collections.Generic.List[string]

# ---------- Repositories ----------

function Invoke-Git([string]$Directory, [string[]]$GitArgs, [switch]$Output) {
    # safe.directory: repositories on network drives are often owned by another account, which git
    # otherwise refuses to use. core.longpaths: some disk collections have deep paths.
    # git writes progress to stderr; Windows PowerShell would turn that into errors, so collect both
    # streams as text and judge success by the exit code only.
    $ErrorActionPreference = 'Continue'
    $safe = $Directory -replace '\\', '/'
    $result = & git -c "safe.directory=$safe" -c core.longpaths=true @GitArgs 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) {
        $result | ForEach-Object { Write-Host $_ }
        throw "git $($GitArgs -join ' ') failed (exit code $LASTEXITCODE)."
    }
    if ($Output) { return $result }
    $result | ForEach-Object { Write-Host $_ }
}

if (-not $SkipRepos) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'git was not found on PATH.' }

    foreach ($name in $Repos) {
        $url = "$SourceUrl/$Owner/pcjs-$name.git"
        $dir = Join-Path $Destination $name
        Write-Host ""
        Write-Host "== $name ($url)" -ForegroundColor Cyan
        try {
            if (Test-Path -LiteralPath (Join-Path $dir '.git')) {
                $before = Invoke-Git $dir @('-C', $dir, 'rev-parse', '--short', 'HEAD') -Output
                Invoke-Git $dir @('-C', $dir, 'remote', 'set-url', 'origin', $url)
                Invoke-Git $dir @('-C', $dir, 'fetch', '--depth', '1', 'origin', 'HEAD')
                Invoke-Git $dir @('-C', $dir, 'reset', '--hard', '--quiet', 'FETCH_HEAD')
                Invoke-Git $dir @('-C', $dir, 'clean', '-fdq')
                $after = Invoke-Git $dir @('-C', $dir, 'rev-parse', '--short', 'HEAD') -Output
                if ($before -eq $after) { Write-Host "Up to date ($after)." }
                else { Write-Host "Updated $before -> $after." -ForegroundColor Green }
            }
            elseif ((Test-Path -LiteralPath $dir) -and (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
                throw "$dir exists but is not a git clone; move it away and run again."
            }
            else {
                Invoke-Git $dir @('clone', '--depth', '1', '--single-branch', $url, $dir)
                Write-Host "Cloned." -ForegroundColor Green
            }
        }
        catch {
            Write-Warning $_.Exception.Message
            $failures.Add("pcjs-$name")
        }
    }
}

# ---------- Prepared hard disk images ----------

if (-not $SkipHardDisks) {
    Write-Host ""
    Write-Host "== harddisks ($HardDiskUrl)" -ForegroundColor Cyan

    $defs = Join-Path (Split-Path -Parent $Destination) 'defs\machines'
    $paths = @()
    if (Test-Path -LiteralPath $defs) {
        $paths = @(Get-ChildItem -LiteralPath $defs -Filter '*.json' |
            ForEach-Object { [regex]::Matches((Get-Content -LiteralPath $_.FullName -Raw), '"/harddisks/([^"]+)"') } |
            ForEach-Object { $_.Groups[1].Value } |
            Sort-Object -Unique)
    }
    if (-not $paths.Count) {
        Write-Warning "No hard disk images listed in $defs; nothing to download."
    }

    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $downloaded = 0; $present = 0
    foreach ($path in $paths) {
        $target = Join-Path (Join-Path $Destination 'harddisks') ($path -replace '/', '\')
        if ((Test-Path -LiteralPath $target) -and -not $ForceHardDisks) { $present++; continue }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        $temp = "$target.download"
        try {
            Invoke-WebRequest -UseBasicParsing -Uri "$HardDiskUrl/$path" -OutFile $temp
            Move-Item -LiteralPath $temp -Destination $target -Force
            Write-Host "Downloaded $path"
            $downloaded++
        }
        catch {
            Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
            Write-Warning "harddisks/$path : $($_.Exception.Message)"
            $failures.Add("harddisks/$path")
        }
    }
    Write-Host "$downloaded downloaded, $present already present."
}

# ---------- Inventory for PCjs Manager ----------

# index.json tells PCjs Manager which collections and hard disk images are available locally; anything not
# listed keeps loading from pcjs.org. Delete index.json to make PCjs Manager ignore the local mirrors.
$collections = @(Get-ChildItem -LiteralPath $Destination -Directory |
    Where-Object { $_.Name -ne 'harddisks' -and (Test-Path -LiteralPath (Join-Path $_.FullName '.git')) } |
    ForEach-Object { $_.Name } | Sort-Object)
$hardDiskRoot = Join-Path $Destination 'harddisks'
$hardDisks = @()
if (Test-Path -LiteralPath $hardDiskRoot) {
    $hardDisks = @(Get-ChildItem -LiteralPath $hardDiskRoot -Recurse -File -Filter '*.json' |
        ForEach-Object { $_.FullName.Substring($hardDiskRoot.Length + 1) -replace '\\', '/' } | Sort-Object)
}
[ordered]@{
    generated   = (Get-Date).ToString('s')
    source      = "$SourceUrl/$Owner"
    collections = $collections
    harddisks   = $hardDisks
} | ConvertTo-Json | ForEach-Object { Write-Utf8File (Join-Path $Destination 'index.json') $_ }
Write-Host ""
Write-Host "index.json: $($collections.Count) collection(s), $($hardDisks.Count) hard disk image(s)."

Write-Host ""
if ($failures.Count) {
    Write-Warning "Finished with errors: $($failures -join ', ')"
    exit 1
}
Write-Host "Done. Mirrors are in $Destination" -ForegroundColor Green
