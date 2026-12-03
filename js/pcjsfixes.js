/**
 * Fixes for PCjs's mouse capture (machine page). They patch PCjs's Videox86 and Mouse classes, which are
 * globals in the uncompiled build that run.html loads; with another build nothing is patched.
 *
 * 1. A refused pointer lock was taken as granted. Videox86.lockPointer() calls requestPointerLock() and
 *    marks the mouse as locked at once. When the browser refuses (for example a click right after Esc
 *    released the mouse, which Chrome rejects), the mouse stays "locked" without a lock: PCjs never asks
 *    again, and the host cursor stays visible next to the machine's own. Now a refusal clears that state,
 *    so the next click on the screen asks again.
 *
 * 2. The host cursor came back for good. When the serial mouse is turned off and on again (Windows/386
 *    does this, e.g. around DOS sessions), Mouse.releaseAll() shows the host cursor over the screen, but
 *    releaseMouse() reports nothing released, so captureAll() thinks the screen is still captured and never
 *    hides the cursor again. Now captureAll() always hides it.
 */

/* global Videox86, Mouse */
const VideoClass = typeof Videox86 === "function" ? Videox86 : null;
const MouseClass = typeof Mouse === "function" ? Mouse : null;

/* ---------- 1. Refused pointer lock ---------- */

const pendingLocks = new Set();         // Videox86 instances whose lock request is not answered yet

function lockRefused() {
    for (const video of pendingLocks) {
        if (document.pointerLockElement !== video.inputScreen) video.mouse?.notifyPointerLocked(false);
    }
    pendingLocks.clear();
}

if (VideoClass?.prototype.lockPointer) {
    const lockPointer = VideoClass.prototype.lockPointer;
    VideoClass.prototype.lockPointer = function (fLock) {
        const screen = this.inputScreen;
        if (fLock && screen?.lockPointer && !screen.lockPointerChecked) {
            // requestPointerLock() returns a promise in current browsers: a rejection means refused.
            const request = screen.lockPointer;
            screen.lockPointer = function () {
                const result = request.apply(this, arguments);
                result?.catch?.(lockRefused);
                return result;
            };
            screen.lockPointerChecked = true;
        }
        if (fLock) pendingLocks.add(this);
        return lockPointer.call(this, fLock);
    };
    // Older browsers only report a refusal with this event.
    document.addEventListener("pointerlockerror", lockRefused);
    document.addEventListener("pointerlockchange", () => { if (document.pointerLockElement) pendingLocks.clear(); });
}

/* ---------- 2. Host cursor over the screen ---------- */

if (MouseClass?.prototype.captureAll) {
    const captureAll = MouseClass.prototype.captureAll;
    MouseClass.prototype.captureAll = function () {
        captureAll.call(this);
        for (const screen of this.aScreens || []) screen.style.cursor = "none";
    };
}
