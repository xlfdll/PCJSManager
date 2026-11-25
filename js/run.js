/**
 * Emulator host (run.html). Reads a configuration from the URL hash, builds the machine XML,
 * and hands it to PCjs. Runs inside the manager's iframe or in its own tab.
 *
 *   run.html#config=<base64url(JSON configuration)>
 */

import { loadCatalog, pcjsPath } from "./catalog.js";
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
    const machine = await buildMachine(catalog, config, { resolveLocal: localImageURL });
    if (machine.warnings.length) showNotice(machine.warnings.join("\n"));

    window.embedPCx86("machine", machine.xml, pcjsPath(catalog.runtime.xsl), JSON.stringify(machine.parms));
    post("started", { title: machine.title, warnings: machine.warnings });
}

window.addEventListener("hashchange", () => location.reload());

start().catch(error => fail(error.message || String(error)));
