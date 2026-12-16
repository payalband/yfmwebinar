// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '../../logger.ts';
import { fieldOf, writeAll } from '../../util.ts';
import type { Logger } from '../../logger.ts';
import type { UploadSession, UploadStaging } from './types.ts';

const PART = '.part';

// Upload staging in `dir`: the pieces go into `<file>.part`, which becomes the recording once complete. Every app
// instance must see the same `dir` (e.g. NFS) when several run (SCALING_MODE=distributed). s3-storage.ts has the
// same interface with the pieces in S3.
export function createDiskStaging(
    dir: string,
    { logger: log = createLogger('recording-uploads') }: { logger?: Logger } = {},
): UploadStaging {
    const partPath = (session: UploadSession) => path.join(dir, `${session.filename}${PART}`);
    return {
        local: true,
        async create(session) {
            await fs.writeFile(partPath(session), '', { flag: 'wx', mode: 0o640 });
        },
        // Written where the piece belongs, so a piece sent again is never added twice, even if this instance
        // stopped between writing it and noting it.
        async append(session, index, data) {
            const file = await fs.open(partPath(session), 'r+');
            try {
                await writeAll(file, data, session.bytes);
                await file.truncate(session.bytes + data.length);
            } catch (err) {
                // Drop whatever part of the piece was written, so the browser can simply send it again.
                await file.truncate(session.bytes).catch(() => {});
                throw err;
            } finally {
                await file.close();
            }
        },
        async assemble(session, filePath) {
            try {
                // Without a piece that was written but never noted (this instance stopped in between).
                await fs.truncate(partPath(session), session.bytes);
                await fs.rename(partPath(session), filePath);
            } catch (err) {
                // Renamed already by an attempt that failed afterwards.
                if (fieldOf(err, 'code') !== 'ENOENT' || !(await fs.stat(filePath).catch(() => null))) throw err;
            }
        },
        async discard(session) {
            await fs.rm(partPath(session), { force: true });
        },
        async cleanup() {},
        // `.part` files no upload in progress owns were cut off by a restart: what had arrived is kept.
        // `knownFiles()` is asked after listing the files: an upload is noted before its file is created, so one
        // that another instance is just starting is never taken for a left-over.
        async recover(knownFiles, fix) {
            const files = (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith(PART));
            if (!files.length) return;
            const known = await knownFiles();
            for (const name of files) {
                const to = path.join(dir, name.slice(0, -PART.length));
                if (known.has(path.basename(to))) continue;
                const from = path.join(dir, name);
                const { size } = await fs.stat(from);
                if (!size) {
                    await fs.rm(from, { force: true });
                    continue;
                }
                await fs.rename(from, to);
                await fix(to);
                log.warn('Kept an interrupted recording upload', { file: to, size });
            }
        },
    };
}
