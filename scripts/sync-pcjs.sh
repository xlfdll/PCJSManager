#!/usr/bin/env bash
#
# Copies the PCjs files this app needs from a PCjs repository clone into the (gitignored) pcjs/ folder.
# Bash equivalent of sync-pcjs.ps1.
#
# The file list is derived automatically: every quoted PCjs-native path ("/machines/..." or "/assets/...")
# found in defs/**/*.json is copied, and every copied .xml component file is scanned the same way.
#
# Usage:
#   scripts/sync-pcjs.sh /path/to/pcjs
#   PCJS_REPO=/path/to/pcjs scripts/sync-pcjs.sh
#
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo="${1:-${PCJS_REPO:-}}"

if [[ -z "$repo" ]]; then
    echo "usage: $0 /path/to/pcjs   (or set PCJS_REPO)" >&2
    exit 2
fi
if [[ ! -d "$repo/machines/pcx86" ]]; then
    echo "error: '$repo' does not look like a PCjs repository (machines/pcx86 is missing)." >&2
    exit 2
fi

dest="$root/pcjs"
pattern="[\"'](/(machines|assets)/[^\"'[:space:]<>]+\\.[A-Za-z0-9]+)[\"']"

declare -A seen=()
queue=()
missing=()

# Queues every new PCjs path referenced in the given files.
add_refs() {
    local path
    while IFS= read -r path; do
        if [[ -n "$path" && -z "${seen[$path]+x}" ]]; then
            seen[$path]=1
            queue+=("$path")
        fi
    done < <(grep -ohE "$pattern" -- "$@" 2>/dev/null | sed -E 's/^.(.*).$/\1/' || true)
}

mapfile -t defs < <(find "$root/defs" -type f -name '*.json' | sort)
add_refs "${defs[@]}"

rm -rf -- "$dest"

count=0
bytes=0
i=0
while (( i < ${#queue[@]} )); do
    path="${queue[i]}"
    i=$((i + 1))
    rel="${path#/}"
    src="$repo/$rel"
    if [[ ! -f "$src" ]]; then
        missing+=("$path")
        continue
    fi
    mkdir -p "$(dirname "$dest/$rel")"
    cp -- "$src" "$dest/$rel"
    count=$((count + 1))
    bytes=$((bytes + $(wc -c < "$src")))
    if [[ "$src" == *.xml ]]; then
        add_refs "$src"
    fi
done

# Overlay fixed copies of PCjs files (pcjs-patches/ mirrors PCjs paths).
patches="$root/pcjs-patches"
patched=0
if [[ -d "$patches" ]]; then
    while IFS= read -r -d '' file; do
        rel="${file#"$patches"/}"
        mkdir -p "$(dirname "$dest/$rel")"
        cp -- "$file" "$dest/$rel"
        patched=$((patched + 1))
    done < <(find "$patches" -type f ! -name 'README.md' -print0)
fi

commit="$(git -C "$repo" rev-parse --short HEAD 2>/dev/null || true)"
{
    echo "Source:  $repo"
    echo "Commit:  $commit"
    echo "Synced:  $(date '+%Y-%m-%d %H:%M:%S')"
    echo "Files:   $count"
    echo "Patched: $patched (from pcjs-patches)"
} > "$dest/SYNCED-FROM.txt"

awk -v n="$count" -v b="$bytes" -v d="$dest" -v p="$patched" 'BEGIN { printf "Copied %d PCjs files (%.1f MB) into %s; applied %d patched file(s)\n", n, b / 1048576, d, p }'

if (( ${#missing[@]} )); then
    echo "warning: these referenced files were not found in the PCjs repository:" >&2
    printf '  %s\n' "${missing[@]}" >&2
    exit 1
fi
