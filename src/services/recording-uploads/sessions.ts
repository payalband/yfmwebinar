// SPDX-License-Identifier: AGPL-3.0-only
// Uploads in progress, and lately finished ones, in the shared state's key-value store (shared-state.ts), so with
// several app instances any of them can take the next piece.

// How long a finished upload answers a repeated finish (whose first answer got lost) with the same result.
const FINISHED_KEEP_MS = 60 * 60_000;
// How long an upload's record outlives its idle time, in case no instance is left to sweep it.
const SESSION_KEEP_MS = 60 * 60_000;

import type { Kv } from '../shared-state.ts';
import type { FinishedUpload, SavedResult, UploadSession } from './types.ts';

const keys = {
    session: (id: string) => `upload:${id}`,
    finished: (id: string) => `upload:done:${id}`,
    active: 'uploads',
};

// `idleLimit(session)` is how long the upload may go without a new piece.
export function createUploadSessions(kv: Kv, { idleLimit }: { idleLimit: (session: UploadSession) => number }) {
    // Written by this module only.
    const readJson = async <T>(key: string): Promise<T | null> => {
        const raw = await kv.get(key);
        if (!raw) return null;
        return JSON.parse(raw) as T;
    };

    const sessions = {
        load: (id: string) => readJson<UploadSession>(keys.session(id)),
        save: (session: UploadSession) =>
            kv.set(keys.session(session.id), JSON.stringify(session), { px: idleLimit(session) + SESSION_KEEP_MS }),
        // Saved and counted as in progress.
        async add(session: UploadSession): Promise<void> {
            await sessions.save(session);
            await kv.sadd(keys.active, session.id);
        },
        async forget(session: UploadSession): Promise<void> {
            await kv.del(keys.session(session.id));
            await kv.srem(keys.active, session.id);
        },
        removeId: (id: string) => kv.srem(keys.active, id),
        activeIds: () => kv.smembers(keys.active),
        activeCount: () => kv.scard(keys.active),
        // The file names of the uploads in progress.
        async activeFiles(): Promise<Set<string>> {
            const all = await Promise.all((await sessions.activeIds()).map(sessions.load));
            return new Set(all.filter((s): s is UploadSession => Boolean(s)).map((s) => s.filename));
        },
        // { tokenHash, result } of a finished upload, or null.
        finished: (id: string) => readJson<FinishedUpload>(keys.finished(id)),
        isFinished: async (id: string): Promise<boolean> => Boolean(await kv.get(keys.finished(id))),
        markFinished: (session: UploadSession, result: SavedResult) =>
            kv.set(keys.finished(session.id), JSON.stringify({ tokenHash: session.tokenHash, result }), {
                px: FINISHED_KEEP_MS,
            }),
    };
    return sessions;
}

export type UploadSessions = ReturnType<typeof createUploadSessions>;
