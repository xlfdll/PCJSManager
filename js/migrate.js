/**
 * One-time carry-over of data saved before the rename from XDPCJS to PCjs Manager.
 *
 * Settings saved in this browser's localStorage under "xdpcjs.*" move to "pcjsmanager.*" when this
 * module loads, so the entry pages (app.js, run.js) import it before anything reads storage. Images in
 * the old "xdpcjs" IndexedDB database are copied by disks.js (see migrateLegacyImages there).
 */

const LEGACY_PREFIX = "xdpcjs.";
const PREFIX = "pcjsmanager.";

try {
    const legacyKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(LEGACY_PREFIX)) legacyKeys.push(key);
    }
    for (const key of legacyKeys) {
        const newKey = PREFIX + key.slice(LEGACY_PREFIX.length);
        if (localStorage.getItem(newKey) === null) localStorage.setItem(newKey, localStorage.getItem(key));
        localStorage.removeItem(key);
    }
} catch {
    /* storage unavailable or full: leave the old keys for the next load */
}
