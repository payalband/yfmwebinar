// SPDX-License-Identifier: AGPL-3.0-only
// Reads the settings from environment variables (`env`, e.g. process.env), one section per feature. Nothing is
// checked here: see validate.ts.
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WEBHOOK_EVENTS } from './constants.ts';
import { csv, parseHostUsers, parseTrustProxy, toBool, toFloat, toHttpUrl, toInt } from './parse.ts';

// The environment variables settings are read from (e.g. process.env).
export type Env = Readonly<Record<string, string | undefined>>;

const MB = 1024 * 1024;

function livekitConfig(env: Env) {
    const url = env.LIVEKIT_URL || 'ws://localhost:7880';
    return {
        url,
        // URL the Node server uses for the LiveKit server API (defaults to LIVEKIT_URL over http/https)
        apiUrl: env.LIVEKIT_API_URL || toHttpUrl(url),
        apiKey: env.LIVEKIT_API_KEY || '',
        apiSecret: env.LIVEKIT_API_SECRET || '',
    };
}

// Recordings are uploaded to S3-compatible storage when S3_BUCKET is set, otherwise written by
// the egress service to RECORDING_DIR (a path inside the egress container, mounted to ./recordings).
function recordingConfig(env: Env) {
    return {
        enabled: toBool(env.RECORDING_ENABLED, false),
        layout: env.RECORDING_LAYOUT || 'grid',
        quality: env.RECORDING_QUALITY || '720p',
        localDir: (env.RECORDING_DIR || '/out').replace(/\/+$/, ''),
        s3: env.S3_BUCKET
            ? {
                  bucket: env.S3_BUCKET,
                  region: env.S3_REGION || '',
                  endpoint: env.S3_ENDPOINT || '',
                  accessKey: env.S3_ACCESS_KEY || '',
                  secret: env.S3_SECRET_KEY || '',
                  forcePathStyle: toBool(env.S3_FORCE_PATH_STYLE, false),
              }
            : null,
    };
}

// Live streaming to YouTube, Twitch, Facebook or any RTMP(S) server, through the same LiveKit Egress as server
// recording. STREAMING_ALLOWED_HOSTS ("a.rtmp.youtube.com,*.contribute.live-video.net") limits where hosts may
// stream; without it, any public host is allowed.
function streamingConfig(env: Env) {
    return {
        enabled: toBool(env.STREAMING_ENABLED, false),
        layout: env.STREAMING_LAYOUT || env.RECORDING_LAYOUT || 'grid',
        quality: env.STREAMING_QUALITY || '720p',
        allowedHosts: csv(env.STREAMING_ALLOWED_HOSTS).map((host) => host.toLowerCase()),
    };
}

// In-browser recording by the host (canvas + MediaRecorder). Independent of RECORDING_ENABLED (egress).
// With uploads on, the browser can send the recording to this server, which keeps it in CLIENT_RECORDING_DIR
// or moves it to S3 when S3_BUCKET is set.
function clientRecordingConfig(env: Env, rootDir: string) {
    return {
        enabled: toBool(env.CLIENT_RECORDING_ENABLED, true),
        uploads: toBool(env.CLIENT_RECORDING_UPLOADS, true),
        dir: path.resolve(rootDir, env.CLIENT_RECORDING_DIR || 'recordings'),
        maxBytes: toInt(env.CLIENT_RECORDING_MAX_MB, 4096) * MB,
        // Disk guards: uploads in progress at once, and the space always left free on the disk.
        maxUploads: toInt(env.CLIENT_RECORDING_MAX_UPLOADS, 20),
        minFreeBytes: toInt(env.CLIENT_RECORDING_MIN_FREE_MB, 1024) * MB,
        staging: (env.CLIENT_RECORDING_STAGING || 'auto').toLowerCase(),
    };
}

// Horizontal scaling (https://docs.mirotalk.com/mirotalk-lk/scaling/). Standalone (the default), one app instance keeps its state in memory;
// distributed, any number of instances behind a load balancer share it in Redis.
function scalingConfig(env: Env) {
    const mode = (env.SCALING_MODE || 'standalone').toLowerCase();
    return {
        mode,
        distributed: mode === 'distributed',
        redisUrl: env.REDIS_URL || '',
        keyPrefix: env.REDIS_KEY_PREFIX ?? 'mirotalk-lk:',
        instanceId: env.INSTANCE_ID || os.hostname(),
    };
}

// Single sign-on for hosts with any OpenID Connect provider (Google, Microsoft Entra ID, Keycloak...).
// Off unless OIDC_ISSUER or OIDC_CLIENT_ID is set.
function oidcConfig(env: Env) {
    if (!env.OIDC_ISSUER && !env.OIDC_CLIENT_ID) return null;
    return {
        issuer: env.OIDC_ISSUER || '',
        clientId: env.OIDC_CLIENT_ID || '',
        clientSecret: env.OIDC_CLIENT_SECRET || '',
        // Who may sign in: emails/usernames, "@domain" for a whole domain, or "*" for anyone the provider accepts.
        allowedUsers: csv(env.OIDC_ALLOWED_USERS).map((s) => s.toLowerCase()),
        name: env.OIDC_PROVIDER_NAME || 'SSO',
        scopes: env.OIDC_SCOPES || 'openid email profile',
        // Defaults to <the page's origin>/api/auth/oidc/callback.
        redirectUrl: env.OIDC_REDIRECT_URL || '',
        // Show signed-in hosts' pictures (the provider's, else their email's Gravatar) in meetings.
        avatars: toBool(env.OIDC_AVATARS, true),
    };
}

// Default host login when HOST_USERS is unset: only `admin` can sign in on the first page.
const DEFAULT_HOST_USERS = 'admin:YFM@2026';

// When HOST_USERS or OIDC_* is set, only signed-in hosts can start meetings; guests can still join running ones.
function hostAuthConfig(env: Env) {
    return {
        users: parseHostUsers(env.HOST_USERS ?? DEFAULT_HOST_USERS),
        sessionHours: toInt(env.HOST_SESSION_HOURS, 12),
        // Signs host sessions and single sign-on state; LIVEKIT_API_SECRET when unset.
        sessionSecret: env.SESSION_SECRET || '',
        oidc: oidcConfig(env),
    };
}

// GET /metrics (Prometheus). Optional bearer token; otherwise keep it off the internet at the proxy. `cacheMs` (how
// long LiveKit's numbers are kept, see createLivekitProbe) has a default; tests set it.
function metricsConfig(env: Env): { enabled: boolean; token: string; cacheMs?: number } {
    return {
        enabled: toBool(env.METRICS_ENABLED, false),
        token: env.METRICS_TOKEN || '',
    };
}

// `rootDir` is the repository root (relative paths are resolved from there) and `version` the app's version.
export function loadConfig(env: Env, { rootDir, version }: { rootDir: string; version: string }) {
    return {
        rootDir,
        nodeEnv: env.NODE_ENV || 'development',
        isProd: env.NODE_ENV === 'production',
        host: env.HOST || '0.0.0.0',
        port: toInt(env.PORT, 3030),
        trustProxy: parseTrustProxy(env.TRUST_PROXY),
        livekit: livekitConfig(env),
        tokenTtl: env.TOKEN_TTL || '6h',
        // Sites that may show the app in an <iframe> (CSP frame-ancestors). Empty = this site only.
        embed: {
            allowedOrigins: csv(env.EMBED_ALLOWED_ORIGINS),
        },
        // Rooms the support widget (/widget.js) may ask "is a host here?" about, from any site. Empty = none.
        widget: {
            onlineRooms: csv(env.WIDGET_ONLINE_ROOMS),
        },
        rateLimit: {
            windowMs: toInt(env.RATE_LIMIT_WINDOW_MS, 60_000),
            max: toInt(env.RATE_LIMIT_MAX, 30),
        },
        recording: recordingConfig(env),
        streaming: streamingConfig(env),
        clientRecording: clientRecordingConfig(env, rootDir),
        scaling: scalingConfig(env),
        // Live captions through the LiveKit Agents worker in agent/ (which reads the STT_* settings itself).
        captions: {
            enabled: toBool(env.CAPTIONS_ENABLED, false),
            agentName: env.CAPTIONS_AGENT_NAME || 'mirotalk-lk-captions',
        },
        // The shared whiteboard (Excalidraw), synced between participants over LiveKit: no extra server needed.
        whiteboard: {
            enabled: toBool(env.WHITEBOARD_ENABLED, true),
        },
        // Outgoing webhooks: LiveKit notifies the app (POST /api/webhooks/livekit), which forwards
        // room.started / room.ended / recording.finished / stream.finished (and participant.joined / participant.left
        // if WEBHOOK_EVENTS asks for them) to these URLs, signed with WEBHOOK_SECRET, as well as the app's own
        // meeting.feedback.
        webhooks: {
            urls: csv(env.WEBHOOK_URLS),
            secret: env.WEBHOOK_SECRET || '',
            events: env.WEBHOOK_EVENTS ? csv(env.WEBHOOK_EVENTS) : DEFAULT_WEBHOOK_EVENTS,
        },
        metrics: metricsConfig(env),
        // Who joined and left each meeting, and when (from LiveKit's participant webhooks), kept for a day for its
        // hosts and co-hosts to download as a CSV file.
        attendance: {
            enabled: toBool(env.ATTENDANCE_ENABLED, true),
        },
        // Asking people to rate the meeting (1-5 stars and a comment) once they leave it: sent as the
        // meeting.feedback webhook and counted in /metrics. FEEDBACK_URL adds a link to your own survey.
        feedback: {
            enabled: toBool(env.FEEDBACK_ENABLED, true),
            url: env.FEEDBACK_URL || '',
            minSeconds: toInt(env.FEEDBACK_MIN_SECONDS, 60),
        },
        // Optional web analytics (Umami or a compatible tracker): the script is added to the pages.
        stats: {
            enabled: toBool(env.STATS_ENABLED, false),
            src: env.STATS_SRC || '',
            id: env.STATS_ID || '',
        },
        // A public home page at / (landing.html) before the lobby. Off by default: / opens the lobby. Invite links
        // (/?room=...) always open the lobby.
        landing: {
            enabled: toBool(env.LANDING_ENABLED, false),
            // Snow on the home page from December 1 to January 6.
            snow: toBool(env.LANDING_SNOW, true),
        },
        // The app's default branding, with BRAND_* settings available for deployments that need another name/logo.
        branding: {
            name: env.BRAND_NAME?.trim() || 'YFM Webinar',
            // Unset: the translated tagline; set but empty: none.
            tagline: env.BRAND_TAGLINE === undefined ? null : env.BRAND_TAGLINE.trim(),
            logo: env.BRAND_LOGO?.trim() || '',
            favicon: env.BRAND_FAVICON?.trim() || '',
        },
        // Link previews (Open Graph / Twitter Card) added to the pages; every text and the image can be rebranded.
        openGraph: {
            enabled: toBool(env.OG_ENABLED, true),
            url: env.OG_URL || '',
            siteName: env.OG_SITE_NAME || env.BRAND_NAME?.trim() || 'YFM Webinar',
            title: env.OG_TITLE || env.BRAND_NAME?.trim() || 'YFM Webinar',
            description: env.OG_DESCRIPTION?.trim() || '',
            image: env.OG_IMAGE || '/images/brand/yfm-webinar-logo.png',
            imageAlt: env.OG_IMAGE_ALT || 'YFM Webinar logo',
            twitterSite: env.OG_TWITTER_SITE || '',
        },
        // Optional error tracking with any Sentry-compatible DSN (Sentry, Better Stack Errors, GlitchTip...).
        errorReporting: {
            dsn: env.SENTRY_DSN || '',
            environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || 'development',
            release: env.SENTRY_RELEASE || `mirotalk-lk@${version}`,
            sampleRate: toFloat(env.SENTRY_SAMPLE_RATE, 1),
        },
        log: {
            level: env.LOG_LEVEL || 'info',
            // JSON lines in production for log collectors; readable text in development.
            format: env.LOG_FORMAT || (env.NODE_ENV === 'production' ? 'json' : 'pretty'),
        },
        // Optional time limit per meeting: everyone is warned before the end, then the meeting is ended for all.
        meetingLimit: {
            maxMinutes: env.MAX_MEETING_MINUTES ? Number(env.MAX_MEETING_MINUTES) : 0,
        },
        hostAuth: hostAuthConfig(env),
        // Scheduled meetings saved by the signed-in admin (data/scheduled-meetings.json by default; "" for memory-only).
        scheduledMeetings: {
            file:
                env.SCHEDULED_MEETINGS_FILE === ''
                    ? ''
                    : path.resolve(rootDir, env.SCHEDULED_MEETINGS_FILE || 'data/scheduled-meetings.json'),
        },
    };
}

// The app's settings (see loadConfig).
export type Config = ReturnType<typeof loadConfig>;
