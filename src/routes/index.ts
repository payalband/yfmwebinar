// SPDX-License-Identifier: AGPL-3.0-only
// Mounts the health checks and every /api route on `app`, with the services from container.ts.
import { rateLimit } from 'express-rate-limit';
import { ROLES } from '../../shared/constants.ts';
import { notFoundApi } from '../errors.ts';
import { translateFor } from '../i18n.ts';
import { createRequireHost } from '../middleware/require-host.ts';
import { createRequireParticipant } from '../middleware/require-participant.ts';
import { createRequireUnencrypted } from '../middleware/require-unencrypted.ts';
import { createAttendanceRouter } from './attendance.ts';
import { createAuthRouter } from './auth.ts';
import { createConnectionCheckRouter } from './connection-check.ts';
import { createFeedbackRouter } from './feedback.ts';
import { createHandRouter } from './hand.ts';
import { createHealthRouter } from './health.ts';
import { createMeetingRouter } from './host/meeting.ts';
import { createParticipantsRouter } from './host/participants.ts';
import { createRecordingRouter } from './host/recording.ts';
import { createRolesRouter } from './host/roles.ts';
import { createWaitingRoomRouter } from './host/waiting-room.ts';
import { createKnockRouter } from './knock.ts';
import { createRecordingsRouter } from './recordings.ts';
import { createScheduledMeetingsRouter } from './scheduled-meetings.ts';
import { createTokenRouter } from './token.ts';
import { createWebhooksRouter } from './webhooks.ts';
import { createWidgetRouter } from './widget.ts';
import { toOrigins } from '../config/parse.ts';
import type { Express, Request, RequestHandler } from 'express';
import type { Options as RateLimitOptions } from 'express-rate-limit';
import type { Config } from '../config.ts';
import type { Services } from '../container.ts';
import type { SharedState } from '../services/shared-state.ts';

// Per-IP rate limits: RATE_LIMIT_MAX requests per RATE_LIMIT_WINDOW_MS, unless `overrides` say otherwise.
// Each limiter counts separately under its `name`; with several app instances (SCALING_MODE=distributed) the
// counts are shared, so a client gets the same limit whichever instance answers.
const limiterFactory =
    ({ windowMs, max }: Config['rateLimit'], state: SharedState | undefined) =>
    (name: string, overrides: Partial<RateLimitOptions> = {}): RequestHandler => {
        const store = state?.rateLimitStore(name);
        return rateLimit({
            windowMs,
            limit: max,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            message: (req: Request) => ({ error: translateFor(req, 'tooManyRequests') }),
            ...(store ? { store } : {}),
            ...overrides,
        });
    };

// Host and co-host actions. Only the host can end the meeting or change roles; co-hosts can do everything else
// hosts can.
function mountHostApi(app: Express, { services, limiter }: { services: Services; limiter: RequestHandler }) {
    const { host, verifier, roomAccess, isE2ee } = services;
    const requireHost = createRequireHost({ verifier, roomAccess, roles: [ROLES.HOST] });
    const requireModerator = createRequireHost({ verifier, roomAccess, roles: [ROLES.HOST, ROLES.COHOST] });
    const requireParticipant = createRequireParticipant({ verifier });
    // After requireModerator: it checks the caller's meeting.
    const requireUnencrypted = createRequireUnencrypted({ isE2ee });

    app.use(
        '/api/host',
        createParticipantsRouter({ participants: host.participants, limiter, requireModerator }),
        createRolesRouter({ roles: host.roles, limiter, requireHost }),
        createMeetingRouter({
            meeting: host.meeting,
            webinar: host.webinar,
            captions: services.captions,
            whiteboard: Boolean(services.whiteboard),
            limiter,
            requireHost,
            requireModerator,
            requireUnencrypted,
        }),
        createRecordingRouter({
            recording: host.recording,
            streaming: host.streaming,
            serverRecording: Boolean(services.recorder),
            clientRecording: services.clientRecording,
            uploads: Boolean(services.uploads),
            limiter,
            requireModerator,
            requireParticipant,
            requireUnencrypted,
        }),
        createWaitingRoomRouter({ waitingRoom: host.waitingRoom, limiter, requireModerator }),
    );
    return { requireParticipant };
}

export function mountApi(app: Express, { config, services }: { config: Config; services: Services }): void {
    const createLimiter = limiterFactory(config.rateLimit, services.state);
    const { hostAuth, sso, roomAccess, issueJoin, waitingRoom, uploads } = services;

    app.use(
        createHealthRouter({
            probe: services.probe,
            sharedState: services.state?.distributed ? services.state : null,
            metrics: services.metrics,
            metricsToken: config.metrics?.token,
            limiter: createLimiter('metrics'),
        }),
    );

    app.use(
        '/api/auth',
        createAuthRouter({
            hostAuth,
            sso,
            // Only failed attempts count, to slow down password guessing.
            loginLimiter: createLimiter('login', {
                windowMs: 15 * 60_000,
                limit: 10,
                skipSuccessfulRequests: true,
                message: (req: Request) => ({ error: translateFor(req, 'tooManySignInAttempts') }),
            }),
            ssoLimiter: createLimiter('sso'),
        }),
    );
    app.use(
        '/api/scheduled-meetings',
        createScheduledMeetingsRouter({
            scheduledMeetings: services.scheduledMeetings,
            hostAuth,
            limiter: createLimiter('scheduled-meetings'),
        }),
    );
    app.use(
        '/api',
        createTokenRouter({
            roomAccess,
            issueJoin,
            waitingRoom,
            hostAuth,
            scheduledMeetings: services.scheduledMeetings,
            isRoomEnded: services.isRoomEnded,
            limiter: createLimiter('token'),
            statusLimiter: createLimiter('room-status', { limit: config.rateLimit.max * 4 }),
        }),
    );
    app.use(
        '/api/connection-check',
        createConnectionCheckRouter({
            issueCheckToken: services.issueCheckToken,
            limiter: createLimiter('connection-check'),
        }),
    );
    // Guests in the waiting room poll every couple of seconds, possibly several from one office network.
    app.use(
        '/api/knock',
        createKnockRouter({ waitingRoom, limiter: createLimiter('knock', { limit: config.rateLimit.max * 10 }) }),
    );
    // The support widget asks once when a site's page loads, then about every half minute while it shows whether
    // someone is online; many visitors may share one network.
    app.use(
        '/api/widget',
        createWidgetRouter({
            roomAccess,
            embedOrigins: toOrigins(config.embed.allowedOrigins),
            onlineRooms: config.widget.onlineRooms,
            limiter: createLimiter('widget', { limit: config.rateLimit.max * 4 }),
        }),
    );
    const { requireParticipant } = mountHostApi(app, { services, limiter: createLimiter('host') });
    // A browser uploading its recording sends a piece every couple of seconds (or as fast as it can afterwards).
    if (uploads) {
        app.use(
            '/api/recordings',
            createRecordingsRouter({
                uploads,
                limiter: createLimiter('recordings', { limit: config.rateLimit.max * 40 }),
            }),
        );
    }
    // Everyone in a meeting may raise a hand, so this gets more headroom than the per-IP default.
    app.use(
        '/api/hand',
        createHandRouter({
            gateway: services.gateway,
            requireParticipant,
            limiter: createLimiter('hand', { limit: config.rateLimit.max * 4 }),
        }),
    );
    if (services.feedback) {
        app.use(
            '/api/feedback',
            createFeedbackRouter({
                feedback: services.feedback,
                requireParticipant,
                limiter: createLimiter('feedback'),
            }),
        );
    }
    if (services.attendance) {
        app.use(
            '/api/attendance',
            createAttendanceRouter({
                attendance: services.attendance,
                roomAccess,
                requireParticipant,
                limiter: createLimiter('attendance'),
            }),
        );
    }
    // LiveKit posts every room/recording event here; only signed requests are accepted.
    app.use(
        '/api/webhooks',
        createWebhooksRouter({
            receiver: services.webhookReceiver,
            webhooks: services.webhooks,
            onEvent: services.onLivekitEvent,
            limiter: createLimiter('webhooks', { limit: config.rateLimit.max * 20 }),
        }),
    );
    app.use('/api', notFoundApi);
}
