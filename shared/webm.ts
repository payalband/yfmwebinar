// SPDX-License-Identifier: AGPL-3.0-only
// Makes a WebM file from MediaRecorder seekable, without re-encoding. Browsers write it as it's recorded, so
// it has no duration, no index (Cues) and sizes left "unknown": players can't show its length or seek in it.
// planSeekableWebm reads the file once and plans a new one: the same header, tracks and clusters (the
// encoded audio and video, copied byte for byte), plus the duration, a SeekHead and Cues pointing at the
// keyframes. Also works on a file cut short (e.g. the browser closed while recording): it ends at the last
// complete block. Shared by the server (uploaded recordings) and the browser (downloads); no I/O of its own.

const ID = Object.freeze({
    EBML: 0x1a45dfa3,
    SEGMENT: 0x18538067,
    SEEK_HEAD: 0x114d9b74,
    SEEK: 0x4dbb,
    SEEK_ID: 0x53ab,
    SEEK_POSITION: 0x53ac,
    INFO: 0x1549a966,
    TIMECODE_SCALE: 0x2ad7b1,
    DURATION: 0x4489,
    TRACKS: 0x1654ae6b,
    TRACK_ENTRY: 0xae,
    TRACK_NUMBER: 0xd7,
    TRACK_TYPE: 0x83,
    CLUSTER: 0x1f43b675,
    TIMECODE: 0xe7,
    SIMPLE_BLOCK: 0xa3,
    BLOCK_GROUP: 0xa0,
    BLOCK: 0xa1,
    REFERENCE_BLOCK: 0xfb,
    CUES: 0x1c53bb6b,
    CUE_POINT: 0xbb,
    CUE_TIME: 0xb3,
    CUE_TRACK_POSITIONS: 0xb7,
    CUE_TRACK: 0xf7,
    CUE_CLUSTER_POSITION: 0xf1,
});

// Top-level elements of a Segment: one of these ends a cluster of unknown size.
const SEGMENT_CHILDREN = new Set([
    ID.SEEK_HEAD,
    ID.INFO,
    ID.TRACKS,
    ID.CLUSTER,
    ID.CUES,
    0x1254c367, // Tags
    0x1043a770, // Chapters
    0x1941a469, // Attachments
]);

const VIDEO = 1;
const WINDOW = 1024 * 1024;

// A file to read: the server's file on disk, or the browser's recording.
export interface WebmSource {
    size: number;
    read(offset: number, length: number): Promise<Uint8Array>;
}

// A range of the source file's bytes, [start, end).
export interface ByteRange {
    start: number;
    end: number;
}

// The seekable file: new bytes and ranges of the source, to write one after the other.
export interface SeekableWebmPlan {
    parts: (Uint8Array<ArrayBuffer> | ByteRange)[];
    size: number;
    // In ms.
    duration: number;
}

interface Vint {
    value: number;
    length: number;
    unknown: boolean;
}

interface ElementHeader {
    id: number;
    start: number;
    dataStart: number;
    // null if unknown.
    size: number | null;
}

interface Child {
    id: number;
    bytes: Uint8Array;
    data: Uint8Array;
}

interface Block {
    track: number;
    time: number;
    key: boolean;
}

interface Cluster {
    start: number;
    contentStart: number;
    contentEnd: number;
    timecode: number;
}

type Cursor = ReturnType<typeof cursor>;

export const isWebm = (bytes: Uint8Array): boolean =>
    bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;

// Reads `source` ({ size, read(offset, length) -> Promise<Uint8Array> }) through a window, so element headers
// can be read one after another without a request each.
function cursor(source: WebmSource) {
    let start = 0;
    let bytes: Uint8Array = new Uint8Array(0);
    return {
        // `length` bytes at `offset` (fewer at the end of the file).
        async get(offset: number, length: number): Promise<Uint8Array> {
            if (offset < start || offset + length > start + bytes.length) {
                start = offset;
                bytes = await source.read(offset, Math.min(Math.max(length, WINDOW), source.size - offset));
            }
            return bytes.subarray(offset - start, offset - start + length);
        },
    };
}

// EBML variable-length integer at the start of `bytes`: { value, length, unknown } (or null if incomplete).
// IDs keep their length marker; sizes don't, and a size of all ones means "unknown".
function vint(bytes: Uint8Array, keepMarker = false): Vint | null {
    if (!bytes.length || !bytes[0]) return null;
    const length = Math.clz32(bytes[0]) - 23;
    if (length > 8 || bytes.length < length) return null;
    const marker = 0x80 >> (length - 1);
    let value = keepMarker ? bytes[0] : bytes[0] & (marker - 1);
    let ones = (bytes[0] & (marker - 1)) === marker - 1;
    for (let i = 1; i < length; i++) {
        value = value * 256 + bytes[i];
        ones &&= bytes[i] === 0xff;
    }
    return { value, length, unknown: !keepMarker && ones };
}

// The element header at `offset`: { id, start, dataStart, size (null if unknown) }, or null if incomplete.
async function header(reader: Cursor, offset: number, end: number): Promise<ElementHeader | null> {
    const bytes = await reader.get(offset, Math.min(12, end - offset));
    const id = vint(bytes, true);
    const size = id && vint(bytes.subarray(id.length));
    if (!size) return null;
    return {
        id: id.value,
        start: offset,
        dataStart: offset + id.length + size.length,
        size: size.unknown ? null : size.value,
    };
}

const readUint = (bytes: Uint8Array): number => bytes.reduce((value, byte) => value * 256 + byte, 0);

function readFloat(bytes: Uint8Array): number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return bytes.length === 4 ? view.getFloat32(0) : bytes.length === 8 ? view.getFloat64(0) : 0;
}

// The children of an element held in memory: [{ id, bytes (the whole child), data }].
function children(bytes: Uint8Array): Child[] {
    const list: Child[] = [];
    for (let p = 0; p < bytes.length;) {
        const id = vint(bytes.subarray(p), true);
        const size = id && vint(bytes.subarray(p + id.length));
        if (!size || size.unknown) break;
        const dataStart = p + id.length + size.length;
        const end = dataStart + size.value;
        if (end > bytes.length) break;
        list.push({ id: id.value, bytes: bytes.subarray(p, end), data: bytes.subarray(dataStart, end) });
        p = end;
    }
    return list;
}

// ---------- Writing ----------

function idBytes(id: number): number[] {
    const bytes: number[] = [];
    for (let v = id; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
    return bytes;
}

// A size as an EBML vint: the shortest form, or the 8-byte form (so the length doesn't depend on the value).
function sizeBytes(size: number, wide = false): number[] {
    let length = 1;
    while (!wide && length < 8 && size >= 2 ** (7 * length) - 1) length++;
    if (wide) length = 8;
    const bytes = new Array<number>(length);
    let v = size;
    for (let i = length - 1; i >= 0; i--) {
        bytes[i] = v % 256;
        v = Math.floor(v / 256);
    }
    bytes[0] |= 0x80 >> (length - 1);
    return bytes;
}

function uintBytes(value: number, width = 0): number[] {
    const bytes: number[] = [];
    for (let v = value; v > 0 || !bytes.length; v = Math.floor(v / 256)) bytes.unshift(v % 256);
    while (bytes.length < width) bytes.unshift(0);
    return bytes;
}

const concat = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};

const element = (id: number, ...payload: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> => {
    const data = concat(payload.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p))));
    return concat([Uint8Array.from(idBytes(id)), Uint8Array.from(sizeBytes(data.length)), data]);
};

function floatBytes(value: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, value);
    return bytes;
}

// ---------- Reading the file ----------

// Reads a cluster's blocks (`onBlock({ track, time, key })`, time in timecode units) and where its content ends.
async function readCluster(
    reader: Cursor,
    el: ElementHeader,
    segmentEnd: number,
    onBlock: (block: Block) => void,
): Promise<Cluster> {
    const end = el.size === null ? segmentEnd : Math.min(el.dataStart + el.size, segmentEnd);
    let timecode = 0;
    let p = el.dataStart;
    while (p < end) {
        const child = await header(reader, p, end);
        if (!child || child.size === null) break;
        // In a cluster of unknown size, the next top-level element ends it.
        if (el.size === null && SEGMENT_CHILDREN.has(child.id)) break;
        const childEnd = child.dataStart + child.size;
        if (childEnd > end) break;
        if (child.id === ID.TIMECODE) timecode = readUint(await reader.get(child.dataStart, child.size));
        if (child.id === ID.SIMPLE_BLOCK || child.id === ID.BLOCK_GROUP) {
            const block = await readBlock(reader, { ...child, size: child.size });
            if (block) onBlock({ ...block, time: timecode + block.time });
        }
        p = childEnd;
    }
    return { start: el.start, contentStart: el.dataStart, contentEnd: p, timecode };
}

// A block's track, time (relative to its cluster) and whether it's a keyframe.
async function readBlock(reader: Cursor, el: ElementHeader & { size: number }): Promise<Block | null> {
    let data = await reader.get(el.dataStart, Math.min(el.size, 64));
    let key = false;
    if (el.id === ID.BLOCK_GROUP) {
        const parts = children(await reader.get(el.dataStart, el.size));
        const block = parts.find((c) => c.id === ID.BLOCK);
        if (!block) return null;
        data = block.data;
        key = !parts.some((c) => c.id === ID.REFERENCE_BLOCK);
    }
    const track = vint(data);
    if (!track || data.length < track.length + 3) return null;
    const time = new DataView(data.buffer, data.byteOffset + track.length, 2).getInt16(0);
    if (el.id === ID.SIMPLE_BLOCK) key = (data[track.length + 2] & 0x80) !== 0;
    return { track: track.value, time, key };
}

// The number of the track to index: the video, if any (Tracks' data).
function indexedTrack(data: Uint8Array): number {
    const entries = children(data)
        .filter((e) => e.id === ID.TRACK_ENTRY)
        .map((e) => {
            const fields = children(e.data);
            const field = (id: number) => readUint(fields.find((f) => f.id === id)?.data ?? new Uint8Array(0));
            return { number: field(ID.TRACK_NUMBER), type: field(ID.TRACK_TYPE) };
        });
    return (entries.find((t) => t.type === VIDEO) ?? entries[0])?.number ?? 1;
}

// Plans the seekable file. `source`: { size, read(offset, length) -> Promise<Uint8Array> }.
// Resolves with { parts, size, duration (ms) }: `parts` are new bytes (Uint8Array) and ranges of the source
// ({ start, end }) to write one after the other. Rejects if `source` isn't a WebM file.
export async function planSeekableWebm(source: WebmSource): Promise<SeekableWebmPlan> {
    const reader = cursor(source);
    const ebml = await header(reader, 0, source.size);
    if (!ebml || ebml.id !== ID.EBML || ebml.size === null) throw new Error('Not a WebM file');
    const segment = await header(reader, ebml.dataStart + ebml.size, source.size);
    if (!segment || segment.id !== ID.SEGMENT) throw new Error('Not a WebM file');
    const segmentEnd = segment.size === null ? source.size : Math.min(segment.dataStart + segment.size, source.size);

    let info: Uint8Array | null = null;
    let tracks: ByteRange | null = null;
    let cueTrack = 1;
    let end = 0;
    const clusters: Cluster[] = [];
    // Of the indexed track.
    const keyframes: { time: number; cluster: number }[] = [];
    for (let p = segment.dataStart; p < segmentEnd;) {
        const el = await header(reader, p, segmentEnd);
        if (!el) break;
        if (el.id === ID.CLUSTER) {
            const cluster = await readCluster(reader, el, segmentEnd, (block) => {
                end = Math.max(end, block.time);
                if (block.key && block.track === cueTrack) keyframes.push({ time: block.time, cluster: el.start });
            });
            if (cluster.contentEnd > cluster.contentStart) clusters.push(cluster);
            if (el.size !== null && cluster.contentEnd < el.dataStart + el.size) break;
            p = cluster.contentEnd;
            continue;
        }
        if (el.size === null || el.dataStart + el.size > segmentEnd) break;
        if (el.id === ID.INFO) info = await source.read(el.start, el.dataStart + el.size - el.start);
        if (el.id === ID.TRACKS) {
            tracks = { start: el.start, end: el.dataStart + el.size };
            cueTrack = indexedTrack(await source.read(el.dataStart, el.size));
        }
        // Old SeekHead, Cues, Void... are left out: they're written anew.
        p = el.dataStart + el.size;
    }
    if (!info || !tracks) throw new Error('Not a complete WebM file');

    // Info: everything but the duration, which is added.
    const infoFields = children(children(info)[0]?.data ?? new Uint8Array(0));
    const scale = readUint(infoFields.find((f) => f.id === ID.TIMECODE_SCALE)?.data ?? new Uint8Array(0)) || 1e6;
    const kept = infoFields.filter((f) => f.id !== ID.DURATION).map((f) => f.bytes);
    const newInfo = element(ID.INFO, ...kept, element(ID.DURATION, floatBytes(end)));
    const tracksSize = tracks.end - tracks.start;

    // Positions are counted from the start of the Segment's data.
    const seekEntry = (id: number, position: number) =>
        element(ID.SEEK, element(ID.SEEK_ID, idBytes(id)), element(ID.SEEK_POSITION, uintBytes(position, 8)));
    const seekHeadSize = (positions: [number, number][]) =>
        element(ID.SEEK_HEAD, ...positions.map(([id, at]) => seekEntry(id, at))).length;
    const headSize = seekHeadSize([
        [ID.INFO, 0],
        [ID.TRACKS, 0],
        [ID.CUES, 0],
    ]);
    const clusterHeader = (contentSize: number) =>
        concat([Uint8Array.from(idBytes(ID.CLUSTER)), Uint8Array.from(sizeBytes(contentSize, true))]);
    const infoAt = headSize;
    const tracksAt = infoAt + newInfo.length;
    let at = tracksAt + tracksSize;
    const clusterAt = new Map<number, number>();
    for (const c of clusters) {
        clusterAt.set(c.start, at);
        at += 12 + (c.contentEnd - c.contentStart);
    }
    const cuesAt = at;

    // A cue at every keyframe of the indexed track (each cluster once per time), else one per cluster.
    let cues = keyframes.filter((k) => clusterAt.has(k.cluster));
    if (!cues.length) cues = clusters.map((c) => ({ time: c.timecode, cluster: c.start }));
    const seen = new Set<string>();
    const cuePoints: Uint8Array[] = [];
    for (const cue of cues.sort((a, b) => a.time - b.time)) {
        const key = `${cue.time}:${cue.cluster}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cuePoints.push(
            element(
                ID.CUE_POINT,
                element(ID.CUE_TIME, uintBytes(Math.max(0, cue.time))),
                element(
                    ID.CUE_TRACK_POSITIONS,
                    element(ID.CUE_TRACK, uintBytes(cueTrack)),
                    element(ID.CUE_CLUSTER_POSITION, uintBytes(clusterAt.get(cue.cluster) ?? 0)),
                ),
            ),
        );
    }
    const newCues = element(ID.CUES, ...cuePoints);
    const segmentSize = cuesAt + newCues.length;

    const parts: SeekableWebmPlan['parts'] = [
        { start: ebml.start, end: ebml.dataStart + ebml.size },
        concat([Uint8Array.from(idBytes(ID.SEGMENT)), Uint8Array.from(sizeBytes(segmentSize, true))]),
        element(ID.SEEK_HEAD, seekEntry(ID.INFO, infoAt), seekEntry(ID.TRACKS, tracksAt), seekEntry(ID.CUES, cuesAt)),
        newInfo,
        { start: tracks.start, end: tracks.end },
        ...clusters.flatMap((c) => [
            clusterHeader(c.contentEnd - c.contentStart),
            { start: c.contentStart, end: c.contentEnd },
        ]),
        newCues,
    ];
    const size = parts.reduce((n, p) => n + (p instanceof Uint8Array ? p.length : p.end - p.start), 0);
    return { parts, size, duration: (end * scale) / 1e6 };
}

// The duration (ms) and number of cues of a WebM file held in memory, or null if it has none (for tests).
export function describeWebm(bytes: Uint8Array): { duration: number | null; cues: number; seekHead: boolean } | null {
    const top = children(bytes);
    const segment = top.find((c) => c.id === ID.SEGMENT);
    if (!segment) return null;
    const parts = children(segment.data);
    const info = children(parts.find((c) => c.id === ID.INFO)?.data ?? new Uint8Array(0));
    const duration = info.find((f) => f.id === ID.DURATION);
    const cues = parts.find((c) => c.id === ID.CUES);
    const scale = readUint(info.find((f) => f.id === ID.TIMECODE_SCALE)?.data ?? new Uint8Array(0)) || 1e6;
    return {
        duration: duration ? (readFloat(duration.data) * scale) / 1e6 : null,
        cues: cues ? children(cues.data).length : 0,
        seekHead: parts.some((c) => c.id === ID.SEEK_HEAD),
    };
}
