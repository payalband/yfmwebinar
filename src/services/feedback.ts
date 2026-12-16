// SPDX-License-Identifier: AGPL-3.0-only
// Meeting feedback: the rating (and comment) someone gives after leaving a meeting. Nothing is kept here: it's
// counted in /metrics, logged and sent as the meeting.feedback webhook, for the operator's own tools to collect.
import { createLogger } from '../logger.ts';
import { sha256 } from '../util.ts';
import { feedbackEvent } from './webhooks.ts';
import type { Logger } from '../logger.ts';
import type { Metrics } from './metrics.ts';
import type { Kv } from './shared-state.ts';
import type { Webhooks, WebhookFeedback } from './webhooks.ts';

// Longer than a meeting token lives (TOKEN_TTL, 6 hours by default), so a token can't rate its meeting twice.
const ONCE_PER_TOKEN_MS = 24 * 60 * 60_000;

export function createFeedback({
    webhooks,
    metrics,
    kv,
    logger: log = createLogger('feedback'),
}: {
    webhooks: Pick<Webhooks, 'send'>;
    metrics: Pick<Metrics, 'observeRating'> | null;
    kv: Pick<Kv, 'set'>;
    logger?: Logger;
}) {
    return {
        // `token`: the meeting token it was sent with. One rating per token (each join gets a new one), so the
        // same participant can't skew the numbers by sending it again; returns whether this one counted.
        async submit(room: string, token: string, feedback: WebhookFeedback): Promise<boolean> {
            const key = `feedback:${sha256(token).toString('hex')}`;
            if (!(await kv.set(key, '1', { px: ONCE_PER_TOKEN_MS, nx: true }))) return false;
            metrics?.observeRating(feedback.rating);
            log.info('Meeting feedback', { room, ...feedback });
            webhooks
                .send(feedbackEvent(room, feedback))
                .catch((err: unknown) => log.error('Webhook dispatch failed', { error: err }));
            return true;
        },
    };
}

export type Feedback = ReturnType<typeof createFeedback>;
