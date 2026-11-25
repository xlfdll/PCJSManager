/**
 * Encodes a configuration into a URL hash (base64url of UTF-8 JSON) and back.
 */

function toBase64URL(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64URL(value) {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

export function encodeConfig(config) {
    const { id, name, machine, settings } = config;
    return "config=" + toBase64URL(JSON.stringify({ id, name, machine, settings }));
}

export function decodeConfig(hash) {
    const match = /(?:^#?|&)config=([^&]+)/.exec(hash || "");
    if (!match) return null;
    try {
        return JSON.parse(fromBase64URL(match[1]));
    } catch {
        return null;
    }
}
