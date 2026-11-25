/**
 * Catalog loading and path helpers.
 *
 * Machine definitions (defs/machines/*.json) refer to PCjs files with PCjs-native absolute paths
 * ("/machines/pcx86/..."), exactly as they appear in the PCjs repository. At run time those paths are
 * mapped onto the local pcjs/ folder, so the app works from any IIS virtual directory.
 */

/** Folder that holds index.html / run.html (e.g. "/pcjs/"). */
export const APP_BASE = new URL("./", document.baseURI);

/** Folder that holds the synced PCjs files. */
export const PCJS_BASE = new URL("pcjs/", APP_BASE);

/** Maps a PCjs-native path ("/machines/...") to a server-absolute path under pcjs/. */
export function pcjsPath(path) {
    return new URL(path.replace(/^\/+/, ""), PCJS_BASE).pathname;
}

/** Rewrites every attribute value that starts with /machines/ or /assets/ to point into pcjs/. */
export function rewritePcjsPaths(xml) {
    return xml.replace(/(=\s*["'])\/(machines|assets)\//g, (m, prefix, dir) => prefix + pcjsPath("/" + dir + "/"));
}

export async function fetchText(url) {
    const response = await fetch(url, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Unable to load ${url} (HTTP ${response.status})`);
    return response.text();
}

export async function fetchJSON(url) {
    return JSON.parse(await fetchText(url));
}

let catalogPromise = null;

/**
 * Loads defs/catalog.json and every machine definition it lists.
 * @returns {Promise<{runtime: object, presets: object[], machines: object[], machineById: Map<string, object>}>}
 */
export function loadCatalog() {
    if (!catalogPromise) {
        catalogPromise = (async () => {
            const catalogURL = new URL("defs/catalog.json", APP_BASE);
            const catalog = await fetchJSON(catalogURL);
            const machines = await Promise.all(catalog.machines.map(path => fetchJSON(new URL(path, catalogURL))));
            return {
                runtime: catalog.runtime,
                presets: catalog.presets || [],
                machines,
                machineById: new Map(machines.map(machine => [machine.id, machine]))
            };
        })();
        catalogPromise.catch(() => { catalogPromise = null; });
    }
    return catalogPromise;
}

/** Choices may be plain values (e.g. RAM sizes) or objects with a "value" property. */
export function choiceValue(choice) {
    return (choice !== null && typeof choice === "object") ? choice.value : choice;
}

export function choiceLabel(choice) {
    return (choice !== null && typeof choice === "object") ? (choice.label ?? String(choice.value)) : String(choice);
}

/** Returns the selected choice object (or plain value) of an option, or undefined. */
export function findChoice(def, key, value) {
    const option = def.options?.[key];
    return option?.choices?.find(choice => choiceValue(choice) === value);
}
