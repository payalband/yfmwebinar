// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

declare global {
    namespace Express {
        interface Request {
            // Set by requestId() for every API request.
            id?: string;
        }
    }
}

export const REQUEST_ID_HEADER = 'X-Request-Id';

// Only ids a proxy or load balancer would set; anything else is replaced rather than logged.
const VALID_ID = /^[\w.:-]{8,128}$/;

// Gives every request an id (`req.id`): the one a proxy in front of the app set in X-Request-Id, or a new one.
// It's sent back in the same header and is in the request log and in server error answers, so a user's report
// can be matched with the logs.
export function requestId(): RequestHandler {
    return (req, res, next) => {
        const incoming = req.get(REQUEST_ID_HEADER);
        const id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
        req.id = id;
        res.setHeader(REQUEST_ID_HEADER, id);
        next();
    };
}
