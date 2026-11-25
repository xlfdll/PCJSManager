/**
 * Disk images: the PCjs diskette library (diskettes.json) and local images stored in IndexedDB.
 */

import { fetchJSON, pcjsPath } from "./catalog.js";

/* ---------- PCjs diskette library ---------- */

/**
 * Port of PCjs JSONLib.parseDiskettes(): flattens diskettes.json into [{name, path, format, title}].
 * Paths keep PCjs's server prefixes (e.g. "/disks/diskettes/..."); the emulator maps them to
 * https://diskettes.pcjs.org/ and friends.
 */
function parseDiskettes(list, library, propPath, server) {
    for (const category in library) {
        if (category[0] === "@") {
            if (category === "@server") server = library[category];
            continue;
        }
        const group = library[category];
        if (!group || typeof group !== "object") continue;
        if (group["@products"]) {
            parseDiskettes(list, group["@products"], propPath + "/" + category, server);
            continue;
        }
        const versions = group["@versions"];
        if (versions) {
            if (group["@server"]) server = group["@server"];
            for (const version in versions) {
                const release = versions[version];
                const media = release["@media"];
                if (!media) continue;
                media.forEach((item, i) => {
                    if (!item["@diskette"]) return;
                    if (item["@localonly"]) return;
                    let name = item["@title"];
                    if (!name) {
                        name = release["@title"];
                        if (!name) {
                            name = group["@title"];
                            if (version) name += " " + version;
                        }
                        if (media.length > 1) name += ` (Disk ${i + 1})`;
                    }
                    const path = item["@link"] || (server + propPath + "/" + category + "/" + (version ? version + "/" : "") + item["@diskette"]);
                    list.push({
                        name,
                        path,
                        format: item["@format"] || "",
                        title: release["@title"] || group["@title"] || ""
                    });
                });
            }
            continue;
        }
        parseDiskettes(list, group, propPath + "/" + category, group["@server"] || server);
    }
}

let libraryPromise = null;

/** Loads and flattens the PCjs diskette library (cached). */
export function loadLibrary(runtime) {
    if (!libraryPromise) {
        libraryPromise = fetchJSON(pcjsPath(runtime.diskettes)).then(library => {
            const list = [];
            parseDiskettes(list, library, "/pcx86", runtime.diskServer || "");
            list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            return list;
        });
        libraryPromise.catch(() => { libraryPromise = null; });
    }
    return libraryPromise;
}

/** Diskette size in KB from a PCjs "@format" (e.g. "PC360K"), or 0 if unknown. */
export function formatKB(format) {
    const match = /^PC(\d+)K$/i.exec(format || "");
    return match ? +match[1] : 0;
}

/**
 * True if a library diskette fits a floppy drive type ({formats, kb} from the machine definition).
 * Diskettes with an unknown format are always offered.
 */
export function fitsDrive(diskette, driveType) {
    if (!driveType) return true;
    const kb = formatKB(diskette.format);
    if (!kb) return true;
    if (Array.isArray(driveType.formats)) return driveType.formats.includes(diskette.format.toUpperCase());
    return !driveType.kb || kb <= driveType.kb;
}

/* ---------- Local images (IndexedDB) ---------- */

const DB_NAME = "xdpcjs";
const DB_VERSION = 1;
const STORE = "images";

function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore(mode, action) {
    const db = await openDB();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const result = action(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(result.result ?? result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

/** Largest PC floppy image (2.88 MB); larger local images are offered for hard disks only. */
export const MAX_FLOPPY_IMAGE = 2949120;

/** Largest local image accepted. PCjs keeps a whole disk image in memory, so keep this modest. */
export const MAX_LOCAL_IMAGE = 256 * 1024 * 1024;

/** Lists stored images (metadata only). */
export async function listLocalImages() {
    const records = await withStore("readonly", store => store.getAll());
    return (records || [])
        .map(({ id, name, size, added, origin }) => ({ id, name, size, added, origin }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * Stores a File as a local image and returns its metadata.
 * @param {File} file
 * @param {{machine: string, drive: string}} [origin] machine and drive the image belongs to (hard disks
 *        saved from a running machine or imported from a package), so a later save can replace it
 */
export async function addLocalImage(file, origin) {
    if (file.size > MAX_LOCAL_IMAGE) {
        throw new Error(`${file.name} is ${Math.round(file.size / 1024 / 1024)} MB; local images are limited to ${MAX_LOCAL_IMAGE / 1024 / 1024} MB.`);
    }
    const record = {
        id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2),
        name: file.name,
        size: file.size,
        added: new Date().toISOString(),
        blob: file.slice(0, file.size, file.type || "application/octet-stream"),
        origin: origin || null
    };
    await withStore("readwrite", store => store.put(record));
    return { id: record.id, name: record.name, size: record.size, added: record.added, origin: record.origin };
}

export async function getLocalImage(id) {
    return withStore("readonly", store => store.get(id));
}

export async function deleteLocalImage(id) {
    await withStore("readwrite", store => store.delete(id));
}

/**
 * Returns a URL the emulator can load for a stored image. PCjs picks the disk format from the
 * path's extension, so the image name is appended as a fragment (".json" = PCjs JSON image,
 * anything else = raw sector image).
 */
export async function localImageURL(id) {
    const record = await getLocalImage(id);
    if (!record) return null;
    let name = record.name || "disk.img";
    if (!/\.[a-z0-9]+$/i.test(name)) name += ".img";
    return URL.createObjectURL(record.blob) + "#" + encodeURIComponent(name);
}
