// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { noStore } from '../util.ts';
import type { RequestHandler } from 'express';
import type { ConnectionCheckInfo } from '../../shared/api.ts';

// POST /api/connection-check – a LiveKit URL and token for the lobby's network check (see public/js/features/network-check/network-check.ts).
export function createConnectionCheckRouter({
    issueCheckToken,
    limiter,
}: {
    issueCheckToken: () => Promise<ConnectionCheckInfo>;
    limiter: RequestHandler;
}) {
    const router = Router();

    router.post('/', limiter, noStore, async (req, res) => {
        res.json(await issueCheckToken());
    });

    return router;
}
