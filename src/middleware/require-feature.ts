// SPDX-License-Identifier: AGPL-3.0-only
import { HttpError } from '../errors.ts';
import type { RequestHandler } from 'express';

// Answers 503 `message` (an error message key) unless the feature is turned on.
export const requireFeature =
    (on: unknown, message: string): RequestHandler =>
    (req, res, next) =>
        next(on ? undefined : new HttpError(503, message));
