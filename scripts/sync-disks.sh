#!/usr/bin/env bash
#
# Clones or updates local mirrors of the official PCjs disk image repositories (GitHub), and downloads
# the prepared hard disk images, into a disks folder next to the PCjs Manager site. Bash equivalent of
# sync-disks.ps1 (needs bash 4+, git and curl).
#
#   <dest>/diskettes/    <- https://github.com/jeffpar/pcjs-diskettes
#   <dest>/gamedisks/    <- https://github.com/jeffpar/pcjs-gamedisks
#   <dest>/miscdisks/    <- https://github.com/jeffpar/pcjs-miscdisks
#   <dest>/pcsigdisks/   <- https://github.com/jeffpar/pcjs-pcsigdisks
#   <dest>/harddisks/    <- https://harddisks.pcjs.org (no public repository; individual downloads)
#
# Repositories are shallow clones; each run fetches the latest commit and resets to it (local changes
# in these folders are discarded). Hard disk images are listed by <site>/defs/machines/*.json, where
# <site> is the destination's parent. index.json is written at the end for PCjs Manager.
#
# Usage:
#   ./sync-disks.sh                         # run inside <site>/disks
#   scripts/sync-disks.sh --dest /var/www/pcjs/disks
#   ./sync-disks.sh --repos "diskettes" --skip-harddisks
#
# Options:
#   --dest DIR            destination (default: this script's folder when it is named "disks")
#   --repos "a b ..."     repository suffixes (default: "diskettes gamedisks miscdisks pcsigdisks")
#   --source URL          git host for this run (default: https://github.com)
#   --owner NAME          owner for this run (default: jeffpar)
#   --hard-disk-url URL   hard disk image server (default: https://harddisks.pcjs.org)
#   --skip-repos, --skip-harddisks, --force-harddisks
#
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest=""
repos="diskettes gamedisks miscdisks pcsigdisks"
source_url="https://github.com"
owner="jeffpar"
hard_disk_url="https://harddisks.pcjs.org"
skip_repos=0
skip_harddisks=0
force_harddisks=0

while (( $# )); do
    case "$1" in
        --dest) dest="$2"; shift 2 ;;
        --repos) repos="$2"; shift 2 ;;
        --source) source_url="${2%/}"; shift 2 ;;
        --owner) owner="$2"; shift 2 ;;
        --hard-disk-url) hard_disk_url="${2%/}"; shift 2 ;;
        --skip-repos) skip_repos=1; shift ;;
        --skip-harddisks) skip_harddisks=1; shift ;;
        --force-harddisks) force_harddisks=1; shift ;;
        -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done

if [[ -z "$dest" ]]; then
    if [[ "$(basename "$script_dir")" != "disks" ]]; then
        echo "error: give --dest (the site's disks folder), or copy this script into that folder and run it there." >&2
        exit 2
    fi
    dest="$script_dir"
fi
mkdir -p -- "$dest"
dest="$(cd "$dest" && pwd)"

echo "Source: $source_url/$owner"
[[ -f "$dest/sync-disks.config.json" ]] && echo "note: sync-disks.config.json is no longer used; you can delete it." >&2

failures=()

# ---------- Repositories ----------

git_in() {   # git_in DIR ARGS...  (safe.directory: clones on shared drives may be owned by another user)
    local dir="$1"; shift
    git -c "safe.directory=$dir" "$@"
}

if (( ! skip_repos )); then
    command -v git >/dev/null || { echo "error: git was not found." >&2; exit 2; }
    for name in $repos; do
        url="$source_url/$owner/pcjs-$name.git"
        dir="$dest/$name"
        echo
        echo "== $name ($url)"
        if [[ -d "$dir/.git" ]]; then
            before="$(git_in "$dir" -C "$dir" rev-parse --short HEAD 2>/dev/null)"
            if git_in "$dir" -C "$dir" remote set-url origin "$url" &&
               git_in "$dir" -C "$dir" fetch --depth 1 origin HEAD &&
               git_in "$dir" -C "$dir" reset --hard --quiet FETCH_HEAD &&
               git_in "$dir" -C "$dir" clean -fdq; then
                after="$(git_in "$dir" -C "$dir" rev-parse --short HEAD)"
                if [[ "$before" == "$after" ]]; then echo "Up to date ($after)."; else echo "Updated $before -> $after."; fi
            else
                echo "warning: updating $name failed." >&2
                failures+=("pcjs-$name")
            fi
        elif [[ -d "$dir" && -n "$(ls -A "$dir")" ]]; then
            echo "warning: $dir exists but is not a git clone; move it away and run again." >&2
            failures+=("pcjs-$name")
        else
            if git_in "$dir" clone --depth 1 --single-branch "$url" "$dir"; then
                echo "Cloned."
            else
                echo "warning: cloning $name failed." >&2
                failures+=("pcjs-$name")
            fi
        fi
    done
fi

# ---------- Prepared hard disk images ----------

if (( ! skip_harddisks )); then
    echo
    echo "== harddisks ($hard_disk_url)"
    command -v curl >/dev/null || { echo "error: curl was not found." >&2; exit 2; }
    defs="$(dirname "$dest")/defs/machines"
    mapfile -t paths < <(grep -ohE '"/harddisks/[^"]+"' "$defs"/*.json 2>/dev/null | sed -E 's#^"/harddisks/(.*)"$#\1#' | sort -u)
    (( ${#paths[@]} )) || echo "warning: no hard disk images listed in $defs; nothing to download." >&2
    downloaded=0; present=0
    for path in "${paths[@]}"; do
        target="$dest/harddisks/$path"
        if [[ -f "$target" && $force_harddisks -eq 0 ]]; then present=$((present + 1)); continue; fi
        mkdir -p -- "$(dirname "$target")"
        if curl -fsSL -o "$target.download" "$hard_disk_url/$path"; then
            mv -f -- "$target.download" "$target"
            echo "Downloaded $path"
            downloaded=$((downloaded + 1))
        else
            rm -f -- "$target.download"
            echo "warning: downloading harddisks/$path failed." >&2
            failures+=("harddisks/$path")
        fi
    done
    echo "$downloaded downloaded, $present already present."
fi

# ---------- Inventory for PCjs Manager ----------

json_list() {   # json_list ITEMS...  -> ["a", "b"]
    local out="" item
    for item in "$@"; do out+="${out:+, }\"${item//\"/\\\"}\""; done
    printf '[%s]' "$out"
}

collections=()
for d in "$dest"/*/; do
    d="${d%/}"; n="$(basename "$d")"
    [[ "$n" != "harddisks" && -d "$d/.git" ]] && collections+=("$n")
done
harddisks=()
if [[ -d "$dest/harddisks" ]]; then
    mapfile -t harddisks < <(cd "$dest/harddisks" && find . -type f -name '*.json' | sed 's#^\./##' | sort)
fi
{
    printf '{\n'
    printf '    "generated": "%s",\n' "$(date '+%Y-%m-%dT%H:%M:%S')"
    printf '    "source": "%s",\n' "$source_url/$owner"
    printf '    "collections": %s,\n' "$(json_list "${collections[@]}")"
    printf '    "harddisks": %s\n' "$(json_list "${harddisks[@]}")"
    printf '}\n'
} > "$dest/index.json"
echo
echo "index.json: ${#collections[@]} collection(s), ${#harddisks[@]} hard disk image(s)."

echo
if (( ${#failures[@]} )); then
    echo "warning: finished with errors: ${failures[*]}" >&2
    exit 1
fi
echo "Done. Mirrors are in $dest"
