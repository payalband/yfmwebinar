// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { FEEDBACK_COMMENT_MAX, FEEDBACK_RATING_MAX } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { bearerToken, fieldsOf } from '../util.ts';
import type { RequestHandler } from 'express';
import type { Feedback } from '../services/feedback.ts';

// A participant's time in a meeting can't be longer than this (a week, in seconds); anything else isn't sent.
const DURATION_MAX = 7 * 24 * 60 * 60;

const isWholeNumber = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

// Rating the meeting just left, with its token (still valid once you've left). The room comes from the token;
// a comment that's too long is cut short.
export function createFeedbackRouter({
    feedback,
    requireParticipant,
    limiter,
}: {
    feedback: Pick<Feedback, 'submit'>;
    requireParticipant: RequestHandler;
    limiter: RequestHandler;
}) {
    const router = Router();

    router.post('/', limiter, requireParticipant, async (req, res) => {
        const { rating, comment, duration } = fieldsOf(req.body);
        if (!isWholeNumber(rating, 1, FEEDBACK_RATING_MAX)) throw new HttpError(400, 'invalidRequest');
        const text = typeof comment === 'string' ? comment.trim().slice(0, FEEDBACK_COMMENT_MAX) : '';
        await feedback.submit(res.locals.participant.room, bearerToken(req), {
            rating,
            comment: text || null,
            duration: isWholeNumber(duration, 0, DURATION_MAX) ? duration : null,
        });
        res.json({ ok: true });
    });

    return router;
}
