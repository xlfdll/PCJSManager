<#
.SYNOPSIS
    Mirrors the site (app files + pcjs\) into the IIS folder.

.DESCRIPTION
    Uses robocopy /MIR, so files in the target that are not part of the site are DELETED.
    Repository-only files (.git, scripts, README.md, .gitignore) are not deployed, and the target's disks\n    folder (local disk image mirrors) is left untouched.
    Runs sync-pcjs.ps1 first if pcjs\ does not exist yet (or when -Sync is given).

.EXAMPLE
    .\scripts\deploy.ps1
    .\scripts\deploy.ps1 -Sync
    .\scripts\deploy.ps1 -Target \\server\share\pcjs
#>
[CmdletBinding()]
param(
    [string]$Target = 'Z:\Sites\Web\pcjs',
    [switch]$Sync
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

if ($Sync -or -not (Test-Path -LiteralPath (Join-Path $root 'pcjs'))) {
    & (Join-Path $PSScriptRoot 'sync-pcjs.ps1')
    if ($LASTEXITCODE) { throw "sync-pcjs.ps1 failed." }
}

$excludeDirs = @((Join-Path $root '.git'), (Join-Path $root 'scripts'), (Join-Path $root 'pcjs-patches'))
$excludeFiles = @('README.md', '.gitignore', '.gitattributes')

# disks: local disk image mirrors live only in the target folder (never deleted by /MIR).
& robocopy $root $Target /MIR /XD $excludeDirs disks /XF $excludeFiles /R:2 /W:2 /NFL /NDL /NP /NJH
if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed with exit code $LASTEXITCODE."
}
$global:LASTEXITCODE = 0

# Keep the disk mirror script current in the target's disks folder (run it there to clone/update mirrors).
$disks = Join-Path $Target 'disks'
New-Item -ItemType Directory -Force -Path $disks | Out-Null
foreach ($script in 'sync-disks.ps1', 'sync-disks.sh') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $script) -Destination $disks -Force
}

Write-Host "Deployed to $Target"
