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

const DB_NAME = "pcjsmanager";
const DB_VERSION = 1;
const STORE = "images";

const LEGACY_DB_NAME = "xdpcjs";   // database used before the rename from XDPCJS

/** Opens the pre-rename database, or resolves with null if this browser never had one. */
function openLegacyDB() {
    return new Promise(resolve => {
        const request = indexedDB.open(LEGACY_DB_NAME);
        // A new database (version 0) means there was none: abort so it is not created.
        request.onupgradeneeded = event => {
            if (event.oldVersion === 0) request.transaction.abort();
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = event => {
            event.preventDefault();
            resolve(null);
        };
    });
}

/**
 * Copies images from the pre-rename database into the current one, then deletes the old database.
 * Runs once per page load; on failure the old database is kept and the copy is tried again next time
 * (images keep their ids, so nothing is duplicated).
 */
let legacyMigration = null;
function migrateLegacyImages() {
    legacyMigration ??= (async () => {
        try {
            const legacy = await openLegacyDB();
            if (!legacy) return;
            let records = [];
            try {
                if (legacy.objectStoreNames.contains(STORE)) {
                    records = await new Promise((resolve, reject) => {
                        const request = legacy.transaction(STORE, "readonly").objectStore(STORE).getAll();
                        request.onsuccess = () => resolve(request.result || []);
                        request.onerror = () => reject(request.error);
                    });
                }
            } finally {
                legacy.close();
            }
            if (records.length) {
                const db = await openCurrentDB();
                try {
                    await new Promise((resolve, reject) => {
                        const tx = db.transaction(STORE, "readwrite");
                        const store = tx.objectStore(STORE);
                        // add, not put: an image already copied (by an earlier try or another tab) is kept.
                        for (const record of records) {
                            store.add(record).onerror = event => {
                                event.preventDefault();   // a duplicate id must not abort the transaction
                                event.stopPropagation();
                            };
                        }
                        tx.oncomplete = resolve;
                        tx.onerror = () => reject(tx.error);
                        tx.onabort = () => reject(tx.error);
                    });
                } finally {
                    db.close();
                }
            }
            indexedDB.deleteDatabase(LEGACY_DB_NAME);
        } catch (error) {
            console.warn("Could not carry over images saved before the rename from XDPCJS:", error);
        }
    })();
    return legacyMigration;
}

async function openDB() {
    await migrateLegacyImages();
    return openCurrentDB();
}

function openCurrentDB() {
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
            const request = action(tx.objectStore(STORE));
            // request.result is undefined when get() finds nothing; return that, not the request.
            tx.oncomplete = () => resolve(request.result);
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

/**
 * Largest CD-ROM image (.iso) accepted: a 99-minute CD holds about 870 MB. CD-ROM images are read piece by
 * piece while the machine uses them (see localdisc.js), so they are not held in memory.
 */
export const MAX_DISC_IMAGE = 900 * 1024 * 1024;

/** True for a CD-ROM image (by file name). CD-ROM images are offered only for CD-ROM drives. */
export function isDiscImage(name) {
    return /\.iso$/i.test(name || "");
}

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
    const disc = isDiscImage(file.name);
    const limit = disc ? MAX_DISC_IMAGE : MAX_LOCAL_IMAGE;
    if (file.size > limit) {
        throw new Error(`${file.name} is ${Math.round(file.size / 1024 / 1024)} MB; ${disc ? "CD-ROM images" : "local images"} are limited to ${limit / 1024 / 1024} MB.`);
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
