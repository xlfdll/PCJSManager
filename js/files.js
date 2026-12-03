/**
 * Open / save dialogs with descriptive file type filters.
 *
 * Chromium browsers (Chrome, Edge) offer the File System Access API, whose pickers show named filters
 * such as "PCjs Manager Machine Configurations (*.json)". It is only available on secure pages (HTTPS or
 * localhost) and not in Safari or Firefox; there, a plain <input type="file"> (with an extension
 * filter but no description) and a regular download are used instead.
 */

export const FILE_TYPES = {
    package: {
        description: "PCjs Manager Machine Packages",
        accept: { "application/zip": [".pcjsmachine", ".xdpcjs"] }  // .xdpcjs: packages from before the rename
    },
    config: {
        description: "PCjs Manager Machine Configurations",
        accept: { "application/json": [".json"] }
    },
    screenshot: {
        description: "PNG Images",
        accept: { "image/png": [".png"] }
    },
    machineXML: {
        description: "PCjs Machine Definition Files",
        accept: { "application/xml": [".xml"] }
    },
    diskImage: {
        description: "Disk Images",
        accept: { "application/octet-stream": [".img", ".ima", ".dsk", ".flp", ".vfd", ".json"] }
    },
    discImage: {
        description: "CD-ROM Images",
        accept: { "application/x-iso9660-image": [".iso"] }
    }
};

/** True when the browser can show pickers with named file type filters. */
export const namedFiltersSupported = typeof window.showOpenFilePicker === "function" && typeof window.showSaveFilePicker === "function";

function typeList(type) {
    return (Array.isArray(type) ? type : [type]).map(key => FILE_TYPES[key]);
}

function extensions(type) {
    return typeList(type).flatMap(t => Object.values(t.accept).flat());
}

/** Fallback: a temporary <input type="file">; resolves with [] when the dialog is canceled. */
function pickWithInput(type, multiple) {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = extensions(type).join(",");
        input.multiple = !!multiple;
        input.hidden = true;
        const done = files => {
            input.remove();
            resolve(files);
        };
        input.addEventListener("change", () => done([...input.files]));
        input.addEventListener("cancel", () => done([]));
        document.body.append(input);
        input.click();
    });
}

/**
 * Shows an open dialog for one or more of FILE_TYPES (an array offers several filters).
 * @returns {Promise<File[]>} the chosen files ([] if canceled)
 */
export async function openFiles(type, { multiple = false } = {}) {
    if (namedFiltersSupported) {
        try {
            const id = `pcjsmanager-${Array.isArray(type) ? type.join("-") : type}`;
            const handles = await window.showOpenFilePicker({ id, types: typeList(type), multiple });
            return Promise.all(handles.map(handle => handle.getFile()));
        } catch (error) {
            if (error.name === "AbortError") return [];
            // Any other failure (e.g. blocked by policy): fall back to a plain file input.
        }
    }
    return pickWithInput(type, multiple);
}

/**
 * Shows a save dialog for one of FILE_TYPES (or downloads the file where that isn't available).
 * @returns {Promise<boolean>} false if the user canceled
 */
export async function saveFile(type, suggestedName, blob) {
    if (namedFiltersSupported) {
        try {
            const handle = await window.showSaveFilePicker({ id: `pcjsmanager-${type}`, suggestedName, types: [FILE_TYPES[type]] });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            return true;
        } catch (error) {
            if (error.name === "AbortError") return false;
        }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = suggestedName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
}
