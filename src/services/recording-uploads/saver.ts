// SPDX-License-Identifier: AGPL-3.0-only
// Turns a complete (or abandoned) upload into a recording: the pieces are put together in `dir`, made seekable,
// moved to S3 with `storeInS3`, and `onSaved(info)` is told (e.g. for the recording.finished webhook).
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '../../errors.ts';
import { makeWebmSeekable } from '../webm.ts';
import type { Logger } from '../../logger.ts';
import type { UploadSessions } from './sessions.ts';
import type { SavedRecording, SavedResult, StoreInS3, UploadSession, UploadStaging } from './types.ts';

export interface RecordingSaverOptions {
    dir: string;
    staging: UploadStaging;
    sessions: Pick<UploadSessions, 'markFinished' | 'forget'>;
    storeInS3: StoreInS3 | null;
    onSaved: (saved: SavedRecording) => unknown;
    now: () => number;
    log: Logger;
}

export function createRecordingSaver({ dir, staging, sessions, storeInS3, onSaved, now, log }: RecordingSaverOptions) {
    // Browsers record WebM without a duration or index: add them, so players can seek (null if not WebM).
    // A file that can't be fixed is kept as it was recorded.
    async function seekable(filePath: string): Promise<number | null> {
        try {
            return await makeWebmSeekable(filePath);
        } catch (err) {
            log.warn('Could not make the recording seekable; it was kept as recorded', { file: filePath, error: err });
            return null;
        }
    }

    // Where the recording ends up: S3 if that works, otherwise it stays on disk.
    async function store(filePath: string, session: UploadSession): Promise<Pick<SavedResult, 'location' | 'storage'>> {
        if (!storeInS3) return { location: filePath, storage: 'local' };
        try {
            return { location: await storeInS3(filePath, session.filename, session.contentType), storage: 's3' };
        } catch (err) {
            log.error('Could not upload the recording to S3; it was kept on disk', { file: filePath, error: err });
            return { location: filePath, storage: 'local' };
        }
    }

    // Not waited for (webhooks may retry for a while); failures are only logged.
    function notify(saved: SavedRecording): void {
        const hookFailed = (err: unknown) => log.error('Recording saved hook failed', { error: err });
        try {
            Promise.resolve(onSaved(saved)).catch(hookFailed);
        } catch (err) {
            hookFailed(err);
        }
    }

    async function save(session: UploadSession, { complete = true } = {}): Promise<SavedResult> {
        const filePath = path.join(dir, session.filename);
        try {
            await staging.assemble(session, filePath);
        } catch (err) {
            // The upload stays as it is, so finishing can be tried again.
            log.error('Could not save recording', { file: filePath, error: err });
            throw new HttpError(507, 'recordingStorageFailed');
        }
        const size = (await seekable(filePath)) ?? session.bytes;
        const { location, storage } = await store(filePath, session);
        const endedAt = new Date(now());
        const result: SavedResult = { file: session.filename, location, storage, size };
        // Noted as finished before anything else happens: if this fails, the upload is still in progress, with
        // everything needed to finish it again.
        await sessions.markFinished(session, result);
        await sessions
            .forget(session)
            .catch((err: unknown) => log.warn('Could not clear a saved upload', { id: session.id, error: err }));
        log.info('Recording saved', { room: session.room, id: session.id, file: location, size });
        if (storage === 's3') await fs.rm(filePath, { force: true }).catch(() => {});
        notify({
            id: session.id,
            room: session.room,
            identity: session.identity,
            file: session.filename,
            location,
            storage,
            size,
            complete,
            startedAt: new Date(session.startedAt),
            endedAt,
        });
        await staging
            .cleanup(session)
            .catch((err: unknown) =>
                log.warn('Could not remove the pieces of a saved recording', { id: session.id, error: err }),
            );
        return result;
    }

    return { save, seekable };
}
