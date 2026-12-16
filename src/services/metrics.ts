// SPDX-License-Identifier: AGPL-3.0-only
import { EgressStatus } from './livekit/sdk.ts';
import { Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { createLogger } from '../logger.ts';
import { isCheckRoom } from './livekit/connection-check.ts';
import { isStreamEgress } from './livekit/egress.ts';
import { errorMessage } from '../util.ts';
import type { Logger } from '../logger.ts';
import type { RoomService } from './livekit/gateway.ts';
import type { EgressService } from './livekit/clients.ts';

// What LiveKit reports, for /readyz and /metrics.
export type LivekitSnapshot =
    | {
          up: true;
          rooms: number;
          participants: number;
          // Egress jobs in progress by status, when recording or live streaming is on.
          egressJobs: Record<string, number> | null;
          liveStreams: number | null;
      }
    | { up: false };

export type LivekitProbe = () => Promise<LivekitSnapshot>;

const EGRESS_STATUSES: Partial<Record<EgressStatus, string>> = {
    [EgressStatus.EGRESS_STARTING]: 'starting',
    [EgressStatus.EGRESS_ACTIVE]: 'active',
    [EgressStatus.EGRESS_ENDING]: 'ending',
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Asks LiveKit for its rooms (and active egress jobs when recording or live streaming is on). Results are cached for `cacheMs`
// and concurrent callers share one request, so load balancer checks and scrapes can't flood LiveKit.
export function createLivekitProbe({
    roomService,
    egressClient = null,
    cacheMs = 5000,
    timeoutMs = 3000,
    logger: log = createLogger('metrics'),
}: {
    roomService: Pick<RoomService, 'listRooms'>;
    egressClient?: Pick<EgressService, 'listEgress'> | null;
    cacheMs?: number;
    timeoutMs?: number;
    logger?: Logger;
}): LivekitProbe {
    let cached: LivekitSnapshot | null = null;
    let cachedAt = 0;
    let inFlight: Promise<LivekitSnapshot> | null = null;
    let wasUp = true;

    async function check(): Promise<LivekitSnapshot> {
        try {
            const [allRooms, egress] = await withTimeout(
                Promise.all([roomService.listRooms(), egressClient?.listEgress({ active: true })]),
                timeoutMs,
            );
            // Rooms of the lobby's network check aren't meetings.
            const rooms = allRooms.filter((r) => !isCheckRoom(r.name));
            if (!wasUp) log.info('LiveKit is reachable again');
            wasUp = true;
            const egressJobs: Record<string, number> | null = egress
                ? Object.fromEntries(Object.values(EGRESS_STATUSES).map((s) => [s, 0]))
                : null;
            let liveStreams = 0;
            for (const e of egress || []) {
                const status = EGRESS_STATUSES[e.status];
                if (status && egressJobs) egressJobs[status] = (egressJobs[status] ?? 0) + 1;
                if (status && status !== 'ending' && isStreamEgress(e)) liveStreams++;
            }
            return {
                up: true,
                rooms: rooms.length,
                participants: rooms.reduce((sum, r) => sum + (r.numParticipants || 0), 0),
                egressJobs,
                liveStreams: egress ? liveStreams : null,
            };
        } catch (err) {
            if (wasUp) log.warn('LiveKit is unreachable', { error: errorMessage(err) });
            wasUp = false;
            return { up: false };
        }
    }

    return function snapshot() {
        if (cached && Date.now() - cachedAt < cacheMs) return Promise.resolve(cached);
        inFlight ??= check().then((result) => {
            cached = result;
            cachedAt = Date.now();
            inFlight = null;
            return result;
        });
        return inFlight;
    };
}

// Prometheus registry: Node.js process metrics plus LiveKit gauges read from `probe` on every scrape, and the
// meeting ratings this instance received (see services/feedback.ts).
// Room and participant counts are left out while LiveKit is unreachable rather than reported as 0.
export function createMetrics({ probe, egressEnabled = false }: { probe: LivekitProbe; egressEnabled?: boolean }) {
    const registry = new Registry();
    collectDefaultMetrics({ register: registry });
    const registers = [registry];

    new Gauge({
        name: 'mirotalk_livekit_up',
        help: 'Whether the LiveKit server API is reachable (1) or not (0)',
        registers,
        async collect() {
            this.set((await probe()).up ? 1 : 0);
        },
    });
    new Gauge({
        name: 'mirotalk_rooms',
        help: 'Meetings (LiveKit rooms) currently open',
        registers,
        async collect() {
            const s = await probe();
            if (s.up) this.set(s.rooms);
            else this.remove();
        },
    });
    new Gauge({
        name: 'mirotalk_participants',
        help: 'Participants connected across all meetings, as counted by LiveKit',
        registers,
        async collect() {
            const s = await probe();
            if (s.up) this.set(s.participants);
            else this.remove();
        },
    });
    if (egressEnabled) {
        new Gauge({
            name: 'mirotalk_egress_jobs',
            help: 'Recording and live streaming (LiveKit Egress) jobs in progress, by status',
            labelNames: ['status'],
            registers,
            async collect() {
                const s = await probe();
                this.reset();
                for (const [status, count] of Object.entries((s.up && s.egressJobs) || {})) this.set({ status }, count);
            },
        });
        new Gauge({
            name: 'mirotalk_live_streams',
            help: 'Meetings being streamed live (starting or active egress streams)',
            registers,
            async collect() {
                const s = await probe();
                if (s.up && s.liveStreams !== null) this.set(s.liveStreams);
                else this.remove();
            },
        });
    }

    // One bucket per star: _sum / _count is the average rating, the buckets how many gave each.
    const ratings = new Histogram({
        name: 'mirotalk_meeting_rating',
        help: 'Meeting ratings people gave after leaving (1-5 stars)',
        buckets: [1, 2, 3, 4, 5],
        registers,
    });

    return {
        contentType: registry.contentType,
        render: () => registry.metrics(),
        observeRating: (rating: number) => ratings.observe(rating),
    };
}

export type Metrics = ReturnType<typeof createMetrics>;
