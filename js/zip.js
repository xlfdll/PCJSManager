/**
 * Minimal ZIP reader/writer (no dependencies) for PCjs Manager machine packages.
 *
 * Entries are compressed with the browser's built-in CompressionStream ("deflate-raw") when available,
 * otherwise stored uncompressed. Only what packages need is supported: no ZIP64 (entries and archives
 * must stay below 4 GB), no encryption, no multi-disk archives.
 */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

async function pipe(bytes, stream) {
    const response = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await response.arrayBuffer());
}

const canDeflate = typeof CompressionStream === "function";

async function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    return new TextEncoder().encode(String(data));
}

function dosDateTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
}

/**
 * Builds a ZIP archive.
 * @param {{name: string, data: Uint8Array|ArrayBuffer|Blob|string}[]} entries
 * @returns {Promise<Blob>}
 */
export async function writeZip(entries) {
    const parts = [];
    const central = [];
    let offset = 0;
    const { time, day } = dosDateTime(new Date());

    for (const entry of entries) {
        const name = new TextEncoder().encode(entry.name);
        const raw = await toBytes(entry.data);
        let method = 0;
        let stored = raw;
        if (canDeflate && raw.length > 64) {
            const deflated = await pipe(raw, new CompressionStream("deflate-raw"));
            if (deflated.length < raw.length) { method = 8; stored = deflated; }
        }
        const crc = crc32(raw);

        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034B50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x0800, true);          // UTF-8 names
        local.setUint16(8, method, true);
        local.setUint16(10, time, true);
        local.setUint16(12, day, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, stored.length, true);
        local.setUint32(22, raw.length, true);
        local.setUint16(26, name.length, true);
        local.setUint16(28, 0, true);
        parts.push(local.buffer, name, stored);

        const header = new DataView(new ArrayBuffer(46));
        header.setUint32(0, 0x02014B50, true);
        header.setUint16(4, 20, true);
        header.setUint16(6, 20, true);
        header.setUint16(8, 0x0800, true);
        header.setUint16(10, method, true);
        header.setUint16(12, time, true);
        header.setUint16(14, day, true);
        header.setUint32(16, crc, true);
        header.setUint32(20, stored.length, true);
        header.setUint32(24, raw.length, true);
        header.setUint16(28, name.length, true);
        header.setUint32(42, offset, true);
        central.push(header.buffer, name);

        offset += 30 + name.length + stored.length;
    }

    const centralSize = central.reduce((size, part) => size + (part.byteLength ?? part.length), 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}

/**
 * Reads a ZIP archive.
 * @param {Blob} blob
 * @returns {Promise<Map<string, () => Promise<Uint8Array>>>} entry name -> function returning its bytes
 */
export async function readZip(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    let endAt = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
        if (view.getUint32(i, true) === 0x06054B50) { endAt = i; break; }
    }
    if (endAt < 0) throw new Error("This file is not a ZIP-based package.");

    const count = view.getUint16(endAt + 10, true);
    let at = view.getUint32(endAt + 16, true);
    const entries = new Map();
    const decoder = new TextDecoder();

    for (let i = 0; i < count; i++) {
        if (view.getUint32(at, true) !== 0x02014B50) throw new Error("The package is damaged (bad directory).");
        const method = view.getUint16(at + 10, true);
        const crc = view.getUint32(at + 16, true);
        const compressedSize = view.getUint32(at + 20, true);
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const commentLength = view.getUint16(at + 32, true);
        const localAt = view.getUint32(at + 42, true);
        const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
        at += 46 + nameLength + extraLength + commentLength;

        entries.set(name, async () => {
            const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
            const stored = bytes.subarray(dataAt, dataAt + compressedSize);
            let data;
            if (method === 0) data = stored;
            else if (method === 8) {
                if (typeof DecompressionStream !== "function") throw new Error("This browser cannot decompress packages.");
                data = await pipe(stored, new DecompressionStream("deflate-raw"));
            } else throw new Error(`Unsupported compression in ${name}.`);
            if (crc32(data) !== crc) throw new Error(`The package is damaged (${name} fails its checksum).`);
            return data;
        });
    }
    return entries;
}
