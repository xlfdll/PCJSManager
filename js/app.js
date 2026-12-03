/**
 * PCjs Manager (index.html): machine list, settings, disk images, import/export, and launching.
 */

import "./migrate.js";
import { loadCatalog, choiceValue, choiceLabel, findChoice } from "./catalog.js";
import {
    DRIVE_LETTERS, HARD_DRIVE_LETTERS, configStore, createConfig, presetConfigs, normalizeSettings, defaultSettings,
    summarize, exportPayload, parseImport, safeFileName
} from "./settings.js";
import {
    loadLibrary, fitsDrive, listLocalImages, addLocalImage, deleteLocalImage, getLocalImage, isDiscImage, MAX_FLOPPY_IMAGE, MAX_DISC_IMAGE
} from "./disks.js";
import { buildPackage, importPackage, isPackageFile, PACKAGE_EXTENSION } from "./package.js";
import { buildMachine, familySupported } from "./machinexml.js";
import { encodeConfig } from "./share.js";
import { openFiles, saveFile } from "./files.js";
import { loadLocalDisks, loadMirror, isLocalDisk, isAllowedDisk } from "./localdisks.js";
import { getPrefs, setPrefs, DISK_SOURCES } from "./prefs.js";

const SELECTED_KEY = "pcjsmanager.selected";
const LIBRARY_LIMIT = 250;

/** Settings tabs and the option keys they show. Options not listed here appear on the Machine tab. */
const TABS = [
    { id: "machine", label: "Machine", keys: ["bios", "basic", "cpu", "speed", "fpu", "ram"] },
    { id: "display", label: "Display", keys: ["video"] },
    { id: "input", label: "Input", keys: ["keyboard", "mouse"] },
    { id: "storage", label: "Storage", keys: ["floppyType"] },
    { id: "sound", label: "Sound", keys: ["soundCard", "soundPort", "soundIrq", "soundDma"] },
    { id: "ports", label: "Ports", keys: ["serial", "parallel"] },
    { id: "options", label: "Options", keys: [] }
];

const state = {
    catalog: null,
    presets: [],
    selectedId: null,
    tab: "machine",
    localImages: [],
    library: null,
    dialogDrive: null,
    dialogTab: "library",
    running: null,          // { id, url, config } of the machine in the Screen tab
    trying: null,           // a default machine being tried (shown in the list until stopped or saved)
    prevSelectedId: null,   // selection to return to when a tried machine stops
    draft: null             // unapplied edits of the selected machine: { id, name, machine, settings }
};

const $ = id => document.getElementById(id);

/** Phones: auto-focusing a text field would pop up the on-screen keyboard, so only do it with a mouse. */
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
const narrowScreen = window.matchMedia("(max-width: 760px)");

function focusIfDesktop(element) {
    if (finePointer.matches) element.focus();
}

/** Small DOM builder: h("div", {class: "x", onclick}, child, ...). */
function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key === "class") el.className = value;
        else if (key === "dataset") Object.assign(el.dataset, value);
        else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
        else if (key in el && typeof value !== "string") el[key] = value;
        else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
}

function toast(message, kind = "info") {
    const item = h("div", { class: `toast ${kind}`, role: kind === "error" ? "alert" : "status" }, message);
    $("toasts").append(item);
    setTimeout(() => item.classList.add("leaving"), kind === "error" ? 7000 : 3500);
    setTimeout(() => item.remove(), kind === "error" ? 7400 : 3900);
}

function formatSize(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/* ---------- Configurations ---------- */

function savedConfigs() {
    return configStore.list().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** The selected machine as saved (or the default being tried). */
function storedConfig() {
    if (state.trying && state.trying.id === state.selectedId) return state.trying;
    return configStore.get(state.selectedId) || null;
}

/**
 * The selected machine as shown in its settings: the saved configuration with any unapplied edits
 * (state.draft) on top. Edits are only saved by Apply.
 */
function currentConfig() {
    const stored = storedConfig();
    if (stored && state.draft?.id === stored.id) {
        return { ...stored, name: state.draft.name, machine: state.draft.machine, settings: state.draft.settings };
    }
    return stored;
}

/** True if the machine has edits that are not applied yet. */
function isDirty(id = state.selectedId) {
    const draft = state.draft;
    if (!draft || draft.id !== id) return false;
    const stored = configStore.get(id);
    return !stored || draft.name !== stored.name || draft.machine !== stored.machine
        || JSON.stringify(draft.settings) !== JSON.stringify(stored.settings);
}

/** Changes the draft of the selected machine (never the saved configuration). */
function editDraft(mutate) {
    const config = currentConfig();
    // Settings are locked while the machine runs, and defaults being tried are never edited.
    if (!config || config.preset || isRunning(config)) return;
    const draft = { id: config.id, name: config.name, machine: config.machine, settings: JSON.parse(JSON.stringify(config.settings)) };
    mutate(draft);
    state.draft = draft;
    if (!isDirty(config.id)) state.draft = null;     // edited back to the saved state
    render();
}

function applyDraft() {
    const draft = state.draft;
    const stored = draft && configStore.get(draft.id);
    if (!stored) return;
    configStore.put({ ...stored, name: draft.name, machine: draft.machine, settings: draft.settings });
    state.draft = null;
    render();
    toast(`Applied changes to "${draft.name}".`);
}

function discardDraft() {
    state.draft = null;
    render();
}

/** Before leaving a machine with unapplied edits: returns false if the user wants to keep them. */
function confirmDiscardDraft() {
    if (!isDirty()) {
        state.draft = null;
        return true;
    }
    if (!confirm(`"${state.draft.name}" has changes that are not applied. Discard them?`)) return false;
    state.draft = null;
    return true;
}

function isRunning(config) {
    return !!config && state.running?.id === config.id;
}

function machineDef(config) {
    return config ? state.catalog.machineById.get(config.machine) : null;
}

function select(id) {
    const changed = id !== state.selectedId;
    if (changed && !confirmDiscardDraft()) {
        renderList();       // keep the list highlighting the machine being edited
        return;
    }
    state.selectedId = id;
    if (changed) {
        // The running machine opens on its Screen; other machines open on their settings.
        if (state.running?.id === id) state.tab = "screen";
        else if (state.tab === "screen") state.tab = "machine";
    }
    if (configStore.get(id)) {
        try { localStorage.setItem(SELECTED_KEY, id); } catch { /* storage unavailable */ }
    }
    render();
    // On phones the settings are below the machine list; bring them into view.
    if (changed && id && narrowScreen.matches) $("detailView").scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Edits the draft's settings (applied with Apply). */
function updateSettings(mutate) {
    editDraft(draft => {
        const def = state.catalog.machineById.get(draft.machine);
        mutate(draft.settings, def);
        draft.settings = normalizeSettings(def, draft.settings);
    });
}

/** Saves a copy of a configuration (a default from the Add dialog, or a saved machine) and selects it. */
function addCopy(config, name) {
    const def = machineDef(config);
    const copy = createConfig(def, uniqueName(name), config.settings);
    configStore.put(copy);
    select(copy.id);
    toast(`Added "${copy.name}". Click Apply to save changes to its settings.`);
    return copy;
}

function uniqueName(base) {
    const names = new Set(configStore.list().map(config => config.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/* ---------- Rendering: list ---------- */

function render() {
    renderList();
    renderDetail();
}

function renderList() {
    const list = $("machineList");
    const configs = savedConfigs();
    const item = config => {
        const def = machineDef(config);
        const running = isRunning(config);
        return h("li", {},
            h("button", {
                type: "button",
                class: "machine-item" + (config.id === state.selectedId ? " selected" : "") + (config.preset ? " trying" : ""),
                "aria-current": config.id === state.selectedId ? "true" : undefined,
                onclick: () => select(config.id)
            },
            h("span", { class: "machine-icon", "aria-hidden": "true" }, "🖥"),
            h("span", { class: "machine-text" },
                h("span", { class: "machine-name" },
                    config.name,
                    running && h("span", { class: "run-badge", title: "Running" }, "● Running"),
                    config.preset && h("span", { class: "tag" }, "trying, not saved")),
                h("span", { class: "machine-sub" }, def ? summarize(def, config.settings) : `Unknown machine "${config.machine}"`))));
    };
    const items = [];
    if (state.trying) items.push(item(state.trying));
    items.push(...configs.map(item));
    list.replaceChildren(...(items.length
        ? items
        : [h("li", { class: "list-empty" }, "No machines yet. Use + Add to pick one.")]));
}

/* ---------- Rendering: detail ---------- */

function renderDetail() {
    const config = currentConfig();
    const detail = $("detailView");
    const running = isRunning(config);
    const showScreen = running && state.tab === "screen";
    // The machine's frame lives outside detailView (so it is never reloaded) and is shown below the tabs.
    $("runView").hidden = !showScreen;
    document.body.classList.toggle("running", showScreen);
    if (!showScreen) setFocusMode(false);
    // A selected machine always uses the full width (the Screen tab needs it), so the header buttons and
    // the tabs keep their place whichever tab is shown and whether or not the machine is running.
    detail.classList.toggle("wide", !!config);
    if (!config) {
        const hasSaved = configStore.list().length > 0;
        detail.replaceChildren(h("div", { class: "empty-state" },
            h("h2", {}, hasSaved ? "No machine selected" : "Welcome to PCjs Manager"),
            h("p", {}, hasSaved
                ? "Select a machine on the left, or add another one."
                : "Add a machine from the defaults to get started. You can change its hardware and disks afterwards."),
            h("button", { type: "button", class: "btn primary", onclick: openAddDialog }, "+ Add a machine")));
        return;
    }
    const def = machineDef(config);
    const locked = running || !!config.preset;
    const dirty = !locked && isDirty(config.id);
    const pending = dirty ? "Apply or discard your changes first" : undefined;

    const menu = h("details", { class: "menu" },
        h("summary", { class: "btn" }, "More ▾"),
        h("div", { class: "menu-items" },
            h("button", { type: "button", disabled: !def || config.preset || dirty, title: pending, onclick: () => exportPackage(config) }, "Export machine package (.pcjsmachine)…"),
            h("button", { type: "button", disabled: dirty, title: pending, onclick: () => downloadConfig(config) }, "Download configuration (.json)"),
            h("button", { type: "button", disabled: !def || dirty, title: pending, onclick: () => downloadXML(config) }, "Download PCjs machine XML"),
            !running && h("button", { type: "button", disabled: !def || dirty, title: pending, onclick: () => openInNewTab(config) }, "Start in new tab"),
            !locked && h("button", { type: "button", disabled: !def, onclick: () => resetToDefaults(config) }, "Reset to defaults"),
            !locked && h("button", { type: "button", class: "danger", onclick: () => deleteConfig(config) }, "Delete")));

    const actions = running
        ? h("div", { class: "actions" },
            config.preset && h("button", { type: "button", class: "btn primary", title: "Save this default machine as your own, editable copy (it keeps running)", onclick: keepTriedMachine }, "＋ Save to My machines"),
            h("button", { type: "button", class: "btn", title: "Save the machine's display as a PNG image", onclick: screenshotMachine }, "📷 Screenshot"),
            h("button", { type: "button", class: "btn", title: "Move the machine to its own browser tab", onclick: popOutMachine }, "⧉ New tab"),
            h("div", { class: "btn-group", role: "group", "aria-label": "Power" },
                h("button", { type: "button", class: "btn", title: "Power-cycle the machine with the same configuration", onclick: restartMachine }, "↻ Restart"),
                h("button", { type: "button", class: "btn danger", title: "Turn the machine off", onclick: stopMachine }, "■ Stop")),
            menu)
        : h("div", { class: "actions" },
            h("button", { type: "button", class: "btn primary", disabled: !def, onclick: () => startMachine(config) }, "▶ Start"),
            !config.preset && h("button", { type: "button", class: "btn", disabled: !def || dirty, title: pending, onclick: () => addCopy(config, `${config.name} (copy)`) }, "Duplicate"),
            menu);

    const header = h("div", { class: "detail-head" },
        h("div", { class: "title-block" },
            // A one-line text area rather than an input, so a long name wraps instead of running under the buttons.
            h("textarea", {
                class: "config-title-input",
                rows: 1,
                spellcheck: false,
                disabled: locked,
                "aria-label": "Machine name",
                oninput: event => fitTitle(event.target),
                onkeydown: event => {
                    // The name is one line: Enter finishes editing (and saves through change).
                    if (event.key === "Enter") { event.preventDefault(); event.target.blur(); }
                },
                onchange: event => {
                    const name = event.target.value.replace(/\s+/g, " ").trim();
                    if (name) editDraft(draft => { draft.name = name; }); else event.target.value = config.name;
                }
            }, config.name),
            h("p", { class: "config-sub" }, def ? `${def.name} · ${summarize(def, config.settings)}` : `Unknown machine type "${config.machine}"`)),
        actions);

    const parts = [header];
    if (!def) {
        parts.push(h("div", { class: "banner error" }, "This configuration refers to a machine type that is not in defs/catalog.json."));
        detail.replaceChildren(...parts);
        fitTitle(detail.querySelector(".config-title-input"));
        return;
    }
    if (!familySupported(def)) {
        parts.push(h("div", { class: "banner error" }, `Machine family "${def.family}" has no generator in js/machinexml.js.`));
    }

    const allTabs = [{ id: "screen", label: "Screen" }, ...TABS];
    const tabs = h("div", { class: "tabs", role: "tablist" },
        allTabs.map(tab => h("button", {
            type: "button",
            role: "tab",
            id: `tab-${tab.id}`,
            class: "tab" + (state.tab === tab.id ? " active" : "") + (tab.id === "screen" ? " screen-tab" : "") + (tab.id === "screen" && running ? " live" : ""),
            "aria-selected": state.tab === tab.id ? "true" : "false",
            "aria-controls": tab.id === "screen" && running ? "runView" : "tabpanel",
            // The bold copy (css/app.css) keeps the tab as wide as when it is active, so tabs never shift.
            "data-label": tab.id === "screen" ? `● ${tab.label}` : tab.label,
            onclick: () => { state.tab = tab.id; renderDetail(); }
        }, tab.id === "screen"
            // The Screen tab's dot is always there (lit while the machine runs), so it never changes width.
            ? h("span", {}, h("span", { class: "tab-dot", "aria-hidden": "true" }, "●"), " ", tab.label)
            : tab.label)),
        showScreen && h("span", { id: "runHint", class: "run-hint", "aria-live": "polite" }));
    parts.push(tabs);

    if (state.tab === "screen") {
        if (!running) {
            parts.push(h("div", { class: "tabpanel screen-off", id: "tabpanel", role: "tabpanel", "aria-labelledby": "tab-screen" },
                h("p", {}, state.running
                    ? `This machine is off. "${state.running.config.name}" is running; starting this one stops it.`
                    : "This machine is off."),
                h("button", { type: "button", class: "btn primary", disabled: !def, onclick: () => startMachine(config) }, "▶ Start")));
        }
    } else {
        // While the machine runs (or for a default being tried) its settings are shown but locked.
        const panel = h(locked ? "fieldset" : "div", {
            class: "tabpanel", id: "tabpanel", role: "tabpanel", "aria-labelledby": `tab-${state.tab}`, disabled: locked
        });
        if (locked) {
            panel.append(h("p", { class: "lock-note" }, config.preset
                ? "🔒 This is a default machine you are trying. Use “Save to My machines” to keep an editable copy."
                : "🔒 Settings are locked while the machine is running. Stop it to change them."));
        }
        panel.append(...renderTab(state.tab, config, def));
        parts.push(panel);
        if (!locked) parts.push(renderApplyBar(dirty));
    }
    detail.replaceChildren(...parts);
    fitTitle(detail.querySelector(".config-title-input"));
    updateRunHint();
}

/** Apply / Discard under the settings: edits are only saved when applied. */
function renderApplyBar(dirty) {
    return h("div", { class: "apply-bar" + (dirty ? " dirty" : "") },
        h("span", { class: "apply-status", "aria-live": "polite" }, dirty ? "● Unapplied changes" : "All changes applied"),
        h("button", { type: "button", class: "btn", disabled: !dirty, onclick: discardDraft }, "Discard"),
        h("button", { type: "button", class: "btn primary", disabled: !dirty, onclick: applyDraft }, "Apply"));
}

function field(label, control, hint) {
    const id = control.id || `f-${Math.random().toString(36).slice(2)}`;
    control.id = id;
    return h("div", { class: "field" },
        h("label", { for: id }, label),
        h("div", { class: "control" }, control, hint && h("p", { class: "hint" }, hint)));
}

/** A <select> for a "choices" option. */
function choiceSelect(def, key, value, onChange, filter) {
    const option = def.options[key];
    const choices = option.choices.filter(choice => !filter || filter(choice));
    return h("select", { onchange: event => onChange(choices.map(choiceValue).find(v => String(v) === event.target.value)) },
        choices.map(choice => h("option", { value: String(choiceValue(choice)), selected: choiceValue(choice) === value }, choiceLabel(choice))));
}

function optionField(def, config, key) {
    const option = def.options[key];
    const settings = config.settings;
    if (option.choices) {
        let filter;
        let hint;
        if (key === "ram") {
            const maxRAM = findChoice(def, "bios", settings.bios)?.maxRAM;
            if (maxRAM) {
                filter = choice => choiceValue(choice) <= maxRAM;
                hint = `Up to ${maxRAM} KB with the selected BIOS. Above 64 KB uses expansion memory (set by DIP switch SW2).`;
            }
        }
        if (key === "mouse") hint = "The mouse's serial port is enabled automatically.";
        if (key === "video") hint = "The monitor type DIP switches are set to match the adapter.";
        // Sound Blaster resources only matter when a card is installed.
        if (/^sound(Port|Irq|Dma)$/.test(key) && settings.soundCard === "none") return null;
        if (key === "soundCard") hint = "Software finds the card through the BLASTER setting (e.g. SET BLASTER=A220 I7 D1) or its own setup. The FM synthesizer is AdLib-compatible.";
        if (key === "soundIrq" && def.hdc?.type === "XT") hint = "The XT hard disk controller uses IRQ 5 and DMA 3.";
        if (key === "soundIrq" && settings.parallel?.lpt1 && settings.soundIrq === 7) hint = "LPT1 also uses IRQ 7. That's the usual Sound Blaster setup; pick IRQ 5 if a program prints while it plays sound.";
        const select = choiceSelect(def, key, settings[key], value => updateSettings(s => { s[key] = value; }), filter);
        return field(option.label || key, select, hint);
    }
    if (option.ports) {
        const boxes = option.ports.map(port => h("label", { class: "check" },
            h("input", {
                type: "checkbox",
                checked: !!settings[key][port.value],
                onchange: event => updateSettings(s => { s[key][port.value] = event.target.checked; })
            }),
            " ", port.label));
        return h("div", { class: "field" }, h("span", { class: "label" }, option.label || key), h("div", { class: "control checks" }, boxes));
    }
    return null;
}

function renderTab(tabId, config, def) {
    const listed = new Set(TABS.flatMap(tab => tab.keys));
    const tab = TABS.find(t => t.id === tabId);
    let keys = tab.keys.filter(key => def.options[key]);
    if (tabId === "machine") keys = keys.concat(Object.keys(def.options).filter(key => !listed.has(key)));

    if (tabId === "storage") return renderStorage(config, def);
    if (tabId === "options") return renderOptions(config);

    const nodes = [];
    if (tabId === "machine") {
        const machineSelect = h("select", {
            onchange: event => changeMachineType(config, event.target.value)
        }, state.catalog.machines.map(m => h("option", { value: m.id, selected: m.id === def.id }, m.name)));
        nodes.push(field("Machine type", machineSelect, def.description));
    }
    for (const key of keys) {
        const node = optionField(def, config, key);
        if (node) nodes.push(node);
    }
    if (!nodes.length) nodes.push(h("p", { class: "muted" }, "Nothing to configure here for this machine."));
    return nodes;
}

function mediaLabel(media) {
    switch (media?.type) {
    case "library": return [h("span", { class: "tag" }, "PCjs"), " ", media.name || media.path];
    case "local": {
        const known = state.localImages.some(image => image.id === media.id);
        return [h("span", { class: "tag local" }, "Local"), " ", media.name, !known && h("span", { class: "tag warn" }, "missing")];
    }
    case "url": return [h("span", { class: "tag" }, "URL"), " ", media.url];
    default: return [h("span", { class: "muted" }, "(empty)")];
    }
}

function renderStorage(config, def) {
    const settings = config.settings;
    const nodes = [];
    const max = def.maxFloppyDrives || 0;

    nodes.push(h("h3", {}, "Floppy drives"));
    if (!max) {
        nodes.push(h("p", { class: "muted" }, "This machine has no floppy drives."));
    } else {
        const countSelect = h("select", {
            onchange: event => updateSettings(s => {
                const count = +event.target.value;
                const type = s.floppyDrives[0];
                while (s.floppyDrives.length < count) s.floppyDrives.push(type);
                s.floppyDrives.length = count;
            })
        }, Array.from({ length: max }, (_, i) => h("option", { value: String(i + 1), selected: settings.floppyDrives.length === i + 1 }, String(i + 1))));
        if (def.fixedFloppyDrives) countSelect.disabled = true;
        nodes.push(field("Number of drives", countSelect, def.fixedFloppyDrives ? "Set by this machine's DIP switches." : undefined));

        const rows = settings.floppyDrives.map((type, i) => {
            const letter = DRIVE_LETTERS[i];
            const media = settings.media[letter];
            return h("tr", {},
                h("th", { scope: "row" }, `${letter}:`),
                h("td", {}, choiceSelect(def, "floppyType", type, value => updateSettings(s => { s.floppyDrives[i] = value; }))),
                h("td", { class: "media-cell" }, mediaLabel(media)),
                h("td", { class: "row-actions" },
                    h("button", { type: "button", class: "btn small", onclick: () => openDiskDialog({ kind: "floppy", letter }) }, "Choose…"),
                    h("button", {
                        type: "button", class: "btn small", disabled: media.type === "none",
                        onclick: () => updateSettings(s => { s.media[letter] = { type: "none" }; })
                    }, "Eject")));
        });
        nodes.push(h("table", { class: "drives" },
            h("thead", {}, h("tr", {}, h("th", {}, "Drive"), h("th", {}, "Type"), h("th", {}, "Disk at startup"), h("th", {}, h("span", { class: "sr-only" }, "Actions")))),
            h("tbody", {}, rows)));
        nodes.push(h("p", { class: "hint" },
            "Disks can also be changed while the machine runs, using the drive controls under the screen. ",
            "Local images are stored in this browser only."));
    }

    if (def.cdrom) nodes.push(...renderCdrom(config, def));

    nodes.push(h("h3", {}, "Hard disks"));
    if (!def.hdc) {
        nodes.push(h("p", { class: "muted" }, "This machine has no hard disk controller."));
        return nodes;
    }
    const hdc = def.hdc;
    const countSelect = h("select", {
        onchange: event => updateSettings(s => {
            const count = +event.target.value;
            while (s.hardDisks.length < count) s.hardDisks.push({ driveType: hdc.driveTypes[0].value, media: { type: "none" } });
            s.hardDisks.length = count;
        })
    }, Array.from({ length: (hdc.maxDrives || 1) + 1 }, (_, i) =>
        h("option", { value: String(i), selected: settings.hardDisks.length === i }, i ? String(i) : "None")));
    nodes.push(field("Number of hard disks", countSelect, `${hdc.type} hard disk controller.`));

    if (settings.hardDisks.length) {
        const rows = settings.hardDisks.map((disk, i) => {
            const letter = HARD_DRIVE_LETTERS[i];
            const typeSelect = h("select", {
                "aria-label": `Drive ${letter}: type`,
                onchange: event => updateSettings(s => { s.hardDisks[i].driveType = +event.target.value; })
            }, hdc.driveTypes.map(t => h("option", { value: String(t.value), selected: t.value === disk.driveType }, t.label)));
            return h("tr", {},
                h("th", { scope: "row" }, `${letter}:`),
                h("td", {}, typeSelect),
                h("td", { class: "media-cell" }, disk.media.type === "none" ? [h("span", { class: "tag" }, "Blank"), " unformatted disk"] : mediaLabel(disk.media)),
                h("td", { class: "row-actions" },
                    h("button", { type: "button", class: "btn small", onclick: () => openDiskDialog({ kind: "hdd", index: i }) }, "Choose…"),
                    h("button", {
                        type: "button", class: "btn small", disabled: disk.media.type === "none",
                        title: "Use a blank, unformatted disk (run FDISK and FORMAT in the machine)",
                        onclick: () => updateSettings(s => { s.hardDisks[i].media = { type: "none" }; })
                    }, "Blank")));
        });
        nodes.push(h("table", { class: "drives" },
            h("thead", {}, h("tr", {}, h("th", {}, "Drive"), h("th", {}, "Type"), h("th", {}, "Disk image"), h("th", {}, h("span", { class: "sr-only" }, "Actions")))),
            h("tbody", {}, rows)));
        nodes.push(h("p", { class: "hint" },
            "Changes made inside a running machine are kept only when you press its Save C: (or D:) button: that stores the disk in this browser ",
            "and attaches it here, so the machine continues from it next time. A disk image must match the drive type's size."));
    }
    return nodes;
}

/* "Type at startup" is stored as one string where \r presses Enter ("$date\r$time\r"). The UI shows it
   both as rows (each row followed by Enter, unless the last one isn't) and in that escaped form. */

/** "$date\r$time\r" -> { text: "$date\n$time", enterAfterLast: true } */
function autoTypeToRows(autoType) {
    if (!autoType) return { text: "", enterAfterLast: true };
    const enterAfterLast = autoType.endsWith("\r");
    const body = enterAfterLast ? autoType.slice(0, -1) : autoType;
    return { text: body.split("\r").join("\n"), enterAfterLast };
}

/** Rows (one per line; a blank row is just Enter) -> "$date\r$time\r" */
function rowsToAutoType(text, enterAfterLast) {
    const normalized = text.replace(/\r\n?/g, "\n");
    if (!normalized) return "";
    return normalized.split("\n").join("\r") + (enterAfterLast ? "\r" : "");
}

/** Shows control characters as \r and \n, and back. */
const escapeAutoType = value => value.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
const unescapeAutoType = value => value.replace(/\\r/g, "\r").replace(/\\n/g, "\n");

function autoTypeField(settings) {
    const initial = autoTypeToRows(settings.autoType);
    const rows = h("textarea", {
        class: "autotype-rows",
        rows: "5",
        spellcheck: false,
        placeholder: "(nothing)\nOne line per row; each row is followed by Enter",
        "aria-label": "Keys typed at startup, one line per row"
    });
    rows.value = initial.text;
    const enter = h("input", { type: "checkbox", checked: initial.enterAfterLast });
    const raw = h("input", {
        type: "text",
        class: "autotype-raw",
        spellcheck: false,
        placeholder: "(nothing)",
        "aria-label": "Keys typed at startup, with \\r for Enter"
    });
    raw.value = escapeAutoType(settings.autoType);

    const current = () => unescapeAutoType(raw.value);
    // Rows and checkbox -> escaped form.
    const fromRows = () => { raw.value = escapeAutoType(rowsToAutoType(rows.value, enter.checked)); };
    // Escaped form -> rows and checkbox.
    const fromRaw = () => {
        const parsed = autoTypeToRows(current());
        rows.value = parsed.text;
        enter.checked = parsed.enterAfterLast;
    };
    const save = () => {
        const value = current();
        if (value !== settings.autoType) updateSettings(s => { s.autoType = value; });
    };
    rows.addEventListener("input", fromRows);
    enter.addEventListener("change", () => { fromRows(); save(); });
    raw.addEventListener("input", fromRaw);
    rows.addEventListener("change", save);
    raw.addEventListener("change", save);

    return h("div", { class: "field" },
        h("label", { for: "autotypeRows" }, "Type at startup"),
        h("div", { class: "control autotype" },
            Object.assign(rows, { id: "autotypeRows" }),
            h("label", { class: "check" }, enter, " Press Enter after the last line"),
            h("div", { class: "autotype-raw-row" }, h("span", { class: "muted" }, "As typed:"), raw),
            h("p", { class: "hint" },
                "Keys typed once the machine waits for input. Each row is followed by Enter (\\r). ",
                "$date and $time type today's date and time, so $date and $time on their own rows answer the DOS date and time prompts. ",
                "Edit either box; the other follows.")));
}

/** Storage tab: ATAPI CD-ROM drive and the disc in it at startup. */
function renderCdrom(config, def) {
    const cd = config.settings.cdrom || { enabled: false, media: { type: "none" } };
    const nodes = [h("h3", {}, "CD-ROM drive")];
    const enabled = h("label", { class: "check" },
        h("input", {
            type: "checkbox",
            checked: cd.enabled,
            onchange: event => updateSettings(s => { s.cdrom = { ...s.cdrom, enabled: event.target.checked }; })
        }),
        " ATAPI CD-ROM drive");
    nodes.push(h("div", { class: "field" }, h("span", { class: "label" }, "Drive"), h("div", { class: "control checks" }, enabled)));
    if (cd.enabled) {
        const row = h("tr", {},
            h("th", { scope: "row", class: "nowrap" }, "CD-ROM"),
            h("td", { class: "media-cell" }, cd.media.type === "none" ? h("span", { class: "muted" }, "(no disc)") : mediaLabel(cd.media)),
            h("td", { class: "row-actions" },
                h("button", { type: "button", class: "btn small", onclick: () => openDiskDialog({ kind: "cdrom" }) }, "Choose…"),
                h("button", {
                    type: "button", class: "btn small", disabled: cd.media.type === "none",
                    onclick: () => updateSettings(s => { s.cdrom = { ...s.cdrom, media: { type: "none" } }; })
                }, "Eject")));
        nodes.push(h("table", { class: "drives" },
            h("thead", {}, h("tr", {}, h("th", {}, "Drive"), h("th", {}, "Disc at startup"), h("th", {}, h("span", { class: "sr-only" }, "Actions")))),
            h("tbody", {}, row)));
        nodes.push(h("p", { class: "hint" },
            "Choose one of PCjs's CD-ROMs, or upload your own CD-ROM image (.iso) to this browser. ",
            "DOS needs a CD-ROM driver and MSCDEX on its boot disk: the prepared “PC DOS 3.30 with Windows 3.10 (VGA)” hard disk has both."));
    }
    return nodes;
}

function renderOptions(config) {
    const settings = config.settings;
    return [
        h("div", { class: "field" }, h("span", { class: "label" }, "Behavior"),
            h("div", { class: "control checks" },
                h("label", { class: "check" }, h("input", {
                    type: "checkbox", checked: settings.autoStart,
                    onchange: event => updateSettings(s => { s.autoStart = event.target.checked; })
                }), " Power on automatically"),
                h("label", { class: "check" }, h("input", {
                    type: "checkbox", checked: settings.sound,
                    onchange: event => updateSettings(s => { s.sound = event.target.checked; })
                }), " PC speaker sound"),
                h("label", { class: "check" }, h("input", {
                    type: "checkbox", checked: settings.rememberFloppies,
                    onchange: event => updateSettings(s => { s.rememberFloppies = event.target.checked; })
                }), " Remember floppies loaded while running (Load or Mount under the screen)"))),
        h("div", { class: "field" }, h("span", { class: "label" }, "Debugger"),
            h("div", { class: "control checks" },
                h("label", { class: "check" }, h("input", {
                    type: "checkbox", checked: settings.debugger,
                    onchange: event => updateSettings(s => { s.debugger = event.target.checked; })
                }), " PCjs debugger"),
                h("p", { class: "hint" },
                    "Adds PCjs's debugger console under the screen: a command line (type ? for help), live CPU registers and flags, ",
                    "and Run/Step/Reset."))),
        autoTypeField(settings)
    ];
}

/* ---------- Actions ---------- */

function changeMachineType(config, machineId) {
    const def = state.catalog.machineById.get(machineId);
    if (!def || def.id === config.machine) return;
    if (!confirm(`Switch "${config.name}" to ${def.name}? Its settings will be reset to that machine's defaults.`)) {
        renderDetail();
        return;
    }
    editDraft(draft => {
        draft.machine = def.id;
        draft.settings = normalizeSettings(def, defaultSettings(def));
    });
}

function resetToDefaults(config) {
    if (!confirm(`Reset "${config.name}" to the default settings?`)) return;
    const def = machineDef(config);
    editDraft(draft => { draft.settings = normalizeSettings(def, defaultSettings(def)); });
    if (isDirty()) toast("Settings reset to defaults. Apply to keep them.");
}

function deleteConfig(config) {
    if (!confirm(`Delete "${config.name}"? This can't be undone. Download its configuration first if you want to keep it.`)) return;
    configStore.remove(config.id);
    if (state.draft?.id === config.id) state.draft = null;
    select(savedConfigs()[0]?.id || null);
    toast(`Deleted "${config.name}".`);
}

function downloadConfig(config) {
    saveFile("config", `${safeFileName(config.name)}.pcjsmanager.json`, jsonBlob(exportPayload([config])));
}

function exportAll() {
    const configs = configStore.list();
    if (!configs.length) {
        toast("There are no saved machines to export yet.");
        return;
    }
    saveFile("config", `pcjsmanager-machines-${new Date().toISOString().slice(0, 10)}.json`, jsonBlob(exportPayload(configs)));
}

function jsonBlob(data) {
    return new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
}

/** Exports a saved machine, including all its hard disks, as a .pcjsmachine package. */
async function exportPackage(config) {
    if (isRunning(config)) {
        toast("The package uses the machine's saved disks. To include changes made in the running machine, use its Save C: (or D:) button first.");
    }
    try {
        let last = null;
        const { blob, notes } = await buildPackage(config, state.catalog.runtime, message => {
            if (message !== last) { last = message; toast(message); }
        });
        const saved = await saveFile("package", `${safeFileName(config.name)}${PACKAGE_EXTENSION}`, blob);
        if (saved) toast(`Exported "${config.name}" (${formatSize(blob.size)}).${notes.length ? " " + notes.join(" ") : ""}`);
    } catch (error) {
        toast(`Export failed: ${error.message}`, "error");
    }
}

async function importMachinePackage(file) {
    try {
        const config = await importPackage(file, state.catalog, message => toast(message));
        config.name = uniqueName(config.name);
        configStore.put(config);
        state.localImages = await listLocalImages();
        state.tab = "machine";
        select(config.id);
        toast(`Imported "${config.name}" with its hard disks.`);
    } catch (error) {
        toast(`Import failed: ${error.message}`, "error");
    }
}

/** Import… accepts machine packages (.pcjsmachine) and configuration files (.json). */
async function importAny(file) {
    if (await isPackageFile(file)) await importMachinePackage(file);
    else await importFile(file);
}

async function importFile(file) {
    try {
        const { imported, skipped } = parseImport(await file.text(), state.catalog);
        for (const config of imported) {
            config.name = uniqueName(config.name);
            configStore.put(config);
        }
        if (imported.length) select(imported[0].id);
        const message = `Imported ${imported.length} machine${imported.length === 1 ? "" : "s"}.`;
        toast(skipped.length ? `${message} Skipped (unknown machine type): ${skipped.join(", ")}` : message, skipped.length ? "error" : "info");
    } catch (error) {
        toast(`Import failed: ${error.message}`, "error");
    }
}

async function downloadXML(config) {
    try {
        const machine = await buildMachine(state.catalog, config);
        const header = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generated by PCjs Manager. Machine parms: ${JSON.stringify(machine.parms).replace(/--/g, "- -")} -->\n`;
        await saveFile("machineXML", `${safeFileName(config.name)}.xml`, new Blob([header + machine.xml], { type: "application/xml" }));
        if (machine.warnings.length) toast(machine.warnings.join(" "), "error");
    } catch (error) {
        toast(error.message, "error");
    }
}

function runURL(config) {
    return `run.html#${encodeConfig(config)}`;
}

function openInNewTab(config) {
    window.open(runURL(config), "_blank");
}

/** Starts a machine in its Screen tab (one machine at a time; another running machine is stopped first). */
function startMachine(config) {
    if (isDirty(config.id)) {
        if (!confirm(`"${config.name}" has changes that are not applied. Apply them and start?`)) return;
        applyDraft();
        config = storedConfig();
    }
    if (state.running && state.running.id !== config.id) {
        if (!confirm(`"${state.running.config.name}" is running. Stop it and start "${config.name}"?`)) return;
        stopMachine();
    }
    if (config.preset) {
        // A default being tried shows in the list until it is stopped or saved.
        if (configStore.get(state.selectedId)) state.prevSelectedId = state.selectedId;
        state.trying = config;
    }
    state.running = { id: config.id, url: runURL(config), config };
    $("runFrame").src = state.running.url;
    state.tab = "screen";
    select(config.id);
    $("runFrame").focus();
}

function restartMachine() {
    if (!state.running) return;
    // Use the saved configuration as it is now: Save C:/D: may have attached a new hard disk image.
    const current = configStore.get(state.running.id) || state.running.config;
    state.running = { ...state.running, config: current, url: runURL(current) };
    $("runFrame").src = `${state.running.url}&r=${Date.now()}`;
}

function popOutMachine() {
    if (!state.running) return;
    const current = configStore.get(state.running.id) || state.running.config;
    window.open(runURL(current), "_blank");
    stopMachine();
}

/** Saves the running machine's display as a PNG (the emulated screen only, at its native canvas size). */
async function screenshotMachine() {
    const doc = $("runFrame").contentDocument;
    const canvas = doc?.querySelector("canvas.pcjs-canvas") || doc?.querySelector("canvas");
    if (!canvas) {
        toast("The machine's display isn't ready yet.", "error");
        return;
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) {
        toast("Couldn't capture the display.", "error");
        return;
    }
    const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "");
    const name = `${safeFileName(state.running.config.name)} ${stamp}.png`;
    if (await saveFile("screenshot", name, blob)) toast(`Saved screenshot ${name} (${canvas.width}×${canvas.height}).`);
}

/**
 * Run bar hint next to the machine name. The machine page is same-origin, so its pointer lock
 * (mouse capture, e.g. in Full Screen on EGA/VGA) can be watched from here.
 */
const RUN_HINT = "Click the screen to type · Esc releases a captured mouse";
const RUN_HINT_LOCKED = "Mouse captured — press Esc to release";

function updateRunHint() {
    const hint = $("runHint");
    if (!hint) return;
    let locked = false;
    try { locked = !!$("runFrame").contentDocument?.pointerLockElement; } catch { /* not loaded yet */ }
    hint.textContent = locked ? RUN_HINT_LOCKED : RUN_HINT;
    hint.classList.toggle("active", locked);
}

/** Grows the machine name's text area to fit its (wrapped) text. */
function fitTitle(area) {
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
}

/**
 * Focus mode: only the running machine's screen (the machine and its status column) is shown; the app
 * bar, machine list, machine header and tabs are hidden. Toggled by the machine page's Focus button,
 * which is told the new state so it can update its label.
 */
function setFocusMode(on) {
    if (document.body.classList.contains("focus-mode") === on) return;
    document.body.classList.toggle("focus-mode", on);
    $("runFrame").contentWindow?.postMessage({ source: "pcjsmanager-app", type: "focusMode", detail: { on } }, location.origin);
}

function watchRunFrame() {
    const doc = $("runFrame").contentDocument;
    if (doc && doc.URL !== "about:blank") doc.addEventListener("pointerlockchange", updateRunHint);
    updateRunHint();
}

/** Saves the default machine being tried as an editable copy; the running machine keeps going. */
function keepTriedMachine() {
    const tried = state.trying;
    if (!tried || state.running?.id !== tried.id) return;
    const copy = createConfig(machineDef(tried), uniqueName(tried.name), tried.settings);
    configStore.put(copy);
    state.trying = null;
    state.running = { ...state.running, id: copy.id, config: copy };
    state.tab = "screen";
    select(copy.id);
    toast(`Added "${copy.name}" to My machines. Its settings unlock when you stop it.`);
}

function stopMachine() {
    if (!state.running) return;
    const wasTrying = state.trying && state.running.id === state.trying.id;
    $("runFrame").src = "about:blank";
    state.running = null;
    if (state.tab === "screen") state.tab = "machine";
    if (wasTrying) {
        state.trying = null;
        const back = configStore.get(state.prevSelectedId) ? state.prevSelectedId : savedConfigs()[0]?.id || null;
        state.selectedId = null;
        select(back);
        return;
    }
    render();
}

/* ---------- Add machine dialog ---------- */

/** "640 KB", "1 MB", "1.5 MB" */
function formatKB(kb) {
    return kb >= 1024 ? `${+(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
}

/** "360K", "1.2M", "1.44M" */
function formatFloppy(kb) {
    return kb >= 1000 ? `${+(kb / 1000).toFixed(2)}M` : `${kb}K`;
}

/**
 * Rows offered by the Add dialog: every catalog preset, plus a "default settings" row for any machine
 * type that has no preset. Each row carries the column values shown in the list view.
 */
function addEntries() {
    const rows = [];
    state.catalog.machines.forEach((def, machineIndex) => {
        let entries = state.presets.filter(preset => preset.machine === def.id);
        if (!entries.length) {
            entries = [{ id: `default-${def.id}`, name: `${def.name} (default settings)`, machine: def.id, settings: normalizeSettings(def, {}), preset: true }];
        }
        for (const entry of entries) {
            const s = entry.settings;
            const video = choiceLabel(findChoice(def, "video", s.video) ?? "");
            const videoShort = (video.match(/\(([A-Z]{2,4})\)/) || video.match(/\(([^)]+)\)\s*$/) || [null, video])[1];
            const floppyTypes = def.options.floppyType?.choices || [];
            const floppies = s.floppyDrives.map(type => formatFloppy(floppyTypes.find(t => t.value === type)?.kb || 360));
            const disks = s.hardDisks.map(disk => def.hdc?.driveTypes.find(t => t.value === disk.driveType)?.mb).filter(Boolean);
            // "2 × 360K FD · 10 MB HD"; mixed drives are listed one by one ("1.44M + 1.2M FD").
            const sameFloppies = floppies.length > 1 && floppies.every(f => f === floppies[0]);
            const storage = [
                floppies.length && `${sameFloppies ? `${floppies.length} × ${floppies[0]}` : floppies.join(" + ")} FD`,
                disks.length && `${disks.join(" + ")} MB HD`
            ].filter(Boolean).join(" · ");
            rows.push({
                entry, def, machineIndex,
                machine: def.name.replace("Personal Computer", "PC"),
                year: def.year || "",
                cpu: choiceLabel(findChoice(def, "cpu", s.cpu) ?? "").replace(/\s*\([^)]*\)$/, ""),
                ramKB: s.ram || 0,
                video: videoShort,
                storage
            });
        }
    });
    return rows;
}

const ADD_COLUMNS = [
    { key: "name", label: "Name", value: r => r.entry.name },
    { key: "machine", label: "Machine", value: r => r.machineIndex, text: r => r.machine },
    { key: "year", label: "Year", value: r => r.year },
    { key: "cpu", label: "CPU", value: r => r.cpu },
    { key: "ramKB", label: "Memory", value: r => r.ramKB, text: r => formatKB(r.ramKB) },
    { key: "video", label: "Video", value: r => r.video },
    { key: "storage", label: "Storage", value: r => r.storage }
];

const ADD_VIEW_KEY = "pcjsmanager.addView";

function addView() {
    if (!state.addView) {
        try { state.addView = localStorage.getItem(ADD_VIEW_KEY); } catch { /* storage unavailable */ }
        if (state.addView !== "tiles") state.addView = "list";
    }
    return state.addView;
}

function setAddView(view) {
    state.addView = view;
    try { localStorage.setItem(ADD_VIEW_KEY, view); } catch { /* storage unavailable */ }
    renderAddList();
    if (state.addSelected) selectAddRow(state.addSelected, finePointer.matches);
}

function openAddDialog() {
    state.addSort = state.addSort || { key: "machine", dir: 1 };
    $("addSearch").value = "";
    $("addType").replaceChildren(
        h("option", { value: "" }, "All machine types"),
        ...state.catalog.machines.map(def => h("option", { value: def.id }, def.name)));
    $("addDialog").showModal();
    focusIfDesktop($("addSearch"));
    renderAddList();
}

/** Rows that pass the search and type filter, in the current sort order. */
function visibleAddRows() {
    const terms = $("addSearch").value.toLowerCase().split(/\s+/).filter(Boolean);
    const type = $("addType").value;
    const { key, dir } = state.addSort;
    const column = ADD_COLUMNS.find(c => c.key === key);
    return addEntries()
        .filter(r => !type || r.def.id === type)
        .filter(r => {
            const text = [r.entry.name, r.machine, r.def.vendor, r.year, r.cpu, formatKB(r.ramKB), r.video, r.storage].join(" ").toLowerCase();
            return terms.every(term => text.includes(term));
        })
        .sort((a, b) => {
            const x = column.value(a), y = column.value(b);
            const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
            return (order || a.machineIndex - b.machineIndex || a.entry.name.localeCompare(b.entry.name)) * dir;
        });
}

function renderAddList() {
    const rows = visibleAddRows();
    const { key, dir } = state.addSort;
    const view = addView();

    if (!rows.some(r => r.entry.id === state.addSelected)) state.addSelected = rows[0]?.entry.id || null;
    state.addRows = rows;

    for (const button of document.querySelectorAll("#addDialog .seg")) {
        button.setAttribute("aria-pressed", button.dataset.view === view ? "true" : "false");
    }
    $("addListView").hidden = view !== "list";
    $("addTiles").hidden = view !== "tiles";

    // Tiles have no column headers, so they get a sort dropdown instead.
    const sortSelect = $("addSortSelect");
    sortSelect.hidden = view !== "tiles";
    sortSelect.replaceChildren(...ADD_COLUMNS.flatMap(column => [1, -1].map(d =>
        h("option", { value: `${column.key}:${d}`, selected: column.key === key && d === dir },
            `Sort: ${column.label} ${d > 0 ? "▲" : "▼"}`))));

    if (view === "tiles") renderAddTiles(rows);
    else renderAddTable(rows);
    renderAddDetails();
}

function renderAddTiles(rows) {
    $("addTiles").replaceChildren(...(rows.length ? rows.map(r => {
        const selected = r.entry.id === state.addSelected;
        return h("div", {
            class: "tile" + (selected ? " selected" : ""),
            role: "option",
            "aria-selected": selected ? "true" : "false",
            tabindex: selected ? "0" : "-1",
            dataset: { id: r.entry.id },
            onclick: () => selectAddRow(r.entry.id),
            ondblclick: () => confirmAdd()
        },
        h("div", { class: "tile-head" },
            h("span", { class: "tile-icon", "aria-hidden": "true" }, "🖥"),
            h("span", { class: "tile-machine" }, `${r.machine}${r.year ? ` · ${r.year}` : ""}`)),
        h("div", { class: "tile-name" }, r.entry.name),
        h("div", { class: "tile-specs" },
            [r.cpu, formatKB(r.ramKB), r.video].filter(Boolean).map(text => h("span", { class: "chip" }, text))),
        r.storage && h("div", { class: "tile-storage" }, r.storage));
    }) : [h("p", { class: "muted lv-none" }, "No default machines match.")]));
}

function renderAddTable(rows) {
    const { key, dir } = state.addSort;
    $("addHead").replaceChildren(...ADD_COLUMNS.map(column => h("th", {
        scope: "col",
        class: `col-${column.key}`,
        "aria-sort": column.key === key ? (dir > 0 ? "ascending" : "descending") : "none"
    }, h("button", {
        type: "button",
        class: "sort",
        onclick: () => {
            state.addSort = { key: column.key, dir: column.key === key ? -dir : 1 };
            renderAddList();
        }
    }, column.label, h("span", { class: "sort-mark", "aria-hidden": "true" }, column.key === key ? (dir > 0 ? " ▲" : " ▼") : "")))));

    $("addRows").replaceChildren(...(rows.length ? rows.map(r => {
        const selected = r.entry.id === state.addSelected;
        return h("tr", {
            class: selected ? "selected" : "",
            "aria-selected": selected ? "true" : "false",
            tabindex: selected ? "0" : "-1",
            dataset: { id: r.entry.id },
            onclick: () => selectAddRow(r.entry.id),
            ondblclick: () => confirmAdd()
        }, ADD_COLUMNS.map(column => h("td", { class: `col-${column.key}` },
            column.key === "name"
                ? [h("span", { class: "lv-name" }, r.entry.name), h("span", { class: "lv-sub" }, [r.machine, r.cpu, formatKB(r.ramKB), r.video, r.storage].filter(Boolean).join(" · "))]
                : String(column.text ? column.text(r) : column.value(r)))));
    }) : [h("tr", { class: "lv-empty" }, h("td", { colspan: String(ADD_COLUMNS.length) }, "No default machines match."))]));
}

function selectAddRow(id, focus = true) {
    state.addSelected = id;
    const container = addView() === "tiles" ? $("addTiles") : $("addRows");
    for (const item of container.querySelectorAll("[data-id]")) {
        const selected = item.dataset.id === id;
        item.classList.toggle("selected", selected);
        item.setAttribute("aria-selected", selected ? "true" : "false");
        item.tabIndex = selected ? 0 : -1;
        if (selected && focus) {
            item.focus();
            item.scrollIntoView({ block: "nearest" });
        }
    }
    renderAddDetails();
}

/** Number of tiles per row, from their layout. */
function tilesPerRow() {
    const tiles = [...$("addTiles").querySelectorAll(".tile")];
    if (!tiles.length) return 1;
    const top = tiles[0].offsetTop;
    const count = tiles.findIndex(tile => tile.offsetTop !== top);
    return count < 0 ? tiles.length : count;
}

function selectedAddRow() {
    return state.addRows?.find(r => r.entry.id === state.addSelected) || null;
}

function renderAddDetails() {
    const row = selectedAddRow();
    $("addTry").disabled = $("addConfirm").disabled = !row;
    $("addDetails").replaceChildren(...(row ? [
        h("strong", {}, row.entry.name),
        h("span", { class: "muted" }, ` · ${row.def.name}${row.def.year ? `, ${row.def.year}` : ""}`),
        h("p", {}, row.def.description || "")
    ] : [h("span", { class: "muted" }, "No machine selected.")]));
}

function confirmAdd() {
    const row = selectedAddRow();
    if (!row) return;
    $("addDialog").close();
    state.tab = "machine";
    addCopy(row.entry, row.entry.name);
}

function tryAdd() {
    const row = selectedAddRow();
    if (!row) return;
    $("addDialog").close();
    startMachine(row.entry);
}

/** Arrow keys, Home/End move the selection (in tiles, up/down move by a row); Enter adds. */
function addListKeydown(event) {
    const rows = state.addRows || [];
    if (!rows.length) return;
    const index = rows.findIndex(r => r.entry.id === state.addSelected);
    const step = addView() === "tiles" ? tilesPerRow() : 1;
    let next = null;
    switch (event.key) {
    case "ArrowDown": next = Math.min(rows.length - 1, index + step); break;
    case "ArrowUp": next = Math.max(0, index - step); break;
    case "ArrowRight": if (step === 1) return; next = Math.min(rows.length - 1, index + 1); break;
    case "ArrowLeft": if (step === 1) return; next = Math.max(0, index - 1); break;
    case "Home": next = 0; break;
    case "End": next = rows.length - 1; break;
    case "Enter":
        event.preventDefault();
        confirmAdd();
        return;
    default:
        return;
    }
    event.preventDefault();
    selectAddRow(rows[next].entry.id);
}

/* ---------- Disk dialog ---------- */

/** Describes the drive the disk dialog is choosing for: {kind: "floppy", letter}, {kind: "hdd", index} or {kind: "cdrom"}. */
function driveInfo(target = state.dialogDrive) {
    const config = currentConfig();
    const def = machineDef(config);
    if (target.kind === "cdrom") {
        return { config, def, type: null, letter: "", label: "ATAPI CD-ROM drive" };
    }
    if (target.kind === "hdd") {
        const disk = config.settings.hardDisks[target.index];
        const type = def.hdc.driveTypes.find(t => t.value === disk?.driveType);
        return { config, def, type, letter: HARD_DRIVE_LETTERS[target.index], label: type?.label || "" };
    }
    const index = DRIVE_LETTERS.indexOf(target.letter);
    const type = findChoice(def, "floppyType", config.settings.floppyDrives[index]);
    return { config, def, type, letter: target.letter, label: type ? choiceLabel(type) : "" };
}

async function openDiskDialog(target) {
    state.dialogDrive = target;
    const { letter, label } = driveInfo(target);
    const hdd = target.kind === "hdd";
    const cdrom = target.kind === "cdrom";
    $("diskDialogTitle").textContent = cdrom ? "CD-ROM drive" : hdd ? `Hard disk ${letter}:` : `Disk for drive ${letter}:`;
    $("diskDialogSub").textContent = label;
    $("libraryTab").textContent = cdrom ? "PCjs CD-ROMs" : hdd ? "PCjs disk images" : "PCjs library";
    $("libraryNote").textContent = libraryNote(target.kind);
    $("btnUpload").textContent = cdrom ? "Upload CD-ROM image…" : "Upload image…";
    // PCjs reads a CD-ROM as a folder of pieces, not one file, so a URL to an image can't be used there.
    $("urlTab").hidden = cdrom;
    $("diskSearch").placeholder = cdrom ? "Search, e.g. Bookshelf" : hdd ? "Search, e.g. Windows" : "Search, e.g. PC DOS 2.00";
    $("diskSearch").setAttribute("aria-label", cdrom ? "Search PCjs CD-ROMs" : hdd ? "Search prepared hard disk images" : "Search the PCjs diskette library");
    $("diskSearch").value = "";
    $("diskURL").value = "";
    $("diskDialog").showModal();
    // after showModal(), which moves focus to the first button
    setDialogTab(cdrom && state.dialogTab === "url" ? "library" : state.dialogTab);
    await Promise.all([refreshLibrary(), refreshLocalImages()]);
}

/** Explains where the picker's disks come from under the current disk source setting. */
function libraryNote(kind) {
    const local = state.localDisks;
    const hdd = kind === "hdd";
    const typeNote = hdd ? " Choosing a prepared image also sets the drive type it needs." : "";
    if (local?.offline) {
        return (local.missing
            ? "Offline mode, but this site has no local disk mirror, so no library disks are available."
            : "Offline mode: only disks in this site's local mirror are listed.") + typeNote;
    }
    if (kind === "cdrom") return "PCjs CD-ROMs are read from pcjs.org piece by piece while the machine uses them.";
    const remote = hdd ? "Prepared hard disk images are downloaded from harddisks.pcjs.org" : "Library disks are downloaded from pcjs.org";
    const mirror = local ? " unless marked “This server” (this site's local mirror)" : "";
    return `${remote}${mirror} when the machine starts.${typeNote}`;
}

function setDialogTab(tab) {
    state.dialogTab = tab;
    for (const button of document.querySelectorAll("#diskDialog .tab")) {
        const active = button.dataset.tab === tab;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", active ? "true" : "false");
    }
    for (const pane of document.querySelectorAll("#diskDialog .dialog-pane")) pane.hidden = pane.dataset.pane !== tab;
    if (tab === "library") focusIfDesktop($("diskSearch"));
    if (tab === "url") focusIfDesktop($("diskURL"));
}

function insertMedia(media, driveType) {
    const target = state.dialogDrive;
    updateSettings(s => {
        if (target.kind === "cdrom") {
            s.cdrom = { ...s.cdrom, media };
        } else if (target.kind === "hdd") {
            s.hardDisks[target.index].media = media;
            if (driveType !== undefined) s.hardDisks[target.index].driveType = driveType;
        } else {
            s.media[target.letter] = media;
        }
    });
    $("diskDialog").close();
}

async function refreshLibrary() {
    const list = $("libraryList");
    if (state.dialogDrive?.kind === "hdd" || state.dialogDrive?.kind === "cdrom") {
        renderLibrary();
        return;
    }
    if (!state.library) {
        list.replaceChildren(h("li", { class: "muted" }, "Loading the PCjs diskette library…"));
        try {
            state.library = await loadLibrary(state.catalog.runtime);
        } catch (error) {
            list.replaceChildren(h("li", { class: "error-text" }, `Couldn't load the library: ${error.message}`));
            return;
        }
    }
    renderLibrary();
}

function renderHardDiskImages() {
    const { def } = driveInfo();
    const terms = $("diskSearch").value.toLowerCase().split(/\s+/).filter(Boolean);
    const images = (def.hdc.images || []).filter(image => isAllowedDisk(image.path, state.localDisks)
        && terms.every(term => image.name.toLowerCase().includes(term)));
    const items = images.map(image => {
        const type = def.hdc.driveTypes.find(t => t.value === image.driveType);
        return h("li", {},
            h("button", { type: "button", class: "pick", onclick: () => insertMedia({ type: "library", name: image.name, path: image.path }, image.driveType) },
                h("span", {}, image.name),
                h("span", { class: "tags" },
                    isLocalDisk(image.path, state.localDisks) && h("span", { class: "tag local" }, "This server"),
                    type && h("span", { class: "tag" }, `${type.mb} MB`))));
    });
    $("libraryCount").textContent = `${images.length} prepared disk image${images.length === 1 ? "" : "s"} for this controller.`;
    $("libraryList").replaceChildren(...(items.length ? items : [h("li", { class: "muted" }, "No matching disk images.")]));
}

/** PCjs CD-ROMs listed in the machine definition. */
function renderLibraryDiscs() {
    const { def } = driveInfo();
    const terms = $("diskSearch").value.toLowerCase().split(/\s+/).filter(Boolean);
    const discs = (def.cdrom?.discs || []).filter(disc => isAllowedDisk(disc.path, state.localDisks)
        && terms.every(term => disc.name.toLowerCase().includes(term)));
    const items = discs.map(disc => h("li", {},
        h("button", { type: "button", class: "pick", onclick: () => insertMedia({ type: "library", name: disc.name, path: disc.path }) },
            h("span", {}, disc.name),
            h("span", { class: "tags" }, isLocalDisk(disc.path, state.localDisks) && h("span", { class: "tag local" }, "This server")))));
    $("libraryCount").textContent = `${discs.length} PCjs CD-ROM${discs.length === 1 ? "" : "s"}.`;
    $("libraryList").replaceChildren(...(items.length ? items : [h("li", { class: "muted" }, "No matching CD-ROMs.")]));
}

function renderLibrary() {
    if (!state.dialogDrive) return;
    if (state.dialogDrive.kind === "hdd") {
        renderHardDiskImages();
        return;
    }
    if (state.dialogDrive.kind === "cdrom") {
        renderLibraryDiscs();
        return;
    }
    if (!state.library) return;
    const { type } = driveInfo();
    const terms = $("diskSearch").value.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = state.library.filter(disk => fitsDrive(disk, type) && isAllowedDisk(disk.path, state.localDisks)
        && terms.every(term => disk.name.toLowerCase().includes(term) || disk.title.toLowerCase().includes(term)));
    const shown = matches.slice(0, LIBRARY_LIMIT);
    const items = shown.map(disk => h("li", {},
        h("button", { type: "button", class: "pick", onclick: () => insertMedia({ type: "library", name: disk.name, path: disk.path }) },
            h("span", {}, disk.name),
            h("span", { class: "tags" },
                isLocalDisk(disk.path, state.localDisks) && h("span", { class: "tag local" }, "This server"),
                disk.format && h("span", { class: "tag" }, disk.format.replace(/^PC/, ""))))));
    $("libraryCount").textContent = matches.length > LIBRARY_LIMIT
        ? `Showing ${LIBRARY_LIMIT} of ${matches.length} disks that fit this drive. Type to narrow the list.`
        : `${matches.length} disk${matches.length === 1 ? "" : "s"} that fit this drive.`;
    $("libraryList").replaceChildren(...(items.length ? items : [h("li", { class: "muted" }, "No matching disks.")]));
}

async function refreshLocalImages() {
    try {
        state.localImages = await listLocalImages();
    } catch (error) {
        state.localImages = [];
        $("localList").replaceChildren(h("li", { class: "error-text" }, `Local storage is unavailable: ${error.message}`));
        return;
    }
    renderLocalImages();
}

function renderLocalImages() {
    const kind = state.dialogDrive?.kind;
    // CD-ROM drives list CD-ROM images (.iso) only; floppy drives list floppy-sized disk images; hard disks
    // list every disk image.
    const discImages = state.localImages.filter(image => isDiscImage(image.name));
    const diskImages = state.localImages.filter(image => !isDiscImage(image.name));
    let images = kind === "cdrom" ? discImages : diskImages;
    let hiddenCount = 0;
    if (kind === "floppy") {
        images = diskImages.filter(image => image.size <= MAX_FLOPPY_IMAGE);
        hiddenCount = diskImages.length - images.length;
    }
    const items = images.map(image => h("li", { class: "local-row" },
        h("button", { type: "button", class: "pick", onclick: () => insertMedia({ type: "local", id: image.id, name: image.name }) },
            h("span", {}, image.name), h("span", { class: "tag" }, formatSize(image.size))),
        h("button", {
            type: "button", class: "btn small", "aria-label": `Download ${image.name}`, title: "Save a copy of this image as a file",
            onclick: async () => {
                const record = await getLocalImage(image.id);
                if (record) await saveFile(isDiscImage(image.name) ? "discImage" : "diskImage", image.name, record.blob);
            }
        }, "Download"),
        h("button", {
            type: "button", class: "btn small danger", "aria-label": `Delete ${image.name}`,
            onclick: async () => {
                if (!confirm(`Delete "${image.name}" from this browser? Machines that use it will start with that drive empty.`)) return;
                await deleteLocalImage(image.id);
                await refreshLocalImages();
                renderDetail();
            }
        }, "Delete")));
    if (hiddenCount) items.push(h("li", { class: "muted" }, `${hiddenCount} larger image${hiddenCount === 1 ? " is" : "s are"} hidden here (hard disk sized).`));
    const empty = {
        cdrom: `No CD-ROM images yet. Upload an ISO image (.iso, up to ${MAX_DISC_IMAGE / 1024 / 1024} MB).`,
        hdd: "No local images yet. Upload a raw hard disk image (.img) whose size matches the drive type.",
        floppy: "No local images yet. Upload a floppy image (.img, .ima, .dsk, or a PCjs .json image)."
    };
    $("localList").replaceChildren(...(items.length ? items : [h("li", { class: "muted" }, empty[kind] || empty.floppy)]));
}

async function uploadImages(files) {
    let last = null;
    for (const file of files) {
        try {
            if (file.size > 32 * 1024 * 1024) toast(`Storing "${file.name}" in this browser…`);
            last = await addLocalImage(file);
            toast(`Stored "${file.name}" in this browser.`);
        } catch (error) {
            toast(error.message, "error");
        }
    }
    await refreshLocalImages();
    renderDetail();
    return last;
}

/* ---------- Settings dialog ---------- */

const DISK_SOURCE_HELP = {
    auto: "Use this site's local disk mirror for the disks it has, and download the rest from pcjs.org.",
    online: "Always download disks from pcjs.org, even if this site has a local mirror.",
    offline: "Use only the disks in this site's local mirror. Other disks are hidden and nothing is downloaded from pcjs.org."
};

async function openSettingsDialog() {
    renderSettings();
    $("settingsDialog").showModal();
    renderMirrorStatus(await loadMirror(state.catalog.runtime));
}

function renderSettings() {
    const current = getPrefs().diskSource;
    $("diskSourceChoices").replaceChildren(...Object.entries(DISK_SOURCES).map(([value, label]) =>
        h("label", { class: "choice" + (value === current ? " selected" : "") },
            h("input", {
                type: "radio",
                name: "diskSource",
                value,
                checked: value === current,
                onchange: () => changeDiskSource(value)
            }),
            h("span", { class: "choice-text" },
                h("span", { class: "choice-label" }, label + (value === "auto" ? " (default)" : "")),
                h("span", { class: "choice-help" }, DISK_SOURCE_HELP[value])))));
}

function renderMirrorStatus(mirror) {
    if (!mirror) {
        $("mirrorStatus").replaceChildren(
            h("strong", {}, "No local disk mirror. "),
            "Run ", h("code", {}, "sync-disks.ps1"), " in this site's ", h("code", {}, "disks"), " folder to create one; ",
            "until then, Automatic behaves like Online.");
        return;
    }
    const synced = mirror.generated ? new Date(mirror.generated).toLocaleString() : "unknown time";
    const collections = [...mirror.collections];
    $("mirrorStatus").replaceChildren(
        h("strong", {}, "Local disk mirror: "),
        `${collections.length ? collections.join(", ") : "no collections"}; `,
        `${mirror.harddisks.size} hard disk image${mirror.harddisks.size === 1 ? "" : "s"}. `,
        h("span", { class: "muted" }, `Synced ${synced}${mirror.source ? ` from ${mirror.source}` : ""}.`));
}

async function changeDiskSource(value) {
    setPrefs({ diskSource: value });
    state.localDisks = await loadLocalDisks(state.catalog.runtime);
    renderSettings();
    const running = state.running ? " Restart the running machine to apply it." : "";
    toast(`Disk images: ${DISK_SOURCES[value]}.${running}`);
}

/* ---------- Collapsible machine list ---------- */

const SIDEBAR_KEY = "pcjsmanager.sidebarCollapsed";

function setSidebarCollapsed(collapsed, remember = true) {
    document.body.classList.toggle("sidebar-collapsed", collapsed);
    const button = $("btnSidebar");
    button.setAttribute("aria-expanded", collapsed ? "false" : "true");
    button.title = collapsed ? "Show the machine list" : "Hide the machine list";
    if (remember) {
        try { localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0"); } catch { /* storage unavailable */ }
    }
}

/* ---------- Startup ---------- */

function wireStaticUI() {
    $("btnAdd").addEventListener("click", openAddDialog);
    $("addSearch").addEventListener("input", renderAddList);
    $("addSearch").addEventListener("keydown", event => {
        // Down arrow moves from the search box into the list; Enter adds the selected machine.
        if (event.key === "ArrowDown" && state.addSelected) {
            event.preventDefault();
            selectAddRow(state.addSelected);
        } else if (event.key === "Enter") {
            event.preventDefault();
            confirmAdd();
        }
    });
    $("addType").addEventListener("change", renderAddList);
    $("addRows").addEventListener("keydown", addListKeydown);
    $("addTiles").addEventListener("keydown", addListKeydown);
    $("addSortSelect").addEventListener("change", event => {
        const [key, dir] = event.target.value.split(":");
        state.addSort = { key, dir: +dir };
        renderAddList();
    });
    for (const button of document.querySelectorAll("#addDialog .seg")) {
        button.addEventListener("click", () => setAddView(button.dataset.view));
    }
    $("addConfirm").addEventListener("click", confirmAdd);
    $("addTry").addEventListener("click", tryAdd);
    $("btnImport").addEventListener("click", async () => {
        const [file] = await openFiles(["package", "config"]);
        if (file) importAny(file);
    });
    $("btnExportAll").addEventListener("click", exportAll);
    $("btnSettings").addEventListener("click", openSettingsDialog);

    window.addEventListener("resize", () => fitTitle(document.querySelector(".config-title-input")));
    // The machine page reloads on Restart, so re-attach the mouse capture watcher on every load.
    $("runFrame").addEventListener("load", watchRunFrame);
    $("btnSidebar").addEventListener("click", () => setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed")));
    let collapsed = false;
    try { collapsed = localStorage.getItem(SIDEBAR_KEY) === "1"; } catch { /* storage unavailable */ }
    setSidebarCollapsed(collapsed, false);

    for (const button of document.querySelectorAll("#diskDialog .tab")) {
        button.addEventListener("click", () => setDialogTab(button.dataset.tab));
    }
    $("diskSearch").addEventListener("input", renderLibrary);
    $("btnUpload").addEventListener("click", async () => {
        const files = await openFiles(state.dialogDrive?.kind === "cdrom" ? "discImage" : "diskImage", { multiple: true });
        if (files.length) await uploadImages(files);
    });
    $("urlForm").addEventListener("submit", event => {
        event.preventDefault();
        const url = $("diskURL").value.trim();
        if (url) insertMedia({ type: "url", url });
    });

    // Leaving the page with unapplied edits asks first.
    window.addEventListener("beforeunload", event => {
        if (isDirty()) event.preventDefault();
    });
    window.addEventListener("message", event => {
        if (event.origin !== location.origin || event.data?.source !== "pcjsmanager-run") return;
        if (event.data.type === "error") toast(`Machine failed to start: ${event.data.detail}`, "error");
        if (event.data.type === "toggleFocus") setFocusMode(!document.body.classList.contains("focus-mode"));
        if (event.data.type === "diskSaved" || event.data.type === "floppyRemembered") {
            // The machine page stored a hard disk from its Save C:/D: button, or remembered a floppy
            // loaded with its drive controls (and updated the saved machine).
            toast(event.data.detail.message);
            listLocalImages().then(images => { state.localImages = images; render(); }).catch(() => render());
        }
    });
    document.addEventListener("click", event => {
        for (const menu of document.querySelectorAll("details.menu[open]")) {
            if (!menu.contains(event.target) || event.target.closest(".menu-items button")) menu.open = false;
        }
    });
}

async function init() {
    wireStaticUI();
    try {
        state.catalog = await loadCatalog();
    } catch (error) {
        $("detailView").replaceChildren(h("div", { class: "banner error" }, `Couldn't load the machine catalog: ${error.message}`));
        return;
    }
    state.presets = presetConfigs(state.catalog);
    state.localDisks = await loadLocalDisks(state.catalog.runtime);
    try { state.localImages = await listLocalImages(); } catch { state.localImages = []; }

    let saved = null;
    try { saved = localStorage.getItem(SELECTED_KEY); } catch { /* storage unavailable */ }
    const ids = savedConfigs().map(config => config.id);
    state.selectedId = ids.includes(saved) ? saved : ids[0] || null;
    render();
}

init();
