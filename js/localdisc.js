/**
 * CD-ROM images (.iso) stored in this browser, served to PCjs's CD-ROM drive.
 *
 * PCjs does not read a CD-ROM from one image file: its ATAPI drive asks for the disc in 32 KB pieces named
 * <disc path>/x00000, x00001, ... (HDC readChunk in PCjs), each downloaded with XMLHttpRequest as the
 * machine reads it. localDiscPath() gives a stored image a disc path under local-disc/ (a folder that does
 * not exist on the server) and replaces XMLHttpRequest with a version that answers requests for pieces under
 * that path by slicing them out of the stored image. Every other request goes to the real XMLHttpRequest.
 *
 * A service worker could do the same, but browsers only allow those on HTTPS sites and localhost.
 */

import { getLocalImage } from "./disks.js";

const PIECE_SIZE = 32768;
const BASE = new URL("local-disc/", location.href).href;
const PIECE = /^([^/]+)\/x(\d{5})$/;

/** Stored images in use, by id. */
const discs = new Map();

/**
 * Returns the disc path PCjs should use for a stored CD-ROM image, or null if it is not stored here.
 * @param {string} id local image id
 */
export async function localDiscPath(id) {
    const record = await getLocalImage(id);
    if (!record) return null;
    discs.set(id, record.blob);
    installServer();
    return BASE + encodeURIComponent(id);
}

/**
 * Returns the part of a request URL after local-disc/ ("<id>/x00042"), or null for any other URL.
 * PCjs passes URLs through encodeURI(), which encodes an already encoded site path (e.g. %20) once more,
 * so the URL is also compared decoded once.
 */
function discRequestPath(url) {
    if (typeof url !== "string") return null;
    let href;
    try { href = new URL(url, location.href).href; } catch { return null; }
    for (const candidate of [href, safeDecodeURI(href)]) {
        if (candidate.startsWith(BASE)) return candidate.slice(BASE.length).split(/[?#]/)[0];
    }
    return null;
}

function safeDecodeURI(text) {
    try { return decodeURI(text); } catch { return text; }
}

/** Returns the bytes of a piece ("<id>/x00042"), or null if there is no such piece. */
async function readPiece(path) {
    const match = PIECE.exec(path);
    const blob = match && discs.get(decodeURIComponent(match[1]));
    if (!blob) return null;
    const start = Number(match[2]) * PIECE_SIZE;
    if (start >= blob.size) return null;
    return blob.slice(start, start + PIECE_SIZE).arrayBuffer();
}

let installed = false;

function installServer() {
    if (installed) return;
    installed = true;
    const NativeRequest = window.XMLHttpRequest;

    /**
     * An XMLHttpRequest that answers piece requests itself. It is still a real XMLHttpRequest (so handlers
     * and properties PCjs sets work as usual); for a piece request the native request is simply never opened.
     */
    class DiscRequest extends NativeRequest {
        #local = null;   // { url, path, readyState, status, response } while answering a piece request

        open(method, url, ...rest) {
            const path = String(method).toUpperCase() === "GET" ? discRequestPath(url) : null;
            if (path !== null) {
                this.#local = { url, path, readyState: 1, status: 0, response: null };
                return;
            }
            this.#local = null;
            return super.open(method, url, ...rest);
        }

        send(body) {
            const local = this.#local;
            if (!local) return super.send(body);
            readPiece(local.path).then(
                data => {
                    local.status = data ? 200 : 404;
                    local.response = data || null;
                },
                () => { local.status = 500; }
            ).finally(() => {
                local.readyState = 4;
                this.dispatchEvent(new Event("readystatechange"));
                this.dispatchEvent(new ProgressEvent(local.status === 200 ? "load" : "error"));
                this.dispatchEvent(new ProgressEvent("loadend"));
            });
        }

        // Called on the native request only (a piece request's native request was never opened).
        setRequestHeader(...args) { if (!this.#local) super.setRequestHeader(...args); }
        overrideMimeType(...args) { if (!this.#local) super.overrideMimeType(...args); }
        abort() { if (!this.#local) super.abort(); }

        get readyState() { return this.#local ? this.#local.readyState : super.readyState; }
        get status() { return this.#local ? this.#local.status : super.status; }
        get statusText() { return this.#local ? (this.#local.status === 200 ? "OK" : "Not Found") : super.statusText; }
        get response() { return this.#local ? this.#local.response : super.response; }
        get responseURL() { return this.#local ? new URL(this.#local.url, location.href).href : super.responseURL; }
    }

    window.XMLHttpRequest = DiscRequest;
}
