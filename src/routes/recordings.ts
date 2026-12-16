// SPDX-License-Identifier: AGPL-3.0-only
import express, { Router } from 'express';
import { RECORDING_CHUNK_MAX_BYTES } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { bearerToken, fieldsOf, noStore } from '../util.ts';
import type { Request, RequestHandler } from 'express';
import type { RecordingUploads } from '../services/recording-uploads.ts';

declare global {
    namespace Express {
        interface Locals {
            // Set by the recordings router once the upload's token is checked.
            upload: { id: string; token: string };
        }
    }
}

// Uploads of recordings made in the host's browser. Each upload is authorized by its own token
// (Authorization: Bearer <token>), which the server gives the host who started it (POST /api/host/recording/client/start).
function uploadToken(req: Request): string {
    const token = bearerToken(req);
    if (!token) throw new HttpError(401, 'missingToken');
    return token;
}

function chunkIndex(value: string): number {
    if (!/^\d{1,7}$/.test(value)) throw new HttpError(400, 'invalidRequest');
    return Number(value);
}

export function createRecordingsRouter({ uploads, limiter }: { uploads: RecordingUploads; limiter: RequestHandler }) {
    const router = Router();
    // Checked before the body is read, so nobody else can make the server take in a large piece.
    const authorized: RequestHandler<Record<string, string>> = async (req, res, next) => {
        res.locals.upload = { id: req.params.id, token: uploadToken(req) };
        await uploads.authorize(res.locals.upload.id, res.locals.upload.token);
        next();
    };

    router.put(
        '/:id/chunks/:index',
        limiter,
        noStore,
        authorized,
        express.raw({ type: 'application/octet-stream', limit: RECORDING_CHUNK_MAX_BYTES }),
        async (req, res) => {
            const index = chunkIndex(req.params.index);
            if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'invalidBody');
            const { id, token } = res.locals.upload;
            res.json({ ok: true, ...(await uploads.append(id, token, index, req.body)) });
        },
    );

    // Body: { chunks } – how many pieces were sent.
    router.post('/:id/finish', limiter, noStore, authorized, async (req, res) => {
        const chunks = fieldsOf(req.body).chunks;
        if (typeof chunks !== 'number' || !Number.isInteger(chunks) || chunks < 0) {
            throw new HttpError(400, 'invalidRequest');
        }
        const { id, token } = res.locals.upload;
        res.json({ ok: true, ...(await uploads.finish(id, token, chunks)) });
    });

    router.delete('/:id', limiter, noStore, authorized, async (req, res) => {
        const { id, token } = res.locals.upload;
        await uploads.abort(id, token);
        res.json({ ok: true });
    });

    return router;
}
