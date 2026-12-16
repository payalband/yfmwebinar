// SPDX-License-Identifier: AGPL-3.0-only
// Where a recording made in this browser is kept until the host saves it. In the origin private file system
// (on disk, one file per piece, so whatever was written survives a closed tab, a reload or a crash; see
// listStoredRecordings) or, where that isn't available, in memory (lost when the page closes).

import type { ClientRecordingMode } from '../../../../shared/constants.ts';

// What is kept about a recording (info.json next to its pieces on disk).
export interface RecordingInfo {
    id: string;
    name: string;
    mimeType: string;
    room?: string;
    mode?: ClientRecordingMode;
    startedAt?: number;
    // Bytes recorded, and milliseconds once stopped.
    size?: number;
    duration?: number;
    downloaded?: boolean;
    uploaded?: boolean;
}

// Where a recording's pieces are kept (see memoryStore and diskStore).
export interface RecordingStore {
    info: RecordingInfo;
    // On disk (survives the page closing) rather than in memory.
    persistent: boolean;
    append(blob: Blob, index: number): Promise<void>;
    file(): Promise<Blob>;
    update(patch: Partial<RecordingInfo>): Promise<void>;
    remove(): Promise<void>;
}

const ROOT = 'mirotalk-lk-recordings';
const INFO = 'info.json';
const CHUNK = '.chunk';
// What createStore wrote (info.json): an object with the recording's id, name and type.
function isRecordingInfo(value: unknown): value is RecordingInfo {
    return (
        typeof value === 'object' &&
        value !== null &&
        'id' in value &&
        typeof value.id === 'string' &&
        'name' in value &&
        typeof value.name === 'string' &&
        'mimeType' in value &&
        typeof value.mimeType === 'string'
    );
}

const pieceName = (index: number): string => `${String(index).padStart(7, '0')}${CHUNK}`;

export const canStoreOnDisk = (): boolean =>
    typeof globalThis.navigator?.storage?.getDirectory === 'function' &&
    typeof globalThis.FileSystemFileHandle?.prototype?.createWritable === 'function';

// `info` is updated with `update()`.
export function memoryStore(info: RecordingInfo): RecordingStore {
    let pieces: Blob[] = [];
    return {
        info,
        persistent: false,
        async append(blob) {
            pieces.push(blob);
        },
        async file() {
            return new Blob(pieces, { type: info.mimeType });
        },
        async update(patch) {
            Object.assign(info, patch);
        },
        async remove() {
            pieces = [];
        },
    };
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Blob | string): Promise<void> {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
        await writable.write(data);
        await writable.close();
    } catch (err) {
        await writable.abort?.().catch(() => {});
        throw err;
    }
}

// Held by the page that has a recording, so other tabs don't offer it as left over (or delete it). The browser
// releases it when the page closes. Resolves with a release function, or null if another page holds it.
function hold(id: string): Promise<(() => void) | null> {
    if (!globalThis.navigator?.locks) return Promise.resolve(() => {});
    return new Promise((resolve) => {
        navigator.locks
            .request(`${ROOT}:${id}`, { ifAvailable: true }, (lock) => {
                if (!lock) return resolve(null);
                return new Promise<void>((release) => resolve(() => release()));
            })
            .catch(() => resolve(null));
    });
}

async function rootDir(): Promise<FileSystemDirectoryHandle> {
    return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

function diskStore(
    root: FileSystemDirectoryHandle,
    dir: FileSystemDirectoryHandle,
    info: RecordingInfo,
    release: () => void,
): RecordingStore {
    // Pieces are written one after the other; each is complete on disk once its write resolves.
    let writes: Promise<unknown> = Promise.resolve();
    const queue = (fn: () => Promise<void>): Promise<void> => {
        const next = writes.then(fn);
        writes = next.catch(() => {});
        return next;
    };
    return {
        info,
        persistent: true,
        append: (blob, index) => queue(() => writeFile(dir, pieceName(index), blob)),
        // A Blob made of the files on disk: reading, downloading or uploading it doesn't load it into memory.
        async file() {
            await writes;
            const pieces: [string, FileSystemFileHandle][] = [];
            for await (const [name, handle] of dir.entries()) {
                if (name.endsWith(CHUNK) && handle.kind === 'file') pieces.push([name, handle]);
            }
            pieces.sort(([a], [b]) => (a < b ? -1 : 1));
            const files = await Promise.all(pieces.map(([, handle]) => handle.getFile()));
            return new Blob(files, { type: info.mimeType });
        },
        update(patch) {
            Object.assign(info, patch);
            return queue(() => writeFile(dir, INFO, JSON.stringify(info)));
        },
        async remove() {
            await writes;
            try {
                await root.removeEntry(dir.name, { recursive: true });
            } finally {
                release();
            }
        },
    };
}

// A new store for a recording, on disk when possible. Without `memory`, null when it can't be on disk.
export async function createStore(
    info: RecordingInfo,
    { memory = true }: { memory?: boolean } = {},
): Promise<RecordingStore | null> {
    const release = canStoreOnDisk() ? await hold(info.id) : null;
    if (release) {
        try {
            const root = await rootDir();
            const dir = await root.getDirectoryHandle(info.id, { create: true });
            await writeFile(dir, INFO, JSON.stringify(info));
            // Asks the browser not to clear the site's storage when the disk runs low (best effort).
            navigator.storage.persist?.().catch(() => {});
            return diskStore(root, dir, info, release);
        } catch (err) {
            // Private browsing, quota...: the recording is kept in memory instead (store.persistent is false).
            console.warn('Could not keep the recording on disk', err);
            release();
        }
    }
    return memory ? memoryStore(info) : null;
}

// Recordings left on disk by an earlier visit: not saved yet, or the page closed while recording.
// Recordings another open tab has are left out.
export async function listStoredRecordings(): Promise<RecordingStore[]> {
    if (!canStoreOnDisk()) return [];
    try {
        const root = await rootDir();
        const stores: RecordingStore[] = [];
        for await (const [name, handle] of root.entries()) {
            if (handle.kind !== 'directory') continue;
            const release = await hold(name);
            if (!release) continue;
            try {
                const info: unknown = JSON.parse(await (await (await handle.getFileHandle(INFO)).getFile()).text());
                if (!isRecordingInfo(info)) throw new Error(`${INFO} is not a recording's`);
                stores.push(diskStore(root, handle, info, release));
            } catch (err) {
                // Not a recording this app can read any more: it's removed.
                console.warn('Removing an unreadable stored recording', name, err);
                await root
                    .removeEntry(name, { recursive: true })
                    .catch((removeErr: unknown) =>
                        console.warn('Could not remove a stored recording', name, removeErr),
                    );
                release();
            }
        }
        return stores.sort((a, b) => (a.info.startedAt || 0) - (b.info.startedAt || 0));
    } catch (err) {
        console.warn('Could not list the recordings stored in this browser', err);
        return [];
    }
}
