#!/usr/bin/env bash
#
# Mirrors the site (app files + pcjs/) into a web server folder. Bash equivalent of deploy.ps1.
#
# Uses rsync --delete, so files in the target that are not part of the site are DELETED.
# Repository-only files (.git, scripts, pcjs-patches, README.md, .gitignore, .gitattributes) are not deployed.
# The target's disks/ folder (local disk image mirrors) is left untouched.
# Runs sync-pcjs.sh first if pcjs/ does not exist yet (or when --sync is given); it downloads PCjs from
# GitHub, or copies from a local clone when PCJS_REPO is set.
#
# Usage:
#   scripts/deploy.sh /var/www/pcjs
#   scripts/deploy.sh --sync /var/www/pcjs
#   DEPLOY_TARGET=/var/www/pcjs scripts/deploy.sh
#
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
sync=0
target="${DEPLOY_TARGET:-}"

for arg in "$@"; do
    case "$arg" in
        --sync) sync=1 ;;
        -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
        *) target="$arg" ;;
    esac
done

if [[ -z "$target" ]]; then
    echo "usage: $0 [--sync] TARGET_DIR   (or set DEPLOY_TARGET)" >&2
    exit 2
fi
if ! command -v rsync >/dev/null 2>&1; then
    echo "error: rsync is required (e.g. apt install rsync)." >&2
    exit 2
fi

if (( sync )) || [[ ! -d "$root/pcjs" ]]; then
    "$root/scripts/sync-pcjs.sh"
fi

mkdir -p -- "$target"
rsync -a --delete \
    --exclude=/.git --exclude=/scripts --exclude=/pcjs-patches --exclude=/disks \
    --exclude=/README.md --exclude=/.gitignore --exclude=/.gitattributes \
    "$root/" "$target/"

# Keep the disk mirror scripts current in the target's disks folder (run one there to clone/update mirrors).
mkdir -p -- "$target/disks"
cp -f -- "$root/scripts/sync-disks.sh" "$root/scripts/sync-disks.ps1" "$target/disks/"
chmod +x "$target/disks/sync-disks.sh" 2>/dev/null || true

echo "Deployed to $target"
