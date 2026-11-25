/**
 * Emulator host (run.html). Reads a configuration from the URL hash, builds the machine XML,
 * and hands it to PCjs. Runs inside the manager's iframe or in its own tab.
 *
 *   run.html#config=<base64url(JSON configuration)>
 */

import { loadCatalog, pcjsPath, fetchJSON } from "./catalog.js";
import { loadLocalDisks, localDiskPath, localizeLibrary } from "./localdisks.js";
import { buildMachine } from "./machinexml.js";
import { localImageURL } from "./disks.js";
import { decodeConfig } from "./share.js";

const notice = document.getElementById("notice");

// Inside the manager, the run bar already shows the machine name (see css/run.css).
document.documentElement.classList.toggle("embedded", window.parent !== window);

function showNotice(message, isError = false) {
    notice.textContent = message;
    notice.classList.toggle("error", isError);
    notice.hidden = false;
}

function post(type, detail) {
    if (window.parent !== window) window.parent.postMessage({ source: "xdpcjs-run", type, detail }, location.origin);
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
        fail("No machine configuration was given. Start a machine from the XDPCJS manager.");
        return;
    }
    document.title = `${config.name || "Machine"} - XDPCJS`;

    if (typeof window.embedPCx86 !== "function") {
        fail("PCjs failed to load. Run scripts/sync-pcjs.ps1 and deploy again.");
        return;
    }

    const catalog = await loadCatalog();
    const offlineSkipped = [];
    const options = { resolveLocal: localImageURL, ...await localDiskOptions(catalog.runtime, offlineSkipped) };
    const machine = await buildMachine(catalog, config, options);
    const notes = [...machine.warnings];
    if (offlineSkipped.length) {
        notes.push(`Offline mode: not in the local disk mirror, so not loaded: ${offlineSkipped.join(", ")}.`);
    }
    if (notes.length) showNotice(notes.join("\n"));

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
