/**
 * Local disk image mirrors (made by scripts/sync-disks.ps1 in <site>/disks).
 *
 * disks/index.json lists the mirrored collections (diskettes, gamedisks, ...) and hard disk images.
 * PCjs-style disk paths for those are mapped to this server; everything else keeps loading from
 * pcjs.org. Without index.json, nothing changes.
 *
 *   /disks/<collection>/...   ->  <site>/disks/<collection>/...   (if <collection> is mirrored)
 *   /harddisks/<path>         ->  <site>/disks/harddisks/<path>   (if <path> is mirrored)
 */

import { APP_BASE, fetchJSON } from "./catalog.js";

let promise = null;

/**
 * Loads the mirror inventory (cached). Resolves to null when there is no local mirror.
 * @returns {Promise<{base: string, collections: Set<string>, harddisks: Set<string>, generated: string}|null>}
 */
export function loadLocalDisks(runtime) {
    if (!promise) {
        const indexURL = new URL(runtime.localDisks || "disks/index.json", APP_BASE);
        promise = fetchJSON(indexURL)
            .then(index => ({
                base: new URL("./", indexURL).pathname,
                collections: new Set(index.collections || []),
                harddisks: new Set(index.harddisks || []),
                generated: index.generated || ""
            }))
            .catch(() => null);
    }
    return promise;
}

/** Maps a PCjs disk path to the local mirror when it is mirrored; otherwise returns it unchanged. */
export function localDiskPath(path, local) {
    if (!local || typeof path !== "string") return path;
    let match = /^\/disks\/([^/]+)\/(.*)$/.exec(path);
    if (match && local.collections.has(match[1])) return `${local.base}${match[1]}/${match[2]}`;
    match = /^\/harddisks\/(.*)$/.exec(path);
    if (match && local.harddisks.has(match[1])) return `${local.base}harddisks/${match[1]}`;
    return path;
}

/** True if a PCjs disk path would be served from the local mirror. */
export function isLocalDisk(path, local) {
    return localDiskPath(path, local) !== path;
}

/**
 * Returns a copy of the PCjs diskette library whose "@server" entries point at the local mirror for
 * mirrored collections, so disks chosen inside a running machine load locally too.
 */
export function localizeLibrary(library, local) {
    const walk = node => {
        if (Array.isArray(node)) return node.map(walk);
        if (!node || typeof node !== "object") return node;
        const copy = {};
        for (const [key, value] of Object.entries(node)) {
            if (key === "@server" && typeof value === "string") {
                const match = /^\/disks\/([^/]+)$/.exec(value);
                copy[key] = match && local.collections.has(match[1]) ? `${local.base}${match[1]}` : value;
            } else {
                copy[key] = walk(value);
            }
        }
        return copy;
    };
    return walk(library);
}
