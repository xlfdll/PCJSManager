/**
 * PCjs Manager machine packages (.pcjsmachine): a complete custom machine in one file, for moving it to another
 * browser or PC.
 *
 * A package is a ZIP archive:
 *   machine.json    { format: "pcjsmanager-machine", version: 1, exported, machine: {name, machine, settings} }
 *   disks/C.img     hard disk images (or .json for PCjs-format images), one per hard disk drive
 *
 * Hard disks are always embedded, whatever their source (an image stored in this browser, the local
 * disk mirror, pcjs.org or a URL); blank drives stay blank. Floppies are not included: library and
 * URL floppies stay references, and floppy images stored in this browser are left out. So is a CD-ROM
 * image stored in this browser (a PCjs CD-ROM stays a reference).
 */

import { createConfig, newId, HARD_DRIVE_LETTERS } from "./settings.js";
import { getLocalImage, addLocalImage } from "./disks.js";
import { loadLocalDisks, localDiskPath } from "./localdisks.js";
import { writeZip, readZip } from "./zip.js";

export const PACKAGE_FORMAT = "pcjsmanager-machine";
export const PACKAGE_VERSION = 1;
export const PACKAGE_EXTENSION = ".pcjsmachine";

// Packages exported before the rename from XDPCJS still import.
const LEGACY_PACKAGE_FORMAT = "xdpcjs-machine";
const LEGACY_PACKAGE_EXTENSION = ".xdpcjs";

/** The pcjs.org URL PCjs itself would use for a PCjs disk path (e.g. "/harddisks/pcx86/..."). */
function remoteDiskURL(path) {
    const match = /^\/(?:disks\/)?([a-z0-9-]+)\/(.*)$/.exec(path);
    return match ? `https://${match[1]}.pcjs.org/${match[2]}` : path;
}

function imageExtension(name) {
    const match = /\.(json|img|ima|dsk|flp|vfd)$/i.exec(name || "");
    return match ? match[1].toLowerCase() : "img";
}

async function fetchBlob(url) {
    const response = await fetch(url, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.blob();
}

/** Returns {blob, fileName} for a hard disk's media. */
async function hardDiskData(media, runtime) {
    if (media.type === "local") {
        const record = await getLocalImage(media.id);
        if (!record) throw new Error(`the image "${media.name}" is no longer stored in this browser`);
        return { blob: record.blob, fileName: record.name };
    }
    if (media.type === "library") {
        const local = await loadLocalDisks(runtime);
        const mapped = localDiskPath(media.path, local);
        const url = mapped !== media.path ? mapped : remoteDiskURL(media.path);
        return { blob: await fetchBlob(url), fileName: media.path.split("/").pop() };
    }
    if (media.type === "url") {
        return { blob: await fetchBlob(media.url), fileName: decodeURIComponent(media.url.split(/[?#]/)[0].split("/").pop() || "disk.img") };
    }
    throw new Error("unknown disk source");
}

/**
 * Builds a package for a saved configuration.
 * @param {(message: string) => void} [progress]
 * @returns {Promise<{blob: Blob, notes: string[]}>}
 */
export async function buildPackage(config, runtime, progress = () => {}) {
    const settings = JSON.parse(JSON.stringify(config.settings));
    const notes = [];
    const entries = [];

    for (const [letter, media] of Object.entries(settings.media || {})) {
        if (media?.type === "local") {
            settings.media[letter] = { type: "none" };
            notes.push(`Floppy ${letter}: ("${media.name}") is stored in this browser and was left out.`);
        }
    }
    if (settings.cdrom?.media?.type === "local") {
        notes.push(`The CD-ROM image "${settings.cdrom.media.name}" is stored in this browser and was left out.`);
        settings.cdrom.media = { type: "none" };
    }

    for (let i = 0; i < (settings.hardDisks || []).length; i++) {
        const disk = settings.hardDisks[i];
        const letter = HARD_DRIVE_LETTERS[i];
        if (!disk.media || disk.media.type === "none") continue;
        progress(`Packing hard disk ${letter}:…`);
        let data;
        try {
            data = await hardDiskData(disk.media, runtime);
        } catch (error) {
            throw new Error(`Hard disk ${letter}: could not be read (${error.message}).`);
        }
        const file = `disks/${letter}.${imageExtension(data.fileName)}`;
        entries.push({ name: file, data: data.blob });
        disk.media = { type: "package", file, name: disk.media.name || data.fileName };
    }

    const manifest = {
        format: PACKAGE_FORMAT,
        version: PACKAGE_VERSION,
        exported: new Date().toISOString(),
        generator: "PCjs Manager",
        machine: { name: config.name, machine: config.machine, settings },
        notes
    };
    progress("Compressing…");
    const blob = await writeZip([{ name: "machine.json", data: JSON.stringify(manifest, null, 2) }, ...entries]);
    return { blob, notes };
}

/** True if a File looks like a machine package (by name or ZIP signature). */
export async function isPackageFile(file) {
    const name = file.name.toLowerCase();
    if (name.endsWith(PACKAGE_EXTENSION) || name.endsWith(LEGACY_PACKAGE_EXTENSION)) return true;
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    return head[0] === 0x50 && head[1] === 0x4B && head[2] === 0x03 && head[3] === 0x04;
}

/**
 * Imports a package: stores its hard disks in this browser and returns a new configuration (not yet
 * saved; the caller names and stores it).
 */
export async function importPackage(file, catalog, progress = () => {}) {
    const entries = await readZip(file);
    const manifestEntry = entries.get("machine.json");
    if (!manifestEntry) throw new Error("This file is not a PCjs Manager machine package.");
    const manifest = JSON.parse(new TextDecoder().decode(await manifestEntry()));
    if (manifest.format !== PACKAGE_FORMAT && manifest.format !== LEGACY_PACKAGE_FORMAT) throw new Error("This file is not a PCjs Manager machine package.");
    if (manifest.version > PACKAGE_VERSION) throw new Error("This package was made by a newer PCjs Manager; update this site first.");
    const machine = manifest.machine || {};
    const def = catalog.machineById.get(machine.machine);
    if (!def) throw new Error(`This site has no machine type "${machine.machine}".`);

    const id = newId();
    const settings = machine.settings || {};
    for (let i = 0; i < (settings.hardDisks || []).length; i++) {
        const disk = settings.hardDisks[i];
        const letter = HARD_DRIVE_LETTERS[i];
        if (disk.media?.type !== "package") continue;
        const entry = entries.get(disk.media.file);
        if (!entry) throw new Error(`The package is missing ${disk.media.file}.`);
        progress(`Storing hard disk ${letter}: in this browser…`);
        const data = await entry();
        const name = `${machine.name || def.name} - ${letter}.${imageExtension(disk.media.file)}`;
        const record = await addLocalImage(new File([data], name), { machine: id, drive: letter });
        disk.media = { type: "local", id: record.id, name: record.name };
    }

    const config = createConfig(def, machine.name || def.name, settings);
    config.id = id;
    return config;
}
