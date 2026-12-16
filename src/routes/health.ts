// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { noStore, safeEqual } from '../util.ts';
import type { LivekitProbe, Metrics } from '../services/metrics.ts';
import type { SharedState } from '../services/shared-state.ts';

const REDIS_PING_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// GET /healthz – liveness: the process is up (Docker healthcheck, uptime monitors).
// GET /readyz  – readiness: LiveKit's server API is reachable too, and Redis with several app instances
//                (`sharedState`, SCALING_MODE=distributed) (load balancers).
// GET /metrics – Prometheus metrics, only when METRICS_ENABLED; requires `Bearer <METRICS_TOKEN>` if that is set.
export function createHealthRouter({
    probe,
    sharedState = null,
    metrics,
    metricsToken,
    limiter,
}: {
    probe: LivekitProbe;
    sharedState?: Pick<SharedState, 'ping'> | null;
    metrics: Metrics | null;
    metricsToken?: string;
    limiter: RequestHandler;
}) {
    const router = Router();

    const redisUp = async (state: Pick<SharedState, 'ping'>) => {
        try {
            await withTimeout(state.ping(), REDIS_PING_TIMEOUT_MS);
            return true;
        } catch {
            return false;
        }
    };

    router.get('/healthz', (req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()) }));

    router.get('/readyz', noStore, async (req, res) => {
        const [{ up: livekit }, redis] = await Promise.all([probe(), sharedState ? redisUp(sharedState) : null]);
        const up = livekit && redis !== false;
        res.status(up ? 200 : 503).json({
            status: up ? 'ok' : 'unavailable',
            livekit: livekit ? 'up' : 'down',
            ...(sharedState ? { redis: redis ? 'up' : 'down' } : {}),
        });
    });

    if (metrics) {
        router.get('/metrics', limiter, noStore, async (req, res) => {
            if (metricsToken && !safeEqual(req.get('Authorization') || '', `Bearer ${metricsToken}`)) {
                res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'Unauthorized' });
                return;
            }
            res.type(metrics.contentType).send(await metrics.render());
        });
    }

    return router;
}
