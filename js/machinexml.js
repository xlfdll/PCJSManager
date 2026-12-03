/**
 * Builds a self-contained PCjs machine XML document (plus machine parms) from a configuration.
 *
 * PCjs only resolves <component ref="..."> files when it loads a machine XML *file*; inline XML is
 * used as-is. So every referenced component file (video, keyboard, ...) is fetched and inlined here,
 * and all PCjs-native paths are rewritten to point into the local pcjs/ folder.
 */

import { fetchText, pcjsPath, rewritePcjsPaths, findChoice, choiceLabel } from "./catalog.js";
import { normalizeSettings, DRIVE_LETTERS, HARD_DRIVE_LETTERS } from "./settings.js";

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

function hex(n) {
    return "0x" + n.toString(16);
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

/** Converts switch states (true = ON) to a PCjs DIP switch string, where "1" means ON. */
function switchString(switches) {
    return switches.map(on => on ? "1" : "0").join("");
}

/** SW1[5-6] monitor type; EGA and VGA report "no monitor" (they have their own switches/BIOS). */
function monitorSwitches(monitor) {
    return { tv: [false, true], color: [true, false], mono: [false, false] }[monitor] || [true, true];
}

/** SW1[7-8] number of floppy drives (1-4). */
function driveSwitches(count) {
    return [[true, true], [false, true], [true, false], [false, false]][Math.max(0, count - 1)];
}

/** SW1[3-4] motherboard memory in banks of `unit` KB (1-4 banks). */
function memorySwitches(kb, unit) {
    return [[true, true], [false, true], [true, false], [false, false]][Math.max(0, Math.min(4, Math.round(kb / unit)) - 1)];
}

/** Chipset monitor value for AT-class CMOS. */
function cmosMonitor(monitor) {
    return monitor || "ega";
}

function floppyKBs(def, settings) {
    const types = def.options.floppyType?.choices || [];
    return settings.floppyDrives.map(type => types.find(t => t.value === type)?.kb || 360);
}

function floppyHeads(def, settings) {
    const types = def.options.floppyType?.choices || [];
    return settings.floppyDrives.map(type => ({ heads: types.find(t => t.value === type)?.heads || 2 }));
}

/**
 * Each family describes what differs between machine generations:
 *   chipset(def, settings, video) -> <chipset> attributes
 *   ram(def, settings)            -> [<ram> attribute maps]
 *   parms(def, settings)          -> extra machine parms
 */
const FAMILIES = {
    /**
     * IBM PC (5150) and close compatibles (COMPAQ Portable): SW1 = IPL drive, FPU, motherboard RAM
     * (16-64K), monitor, drive count; SW2[1-5] = 32K blocks of expansion RAM. RAM size follows SW1/SW2.
     */
    ibm5150: {
        chipset(def, settings, video) {
            const ram = settings.ram;
            const lowKB = Math.min(ram, 64);
            const blocks = Math.max(0, Math.round((ram - lowKB) / 32));
            const drives = settings.floppyDrives.length;
            const sw1 = switchString([
                !drives,                                // SW1[1]: OFF = IPL from floppy
                settings.fpu === "none",                // SW1[2]: OFF = coprocessor installed
                ...memorySwitches(lowKB, 16),           // SW1[3-4]
                ...monitorSwitches(video?.monitor),     // SW1[5-6]
                ...driveSwitches(drives)                // SW1[7-8]
            ]);
            const sw2 = switchString([
                ...[0, 1, 2, 3, 4].map(bit => !(blocks & (1 << bit))),     // SW2[1-5]: OFF = bit set
                false, false, false                                         // SW2[6-8]: unused
            ]);
            return { model: def.chipsetModel, sw1, sw2 };
        },
        ram(def) {
            return [{ id: "ramLow", addr: "0x00000", test: def.ramTest === false ? "false" : undefined }];
        },
        parms(def, settings) {
            return { floppyDrives: floppyHeads(def, settings) };
        }
    },

    /**
     * IBM PC XT (5160): same SW1 layout, but SW1[3-4] counts 64K banks (64-256K) and there is no SW2;
     * memory above 256K comes from the RAM component's size (the BIOS finds it by scanning).
     */
    ibm5160: {
        chipset(def, settings, video) {
            const drives = settings.floppyDrives.length;
            const sw1 = switchString([
                false,                                  // SW1[1]: OFF = normal POST
                settings.fpu === "none",                // SW1[2]: OFF = coprocessor installed
                ...memorySwitches(Math.min(settings.ram, 256), 64),
                ...monitorSwitches(video?.monitor),
                ...driveSwitches(drives)
            ]);
            return { model: def.chipsetModel, sw1 };
        },
        ram(def, settings) {
            return [{ id: "ramLow", addr: "0x00000", size: hex(settings.ram * 1024), test: def.ramTest === false ? "false" : undefined }];
        },
        parms(def, settings) {
            return { floppyDrives: floppyHeads(def, settings) };
        }
    },

    /** IBM PC AT (5170): CMOS instead of switches; conventional memory up to 640K, the rest at 1MB. */
    at: {
        chipset(def, settings, video) {
            return { model: def.chipsetModel, floppies: JSON.stringify(floppyKBs(def, settings)), monitor: cmosMonitor(video?.monitor) };
        },
        ram(def, settings) {
            const low = Math.min(settings.ram, 640);
            const ext = Math.max(0, settings.ram - 640);
            const rams = [{ id: "ramLow", addr: "0x00000", size: hex(low * 1024), test: def.ramTest === false ? "false" : undefined }];
            if (ext) rams.push({ id: "ramExt", addr: "0x100000", size: hex(ext * 1024) });
            return rams;
        },
        parms() {
            return {};
        }
    },

    /**
     * PC compatibles whose DIP switch layouts differ from IBM's (AT&T 6300, Columbia MPC 1600, Zenith Z-150):
     * the switch settings come verbatim from the machine definition (as shipped and tested by PCjs), and
     * conventional memory is set by the RAM component's size.
     */
    fixed: {
        chipset(def) {
            return { model: def.chipsetModel, ...(def.switches || {}) };
        },
        ram(def, settings) {
            return [{ id: "ramLow", addr: "0x00000", size: hex(settings.ram * 1024), test: def.ramTest === false ? "false" : undefined }];
        },
        parms(def, settings) {
            return { floppyDrives: floppyHeads(def, settings) };
        }
    },

    /**
     * COMPAQ DeskPro 386: AT-style CMOS; the first 1MB is split into 640K conventional memory and 384K
     * of COMPAQ memory at 0xFA0000; anything beyond is extended memory at 1MB.
     */
    deskpro386: {
        chipset(def, settings, video) {
            return FAMILIES.at.chipset(def, settings, video);
        },
        ram(def, settings) {
            const ext = Math.max(0, settings.ram - 1024);
            const rams = [
                { id: "ramLow", addr: "0x00000", size: "0xa0000", test: def.ramTest === false ? "false" : undefined },
                { id: "ramCPQ", addr: "0xfa0000", size: "0x60000" }
            ];
            if (ext) rams.push({ id: "ramExt", addr: "0x100000", size: hex(ext * 1024) });
            return rams;
        },
        parms() {
            return {};
        }
    }
};

export function familySupported(def) {
    return !!FAMILIES[def.family];
}

/* ---------- Builder ---------- */

/** Applies options.mapDiskPath (e.g. to a local mirror) to a PCjs disk path. */
function mapDisk(path, options) {
    return options.mapDiskPath ? options.mapDiskPath(path) : path;
}

async function mediaPath(media, options, warnings, label) {
    if (!media) return null;
    if (media.type === "library") return media.path ? mapDisk(media.path, options) : null;
    if (media.type === "url") return media.url;
    if (media.type === "local") {
        const url = options.resolveLocal ? await options.resolveLocal(media.id) : null;
        if (!url) warnings.push(`Local image "${media.name}" for ${label} is not stored in this browser; it will be empty.`);
        return url;
    }
    return null;
}

/**
 * @param {object} catalog result of loadCatalog()
 * @param {object} config  configuration ({machine, name, settings})
 * @param {object} [options]
 * @param {(id: string) => Promise<string|null>} [options.resolveLocal] returns a loadable URL for a local image
 * @param {(id: string) => Promise<string|null>} [options.resolveLocalDisc] returns the PCjs disc path for a
 *        CD-ROM image stored in this browser
 * @param {(path: string) => string} [options.mapDiskPath] maps PCjs disk paths (e.g. to a local mirror)
 * @param {string} [options.diskettesURL] replaces the PCjs diskette library URL (e.g. a localized copy)
 * @param {string} [options.diskServer] replaces the default diskette server path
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
    out.push(`<computer${attrs({ id: "computer", name: def.computerName || def.name, buswidth: def.busWidth })}/>`);

    const cpu = findChoice(def, "cpu", settings.cpu) || {};
    // On 80286/80386 machines the CPU comes before RAM, as in PCjs's own configurations.
    const cpuXML = [
        `<cpu${attrs({
            id: cpu.id || "cpu",
            model: cpu.model,
            cycles: cpu.cycles,
            multiplier: settings.speed && settings.speed !== 1 ? settings.speed : undefined,
            // With a debugger, PCjs waits for Run unless told otherwise, so auto-start is explicit then.
            autoStart: settings.autoStart ? (settings.debugger ? "true" : undefined) : "false",
            pos: "left",
            padLeft: "8px",
            padBottom: "8px"
        })}>`,
        `<control type="button" binding="run">Run</control>`,
        `<control type="button" binding="reset">Reset</control>`,
        `<control type="button" binding="setSpeed">Speed</control>`,
        `</cpu>`
    ];

    // Family RAM layout, plus any machine-specific extra RAM (e.g. the Z-150's BIOS scratchpad).
    for (const ram of [...family.ram(def, settings), ...(def.extraRam || [])]) out.push(`<ram${attrs(ram)}/>`);

    // ROMs from every selected choice that carries them (BIOS, BASIC, ...), plus the hard disk controller's.
    const hardDisks = def.hdc ? settings.hardDisks : [];
    if (hardDisks.length && def.hdc.rom) {
        const rom = def.hdc.rom;
        out.push(`<rom${attrs({ id: rom.id, addr: rom.addr, size: rom.size, file: rom.file })}/>`);
    }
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
        diskettes: options.diskettesURL || catalog.runtime.diskettes,
        server: options.diskServer || catalog.runtime.diskServer,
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

    if (hardDisks.length) {
        const drives = [];
        for (let i = 0; i < hardDisks.length; i++) {
            const disk = hardDisks[i];
            const type = def.hdc.driveTypes.find(t => t.value === disk.driveType);
            const drive = { name: `${type?.mb || "?"}Mb Hard Disk ${HARD_DRIVE_LETTERS[i]}:`, type: disk.driveType };
            const path = await mediaPath(disk.media, options, warnings, `hard disk ${HARD_DRIVE_LETTERS[i]}:`);
            if (path) drive.path = path;
            drives.push(drive);
        }
        out.push(`<hdc${attrs({ id: def.hdc.id || "hdc", type: def.hdc.type, drives: JSON.stringify(drives), pos: "left", padLeft: "8px", padBottom: "8px" })}>`);
        hardDisks.forEach((disk, i) => out.push(`<control type="button" binding="saveHD${i}" padRight="8px">Save ${HARD_DRIVE_LETTERS[i]}:</control>`));
        out.push(`</hdc>`);
    }

    // ATAPI CD-ROM drive: a second (ATAPI) controller next to the AT hard disk controller, as in PCjs's
    // own CD-ROM machine. DOS needs a CD-ROM driver and MSCDEX on its boot disk to use it.
    if (def.cdrom && settings.cdrom?.enabled) {
        const drive = { name: "CD-ROM", type: 0 };
        const media = settings.cdrom.media;
        let path;
        if (media?.type === "local") {
            // A CD-ROM image stored in this browser, served piece by piece (see localdisc.js).
            path = options.resolveLocalDisc ? await options.resolveLocalDisc(media.id) : null;
            if (!path) warnings.push(`CD-ROM image "${media.name}" is not stored in this browser; the CD-ROM drive will be empty.`);
        } else {
            path = await mediaPath(media, options, warnings, "the CD-ROM drive");
        }
        if (path) drive.path = path;
        out.push(`<hdc${attrs({ id: def.cdrom.id || "cdrom", type: def.cdrom.type || "ATAPI", drives: JSON.stringify([drive]) })}/>`);
    }

    out.push(...cpuXML);

    const fpu = findChoice(def, "fpu", settings.fpu);
    if (fpu && fpu.model) out.push(`<fpu${attrs({ id: fpu.id || "fpu", model: fpu.model })}/>`);

    // Debugger: PCjs's debugger component plus its console panel (command line, output, registers matching
    // the CPU, Run/Step). It only works with the uncompiled PCjs build, which run.html loads for these machines.
    if (settings.debugger) {
        out.push(`<debugger id="debugger"/>`);
        const panel = catalog.runtime.debugPanels?.[cpu.model] || catalog.runtime.debugPanels?.["8088"];
        if (panel) out.push(await inlineComponent(panel));
    }

    const keyboard = findChoice(def, "keyboard", settings.keyboard);
    if (keyboard?.ref) out.push(await inlineComponent(keyboard.ref));

    out.push(`<chipset${attrs({ id: "chipset", ...family.chipset(def, settings, video), sound: settings.sound ? "true" : "false" })}/>`);

    for (const port of def.options.serial?.ports || []) {
        if (settings.serial[port.value]) out.push(`<serial${attrs({ id: port.value, adapter: port.adapter })}/>`);
    }
    for (const port of def.options.parallel?.ports || []) {
        if (settings.parallel[port.value]) out.push(`<parallel${attrs({ id: port.value, adapter: port.adapter })}/>`);
    }
    if (settings.mouse && settings.mouse !== "none") out.push(`<mouse${attrs({ serial: settings.mouse })}/>`);

    const soundCard = findChoice(def, "soundCard", settings.soundCard);
    if (soundCard?.model) {
        out.push(`<soundblaster${attrs({
            id: "sb",
            model: soundCard.model,
            port: settings.soundPort || "0x220",
            irq: settings.soundIrq ?? 7,
            dma: settings.soundDma ?? 1
        })}/>`);
    }

    out.push(`</machine>`);

    // Machine parms (evaluated by PCjs as a JavaScript object literal).
    const parms = { ...family.parms(def, settings) };
    const autoMount = {};
    for (let i = 0; i < settings.floppyDrives.length; i++) {
        const letter = DRIVE_LETTERS[i];
        const media = settings.media[letter];
        if (!media || media.type === "none") continue;
        if (media.type === "library" && !media.path) {
            autoMount[letter] = { name: media.name };
            continue;
        }
        const path = await mediaPath(media, options, warnings, `drive ${letter}:`);
        if (path) autoMount[letter] = media.name ? { name: media.name, path } : { path };
    }
    if (Object.keys(autoMount).length) parms.autoMount = autoMount;
    if (settings.autoType) parms.autoType = settings.autoType;

    return { xml: rewritePcjsPaths(out.join("\n")), parms, title, warnings };
}

/** Readable description of a configuration. */
export function describeSettings(def, settings) {
    return Object.keys(def.options)
        .filter(key => def.options[key].choices)
        .map(key => `${def.options[key].label || key}: ${choiceLabel(findChoice(def, key, settings[key]) ?? settings[key])}`)
        .join("; ");
}
