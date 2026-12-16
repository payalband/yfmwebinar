// SPDX-License-Identifier: AGPL-3.0-only
import { HttpError } from '../errors.ts';
import { bearerToken } from '../util.ts';
import { isValidRoom } from '../validation.ts';
import type { ClaimGrants, TokenVerifier } from '../services/livekit/sdk.ts';
import type { Request, RequestHandler } from 'express';

// Who is calling a participant action: their meeting and identity, from their own token.
export interface ParticipantContext {
    room: string;
    identity: string;
}

declare global {
    namespace Express {
        interface Locals {
            // Set by requireParticipant (routes that use it).
            participant: ParticipantContext;
        }
    }
}

// What checks a token: LiveKit's TokenVerifier.
export type AccessTokenVerifier = Pick<TokenVerifier, 'verify'>;

// Verifies the caller's own LiveKit token (Authorization: Bearer <jwt>) and returns its claims.
export async function verifyAccessToken(req: Request, verifier: AccessTokenVerifier): Promise<ClaimGrants> {
    const token = bearerToken(req);
    if (!token) throw new HttpError(401, 'missingToken');
    try {
        return await verifier.verify(token);
    } catch {
        throw new HttpError(401, 'invalidToken');
    }
}

// Participant actions act only on the caller's own session: the room and identity come from the token.
export function createRequireParticipant({ verifier }: { verifier: AccessTokenVerifier }): RequestHandler {
    return async function requireParticipant(req, res, next) {
        const claims = await verifyAccessToken(req, verifier);
        const room = claims.video?.room;
        if (!isValidRoom(room) || !claims.sub) throw new HttpError(401, 'invalidToken');
        res.locals.participant = { room, identity: claims.sub };
        next();
    };
}
