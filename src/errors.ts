// SPDX-License-Identifier: AGPL-3.0-only
import { translate, translateFor } from './i18n.ts';
import { createLogger } from './logger.ts';
import { errorMessage, fieldOf } from './util.ts';
import type { ErrorRequestHandler, Request, Response } from 'express';

export interface HttpErrorOptions {
    code?: string;
    values?: Record<string, unknown>;
    details?: Record<string, unknown>;
}

const log = createLogger('app');

// `key` names the message in src/locales/<lng>/errors.json; it's translated per request by errorHandler.
// `values` fill the message's placeholders. `message` is the English text (for logs and tests).
// `details` are extra fields for the response body (e.g. where an interrupted upload should continue).
export class HttpError extends Error {
    status: number;
    key: string;
    values?: Record<string, unknown>;
    code?: string;
    details?: Record<string, unknown>;

    constructor(status: number, key: string, { code, values, details }: HttpErrorOptions = {}) {
        super(String(translate(key, values)));
        this.status = status;
        this.key = key;
        this.values = values;
        this.code = code;
        this.details = details;
    }
}

export const isNotFound = (err: unknown): boolean =>
    fieldOf(err, 'status') === 404 || fieldOf(err, 'code') === 'not_found';

// A bug in this app (e.g. calling something that's undefined) rather than a LiveKit failure. fetch() reports
// network failures as a TypeError with a `cause`, so those still count as LiveKit being unreachable.
const isProgrammingError = (err: unknown): boolean =>
    err instanceof ReferenceError || (err instanceof TypeError && !err.cause);

// Maps LiveKit server API failures to client-friendly HTTP errors. `notFound` is a message key.
// Programming errors are passed on as they are, so errorHandler reports them as such (500), not as an outage.
export function livekitError(err: unknown, notFound = 'notFound'): unknown {
    if (err instanceof HttpError || isProgrammingError(err)) return err;
    if (isNotFound(err)) return new HttpError(404, notFound);
    log.error('LiveKit API error', { error: errorMessage(err) });
    return new HttpError(503, 'mediaServerUnreachable');
}

export function notFoundApi(req: Request, res: Response): void {
    res.status(404).json({ error: translateFor(req, 'notFound') });
}

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
    const type = fieldOf(err, 'type');
    if (type === 'entity.parse.failed' || type === 'entity.too.large') {
        res.status(400).json({ error: translateFor(req, 'invalidBody') });
        return;
    }
    if (err instanceof HttpError) {
        res.status(err.status).json({
            error: translateFor(req, err.key, err.values),
            ...(err.code ? { code: err.code } : {}),
            ...err.details,
        });
        return;
    }
    log.error('Unhandled error', { method: req.method, path: req.originalUrl, requestId: req.id, error: err });
    res.status(500).json({ error: translateFor(req, 'internal'), ...(req.id ? { requestId: req.id } : {}) });
};
