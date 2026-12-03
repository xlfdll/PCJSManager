/**
 * App-wide preferences (the Settings popup), kept in this browser's localStorage. Both the manager and
 * the machine page (run.html) read them, so they also apply to machines opened in their own tab.
 */

const KEY = "pcjsmanager.prefs.v1";

export const DISK_SOURCES = {
    auto: "Automatic",      // local mirror when a disk is mirrored, otherwise pcjs.org
    online: "Online",       // always pcjs.org
    offline: "Offline"      // local mirror only; nothing is loaded from pcjs.org
};

const DEFAULTS = { diskSource: "auto" };

export function getPrefs() {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
        const prefs = { ...DEFAULTS, ...saved };
        if (!(prefs.diskSource in DISK_SOURCES)) prefs.diskSource = DEFAULTS.diskSource;
        return prefs;
    } catch {
        return { ...DEFAULTS };
    }
}

export function setPrefs(changes) {
    const prefs = { ...getPrefs(), ...changes };
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
    return prefs;
}
