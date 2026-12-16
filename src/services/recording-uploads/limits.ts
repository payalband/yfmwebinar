// SPDX-License-Identifier: AGPL-3.0-only
// Disk guards, since anyone who starts a meeting may upload: at most `maxUploads` at a time, and pieces are refused
// (507, which the browser retries later) while less than `minFreeBytes` would be left on the disk. A recording may
// be at most `maxBytes`.
import fs from 'node:fs/promises';
import { HttpError } from '../../errors.ts';
import type { Logger } from '../../logger.ts';
import type { UploadSessions } from './sessions.ts';
import type { UploadSession } from './types.ts';

export const mb = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

export const diskFreeBytes = async (dir: string): Promise<number> => {
    const { bavail, bsize } = await fs.statfs(dir);
    return bavail * bsize;
};

export interface UploadLimitsOptions {
    dir: string;
    maxBytes: number;
    maxUploads: number;
    minFreeBytes: number;
    freeBytes: (dir: string) => Promise<number>;
    sessions: Pick<UploadSessions, 'activeCount'>;
    log: Logger;
}

export function createUploadLimits({
    dir,
    maxBytes,
    maxUploads,
    minFreeBytes,
    freeBytes,
    sessions,
    log,
}: UploadLimitsOptions) {
    return {
        async assertDiskSpace(bytes: number): Promise<void> {
            if (!minFreeBytes) return;
            let free;
            try {
                free = await freeBytes(dir);
            } catch (err) {
                // Unknown free space doesn't stop recordings; the write itself still fails if the disk is full.
                log.warn('Could not check free disk space', { dir, error: err });
                return;
            }
            if (free - bytes < minFreeBytes) {
                log.warn('Recording upload refused: the disk is almost full', { dir, freeMb: mb(free) });
                throw new HttpError(507, 'recordingStorageFull');
            }
        },

        async assertSlotFree(): Promise<void> {
            if ((await sessions.activeCount()) >= maxUploads) {
                log.warn('Recording upload refused: too many uploads in progress', { maxUploads });
                throw new HttpError(503, 'recordingUploadsBusy');
            }
        },

        assertFits(session: UploadSession, bytes: number): void {
            if (session.bytes + bytes > maxBytes) {
                throw new HttpError(413, 'recordingTooLarge', { values: { max: mb(maxBytes) } });
            }
        },
    };
}
