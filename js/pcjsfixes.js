/**
 * Fix for PCjs's mouse capture (machine page). It patches PCjs's Mouse class, a global in the uncompiled build
 * that run.html loads; with another build nothing is patched.
 *
 * Two cursors while the mouse is free. Without a pointer lock, PCjs hides the host cursor over the screen and
 * moves the machine's mouse by the host cursor's movement, so the two drift apart. Now, on displays that capture
 * the mouse on a click (autoLock: the EGA/VGA ones), a free mouse works like a virtual machine's: the host cursor
 * stays visible over the screen and the machine's mouse ignores it until a click captures it. Displays without
 * autoLock keep PCjs's behavior (cursor hidden over the screen, the machine's mouse following it), since their
 * mouse is never captured.
 *
 * (A refused pointer lock that PCjs took as granted was fixed here too, until PCjs 2.32 fixed it upstream.)
 */

/* global Mouse */
const MouseClass = typeof Mouse === "function" ? Mouse : null;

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
        // Moves of a free mouse (or one whose lock request is pending) are ignored; clicks still go through
        // (the first one captures the mouse).
        if (fDown === undefined && !this.fLocked && capturesOnClick(this)) {
            this.xMouse = this.yMouse = -1;     // start the next (captured) movement afresh
            return;
        }
        return processMouseEvent.call(this, event, fDown);
    };
}
