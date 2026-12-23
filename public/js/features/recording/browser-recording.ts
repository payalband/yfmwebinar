// SPDX-License-Identifier: AGPL-3.0-only
// A meeting recording made in the host's browser, from the moment it starts until it is saved (downloaded
// and / or uploaded) or deleted. The browser does the recording: `createCompositor` mixes everyone's video and
// audio into one stream, MediaRecorder encodes it, and every piece (each `timesliceMs`) goes to the store on
// this device and / or the uploader. The server is only asked to tell everyone (and, for the modes that
// upload, for an upload). No DOM access of its own, so it can be unit tested in Node with fakes.
import { isWebm, planSeekableWebm } from '../../../../shared/webm.ts';
import { recordingFileName } from './media.ts';
import { RECORDING_POLICY } from './policy.ts';
import type { RecordingInfo, RecordingStore } from './store.ts';
import type { UploadTarget, Uploader } from './uploader.ts';
import type { ClientRecordingMode } from '../../../../shared/constants.ts';
import { recordingExtension } from '../../../../shared/constants.ts';

export type RecordingState = 'recording' | 'stopping' | 'stopped' | 'removed';

// A recording made in this browser: in progress, or found on disk from an earlier visit.
export interface RecordingItem {
    readonly id: string;
    readonly info: RecordingInfo;
    store: RecordingStore | null;
    readonly uploader: Uploader | null;
    readonly name: string;
    readonly mode: ClientRecordingMode | undefined;
    readonly startedAt: number | undefined;
    readonly size: number;
    // Milliseconds recorded (null if unknown, e.g. the page closed while recording).
    readonly duration: number | null;
    state: RecordingState;
    error: string;
    // Whether the file can be downloaded from this browser.
    readonly hasLocalCopy: boolean;
    // Whether closing the page loses it: kept in memory only, and neither downloaded nor uploaded.
    readonly atRisk: boolean;
    // From an earlier visit (see restoreLeftovers).
    recovered?: boolean;
    download(saveFile: (blob: Blob, name: string) => void): Promise<void>;
    remove(): Promise<void>;
}

// A recording started in this page.
export interface LiveRecording extends RecordingItem {
    // The server's id for it.
    recordingId: string;
    stop(options?: { notify?: boolean }): Promise<void>;
    finishUpload(): Promise<void>;
}

// What a recording is made with (see startBrowserRecording): the meeting mixed into one stream.
export interface Compositor<S = MediaStream> {
    stream: S;
    stop(): void;
}

// What is used of MediaRecorder.
export interface Recorder {
    readonly state: RecordingState | 'inactive' | 'paused';
    start(timeslice?: number): void;
    stop(): void;
    addEventListener(type: 'dataavailable', listener: (event: BlobEvent) => void): void;
    addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
    addEventListener(type: 'stop', listener: () => void, options?: AddEventListenerOptions): void;
}

export interface RecordingServerApi {
    start(body: { mode: ClientRecordingMode; mimeType: string }): Promise<{ id?: string; upload?: UploadTarget }>;
    stop(id: string): Promise<unknown>;
}

const randomId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

// The recording with a duration and an index added, so players can seek in it (see shared/webm.ts). Made of
// slices of `blob`, so a file on disk isn't loaded into memory. The file as recorded if it isn't WebM (Safari
// records MP4) or can't be fixed.
export async function seekableFile(blob: Blob): Promise<Blob> {
    try {
        const read = async (offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> =>
            new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
        if (!isWebm(await read(0, 4))) return blob;
        const { parts } = await planSeekableWebm({ size: blob.size, read });
        const pieces = parts.map((part) => (part instanceof Uint8Array ? part : blob.slice(part.start, part.end)));
        return new Blob(pieces, { type: blob.type });
    } catch {
        return blob;
    }
}

// The parts shared by recordings that are in progress and those found on disk from an earlier visit.
function recordingItem({
    info,
    store,
    uploader = null,
    onChange,
}: {
    info: RecordingInfo;
    store: RecordingStore | null;
    uploader?: Uploader | null;
    onChange(): void;
}): RecordingItem {
    let state: RecordingState = 'stopped';
    let error = '';
    return {
        id: info.id,
        info,
        store,
        uploader,
        get name() {
            return info.name;
        },
        get mode() {
            return info.mode;
        },
        get startedAt() {
            return info.startedAt;
        },
        get size() {
            return info.size || 0;
        },
        get duration() {
            return info.duration ?? null;
        },
        get state() {
            return state;
        },
        set state(value) {
            state = value;
            onChange();
        },
        get error() {
            return error;
        },
        set error(value) {
            error = value;
            onChange();
        },
        get hasLocalCopy() {
            return Boolean(this.store) && state !== 'removed';
        },
        get atRisk() {
            if (state === 'recording' || state === 'stopping') return true;
            if (uploader && !['done', 'failed', 'cancelled'].includes(uploader.status)) return true;
            return Boolean(this.store && !this.store.persistent && !info.downloaded && uploader?.status !== 'done');
        },

        // `saveFile(blob, name)` hands the file to the browser (e.g. as a download).
        async download(saveFile) {
            if (!this.hasLocalCopy || !this.store) return;
            saveFile(await seekableFile(await this.store.file()), info.name);
            await this.store.update({ downloaded: true }).catch(() => {});
            onChange();
        },

        // Deletes the copy in this browser and cancels an unfinished upload.
        async remove() {
            if (state === 'removed') return;
            if (uploader && uploader.status !== 'done') await uploader.cancel().catch(() => {});
            await this.store?.remove().catch(() => {});
            this.state = 'removed';
        },
    };
}

// A recording left on disk by an earlier visit (see listStoredRecordings).
export async function restoreBrowserRecording(
    store: RecordingStore,
    { onChange = () => {} }: { onChange?: () => void } = {},
): Promise<RecordingItem> {
    if (!store.info.size) store.info.size = (await store.file()).size;
    return recordingItem({ info: store.info, store, onChange });
}

// Set as `error` when uploading couldn't keep up and there was no copy on disk to upload the rest from.
export const UPLOAD_BACKLOG = 'UPLOAD_BACKLOG';
export const MAX_UPLOAD_BACKLOG_BYTES = RECORDING_POLICY.maxUploadBacklogBytes;

// Starts recording `room` (`createCompositor` mixes it into a stream for `MediaRecorderImpl`, e.g. MediaRecorder).
// `api.start({ mode, mimeType })` asks the server, which tells everyone and answers with the
// recording's `id` (and an `upload`, for the modes that upload); `api.stop(id)` tells it the recording ended.
// Resolves once recording; rejects (having cleaned everything up) if it couldn't start.
export async function startBrowserRecording<R, S>({
    room,
    roomName,
    mode,
    mimeType,
    api,
    createCompositor,
    createStore,
    createUploader,
    MediaRecorderImpl,
    policy = RECORDING_POLICY,
    timesliceMs = policy.timesliceMs,
    maxBacklogBytes = policy.maxUploadBacklogBytes,
    now = Date.now,
    onChange = () => {},
}: {
    room: R;
    roomName: string;
    mode: ClientRecordingMode;
    mimeType: string;
    api: RecordingServerApi;
    createCompositor(room: R): Compositor<S>;
    createStore(info: RecordingInfo, options: { memory: boolean }): Promise<RecordingStore | null>;
    createUploader(options: { upload: UploadTarget; onChange(): void }): Uploader;
    MediaRecorderImpl: new (stream: S, options: MediaRecorderOptions) => Recorder;
    policy?: typeof RECORDING_POLICY;
    timesliceMs?: number;
    maxBacklogBytes?: number;
    now?: () => number;
    onChange?: () => void;
}): Promise<LiveRecording> {
    const { id: recordingId = '', upload } = await api.start({ mode, mimeType });
    const startedAt = now();
    const info: RecordingInfo = {
        id: randomId(),
        name: recordingFileName(roomName, new Date(startedAt), mimeType),
        mimeType,
    };
    Object.assign(info, { room: roomName, mode, startedAt, size: 0 });

    let compositor: Compositor<S> | null = null;
    let store: RecordingStore | null = null;
    let uploader: Uploader | null = null;
    // Set once recording has started, before anything below can run.
    let item: LiveRecording | null = null;
    let writes = Promise.resolve();
    let saved = 0; // bytes on disk / in memory, in order (all of them unless a write failed)
    let storeBroken = false;
    let offloadedAt: number | null = null; // byte from which the upload continues from the copy on disk
    let stopping: Promise<void> | null = null;
    let pieces = 0;

    const dropBackup = (): void => {
        store?.remove().catch(() => {});
        store = null;
        if (item) item.store = null;
        onChange();
    };

    // A copy that can't be written is fatal, unless it was only a backup of what is being uploaded. What was
    // written stays usable: nothing is written after a failed piece.
    const onStoreFailed = (err: unknown): void => {
        storeBroken = true;
        if (mode === 'stream' && offloadedAt === null) return dropBackup();
        if (!item) return;
        item.error = (err instanceof Error && err.message) || String(err);
        void item.stop();
    };

    // Uploading falls behind (slow or no network): the rest is uploaded from the copy on disk once stopped, so
    // it doesn't pile up in memory. Without such a copy the recording stops; what was uploaded is kept.
    const relieveBacklog = (): void => {
        if (stopping) return;
        if (store?.persistent && !storeBroken) {
            const from = uploader?.offload() ?? null;
            if (from !== null) offloadedAt = from;
        } else if (item) {
            item.error = UPLOAD_BACKLOG;
            void item.stop();
        }
    };

    const onPiece = (event: BlobEvent): void => {
        const blob = event.data;
        if (!blob?.size) return;
        const index = pieces++;
        info.size = (info.size ?? 0) + blob.size;
        const target = store;
        if (target && !storeBroken) {
            writes = writes.then(async () => {
                if (storeBroken) return;
                try {
                    await target.append(blob, index);
                    saved += blob.size;
                } catch (err) {
                    onStoreFailed(err);
                }
            });
        }
        // "after" uploads the whole file once stopped.
        if (mode === 'stream' && uploader && offloadedAt === null) {
            uploader.push(blob);
            if (uploader.backlog > maxBacklogBytes) relieveBacklog();
        }
        onChange();
    };

    try {
        // While uploading, a copy is kept on disk only as a backup (never in memory).
        store = await createStore(info, { memory: mode !== 'stream' });
        uploader = upload ? createUploader({ upload, onChange }) : null;
        const activeCompositor = createCompositor(room);
        compositor = activeCompositor;
        const activeRecorder = new MediaRecorderImpl(activeCompositor.stream, {
            mimeType,
            videoBitsPerSecond: policy.videoBitsPerSecond,
            audioBitsPerSecond: policy.audioBitsPerSecond,
        });
        const activeUploader = uploader;
        const base = recordingItem({ info, store, uploader, onChange });
        const live: LiveRecording = Object.assign(base, {
            recordingId,
            // Stops recording and saves it: the file stays on this device, is uploaded, or both (per mode).
            // `notify: false` when the server already knows (another host stopped it).
            stop: ({ notify = true }: { notify?: boolean } = {}): Promise<void> => {
                // Noted before anything runs, so a stop requested while stopping (e.g. by the last piece) is the
                // same one.
                stopping ??= Promise.resolve().then(async () => {
                    live.state = 'stopping';
                    await new Promise<void>((resolve) => {
                        if (activeRecorder.state === 'inactive') return resolve();
                        activeRecorder.addEventListener('stop', resolve, { once: true });
                        try {
                            activeRecorder.stop();
                        } catch {
                            resolve();
                        }
                    });
                    activeCompositor.stop();
                    info.duration = now() - startedAt;
                    await writes;
                    // The copy holds what was written before a failed piece.
                    if (storeBroken && store) info.size = saved;
                    if (notify) await api.stop(recordingId).catch(() => {});
                    await store?.update({ size: info.size, duration: info.duration }).catch(() => {});
                    live.state = 'stopped';
                    if (activeUploader) void live.finishUpload();
                });
                return stopping;
            },
            // Finishes the upload: in "after" mode the file is sent now, and in "stream" mode whatever was left
            // to upload from the copy on disk. Errors end up in `uploader.status/error`.
            finishUpload: async (): Promise<void> => {
                if (!activeUploader) return;
                try {
                    if (mode === 'after' && activeUploader.progress.total === 0 && store) {
                        activeUploader.pushFile(await store.file());
                    }
                    if (mode === 'stream' && offloadedAt !== null) {
                        // Without the copy, the rest can't be uploaded: what was is still saved.
                        if (store && !storeBroken) activeUploader.pushFile((await store.file()).slice(offloadedAt));
                        else live.error = UPLOAD_BACKLOG;
                        offloadedAt = null;
                    }
                    await activeUploader.finish();
                    await store?.update({ uploaded: true }).catch(() => {});
                    // While uploading, the copy on disk was only a backup.
                    if (mode === 'stream' && store) dropBackup();
                } catch {
                    /* reported through uploader.status */
                }
                onChange();
            },
        });
        item = live;
        activeRecorder.addEventListener('dataavailable', onPiece);
        activeRecorder.addEventListener('error', (event) => {
            console.error('MediaRecorder error', event.error);
            live.error = (event.error instanceof Error && event.error.message) || 'MediaRecorder error';
            void live.stop();
        });
        // Passing a timeslice to MP4 MediaRecorder emits fragmented fMP4 chunks that many players truncate to
        // the first ~2-3s fragment. Without live streaming uploads, record one complete MP4 file on stop().
        if (recordingExtension(mimeType) === 'mp4' && mode !== 'stream') activeRecorder.start();
        else activeRecorder.start(timesliceMs);
    } catch (err) {
        compositor?.stop();
        await store?.remove().catch(() => {});
        await uploader?.cancel().catch(() => {});
        await api.stop(recordingId).catch(() => {});
        throw err;
    }

    // Milliseconds recorded so far, or in all once stopped.
    Object.defineProperty(item, 'duration', { get: () => info.duration ?? now() - startedAt });

    item.state = 'recording';
    return item;
}
