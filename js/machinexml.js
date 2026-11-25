/**
 * Builds a self-contained PCjs machine XML document (plus machine parms) from a configuration.
 *
 * PCjs only resolves <component ref="..."> files when it loads a machine XML *file*; inline XML is
 * used as-is. So every referenced component file (video, keyboard, ...) is fetched and inlined here,
 * and all PCjs-native paths are rewritten to point into the local pcjs/ folder.
 */

import { fetchText, pcjsPath, rewritePcjsPaths, findChoice, choiceLabel } from "./catalog.js";
import { normalizeSettings, DRIVE_LETTERS } from "./settings.js";

const MACHINE_ID = "machine";

export function escapeXML(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function attrs(map) {
    return Object.entries(map)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .map(([key, value]) => ` ${key}="${escapeXML(value)}"`)
        .join("");
}

const componentCache = new Map();

/** Fetches a PCjs component XML file and returns its root element markup. */
async function inlineComponent(path) {
    if (!componentCache.has(path)) {
        const promise = fetchText(pcjsPath(path)).then(text => text.replace(/<\?xml[^>]*\?>\s*/g, "").trim());
        promise.catch(() => componentCache.delete(path));
        componentCache.set(path, promise);
    }
    return componentCache.get(path);
}

/* ---------- Machine families ---------- */

/**
 * Converts switch states (true = ON) to a PCjs DIP switch string, where "1" means ON.
 * @param {boolean[]} switches switch [1] first
 */
function switchString(switches) {
    return switches.map(on => on ? "1" : "0").join("");
}

/**
 * Each family returns the <chipset> attributes for a configuration. Families encode
 * model-specific details such as DIP switch layouts.
 */
const FAMILIES = {
    /**
     * IBM PC (5150): SW1 = IPL drive, FPU, motherboard RAM (16-64K), monitor type, drive count;
     * SW2[1-5] = number of 32K blocks of expansion RAM.
     */
    ibm5150(def, settings, video) {
        const ram = settings.ram;
        const lowKB = Math.min(ram, 64);
        const blocks = Math.max(0, Math.round((ram - lowKB) / 32));
        const lowBits = { 16: [true, true], 32: [false, true], 48: [true, false], 64: [false, false] }[lowKB] || [false, false];
        const monitorBits = { none: [true, true], tv: [false, true], color: [true, false], mono: [false, false] }[video?.monitor || "mono"];
        const drives = settings.floppyDrives.length;
        const driveBits = [[true, true], [false, true], [true, false], [false, false]][Math.max(0, drives - 1)];
        const sw1 = switchString([
            !drives,                        // SW1[1]: OFF = IPL from floppy
            settings.fpu === "none",        // SW1[2]: OFF = coprocessor installed
            ...lowBits,                     // SW1[3-4]
            ...monitorBits,                 // SW1[5-6]
            ...driveBits                    // SW1[7-8]
        ]);
        const sw2 = switchString([
            ...[0, 1, 2, 3, 4].map(bit => !(blocks & (1 << bit))),     // SW2[1-5]: OFF = bit set
            false, false, false                                         // SW2[6-8]: unused
        ]);
        return { model: def.chipsetModel, sw1, sw2 };
    }
};

export function familySupported(def) {
    return !!FAMILIES[def.family];
}

/* ---------- Builder ---------- */

/**
 * @param {object} catalog result of loadCatalog()
 * @param {object} config  configuration ({machine, name, settings})
 * @param {object} [options]
 * @param {(id: string) => Promise<string|null>} [options.resolveLocal] returns a loadable URL for a local image
 * @returns {Promise<{xml: string, parms: object, title: string, warnings: string[]}>}
 */
export async function buildMachine(catalog, config, options = {}) {
    const def = catalog.machineById.get(config.machine);
    if (!def) throw new Error(`Unknown machine type "${config.machine}".`);
    const family = FAMILIES[def.family];
    if (!family) throw new Error(`No generator for machine family "${def.family}".`);

    const settings = normalizeSettings(def, config.settings);
    const warnings = [];
    const title = config.name || def.name;
    const out = [];

    out.push(`<machine${attrs({ id: MACHINE_ID, type: "pcx86", border: "1", pos: "center", background: "default" })}>`);
    out.push(`<name pos="center">${escapeXML(title)}</name>`);
    out.push(`<computer${attrs({ id: "computer", name: def.computerName || def.name })}/>`);
    // RAM size follows the DIP switches (set by the family), as on the real machine.
    out.push(`<ram id="ramLow" addr="0x00000"/>`);

    // ROMs from every selected choice that carries them (BIOS, BASIC, ...).
    for (const key of Object.keys(def.options)) {
        const choice = findChoice(def, key, settings[key]);
        for (const rom of choice?.roms || []) {
            out.push(`<rom${attrs({ id: rom.id, addr: rom.addr, size: rom.size, alias: rom.alias, file: rom.file })}/>`);
        }
    }

    const video = findChoice(def, "video", settings.video);
    if (video?.ref) out.push(await inlineComponent(video.ref));

    out.push(`<fdc${attrs({
        id: "fdcNEC",
        diskettes: catalog.runtime.diskettes,
        server: catalog.runtime.diskServer,
        sortBy: "name",
        pos: "left",
        padLeft: "8px",
        padBottom: "8px"
    })}>`,
    `<control type="list" binding="listDrives"/>`,
    `<control type="list" binding="listDisks"></control>`,
    `<control type="button" binding="loadDisk">Load</control>`,
    `<control type="button" binding="saveDisk" padRight="8px">Save</control>`,
    `<control type="description" binding="descDisk" padRight="8px"/>`,
    `<control type="file" binding="mountDisk"/>`,
    `</fdc>`);

    const cpu = findChoice(def, "cpu", settings.cpu) || {};
    out.push(`<cpu${attrs({
        id: cpu.id || "cpu",
        model: cpu.model,
        multiplier: settings.speed && settings.speed !== 1 ? settings.speed : undefined,
        autoStart: settings.autoStart ? undefined : "false",
        pos: "left",
        padLeft: "8px",
        padBottom: "8px"
    })}>`,
    `<control type="button" binding="run">Run</control>`,
    `<control type="button" binding="reset">Reset</control>`,
    `<control type="button" binding="setSpeed">Speed</control>`,
    `</cpu>`);

    const fpu = findChoice(def, "fpu", settings.fpu);
    if (fpu && fpu.model) out.push(`<fpu${attrs({ id: fpu.id || "fpu", model: fpu.model })}/>`);

    const keyboard = findChoice(def, "keyboard", settings.keyboard);
    if (keyboard?.ref) out.push(await inlineComponent(keyboard.ref));

    out.push(`<chipset${attrs({ id: "chipset", ...family(def, settings, video), sound: settings.sound ? "true" : "false" })}/>`);

    for (const port of def.options.serial?.ports || []) {
        if (settings.serial[port.value]) out.push(`<serial${attrs({ id: port.value, adapter: port.adapter })}/>`);
    }
    for (const port of def.options.parallel?.ports || []) {
        if (settings.parallel[port.value]) out.push(`<parallel${attrs({ id: port.value, adapter: port.adapter })}/>`);
    }
    if (settings.mouse && settings.mouse !== "none") out.push(`<mouse${attrs({ serial: settings.mouse })}/>`);

    out.push(`</machine>`);

    // Machine parms (evaluated by PCjs as a JavaScript object literal).
    const parms = {};
    const floppyTypes = def.options.floppyType?.choices || [];
    parms.floppyDrives = settings.floppyDrives.map(type => ({ heads: floppyTypes.find(t => t.value === type)?.heads || 2 }));

    const autoMount = {};
    for (let i = 0; i < settings.floppyDrives.length; i++) {
        const letter = DRIVE_LETTERS[i];
        const media = settings.media[letter];
        if (!media || media.type === "none") continue;
        if (media.type === "library") {
            autoMount[letter] = media.path ? { name: media.name, path: media.path } : { name: media.name };
        } else if (media.type === "url") {
            autoMount[letter] = { path: media.url };
        } else if (media.type === "local") {
            const url = options.resolveLocal ? await options.resolveLocal(media.id) : null;
            if (url) autoMount[letter] = { name: media.name, path: url };
            else warnings.push(`Local image "${media.name}" for drive ${letter}: is not stored in this browser; the drive will be empty.`);
        }
    }
    if (Object.keys(autoMount).length) parms.autoMount = autoMount;
    if (settings.autoType) parms.autoType = settings.autoType;

    return { xml: rewritePcjsPaths(out.join("\n")), parms, title, warnings };
}

/** Readable description of a configuration, used in the generated XML download. */
export function describeSettings(def, settings) {
    return Object.keys(def.options)
        .filter(key => def.options[key].choices)
        .map(key => `${def.options[key].label || key}: ${choiceLabel(findChoice(def, key, settings[key]) ?? settings[key])}`)
        .join("; ");
}
