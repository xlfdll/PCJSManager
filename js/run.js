/**
 * Emulator host (run.html). Reads a configuration from the URL hash, builds the machine XML,
 * and hands it to PCjs. Runs inside the manager's iframe or in its own tab.
 *
 *   run.html#config=<base64url(JSON configuration)>
 */

import "./migrate.js";
import "./pcjsfixes.js";
import { loadCatalog, pcjsPath, fetchJSON } from "./catalog.js";
import { loadLocalDisks, localDiskPath, localizeLibrary } from "./localdisks.js";
import { buildMachine } from "./machinexml.js";
import { localImageURL, addLocalImage, getLocalImage, deleteLocalImage, MAX_FLOPPY_IMAGE } from "./disks.js";
import { localDiscPath } from "./localdisc.js";
import { decodeConfig } from "./share.js";
import { configStore, normalizeSettings, HARD_DRIVE_LETTERS, DRIVE_LETTERS } from "./settings.js";
import { mountStatusPanel } from "./status.js";

const notice = document.getElementById("notice");

/* ---------- Save C:/D: keeps the hard disk in this browser ----------
 *
 * PCjs's "Save C:" button encodes the drive as a raw image and starts a download (an <a download>
 * click on a blob URL), then shows an alert. Here that download is redirected: the image is stored in
 * this browser and attached to the saved machine, so the next start continues from it; the notice
 * offers the file as a download too.
 */

let pendingDrive = null;
let swallowAlert = false;

document.addEventListener("click", event => {
    const button = event.target.closest?.("button");
    const match = button && /^Save ([CD]):$/.exec(button.textContent.trim());
    if (match) pendingDrive = match[1];
}, true);

const originalClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
    if (pendingDrive && this.download && this.href.startsWith("blob:")) {
        const letter = pendingDrive;
        pendingDrive = null;
        swallowAlert = true;            // PCjs follows the download with "Check your Downloads folder"
        keepHardDisk(letter, this.href).catch(error => showNotice(`Couldn't keep hard disk ${letter}: ${error.message}`, true));
        return;
    }
    return originalClick.call(this);
};

const originalAlert = window.alert.bind(window);
window.alert = message => {
    if (swallowAlert) { swallowAlert = false; return; }
    originalAlert(message);
};

/* ---------- Remember floppies loaded while running ----------
 *
 * For a saved machine (with "Remember floppies" on), a disk chosen with the drive controls' Load button,
 * or a file mounted with Mount, becomes that drive's startup disk. Library paths are stored in PCjs's
 * own form (/disks/<collection>/...), not as local-mirror paths, so the setting survives mirror changes.
 */

let mirrorBase = null;      // e.g. "/pcjs/disks/" when the in-machine library points at the local mirror

function pcjsDiskPath(path) {
    return mirrorBase && path.startsWith(mirrorBase) ? `/disks/${path.slice(mirrorBase.length)}` : path;
}

function storedMachine() {
    const config = decodeConfig(location.hash);
    const stored = config && configStore.get(config.id);
    return stored && stored.settings.rememberFloppies !== false ? stored : null;
}

async function rememberFloppy(stored, letter, media) {
    if (!(letter in (stored.settings.media || {}))) return;
    const previous = stored.settings.media[letter];
    stored.settings.media[letter] = media;
    configStore.put(stored);
    // An image stored by an earlier Mount on this drive is replaced, not kept around.
    if (previous?.type === "local" && previous.id !== media.id) {
        const old = await getLocalImage(previous.id);
        if (old?.origin?.machine === stored.id && old.origin.drive === letter && old.origin.kind === "floppy") await deleteLocalImage(previous.id);
    }
    const what = media.type === "none" ? "no disk" : `"${media.name}"`;
    post("floppyRemembered", { letter, message: `Drive ${letter}: will start with ${what} next time.` });
}

function fdcDriveLetter(fdc) {
    const drives = fdc.querySelector("select");
    return drives ? DRIVE_LETTERS[+drives.value] || null : null;
}

document.addEventListener("click", event => {
    const button = event.target.closest?.("button");
    const fdc = button?.closest(".pcx86-fdc");
    if (!fdc || button.textContent.trim() !== "Load") return;
    const stored = storedMachine();
    if (!stored) return;
    const disks = fdc.querySelectorAll("select")[1];
    const option = disks?.options[disks.selectedIndex];
    const letter = fdcDriveLetter(fdc);
    if (!option || !letter) return;
    let media;
    if (!option.value) media = { type: "none" };
    else if (option.value.startsWith("blob:")) return;        // a disk mounted from a file; Mount records those
    else if (/^https?:/i.test(option.value)) media = { type: "url", url: option.value };
    else media = { type: "library", name: option.text, path: pcjsDiskPath(option.value) };
    rememberFloppy(stored, letter, media).catch(() => {});
}, true);

document.addEventListener("submit", event => {
    const form = event.target;
    const fdc = form.closest?.(".pcx86-fdc");
    const file = form.querySelector?.("input[type=file]")?.files?.[0];
    if (!fdc || !file || file.size > MAX_FLOPPY_IMAGE) return;
    const stored = storedMachine();
    const letter = fdcDriveLetter(fdc);
    if (!stored || !letter) return;
    addLocalImage(file, { machine: stored.id, drive: letter, kind: "floppy" })
        .then(record => rememberFloppy(stored, letter, { type: "local", id: record.id, name: record.name }))
        .catch(() => {});
}, true);

async function keepHardDisk(letter, blobURL) {
    const config = decodeConfig(location.hash);
    const blob = await (await fetch(blobURL)).blob();
    const stored = config && configStore.get(config.id);
    const machineName = stored?.name || config?.name || "Machine";
    const name = `${machineName} - ${letter}.img`;
    const index = HARD_DRIVE_LETTERS.indexOf(letter);
    const record = await addLocalImage(new File([blob], name), stored ? { machine: stored.id, drive: letter } : null);

    let message;
    if (stored && stored.settings.hardDisks?.[index]) {
        // Replace the image from this drive's previous save, then attach the new one.
        const previous = stored.settings.hardDisks[index].media;
        stored.settings.hardDisks[index].media = { type: "local", id: record.id, name: record.name };
        configStore.put(stored);
        if (previous?.type === "local" && previous.id !== record.id) {
            const old = await getLocalImage(previous.id);
            if (old?.origin?.machine === stored.id && old.origin.drive === letter) await deleteLocalImage(previous.id);
        }
        message = `Saved hard disk ${letter}: in this browser. "${machineName}" will start with it next time.`;
    } else {
        message = `Saved hard disk ${letter}: in this browser as "${name}" (Local images). Save this machine to My machines and choose that image for drive ${letter}: to use it.`;
    }
    notice.replaceChildren(message, " ",
        Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name, textContent: "Download a copy" }));
    notice.classList.remove("error");
    notice.hidden = false;
    setTimeout(() => { notice.hidden = true; }, 15000);
    post("diskSaved", { letter, message });
}

// Inside the manager, the run bar already shows the machine name (see css/run.css).
document.documentElement.classList.toggle("embedded", window.parent !== window);

function showNotice(message, isError = false) {
    notice.textContent = message;
    notice.classList.toggle("error", isError);
    notice.hidden = false;
}

function post(type, detail) {
    if (window.parent !== window) window.parent.postMessage({ source: "pcjsmanager-run", type, detail }, location.origin);
}

function fail(message) {
    const placeholder = document.getElementById("machine");
    if (placeholder) placeholder.innerHTML = "";
    showNotice(message, true);
    post("error", message);
}

async function start() {
    const config = decodeConfig(location.hash);
    if (!config) {
        fail("No machine configuration was given. Start a machine from PCjs Manager.");
        return;
    }
    document.title = `${config.name || "Machine"} - PCjs Manager`;

    if (typeof window.embedPCx86 !== "function") {
        fail("PCjs failed to load. Run scripts/sync-pcjs.ps1 and deploy again.");
        return;
    }

    const catalog = await loadCatalog();
    const offlineSkipped = [];
    const options = { resolveLocal: localImageURL, resolveLocalDisc: localDiscPath, ...await localDiskOptions(catalog.runtime, offlineSkipped) };
    const machine = await buildMachine(catalog, config, options);
    const notes = [...machine.warnings];
    if (offlineSkipped.length) {
        notes.push(`Offline mode: not in the local disk mirror, so not loaded: ${offlineSkipped.join(", ")}.`);
    }
    if (notes.length) showNotice(notes.join("\n"));

    const def = catalog.machineById.get(config.machine);
    const settings = normalizeSettings(def, config.settings);
    mountStatusPanel(document.getElementById("stage"), {
        floppies: settings.floppyDrives.length,
        hardDisks: def.hdc ? settings.hardDisks.length : 0,
        cdrom: !!(def.cdrom && settings.cdrom?.enabled)
    });
    window.embedPCx86("machine", machine.xml, pcjsPath(catalog.runtime.xsl), JSON.stringify(machine.parms));
    post("started", { title: machine.title, warnings: machine.warnings });
}

/**
 * Applies the disk source preference (Settings) using the site's local disk mirror (disks/index.json):
 * mirrored disks load from this server, and PCjs gets a copy of its diskette library whose servers point
 * at the mirror, so disks picked inside the running machine load locally too. In offline mode, disks
 * that are not mirrored are skipped (and listed in `skipped`) and left out of that library.
 */
async function localDiskOptions(runtime, skipped) {
    const local = await loadLocalDisks(runtime);
    if (!local) return {};
    mirrorBase = local.base;
    const options = {
        mapDiskPath: path => {
            const mapped = localDiskPath(path, local);
            if (local.offline && mapped === path) {
                skipped.push(path.split("/").pop());
                return null;
            }
            return mapped;
        }
    };
    // The FDC's default server ("/disks/diskettes") is used for library entries without their own.
    const server = `${runtime.diskServer || ""}/`;
    const localServer = localDiskPath(server, local);
    if (localServer !== server) options.diskServer = localServer.slice(0, -1);
    if (local.collections.size || local.offline) {
        try {
            const library = localizeLibrary(await fetchJSON(pcjsPath(runtime.diskettes)), local);
            options.diskettesURL = URL.createObjectURL(new Blob([JSON.stringify(library)], { type: "application/json" }));
        } catch {
            // Keep the original library (disks then load from pcjs.org).
        }
    }
    return options;
}

window.addEventListener("hashchange", () => location.reload());

start().catch(error => fail(error.message || String(error)));
