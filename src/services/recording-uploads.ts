// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { RECORDING_CHUNK_MAX_BYTES, recordingExtension } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import { sha256 } from '../util.ts';
import { createDiskStaging } from './recording-uploads/disk-staging.ts';
import { createUploadLimits, diskFreeBytes } from './recording-uploads/limits.ts';
import { createRecordingSaver } from './recording-uploads/saver.ts';
import { createUploadSessions } from './recording-uploads/sessions.ts';
import { createSharedState, everyOnce } from './shared-state.ts';
import type { SharedState } from './shared-state.ts';
import type { Logger } from '../logger.ts';
import { fieldOf } from '../util.ts';
import type { RecordingUpload } from '../../shared/api.ts';
import type {
    SavedRecording,
    SavedResult,
    StoreInS3,
    UploadMode,
    UploadSession,
    UploadStaging,
} from './recording-uploads/types.ts';

export type { SavedRecording, StoreInS3, UploadStaging } from './recording-uploads/types.ts';

export interface RecordingUploadsOptions {
    dir: string;
    maxBytes: number;
    maxUploads?: number;
    minFreeBytes?: number;
    freeBytes?: (dir: string) => Promise<number>;
    storeInS3?: StoreInS3 | null;
    logger?: Logger;
    staging?: UploadStaging;
    state?: SharedState;
    onSaved?: (saved: SavedRecording) => unknown;
    idleMs?: Readonly<Record<UploadMode, number>>;
    sweepMs?: number;
    now?: () => number;
}

export { createDiskStaging };

const ID_RE = /^[a-f0-9]{32}$/;

// How long an upload may go without a new piece before what arrived is saved as it is (the host's browser was
// closed or lost its connection). `after` uploads only start once the recording has stopped.
export const UPLOAD_IDLE_MS: Readonly<Record<UploadMode, number>> = Object.freeze({
    stream: 10 * 60_000,
    after: 12 * 60 * 60_000,
});
// How often uploads that stopped arriving are looked for (on one instance at a time).
const SWEEP_MS = 60_000;

// 2026-01-01T09:30:00.000Z -> 2026-01-01T093000 (like egress's {time}).
const fileStamp = (date: Date): string =>
    date
        .toISOString()
        .replace(/:/g, '')
        .replace(/\.\d+Z$/, '');

// Recordings made in the host's browser and uploaded to this server, piece by piece, while recording
// ("stream") or after it stopped ("after"). The pieces collect in `staging` (`dir` by default, or S3, see
// s3-storage.ts); once complete, the file is put together in `dir` and, with `storeInS3`, moved to S3. Every
// upload has its own random token, given only to the host who started it, so nobody else can add to, finish or
// delete it. Uploads in progress are kept in `state` (shared-state.ts), so with several app instances any of them
// can take the next piece. The parts are in recording-uploads/: sessions.ts (uploads in progress), limits.ts (disk
// and size guards), saver.ts (the finished recording) and disk-staging.ts.
// `onSaved(info)` is called for every saved recording (e.g. for the recording.finished webhook).
export function createRecordingUploads({
    dir,
    maxBytes,
    maxUploads = Infinity,
    minFreeBytes = 0,
    freeBytes = diskFreeBytes,
    storeInS3 = null,
    logger: log = createLogger('recording-uploads'),
    staging = createDiskStaging(dir, { logger: log }),
    state = createSharedState(),
    onSaved = () => {},
    idleMs = UPLOAD_IDLE_MS,
    sweepMs = SWEEP_MS,
    now = Date.now,
}: RecordingUploadsOptions) {
    const withLock = state.lock('recording-upload');
    // Counting and adding uploads in progress is one step, so concurrent starts can't exceed `maxUploads`.
    const withSlots = state.lock('recording-upload-slots');
    const idleLimit = (session: UploadSession) => idleMs[session.mode] ?? idleMs.stream;
    const sessions = createUploadSessions(state.kv, { idleLimit });
    const limits = createUploadLimits({ dir, maxBytes, maxUploads, minFreeBytes, freeBytes, sessions, log });
    const saver = createRecordingSaver({ dir, staging, sessions, storeInS3, onSaved, now, log });

    async function create({
        room,
        identity,
        mode,
        mimeType,
    }: {
        room: string;
        identity: string;
        mode: UploadMode;
        mimeType: string;
    }): Promise<RecordingUpload> {
        const ext = recordingExtension(mimeType);
        if (!ext) throw new HttpError(400, 'recordingFormatUnsupported');
        await limits.assertSlotFree();
        // The recording is put together here in the end, whatever the staging.
        await fs.mkdir(dir, { recursive: true });
        await limits.assertDiskSpace(0);
        const id = randomBytes(16).toString('hex');
        const token = randomBytes(32).toString('base64url');
        const startedAt = now();
        const filename = `${room}-${fileStamp(new Date(startedAt))}-${id.slice(0, 6)}.${ext}`;
        const session: UploadSession = {
            id,
            tokenHash: sha256(token).toString('hex'),
            room,
            identity,
            mode,
            contentType: `video/${ext}`,
            filename,
            next: 0,
            bytes: 0,
            startedAt,
            touchedAt: startedAt,
        };
        // Known before the file exists, so recoverInterrupted never takes it for a left-over one.
        await withSlots('all', async () => {
            await limits.assertSlotFree();
            await sessions.add(session);
        });
        try {
            await staging.create(session);
        } catch (err) {
            await sessions.forget(session);
            log.error('Could not create recording file', { file: filename, error: err });
            throw new HttpError(507, 'recordingStorageFailed');
        }
        log.info('Recording upload started', { room, id, mode });
        return { id, token, chunkBytes: RECORDING_CHUNK_MAX_BYTES, maxBytes };
    }

    // Throws unless `token` is the token of upload `id` (in progress, or lately finished).
    async function authorize(id: unknown, token: string): Promise<void> {
        const valid = typeof id === 'string' && ID_RE.test(id);
        const entry = valid ? (await sessions.load(id)) || (await sessions.finished(id)) : null;
        if (!entry) throw new HttpError(404, 'recordingUploadNotFound');
        if (!timingSafeEqual(sha256(token), Buffer.from(entry.tokenHash, 'hex'))) {
            throw new HttpError(403, 'recordingUploadForbidden');
        }
    }

    // Runs `fn(session)` alone for this upload, if it's still in progress once its turn comes. An upload that was
    // saved counts as finished even if its record in progress couldn't be removed then.
    const locked = <T>(id: string, fn: (session: UploadSession) => Promise<T>): Promise<T> =>
        withLock(id, async () => {
            const session = await sessions.load(id);
            if (session && (await sessions.isFinished(id))) await sessions.forget(session);
            else if (session) return fn(session);
            throw new HttpError(404, 'recordingUploadNotFound');
        });

    // Pieces are numbered from 0. A piece that was already received (its answer got lost) is accepted again
    // without being written twice; one that skips ahead is refused with the number expected next.
    const outOfOrder = (session: UploadSession) =>
        new HttpError(409, 'recordingChunkOutOfOrder', { details: { next: session.next } });

    async function append(
        id: string,
        token: string,
        index: number,
        data: Uint8Array | null | undefined,
    ): Promise<{ next: number; bytes: number }> {
        await authorize(id, token);
        return locked(id, async (session) => {
            if (index < session.next) return { next: session.next, bytes: session.bytes };
            if (index > session.next) throw outOfOrder(session);
            if (!data?.length) throw new HttpError(400, 'invalidBody');
            limits.assertFits(session, data.length);
            if (staging.local) await limits.assertDiskSpace(data.length);
            try {
                await staging.append(session, index, data);
            } catch (err) {
                log.error('Could not write recording', { id, file: session.filename, error: err });
                throw new HttpError(507, 'recordingStorageFailed');
            }
            session.next += 1;
            session.bytes += data.length;
            session.touchedAt = now();
            await sessions.save(session);
            return { next: session.next, bytes: session.bytes };
        });
    }

    async function discard(session: UploadSession): Promise<void> {
        await staging.discard(session);
        await sessions.forget(session);
    }

    // `chunks` is how many pieces the browser sent, so a missing last piece isn't mistaken for the end.
    async function finish(id: string, token: string, chunks: number): Promise<SavedResult> {
        await authorize(id, token);
        return withLock(id, async () => {
            // Finished already (the answer got lost): the same answer again.
            const finished = await sessions.finished(id);
            if (finished) return finished.result;
            const session = await sessions.load(id);
            if (!session) throw new HttpError(404, 'recordingUploadNotFound');
            if (chunks !== session.next) throw outOfOrder(session);
            if (!session.bytes) {
                await discard(session);
                throw new HttpError(400, 'recordingEmpty');
            }
            return saver.save(session);
        });
    }

    async function abort(id: string, token: string): Promise<void> {
        await authorize(id, token);
        if ((await sessions.isFinished(id)) || !(await sessions.load(id))) {
            throw new HttpError(409, 'recordingUploadFinished');
        }
        return locked(id, (session) => discard(session));
    }

    // Uploads that stopped arriving: whatever was received is kept (a recording cut short still plays).
    async function sweep() {
        const idle = (session: UploadSession) => now() - session.touchedAt >= idleLimit(session);
        for (const id of await sessions.activeIds()) {
            const session = await sessions.load(id);
            if (!session) {
                await sessions.removeId(id);
                continue;
            }
            if (!idle(session)) continue;
            await locked(id, async (current) => {
                // A piece may have arrived while waiting for the lock.
                if (!idle(current)) return;
                log.warn('Recording upload abandoned', { room: current.room, id, bytes: current.bytes });
                if (current.bytes) await saver.save(current, { complete: false });
                else await discard(current);
            }).catch((err: unknown) => {
                if (fieldOf(err, 'status') !== 404) log.error('Could not close an abandoned upload', { error: err });
            });
        }
    }

    // Uploads cut off by a restart of this server: keep what had arrived. Uploads another instance still has in
    // progress are left alone.
    async function recoverInterrupted() {
        await staging.recover?.(() => sessions.activeFiles(), saver.seekable);
    }

    const timer = sweepMs > 0 ? everyOnce(state, 'recording-uploads', sweepMs, sweep) : null;

    return {
        create,
        authorize,
        append,
        finish,
        abort,
        sweep,
        recoverInterrupted,
        close: () => clearInterval(timer ?? undefined),
    };
}

export type RecordingUploads = ReturnType<typeof createRecordingUploads>;
