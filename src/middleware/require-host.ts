// SPDX-License-Identifier: AGPL-3.0-only
import { ROLE_ATTRIBUTE } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { NOT_HOST } from '../services/room-access.ts';
import { isValidRoom } from '../validation.ts';
import { verifyAccessToken } from './require-participant.ts';
import type { AccessTokenVerifier } from './require-participant.ts';
import type { RoomAccess } from '../services/room-access.ts';
import type { RequestHandler } from 'express';

// Who is calling a host action: their meeting, identity and current role.
export interface HostContext {
    room: string;
    identity: string;
    role: string;
}

declare global {
    namespace Express {
        interface Locals {
            // Set by requireHost / requireModerator (the host routes).
            host: HostContext;
        }
    }
}

// Host actions are authorized with the caller's own LiveKit token (Authorization: Bearer <jwt>), which
// identifies them, and their current role in the meeting (`roles` lists the ones allowed).
export function createRequireHost({
    verifier,
    roomAccess,
    roles,
}: {
    verifier: AccessTokenVerifier;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
    roles: readonly string[];
}): RequestHandler {
    return async function requireHost(req, res, next) {
        const claims = await verifyAccessToken(req, verifier);

        const room = claims.video?.room;
        if (!isValidRoom(room) || !claims.sub) throw new HttpError(403, NOT_HOST);
        const role = await roomAccess.currentRole(room, claims.sub, {
            tokenRole: claims.attributes?.[ROLE_ATTRIBUTE],
            notBeforeSec: claims.nbf,
        });
        if (!roles.includes(role)) throw new HttpError(403, NOT_HOST);

        res.locals.host = { room, identity: claims.sub, role };
        next();
    };
}
