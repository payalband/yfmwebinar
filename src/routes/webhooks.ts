// SPDX-License-Identifier: AGPL-3.0-only
import express from 'express';
import { HttpError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import type { Logger } from '../logger.ts';
import { errorMessage } from '../util.ts';
import type { RequestHandler } from 'express';
import type { WebhookEvent, WebhookReceiver } from '../services/livekit/sdk.ts';
import type { Webhooks } from '../services/webhooks.ts';

// POST /api/webhooks/livekit – events from LiveKit (livekit.yaml `webhook:`), signed with the LiveKit API key.
// Answers right away; forwarding to WEBHOOK_URLS (and `onEvent(event)`, the app's own handling) happens in the
// background so LiveKit isn't held up.
export function createWebhooksRouter({
    receiver,
    webhooks,
    limiter,
    onEvent = null,
    logger: log = createLogger('webhooks'),
}: {
    receiver: Pick<WebhookReceiver, 'receive'>;
    webhooks: Pick<Webhooks, 'dispatch'>;
    limiter: RequestHandler;
    onEvent?: ((event: WebhookEvent) => void) | null;
    logger?: Logger;
}) {
    const router = express.Router();

    router.post(
        '/livekit',
        limiter,
        // LiveKit sends `application/webhook+json`; the signature covers the exact bytes.
        express.raw({ type: () => true, limit: '64kb' }),
        async (req, res) => {
            const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
            let event;
            try {
                event = await receiver.receive(body, req.get('Authorization'));
            } catch (err) {
                log.warn('Rejected LiveKit webhook', { error: errorMessage(err) });
                throw new HttpError(401, 'invalidWebhookSignature');
            }
            res.json({ ok: true });
            onEvent?.(event);
            webhooks.dispatch(event).catch((err: unknown) => log.error('Webhook dispatch failed', { error: err }));
        },
    );

    return router;
}
