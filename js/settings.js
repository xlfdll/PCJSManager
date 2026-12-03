/**
 * Machine configurations: defaults, validation, local storage, import/export.
 *
 * A configuration looks like:
 *   { id, name, machine: "<machine definition id>", settings: {...}, created, modified }
 *
 * Settings keys:
 *   - one key per "choices" option in the machine definition (bios, cpu, ram, video, ...)
 *   - one object per "ports" option (serial: {com1: true, com2: false}, ...)
 *   - floppyDrives: array of floppyType values, one per drive (its length is the drive count)
 *   - hardDisks: [{ driveType, media: Media }] (media "none" = blank, unformatted disk)
 *   - cdrom: { enabled, media: Media } (media "none" = no disc), or null when the machine has no ATAPI
 *   - soundCard, soundPort, soundIrq, soundDma: Sound Blaster (soundCard "none" = PC speaker only)
 *   - media: { A: Media, B: Media }, where Media is one of
 *       { type: "none" }
 *       { type: "library", name, path? }   PCjs diskette library entry
 *       { type: "local", id, name }        image stored in this browser (IndexedDB)
 *       { type: "url", url }               any URL (raw .img or PCjs .json image; needs CORS if remote)
 *   - sound, autoStart (booleans), autoType (string)
 */

import { choiceValue, choiceLabel, findChoice } from "./catalog.js";

export const DRIVE_LETTERS = ["A", "B", "C", "D"];
export const HARD_DRIVE_LETTERS = ["C", "D"];
const STORAGE_KEY = "pcjsmanager.configs.v1";
const FILE_FORMAT = "pcjsmanager-config";
const LEGACY_FILE_FORMAT = "xdpcjs-config";  // configurations exported before the rename from XDPCJS
const FILE_VERSION = 1;

export function newId() {
    return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** Default settings for a machine definition. */
export function defaultSettings(def) {
    const settings = {};
    for (const [key, option] of Object.entries(def.options || {})) {
        if (option.choices) {
            settings[key] = option.default ?? choiceValue(option.choices[0]);
        } else if (option.ports) {
            settings[key] = Object.fromEntries(option.ports.map(port => [port.value, !!port.default]));
        }
    }
    const defaults = clone(def.defaults || {});
    return {
        floppyDrives: [],
        media: {},
        hardDisks: [],
        cdrom: { enabled: false, media: { type: "none" } },
        sound: true,
        autoStart: true,
        rememberFloppies: true,
        debugger: false,
        autoType: "",
        ...settings,
        ...defaults
    };
}

function normalizeMedia(media) {
    if (!media || typeof media !== "object") return { type: "none" };
    switch (media.type) {
    case "library":
        return media.name || media.path ? { type: "library", name: String(media.name || ""), path: String(media.path || "") } : { type: "none" };
    case "local":
        return media.id ? { type: "local", id: String(media.id), name: String(media.name || "") } : { type: "none" };
    case "url":
        return media.url ? { type: "url", url: String(media.url) } : { type: "none" };
    default:
        return { type: "none" };
    }
}

/** Returns a complete, valid copy of the settings for a machine definition. */
export function normalizeSettings(def, input = {}) {
    const base = defaultSettings(def);
    const settings = { ...base, ...clone(input) };

    for (const [key, option] of Object.entries(def.options || {})) {
        if (option.choices) {
            if (!option.choices.some(choice => choiceValue(choice) === settings[key])) settings[key] = base[key];
        } else if (option.ports) {
            const ports = {};
            for (const port of option.ports) {
                const value = settings[key]?.[port.value];
                ports[port.value] = typeof value === "boolean" ? value : !!port.default;
            }
            settings[key] = ports;
        }
    }

    // Memory is limited by the selected BIOS.
    const maxRAM = findChoice(def, "bios", settings.bios)?.maxRAM;
    if (maxRAM && def.options.ram && settings.ram > maxRAM) {
        const allowed = def.options.ram.choices.map(choiceValue).filter(kb => kb <= maxRAM);
        settings.ram = allowed[allowed.length - 1];
    }

    // Floppy drives: 1..maxFloppyDrives drives, each a valid floppyType.
    const types = (def.options.floppyType?.choices || []).map(choiceValue);
    const maxDrives = def.maxFloppyDrives || 0;
    let drives = Array.isArray(settings.floppyDrives) ? settings.floppyDrives : base.floppyDrives;
    drives = drives.slice(0, maxDrives).map(type => types.includes(type) ? type : types[0]);
    if (maxDrives && !drives.length) drives = [types[0]];
    if (def.fixedFloppyDrives) {
        // The drive count is part of the machine's fixed DIP switch settings.
        const count = base.floppyDrives.length || 1;
        while (drives.length < count) drives.push(types[0]);
        drives = drives.slice(0, count);
    }
    settings.floppyDrives = drives;

    const media = {};
    drives.forEach((type, i) => {
        const letter = DRIVE_LETTERS[i];
        media[letter] = normalizeMedia(settings.media?.[letter]);
    });
    settings.media = media;

    // Hard disks: 0..hdc.maxDrives drives, each a valid drive type; media "none" means a blank disk.
    if (def.hdc) {
        const driveTypes = def.hdc.driveTypes.map(t => t.value);
        const disks = Array.isArray(settings.hardDisks) ? settings.hardDisks : base.hardDisks;
        settings.hardDisks = disks.slice(0, def.hdc.maxDrives || 1).map(disk => ({
            driveType: driveTypes.includes(disk?.driveType) ? disk.driveType : driveTypes[0],
            media: normalizeMedia(disk?.media)
        }));
    } else {
        settings.hardDisks = [];
    }

    // CD-ROM drive (AT-class machines with an ATAPI definition only).
    settings.cdrom = def.cdrom
        ? { enabled: !!settings.cdrom?.enabled, media: normalizeMedia(settings.cdrom?.media) }
        : null;

    // A mouse needs its serial port.
    if (settings.mouse && settings.mouse !== "none" && settings.serial && settings.serial[settings.mouse] === false) {
        settings.serial[settings.mouse] = true;
    }

    settings.sound = !!settings.sound;
    settings.autoStart = !!settings.autoStart;
    settings.rememberFloppies = settings.rememberFloppies !== false;
    settings.debugger = !!settings.debugger;
    settings.autoType = typeof settings.autoType === "string" ? settings.autoType : "";
    return settings;
}

/** Creates a new configuration for a machine definition. */
export function createConfig(def, name, settings) {
    const now = new Date().toISOString();
    return {
        id: newId(),
        name: name || def.name,
        machine: def.id,
        settings: normalizeSettings(def, settings || {}),
        created: now,
        modified: now
    };
}

/** Builds the read-only configurations for catalog presets. */
export function presetConfigs(catalog) {
    return catalog.presets
        .filter(preset => catalog.machineById.has(preset.machine))
        .map(preset => {
            const def = catalog.machineById.get(preset.machine);
            return {
                id: preset.id,
                name: preset.name,
                machine: preset.machine,
                settings: normalizeSettings(def, preset.settings || {}),
                preset: true
            };
        });
}

/** One-line hardware summary, e.g. "Intel 8088 · 64 KB · MDA · 2 floppies". */
export function summarize(def, settings) {
    if (!def) return "Unknown machine";
    const parts = [];
    const cpu = findChoice(def, "cpu", settings.cpu);
    if (cpu) parts.push(choiceLabel(cpu));
    if (settings.ram) parts.push(`${settings.ram} KB`);
    const video = findChoice(def, "video", settings.video);
    if (video) {
        const label = choiceLabel(video);
        const short = label.match(/\(([A-Z]{2,4})\)/) || label.match(/\(([^)]+)\)\s*$/);
        parts.push(short ? short[1] : label);
    }
    const drives = settings.floppyDrives?.length || 0;
    if (drives) parts.push(`${drives} floppy drive${drives > 1 ? "s" : ""}`);
    const disks = (settings.hardDisks || []).map(disk => def.hdc?.driveTypes.find(t => t.value === disk.driveType)?.mb).filter(Boolean);
    if (disks.length) parts.push(`${disks.join(" + ")} MB hard disk${disks.length > 1 ? "s" : ""}`);
    if (settings.cdrom?.enabled) parts.push("CD-ROM");
    const sound = findChoice(def, "soundCard", settings.soundCard);
    if (sound?.model) parts.push(choiceLabel(sound).replace(/^Creative /, ""));
    return parts.join(" · ");
}

/* ---------- Local storage ---------- */

export const configStore = {
    list() {
        try {
            const configs = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
            return Array.isArray(configs) ? configs : [];
        } catch {
            return [];
        }
    },
    saveAll(configs) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(configs));
    },
    get(id) {
        return this.list().find(config => config.id === id);
    },
    put(config) {
        const configs = this.list();
        const stored = { ...config, modified: new Date().toISOString() };
        delete stored.preset;
        const index = configs.findIndex(c => c.id === config.id);
        if (index >= 0) configs[index] = stored; else configs.push(stored);
        this.saveAll(configs);
        return stored;
    },
    remove(id) {
        this.saveAll(this.list().filter(config => config.id !== id));
    }
};

/* ---------- Import / export ---------- */

export function exportPayload(configs) {
    return {
        format: FILE_FORMAT,
        version: FILE_VERSION,
        exported: new Date().toISOString(),
        configs: configs.map(config => {
            const copy = clone(config);
            delete copy.preset;
            return copy;
        })
    };
}

/**
 * Parses an exported file (or a bare configuration object) and returns valid configurations,
 * each with a fresh id so imports never overwrite existing machines.
 */
export function parseImport(text, catalog) {
    const data = JSON.parse(text);
    let configs;
    if (data && (data.format === FILE_FORMAT || data.format === LEGACY_FILE_FORMAT) && Array.isArray(data.configs)) configs = data.configs;
    else if (Array.isArray(data)) configs = data;
    else if (data && typeof data === "object" && data.machine) configs = [data];
    else throw new Error("This file is not a PCjs Manager configuration.");

    const imported = [];
    const skipped = [];
    for (const config of configs) {
        const def = catalog.machineById.get(config?.machine);
        if (!def) {
            skipped.push(config?.name || "(unnamed)");
            continue;
        }
        const now = new Date().toISOString();
        imported.push({
            id: newId(),
            name: String(config.name || def.name),
            machine: def.id,
            settings: normalizeSettings(def, config.settings || {}),
            created: config.created || now,
            modified: now
        });
    }
    return { imported, skipped };
}

export function safeFileName(name) {
    return (name || "machine").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim() || "machine";
}
