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
 * 2. Two cursors while the mouse is free. Without a pointer lock, PCjs hides the host cursor over the screen
 *    and moves the machine's mouse by the host cursor's movement, so the two drift apart; and once the serial
 *    mouse was turned off and on again (Windows/386 does this, e.g. around DOS sessions), the host cursor came
 *    back for good next to the machine's (releaseMouse() reports nothing released, so captureAll() never hid
 *    it again). Now, on displays that capture the mouse on a click (autoLock: the EGA/VGA ones), a free mouse
 *    works like a virtual machine's: the host cursor stays visible over the screen and the machine's mouse
 *    ignores it until a click captures it. Displays without autoLock keep PCjs's behavior (cursor hidden over
 *    the screen, the machine's mouse following it), since their mouse is never captured.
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

/* ---------- 2. A free mouse ---------- */

/** True if a click on the screen captures this mouse (pointer lock available, display with autoLock). */
function capturesOnClick(mouse) {
    const video = mouse.aVideo?.[0];
    return mouse.fLocked !== null && !!(video?.fAutoLock && video.inputScreen?.lockPointer);
}

if (MouseClass?.prototype.captureAll && MouseClass.prototype.processMouseEvent) {
    const captureAll = MouseClass.prototype.captureAll;
    MouseClass.prototype.captureAll = function () {
        captureAll.call(this);
        // A pointer lock hides the cursor by itself; without one, it is hidden only if it drives the machine's mouse.
        for (const screen of this.aScreens || []) screen.style.cursor = capturesOnClick(this) ? "default" : "none";
    };
    const processMouseEvent = MouseClass.prototype.processMouseEvent;
    MouseClass.prototype.processMouseEvent = function (event, fDown) {
        // Moves of a free mouse are ignored; clicks still go through (the first one captures the mouse).
        if (fDown === undefined && !this.fLocked && capturesOnClick(this)) {
            this.xMouse = this.yMouse = -1;     // start the next (captured) movement afresh
            return;
        }
        return processMouseEvent.call(this, event, fDown);
    };
}
