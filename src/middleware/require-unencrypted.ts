// SPDX-License-Identifier: AGPL-3.0-only
import { HttpError } from '../errors.ts';
import type { RequestHandler } from 'express';

// Answers 409 in an end-to-end encrypted meeting, for what would need the server to see or hear it (recording on
// the server, streaming, captions: ServerMedia in services/livekit/tokens.ts, which the join response turns off
// there): egress and the captions agent would only get noise. Runs after requireHost / requireModerator, which say
// whose meeting it is.
export function createRequireUnencrypted({ isE2ee }: { isE2ee: (room: string) => Promise<boolean> }): RequestHandler {
    return async function requireUnencrypted(req, res, next) {
        if (await isE2ee(res.locals.host.room)) throw new HttpError(409, 'e2eeOn');
        next();
    };
}
