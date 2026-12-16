// SPDX-License-Identifier: AGPL-3.0-only
// Sends a recording to the server piece by piece (PUT /api/recordings/:id/chunks/:n), one at a time and in
// order, authorized by the upload's own token. Network failures and server hiccups are retried with backoff
// for as long as the page is open; pieces the server already has are skipped (it answers with the piece it
// expects next). Only pieces that aren't uploaded yet are kept in memory. No DOM access (unit tested in Node).

import type { RecordingUpload, SavedRecordingFile } from '../../../../shared/api.ts';

// Where an upload goes (see RecordingUpload): its id, token and the largest piece the server takes.
export type UploadTarget = Pick<RecordingUpload, 'id' | 'token'> & { chunkBytes?: number };

export const RETRY_DELAYS_MS: readonly number[] = Object.freeze([1_000, 2_000, 5_000, 10_000, 30_000]);

export type UploadStatus = 'idle' | 'uploading' | 'retrying' | 'done' | 'failed' | 'cancelled';
type Method = 'PUT' | 'POST' | 'DELETE';

// A server answer: `status` 0 when the request didn't get one; `data` its JSON object ({} if none).
interface Answer {
    status: number;
    ok: boolean;
    data: Record<string, unknown>;
}

// What is used of fetch()'s response.
type FetchFn = (url: string, options: RequestInit) => Promise<Pick<Response, 'status' | 'ok' | 'json'>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const errorOf = (data: Record<string, unknown>): string => (typeof data.error === 'string' ? data.error : '');

// The answer to finishing: where the server saved the file (see SavedRecordingFile), kept as it came.
export type SavedAnswer = Record<string, unknown> & Partial<SavedRecordingFile>;

const optional = (value: unknown, type: 'string' | 'number'): boolean => value === undefined || typeof value === type;
const isSavedAnswer = (data: Record<string, unknown>): data is SavedAnswer =>
    optional(data.file, 'string') &&
    optional(data.location, 'string') &&
    optional(data.size, 'number') &&
    (data.storage === undefined || data.storage === 'local' || data.storage === 's3');

// Answers that may change if the same request is sent again later.
const retryable = (status: number): boolean => status === 0 || status === 408 || status === 429 || status >= 500;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// A request that takes longer is abandoned and tried again. Finishing may include the server's upload to S3.
export const REQUEST_TIMEOUT_MS: Readonly<Record<Method, number>> = Object.freeze({
    PUT: 2 * 60_000,
    POST: 15 * 60_000,
    DELETE: 10_000,
});

// `upload`: { id, token } from POST /api/host/recording/client/start. `onChange()` is called whenever the
// status or progress changes. Status: idle | uploading | retrying | done | failed | cancelled.
export function createUploader({
    upload,
    fetchFn = (url, options) => fetch(url, options),
    sleep = defaultSleep,
    retryDelaysMs = RETRY_DELAYS_MS,
    timeoutMs = REQUEST_TIMEOUT_MS,
    onChange = () => {},
    base = '/api/recordings',
}: {
    upload: UploadTarget;
    fetchFn?: FetchFn;
    sleep?: (ms: number) => Promise<unknown>;
    retryDelaysMs?: readonly number[];
    timeoutMs?: Partial<Record<Method, number>>;
    onChange?: () => void;
    base?: string;
}) {
    const queue: { index: number; blob: Blob }[] = [];
    let count = 0;
    let total = 0;
    let done = 0;
    let status: UploadStatus = 'idle';
    let error = '';
    let result: SavedAnswer | null = null;
    let running: Promise<void> | null = null;
    let wake: (() => void) | null = null;
    const inFlight = new Set<AbortController>(); // of requests in progress

    const set = (next: UploadStatus, message = ''): void => {
        status = next;
        error = message;
        onChange();
    };
    const stopped = (): boolean => status === 'failed' || status === 'cancelled';

    async function send(method: Method, path: string, body?: BodyInit, contentType?: string): Promise<Answer> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs[method] ?? REQUEST_TIMEOUT_MS.PUT);
        inFlight.add(controller);
        try {
            const res = await fetchFn(`${base}/${upload.id}${path}`, {
                method,
                headers: {
                    Authorization: `Bearer ${upload.token}`,
                    ...(contentType ? { 'Content-Type': contentType } : {}),
                },
                body,
                signal: controller.signal,
            });
            const data: unknown = await res.json().catch(() => ({}));
            return { status: res.status, ok: res.ok, data: isRecord(data) ? data : {} };
        } catch (err) {
            return { status: 0, ok: false, data: { error: (err instanceof Error && err.message) || String(err) } };
        } finally {
            clearTimeout(timer);
            inFlight.delete(controller);
        }
    }

    // Sends until the answer is final (success or an error that won't go away). Null once cancelled.
    async function sendWithRetry(...args: Parameters<typeof send>): Promise<Answer | null> {
        for (let attempt = 0; ; attempt++) {
            if (stopped()) return null;
            const res = await send(...args);
            if (stopped()) return null;
            if (!retryable(res.status)) {
                if (status === 'retrying') set('uploading');
                return res;
            }
            set('retrying', errorOf(res.data));
            const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)];
            await Promise.race([sleep(delay), new Promise<void>((resolve) => (wake = resolve))]);
            wake = null;
        }
    }

    const failed = (res: Answer): void => {
        set('failed', errorOf(res.data) || `HTTP ${res.status}`);
        queue.length = 0;
    };

    async function run(): Promise<void> {
        while (queue.length && !stopped()) {
            const piece = queue[0];
            if (status !== 'uploading') set('uploading');
            const res = await sendWithRetry('PUT', `/chunks/${piece.index}`, piece.blob, 'application/octet-stream');
            if (!res) return;
            const next = res.data.next;
            const serverAhead = typeof next === 'number' && Number.isInteger(next) && next > piece.index;
            if (res.ok || (res.status === 409 && serverAhead)) {
                // Uploaded, or the server already has it (and maybe more).
                const upTo = res.ok || typeof next !== 'number' ? piece.index + 1 : next;
                while (queue.length && queue[0].index < upTo) done += queue.shift()?.blob.size ?? 0;
                onChange();
                continue;
            }
            failed(res);
            return;
        }
        if (!stopped() && status !== 'done') set('idle');
    }

    const pump = (): Promise<void> => {
        running ??= run().finally(() => {
            running = null;
            if (queue.length && !stopped()) void pump();
        });
        return running;
    };

    async function drain(): Promise<void> {
        while (running) await running;
    }

    return {
        get status(): UploadStatus {
            return status;
        },
        get error(): string {
            return error;
        },
        get result(): SavedAnswer | null {
            return result;
        },
        // Bytes uploaded and bytes handed over so far.
        get progress(): { done: number; total: number } {
            return { done, total };
        },
        get pending(): number {
            return queue.length;
        },
        // Bytes handed over but not uploaded yet (held in memory unless they're slices of a file on disk).
        get backlog(): number {
            return total - done;
        },

        // Pieces larger than the server takes in one request are split.
        push(blob: Blob | null | undefined): void {
            if (stopped() || status === 'done' || !blob?.size) return;
            const size = upload.chunkBytes || blob.size;
            for (let offset = 0; offset < blob.size; offset += size) {
                const piece = blob.size > size ? blob.slice(offset, offset + size) : blob;
                queue.push({ index: count++, blob: piece });
            }
            total += blob.size;
            onChange();
            void pump();
        },

        // Lets go of the pieces waiting to be sent (not the one being sent), to send that part again later
        // (e.g. from a file on disk with pushFile). Returns the byte where it starts, or null if nothing waited.
        offload(): number | null {
            const keep = running && queue.length ? 1 : 0;
            if (queue.length <= keep) return null;
            const dropped = queue.splice(keep);
            count = dropped[0].index;
            total -= dropped.reduce((bytes, piece) => bytes + piece.blob.size, 0);
            onChange();
            return total;
        },

        // A whole recording (e.g. a Blob backed by files on disk), sent in pieces of `upload.chunkBytes`.
        pushFile(blob: Blob): void {
            this.push(blob);
        },

        // Resolves with the saved file ({ file, location, storage, size }) once everything is uploaded.
        async finish(): Promise<SavedAnswer> {
            await drain();
            if (stopped()) throw new Error(error || status);
            set('uploading');
            const res = await sendWithRetry('POST', '/finish', JSON.stringify({ chunks: count }), 'application/json');
            if (!res) throw new Error(status);
            if (!res.ok) {
                failed(res);
                throw new Error(error);
            }
            const saved = isSavedAnswer(res.data) ? res.data : {};
            result = saved;
            set('done');
            return saved;
        },

        // Retries a waiting request right away (e.g. when the browser is back online).
        retryNow(): void {
            wake?.();
        },

        // Stops uploading and deletes what the server received (best effort).
        async cancel(): Promise<void> {
            if (status === 'done' || status === 'cancelled') return;
            queue.length = 0;
            set('cancelled');
            wake?.();
            inFlight.forEach((controller) => controller.abort());
            await send('DELETE', '');
        },
    };
}

export type Uploader = ReturnType<typeof createUploader>;
