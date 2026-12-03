#!/usr/bin/env bash
#
# Fetches the PCjs files this app needs into the (gitignored) pcjs/ folder, from PCjs's official GitHub
# repository (default) or from a local PCjs clone. Bash equivalent of sync-pcjs.ps1 (needs bash 4+ and
# curl; git only for a local clone's commit id).
#
# The file list is derived automatically: every quoted PCjs-native path ("/machines/..." or "/assets/...")
# found in defs/**/*.json is fetched, and every fetched .xml component file is scanned the same way. Only
# those files are downloaded, not the whole repository. From GitHub, the ref is resolved to a commit and
# every file is fetched at that commit. Files go to a staging folder first; pcjs/ is only replaced when
# everything succeeded. Fixed copies in pcjs-patches/ are overlaid afterwards.
#
# Usage:
#   scripts/sync-pcjs.sh                        # latest PCjs from https://github.com/jeffpar/pcjs
#   scripts/sync-pcjs.sh --ref 6b659f965        # a specific commit (or branch/tag)
#   scripts/sync-pcjs.sh --local /path/to/pcjs  # from a local clone (or set PCJS_REPO)
#
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
local_repo="${PCJS_REPO:-}"
github_repo="jeffpar/pcjs"
ref="master"
dest="$root/pcjs"

while (( $# )); do
    case "$1" in
        --local) local_repo="$2"; shift 2 ;;
        --repo) github_repo="$2"; shift 2 ;;
        --ref) ref="$2"; shift 2 ;;
        --dest) dest="$2"; shift 2 ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
staging="$dest.sync"

if [[ -n "$local_repo" ]]; then
    if [[ ! -d "$local_repo/machines/pcx86" ]]; then
        echo "error: '$local_repo' does not look like a PCjs repository (machines/pcx86 is missing)." >&2
        exit 2
    fi
    commit="$(git -C "$local_repo" rev-parse --short HEAD 2>/dev/null || true)"
    source_label="$local_repo"
else
    command -v curl >/dev/null || { echo "error: curl was not found." >&2; exit 2; }
    if ! commit="$(curl -fsSL -H 'User-Agent: PCjsManager-sync' -H 'Accept: application/vnd.github.sha' \
            "https://api.github.com/repos/$github_repo/commits/$ref")"; then
        echo "error: could not resolve '$ref' in https://github.com/$github_repo." >&2
        exit 1
    fi
    source_label="https://github.com/$github_repo ($ref)"
    echo "PCjs: $source_label at commit ${commit:0:9}"
fi

# get_file PATH TARGET -> 0 if fetched, 1 if it doesn't exist (other failures abort).
get_file() {
    local path="$1" target="$2"
    mkdir -p -- "$(dirname "$target")"
    if [[ -n "$local_repo" ]]; then
        [[ -f "$local_repo$path" ]] || return 1
        cp -- "$local_repo$path" "$target"
        return 0
    fi
    local url="https://raw.githubusercontent.com/$github_repo/$commit$path" status
    status="$(curl -sSL -o "$target" -w '%{http_code}' "$url")" || { echo "error: downloading $url failed." >&2; exit 1; }
    [[ "$status" == 200 ]] && return 0
    rm -f -- "$target"
    [[ "$status" == 404 ]] && return 1
    echo "error: downloading $url failed (HTTP $status)." >&2
    exit 1
}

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

rm -rf -- "$staging"
count=0
bytes=0
i=0
while (( i < ${#queue[@]} )); do
    path="${queue[i]}"
    i=$((i + 1))
    target="$staging$path"
    if ! get_file "$path" "$target"; then
        missing+=("$path")
        continue
    fi
    count=$((count + 1))
    bytes=$((bytes + $(wc -c < "$target")))
    [[ "$target" == *.xml ]] && add_refs "$target"
done

if (( ${#missing[@]} )); then
    rm -rf -- "$staging"
    echo "warning: these referenced files were not found in $source_label (pcjs/ was left unchanged):" >&2
    printf '  %s\n' "${missing[@]}" >&2
    exit 1
fi

# Overlay fixed copies of PCjs files (pcjs-patches/ mirrors PCjs paths).
patches="$root/pcjs-patches"
patched=0
if [[ -d "$patches" ]]; then
    while IFS= read -r -d '' file; do
        rel="${file#"$patches"/}"
        mkdir -p "$(dirname "$staging/$rel")"
        cp -- "$file" "$staging/$rel"
        patched=$((patched + 1))
    done < <(find "$patches" -type f ! -name 'README.md' -print0)
fi

{
    echo "Source:  $source_label"
    echo "Commit:  $commit"
    echo "Synced:  $(date '+%Y-%m-%d %H:%M:%S')"
    echo "Files:   $count"
    echo "Patched: $patched (from pcjs-patches)"
} > "$staging/SYNCED-FROM.txt"

# Everything succeeded: replace the old copy.
rm -rf -- "$dest"
mv -- "$staging" "$dest"

awk -v n="$count" -v b="$bytes" -v d="$dest" -v p="$patched" 'BEGIN { printf "Fetched %d PCjs files (%.1f MB) into %s; applied %d patched file(s)\n", n, b / 1048576, d, p }'
