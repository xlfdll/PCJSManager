/**
 * Local disk image mirrors (made by scripts/sync-disks.ps1 in <site>/disks).
 *
 * disks/index.json lists the mirrored collections (diskettes, gamedisks, ...) and hard disk images.
 * PCjs-style disk paths for those are mapped to this server:
 *
 *   /disks/<collection>/...   ->  <site>/disks/<collection>/...   (if <collection> is mirrored)
 *   /harddisks/<path>         ->  <site>/disks/harddisks/<path>   (if <path> is mirrored)
 *
 * The disk source preference (Settings) decides how the mirror is used:
 *   auto     mirrored disks load locally, everything else from pcjs.org
 *   online   the mirror is ignored
 *   offline  only mirrored disks are offered or loaded
 */

import { APP_BASE, fetchJSON } from "./catalog.js";
import { getPrefs } from "./prefs.js";

let promise = null;

/**
 * Loads the mirror inventory (cached), ignoring the disk source preference.
 * @returns {Promise<{base: string, collections: Set<string>, harddisks: Set<string>, generated: string, source: string}|null>}
 */
export function loadMirror(runtime) {
    if (!promise) {
        const indexURL = new URL(runtime.localDisks || "disks/index.json", APP_BASE);
        promise = fetchJSON(indexURL)
            .then(index => ({
                base: new URL("./", indexURL).pathname,
                collections: new Set(index.collections || []),
                harddisks: new Set(index.harddisks || []),
                generated: index.generated || "",
                source: index.source || ""
            }))
            .catch(() => null);
    }
    return promise;
}

/**
 * The mirror as the current disk source preference sees it:
 * null when online (or no mirror exists); otherwise the mirror plus `offline: true|false`.
 * In offline mode without a mirror, an empty mirror is returned so that nothing remote is used.
 */
export async function loadLocalDisks(runtime) {
    const { diskSource } = getPrefs();
    if (diskSource === "online") return null;
    const mirror = await loadMirror(runtime);
    if (!mirror) {
        return diskSource === "offline"
            ? { base: new URL("disks/", APP_BASE).pathname, collections: new Set(), harddisks: new Set(), generated: "", source: "", offline: true, missing: true }
            : null;
    }
    return { ...mirror, offline: diskSource === "offline" };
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

/** True if a disk path may be used under the current preference (offline allows mirrored disks only). */
export function isAllowedDisk(path, local) {
    return !local?.offline || isLocalDisk(path, local);
}

/**
 * Returns a copy of the PCjs diskette library whose "@server" entries point at the local mirror for
 * mirrored collections, so disks picked inside a running machine load locally too. In offline mode,
 * groups served from a collection that isn't mirrored are left out.
 */
export function localizeLibrary(library, local) {
    const walk = node => {
        if (Array.isArray(node)) return node.map(walk).filter(item => item !== undefined);
        if (!node || typeof node !== "object") return node;
        const copy = {};
        for (const [key, value] of Object.entries(node)) {
            if (key === "@server" && typeof value === "string") {
                const match = /^\/disks\/([^/]+)$/.exec(value);
                const mirrored = match && local.collections.has(match[1]);
                if (!mirrored && local.offline) return undefined;
                copy[key] = mirrored ? `${local.base}${match[1]}` : value;
            } else {
                const child = walk(value);
                if (child !== undefined) copy[key] = child;
            }
        }
        return copy;
    };
    return walk(library) || {};
}
