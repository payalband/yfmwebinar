// SPDX-License-Identifier: AGPL-3.0-only
// Checks the settings (load.ts) before the app starts: validateConfig returns what's wrong (the app refuses to
// start), configWarnings what works but is risky. One small check per feature, run in a fixed order.
import { isIP } from 'node:net';
import { HASHED_PASSWORD_RE, isHashedPassword } from './host-passwords.ts';
import { httpOrigin } from '../util.ts';
import {
    HOST_USERNAME_RE,
    LOG_FORMATS,
    LOG_LEVELS,
    OIDC_CALLBACK_PATH,
    RECORDING_LAYOUTS,
    RECORDING_QUALITIES,
    SCALING_MODES,
    STREAMING_QUALITIES,
    UPLOAD_STAGINGS,
    WEBHOOK_EVENTS,
} from './constants.ts';
import { csv, toOrigin } from './parse.ts';
import { uploadStaging } from './upload-staging.ts';
import { isValidRoomName } from '../../shared/constants.ts';
import type { Config } from './load.ts';

const PROXY_NAMES = ['loopback', 'linklocal', 'uniquelocal'];

const isHttpUrl = (value: string): boolean => httpOrigin(value) !== null;

const isProxyAddress = (entry: string): boolean => {
    const [ip, bits, ...rest] = entry.split('/');
    if (rest.length || !isIP(ip)) return PROXY_NAMES.includes(entry);
    return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (isIP(ip) === 4 ? 32 : 128));
};

// STREAMING_ALLOWED_HOSTS entries: host names, "*.domain" or IP addresses.
const isHostPattern = (value: string): boolean =>
    Boolean(isIP(value)) || /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(value);

function livekitErrors(cfg: Config): string[] {
    const errors: string[] = [];
    if (!cfg.livekit.apiKey) errors.push('LIVEKIT_API_KEY is required');
    if (!cfg.livekit.apiSecret) errors.push('LIVEKIT_API_SECRET is required');
    if (!/^wss?:\/\//.test(cfg.livekit.url)) errors.push('LIVEKIT_URL must start with ws:// or wss://');
    if (cfg.livekit.apiUrl && !/^https?:\/\//.test(cfg.livekit.apiUrl)) {
        errors.push('LIVEKIT_API_URL must start with http:// or https://');
    }
    if (cfg.isProd && cfg.livekit.apiSecret.length < 32) {
        errors.push('LIVEKIT_API_SECRET must be at least 32 characters in production');
    }
    return errors;
}

function trustProxyErrors(cfg: Config): string[] {
    if (typeof cfg.trustProxy !== 'string' || csv(cfg.trustProxy).every(isProxyAddress)) return [];
    return [
        `TRUST_PROXY must be true/false, a number of proxies, or proxy addresses (${PROXY_NAMES.join(', ')}, IPs or CIDRs)`,
    ];
}

function embedErrors(cfg: Config): string[] {
    const embedOrigins = cfg.embed?.allowedOrigins || [];
    if (embedOrigins.some((o) => !toOrigin(o))) {
        return [
            'EMBED_ALLOWED_ORIGINS must be origins like https://app.example.com separated by commas (no paths or *)',
        ];
    }
    if (cfg.isProd && embedOrigins.some((o) => !toOrigin(o)?.startsWith('https://'))) {
        return ['EMBED_ALLOWED_ORIGINS must use https:// in production'];
    }
    return [];
}

function widgetErrors(cfg: Config): string[] {
    return (cfg.widget?.onlineRooms || []).every(isValidRoomName)
        ? []
        : ['WIDGET_ONLINE_ROOMS must be room names separated by commas'];
}

function recordingErrors(cfg: Config): string[] {
    const errors: string[] = [];
    if (cfg.recording?.enabled && !RECORDING_LAYOUTS.includes(cfg.recording.layout)) {
        errors.push(`RECORDING_LAYOUT must be one of: ${RECORDING_LAYOUTS.join(', ')}`);
    }
    if (cfg.recording?.enabled && !RECORDING_QUALITIES.includes(cfg.recording.quality ?? '720p')) {
        errors.push(`RECORDING_QUALITY must be one of: ${RECORDING_QUALITIES.join(', ')}`);
    }
    return errors;
}

function streamingErrors(cfg: Config): string[] {
    const streaming = cfg.streaming;
    if (!streaming?.enabled) return [];
    const errors: string[] = [];
    if (!RECORDING_LAYOUTS.includes(streaming.layout)) {
        errors.push(`STREAMING_LAYOUT must be one of: ${RECORDING_LAYOUTS.join(', ')}`);
    }
    if (!STREAMING_QUALITIES.includes(streaming.quality)) {
        errors.push(`STREAMING_QUALITY must be one of: ${STREAMING_QUALITIES.join(', ')}`);
    }
    if (!(streaming.allowedHosts || []).every(isHostPattern)) {
        errors.push('STREAMING_ALLOWED_HOSTS must be host names, "*.domain" or IP addresses separated by commas');
    }
    return errors;
}

function clientRecordingErrors(cfg: Config): string[] {
    const clientRecording = cfg.clientRecording;
    if (!clientRecording?.enabled || !clientRecording.uploads) return [];
    const errors: string[] = [];
    if (!(clientRecording.maxBytes > 0)) errors.push('CLIENT_RECORDING_MAX_MB must be a positive number');
    if (clientRecording.maxUploads !== undefined && !(clientRecording.maxUploads > 0)) {
        errors.push('CLIENT_RECORDING_MAX_UPLOADS must be a positive number');
    }
    if (clientRecording.minFreeBytes !== undefined && !(clientRecording.minFreeBytes >= 0)) {
        errors.push('CLIENT_RECORDING_MIN_FREE_MB must be 0 or more');
    }
    if (clientRecording.staging !== undefined && !UPLOAD_STAGINGS.includes(clientRecording.staging)) {
        errors.push(`CLIENT_RECORDING_STAGING must be one of: ${UPLOAD_STAGINGS.join(', ')}`);
    } else if (uploadStaging(cfg) === 's3' && !cfg.recording?.s3) {
        errors.push('CLIENT_RECORDING_STAGING=s3 needs S3_BUCKET');
    }
    return errors;
}

function scalingErrors(cfg: Config): string[] {
    const scaling = cfg.scaling;
    const errors: string[] = [];
    if (scaling && !SCALING_MODES.includes(scaling.mode)) {
        errors.push(`SCALING_MODE must be one of: ${SCALING_MODES.join(', ')}`);
    }
    if (scaling?.distributed) {
        const redis = URL.parse(scaling.redisUrl);
        if (!redis || !/^rediss?:$/.test(redis.protocol)) {
            errors.push('REDIS_URL must be a redis:// or rediss:// URL when SCALING_MODE=distributed');
        }
        if (!/^[\w.:-]{0,64}$/.test(scaling.keyPrefix)) {
            errors.push('REDIS_KEY_PREFIX may only use letters, numbers and "_.:-" (at most 64)');
        }
    }
    return errors;
}

function hostUsersErrors(cfg: Config): string[] {
    const hostUsers = cfg.hostAuth?.users || [];
    const minHostPassword = cfg.isProd ? 8 : 1;
    const validHostPassword = (password: string) =>
        isHashedPassword(password) ? HASHED_PASSWORD_RE.test(password) : password.length >= minHostPassword;
    const errors: string[] = [];
    if (hostUsers.some((u) => !HOST_USERNAME_RE.test(u.username) || !validHostPassword(u.password))) {
        errors.push(
            `HOST_USERS must be "user:password" pairs separated by commas (username: letters, numbers, "_.@-"; ` +
                `password at least ${minHostPassword} characters, or a hash from "npm run hash-password")`,
        );
    }
    if (new Set(hostUsers.map((u) => u.username)).size !== hostUsers.length) {
        errors.push('HOST_USERS contains duplicate usernames');
    }
    return errors;
}

function logErrors(cfg: Config): string[] {
    if (!cfg.log) return [];
    const errors: string[] = [];
    if (!LOG_LEVELS.includes(cfg.log.level)) errors.push(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}`);
    if (!LOG_FORMATS.includes(cfg.log.format)) errors.push('LOG_FORMAT must be "json" or "pretty"');
    return errors;
}

export function oidcErrors(oidc: NonNullable<Config['hostAuth']['oidc']>, isProd: boolean): string[] {
    const errors: string[] = [];
    const issuer = URL.parse(oidc.issuer);
    if (!issuer || !/^https?:$/.test(issuer.protocol)) errors.push('OIDC_ISSUER must be an http:// or https:// URL');
    else if (isProd && issuer.protocol !== 'https:') errors.push('OIDC_ISSUER must use https:// in production');
    if (!oidc.clientId) errors.push('OIDC_CLIENT_ID is required when OIDC_ISSUER is set');
    if (!oidc.allowedUsers.length) {
        errors.push('OIDC_ALLOWED_USERS is required: emails or usernames, "@domain", or "*" to allow anyone');
    }
    if (!oidc.scopes.split(/\s+/).includes('openid')) errors.push('OIDC_SCOPES must include "openid"');
    if (oidc.redirectUrl) {
        const redirect = URL.parse(oidc.redirectUrl);
        const valid =
            redirect &&
            /^https?:$/.test(redirect.protocol) &&
            redirect.pathname.endsWith(OIDC_CALLBACK_PATH) &&
            !redirect.search &&
            !redirect.hash;
        if (!valid) {
            errors.push(`OIDC_REDIRECT_URL must be an http:// or https:// URL ending in ${OIDC_CALLBACK_PATH}`);
        }
    }
    return errors;
}

const ssoErrors = (cfg: Config): string[] => (cfg.hostAuth?.oidc ? oidcErrors(cfg.hostAuth.oidc, cfg.isProd) : []);

function hostSessionErrors(cfg: Config): string[] {
    const errors: string[] = [];
    if (cfg.isProd && cfg.hostAuth?.sessionSecret && cfg.hostAuth.sessionSecret.length < 32) {
        errors.push('SESSION_SECRET must be at least 32 characters in production');
    }
    const signInEnabled = (cfg.hostAuth?.users || []).length || cfg.hostAuth?.oidc;
    if (signInEnabled && !(cfg.hostAuth.sessionHours > 0)) errors.push('HOST_SESSION_HOURS must be a positive number');
    return errors;
}

function meetingLimitErrors(cfg: Config): string[] {
    const limit = cfg.meetingLimit;
    if (!limit || (Number.isInteger(limit.maxMinutes) && limit.maxMinutes >= 0)) return [];
    return ['MAX_MEETING_MINUTES must be a whole number of minutes (0 = no limit)'];
}

function statsErrors(cfg: Config): string[] {
    if (!cfg.stats?.enabled) return [];
    const errors: string[] = [];
    if (!isHttpUrl(cfg.stats.src)) errors.push('STATS_SRC must be an http:// or https:// script URL');
    if (!cfg.stats.id) errors.push('STATS_ID is required when STATS_ENABLED is true');
    return errors;
}

function feedbackErrors(cfg: Config): string[] {
    const feedback = cfg.feedback;
    if (!feedback?.enabled) return [];
    const errors: string[] = [];
    if (feedback.url && !isHttpUrl(feedback.url)) errors.push('FEEDBACK_URL must be an http:// or https:// URL');
    if (!(Number.isInteger(feedback.minSeconds) && feedback.minSeconds >= 0)) {
        errors.push('FEEDBACK_MIN_SECONDS must be a whole number of seconds (0 = always ask)');
    }
    return errors;
}

// OG_URL must be an http(s) URL; OG_IMAGE an http(s) URL or a path on this server.
function openGraphErrors(cfg: Config): string[] {
    const og = cfg.openGraph;
    if (!og?.enabled) return [];
    const errors: string[] = [];
    if (og.url && !isHttpUrl(og.url)) errors.push('OG_URL must be an http:// or https:// URL');
    if (!og.image || !(isHttpUrl(og.image) || /^\/(?!\/)/.test(og.image))) {
        errors.push('OG_IMAGE must be an http:// or https:// URL or a path starting with "/"');
    }
    return errors;
}

// The pages' Content-Security-Policy only allows this server's images, so BRAND_LOGO and BRAND_FAVICON are local paths.
function brandingErrors(cfg: Config): string[] {
    const errors: string[] = [];
    for (const [setting, value] of [
        ['BRAND_LOGO', cfg.branding?.logo],
        ['BRAND_FAVICON', cfg.branding?.favicon],
    ] as const) {
        if (value && !/^\/(?!\/)/.test(value)) {
            errors.push(`${setting} must be a path on this server starting with "/", e.g. /brand/logo.png`);
        }
    }
    return errors;
}

function errorReportingErrors(cfg: Config): string[] {
    const reporting = cfg.errorReporting;
    if (!reporting?.dsn) return [];
    const errors: string[] = [];
    const dsn = URL.parse(reporting.dsn);
    if (!dsn || !/^https?:$/.test(dsn.protocol) || !dsn.username || dsn.pathname.length < 2) {
        errors.push('SENTRY_DSN must be a DSN like https://<key>@<host>/<project-id>');
    }
    if (!(reporting.sampleRate >= 0 && reporting.sampleRate <= 1)) {
        errors.push('SENTRY_SAMPLE_RATE must be a number between 0 and 1');
    }
    return errors;
}

function webhookErrors(cfg: Config): string[] {
    const webhooks = cfg.webhooks;
    if (!webhooks?.urls.length) return [];
    const errors: string[] = [];
    if (webhooks.urls.some((u) => !/^https?:\/\/[^\s/]+/.test(u))) {
        errors.push('WEBHOOK_URLS must be http:// or https:// URLs separated by commas');
    }
    if (!webhooks.events.length || webhooks.events.some((e) => !WEBHOOK_EVENTS.includes(e))) {
        errors.push(`WEBHOOK_EVENTS must be one or more of: ${WEBHOOK_EVENTS.join(', ')}`);
    }
    if (cfg.isProd && webhooks.secret.length < 16) {
        errors.push('WEBHOOK_SECRET must be at least 16 characters in production when WEBHOOK_URLS is set');
    }
    return errors;
}

const VALIDATORS: ((cfg: Config) => string[])[] = [
    livekitErrors,
    trustProxyErrors,
    embedErrors,
    widgetErrors,
    recordingErrors,
    streamingErrors,
    clientRecordingErrors,
    scalingErrors,
    hostUsersErrors,
    logErrors,
    ssoErrors,
    hostSessionErrors,
    meetingLimitErrors,
    statsErrors,
    feedbackErrors,
    openGraphErrors,
    brandingErrors,
    errorReportingErrors,
    webhookErrors,
];

export const validateConfig = (cfg: Config): string[] => VALIDATORS.flatMap((validate) => validate(cfg));

function scalingWarnings(cfg: Config): string[] {
    const scaling = cfg.scaling;
    if (!scaling) return [];
    if (!scaling.distributed) {
        return scaling.redisUrl
            ? [
                  'REDIS_URL is set but SCALING_MODE is standalone, so it is not used. Set SCALING_MODE=distributed to ' +
                      'share state with other app instances.',
              ]
            : [];
    }
    const uploads = cfg.clientRecording?.enabled && cfg.clientRecording.uploads;
    return uploads && uploadStaging(cfg) === 'disk'
        ? [
              `In-browser recording uploads collect in CLIENT_RECORDING_DIR (${cfg.clientRecording.dir}): with several ` +
                  'app instances it must be storage all of them share (e.g. NFS or EFS), or set S3_BUCKET to ' +
                  'collect them in S3 instead.',
          ]
        : [];
}

// Settings that work but are risky (in production, or with several app instances); logged as warnings at startup.
export function configWarnings(cfg: Config): string[] {
    const warnings = scalingWarnings(cfg);
    if (!cfg.isProd) return warnings;
    if (!cfg.trustProxy) {
        warnings.push(
            'TRUST_PROXY is off: behind a reverse proxy every user shares one rate limit and host sign-in cookies ' +
                'are not marked Secure. Set it to the proxy\'s addresses, e.g. TRUST_PROXY="loopback, uniquelocal"',
        );
    }
    if (cfg.streaming?.enabled && !cfg.streaming.allowedHosts?.length) {
        warnings.push(
            'STREAMING_ALLOWED_HOSTS is empty: live streams may go to any public host, and a host name whose DNS ' +
                "answer changes after the check could point egress at this server's network. List the platforms " +
                'you stream to, e.g. STREAMING_ALLOWED_HOSTS=a.rtmp.youtube.com,*.contribute.live-video.net',
        );
    }
    return warnings;
}
