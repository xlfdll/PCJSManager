/**
 * Status panel beside the machine (run.html): the keyboard's lock lights and an activity light per drive.
 *
 * Keyboard lights mirror PCjs's own Caps / Num / Scroll LEDs, which stay in the display's title bar
 * (hidden by css/run.css), so PCjs keeps updating them as usual.
 *
 * PCjs has no activity signal for its hard disk controller, so the drive lights wrap the readData /
 * writeData methods of PCjs's FDC and HDC classes (every sector byte passes through them, whether by
 * DMA or by port I/O, and the ATAPI CD-ROM drive uses the HDC class too). The classes can only be
 * reached by name in PCjs's uncompiled build, which run.html loads for every machine. If they are not
 * there (another PCjs build), the drive lights simply stay off.
 */

import { DRIVE_LETTERS, HARD_DRIVE_LETTERS } from "./settings.js";

/* A light stays on this long after the last byte, so short transfers are visible. */
const HOLD_MS = 120;

const lights = new Map();       // "A", "B", "C", "D", "CD" -> { element, mode, until }
let timer = 0;

function activity(key, mode) {
    const light = lights.get(key);
    if (!light) return;
    light.until = performance.now() + HOLD_MS;
    if (light.mode !== mode) {
        light.mode = mode;
        light.element.dataset.state = mode;
    }
    if (!timer) timer = setTimeout(fade, HOLD_MS);
}

function fade() {
    timer = 0;
    const now = performance.now();
    let next = Infinity;
    for (const light of lights.values()) {
        if (!light.mode) continue;
        if (light.until <= now) {
            light.mode = null;
            delete light.element.dataset.state;
        } else {
            next = Math.min(next, light.until - now);
        }
    }
    if (next !== Infinity) timer = setTimeout(fade, next);
}

/** Wraps a PCjs controller class's readData/writeData; `keyOf(controller, drive)` names the light. */
function hookController(cls, keyOf) {
    const proto = cls?.prototype;
    if (!proto || typeof proto.readData !== "function" || typeof proto.writeData !== "function") return;
    const readData = proto.readData, writeData = proto.writeData;
    proto.readData = function (drive, done, fAutoInc) {
        activity(keyOf(this, drive), "read");
        return readData.call(this, drive, done, fAutoInc);
    };
    proto.writeData = function (drive, b) {
        activity(keyOf(this, drive), "write");
        return writeData.call(this, drive, b);
    };
}

// The uncompiled build declares its classes at the top level of a classic script, so they are globals.
/* global FDC, HDC */
hookController(typeof FDC === "function" ? FDC : null, (fdc, drive) => DRIVE_LETTERS[drive.iDrive]);
hookController(typeof HDC === "function" ? HDC : null, (hdc, drive) => hdc.fATAPI ? "CD" : HARD_DRIVE_LETTERS[drive.iDrive]);

/* ---------- Panel ---------- */

function element(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
}

function light(label, title) {
    const node = element("div", "status-light", element("span", "status-dot"), element("span", "status-label", label));
    node.title = title;
    return node;
}

function group(title, items) {
    return element("section", "status-group", element("h2", "", title), element("div", "status-lights", ...items));
}

/** PCjs keyboard LEDs (in the display's title bar) mirrored into the panel. */
function keyboardLights(machine) {
    const items = [];
    for (const led of machine.querySelectorAll(".pcx86-video .pcjs-led")) {
        const name = led.previousElementSibling?.textContent.trim() || "?";
        const copy = light(`${name} Lock`, `${name} Lock`);
        const sync = () => {
            // PCjs writes "#00ff00" (on) or "#000000" (off).
            if (/rgb\(0, 255, 0\)|#00ff00/i.test(led.style.backgroundColor)) copy.dataset.state = "on";
            else delete copy.dataset.state;
        };
        sync();
        new MutationObserver(sync).observe(led, { attributes: true, attributeFilter: ["style"] });
        items.push(copy);
    }
    return items;
}

function driveLights(drives) {
    lights.clear();
    const items = [];
    const add = (key, label, title) => {
        const node = light(label, `${title}: green while reading, amber while writing`);
        lights.set(key, { element: node, mode: null, until: 0 });
        items.push(node);
    };
    // Labeled by drive, not by DOS letter (DOS may assign letters differently, e.g. to partitions).
    for (let i = 0; i < drives.floppies; i++) add(DRIVE_LETTERS[i], `Floppy ${i + 1}`, `Floppy drive ${i + 1} (${DRIVE_LETTERS[i]}:)`);
    for (let i = 0; i < drives.hardDisks; i++) add(HARD_DRIVE_LETTERS[i], `HDD ${i + 1}`, `Hard disk ${i + 1} (${HARD_DRIVE_LETTERS[i]}:)`);
    if (drives.cdrom) add("CD", "CD-ROM", "CD-ROM drive");
    return items;
}

/** Mouse capture (pointer lock, e.g. in Full Screen on EGA/VGA): whether it is captured, and how to release it. */
function mousePanel() {
    const state = light("Free", "Mouse capture");
    const hint = element("p", "status-hint");
    const panel = element("aside", "status-panel mouse-panel", group("Mouse", [state]), hint);
    panel.setAttribute("aria-label", "Mouse capture");
    panel.setAttribute("aria-live", "polite");
    const sync = () => {
        const captured = !!document.pointerLockElement;
        state.querySelector(".status-label").textContent = captured ? "Captured" : "Free";
        if (captured) state.dataset.state = "on"; else delete state.dataset.state;
        hint.textContent = captured ? "Esc releases it" : "Click the screen to type";
    };
    sync();
    document.addEventListener("pointerlockchange", sync);
    return panel;
}

/**
 * Focus button (only inside the manager): asks the manager to hide everything but the machine and
 * this column, or to show it all again. The manager answers with the new state.
 */
function focusButton() {
    const button = element("button", "status-focus");
    button.type = "button";
    const show = on => {
        button.textContent = on ? "⤡ Show panels" : "⤢ Focus";
        button.title = on ? "Show the manager's panels again" : "Hide everything except the machine and its lights";
        button.setAttribute("aria-pressed", on ? "true" : "false");
    };
    let on = false;
    try { on = window.parent.document.body.classList.contains("focus-mode"); } catch { /* not the manager */ }
    show(on);
    button.addEventListener("click", () => {
        window.parent.postMessage({ source: "pcjsmanager-run", type: "toggleFocus" }, location.origin);
    });
    window.addEventListener("message", event => {
        if (event.origin === location.origin && event.data?.source === "pcjsmanager-app" && event.data.type === "focusMode") {
            show(!!event.data.detail?.on);
        }
    });
    return button;
}

/**
 * Adds the status column to `stage` (after the machine) once PCjs has built the machine there:
 * the lights panel, the mouse capture panel and, inside the manager, the focus button.
 * @param {HTMLElement} stage the element that holds the machine (#stage)
 * @param {{floppies: number, hardDisks: number, cdrom: boolean}} drives
 */
export function mountStatusPanel(stage, drives) {
    const build = () => {
        const machine = stage.querySelector(".pcx86-machine");
        if (!machine || !machine.querySelector(".pcx86-video")) return false;
        const groups = [];
        const keys = keyboardLights(machine);
        if (keys.length) groups.push(group("Keyboard", keys));
        const disks = driveLights(drives);
        if (disks.length) groups.push(group("Drives", disks));
        const column = element("div", "status-column");
        if (groups.length) {
            const panel = element("aside", "status-panel", ...groups);
            panel.setAttribute("aria-label", "Machine status");
            column.append(panel);
        }
        column.append(mousePanel());
        if (window.parent !== window) column.append(focusButton());
        stage.append(column);
        stage.classList.add("has-status");
        return true;
    };
    if (build()) return;
    const observer = new MutationObserver(() => { if (build()) observer.disconnect(); });
    observer.observe(stage, { childList: true, subtree: true });
}
