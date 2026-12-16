// SPDX-License-Identifier: AGPL-3.0-only
// Optional error tracking through the Sentry SDK. Any Sentry-compatible backend works with just its DSN:
// Sentry (cloud or self-hosted), Better Stack Errors, GlitchTip... Every `log.error` becomes an event.
import { createLogger, setErrorReporter } from '../logger.ts';
import { errorMessage, httpOrigin } from '../util.ts';
import type { LogFields } from '../logger.ts';
import type { Config } from '../config.ts';
import type { Breadcrumb, ErrorEvent } from '@sentry/node';

const log = createLogger('error-reporting');

// Crashes are reported (and the process exited) by server.ts; console breadcrumbs would copy our logs (IPs);
// release-health sessions aren't errors and not every backend accepts them. `Http` is re-added without sessions.
const DROPPED_INTEGRATIONS = new Set([
    'OnUncaughtException',
    'OnUnhandledRejection',
    'Console',
    'ProcessSession',
    'Http',
]);
const SAFE_HEADERS = new Set(['user-agent', 'content-type', 'accept-language']);
// The request log's 5xx lines repeat an error that was already logged (and reported) where it happened.
const SKIPPED_SCOPES = new Set(['http']);

let sentry: typeof import('@sentry/node') | null = null;

const stripQuery = (url: string): string => String(url).split(/[?#]/)[0];

// No cookies, bodies, query strings or auth headers ever leave the server.
export function scrubEvent(event: ErrorEvent): ErrorEvent {
    const request = event.request;
    if (request) {
        if (request.url) request.url = stripQuery(request.url);
        delete request.query_string;
        delete request.cookies;
        delete request.data;
        if (request.headers) {
            request.headers = Object.fromEntries(
                Object.entries(request.headers).filter(([name]) => SAFE_HEADERS.has(name.toLowerCase())),
            );
        }
    }
    if (event.user) delete event.user.ip_address;
    return event;
}

// Outgoing request breadcrumbs keep only the origin: webhook URLs can carry secrets in their path or query.
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
    if (typeof crumb.data?.url === 'string') {
        const data = Object.fromEntries(Object.entries(crumb.data).filter(([key]) => !/(query|fragment)$/.test(key)));
        crumb.data = { ...data, url: httpOrigin(crumb.data.url) ?? '' };
    }
    return crumb;
}

function report(scope: string, msg: string, { error, ...extra }: LogFields = {}): void {
    if (!sentry || SKIPPED_SCOPES.has(scope)) return;
    const context: { tags: Record<string, string>; extra: Record<string, unknown> } = {
        tags: { scope },
        extra: { msg, ...extra },
    };
    if (error instanceof Error) {
        sentry.captureException(error, context);
    } else {
        if (error !== undefined) context.extra.error = error;
        sentry.captureMessage(msg, { level: 'error', ...context });
    }
}

// Loads the SDK only when a DSN is configured. Returns whether reporting is on.
export async function initErrorReporting({
    dsn,
    environment,
    release,
    sampleRate,
}: Partial<Config['errorReporting']> = {}): Promise<boolean> {
    if (!dsn) return false;
    try {
        sentry = await import('@sentry/node');
    } catch (err) {
        log.warn('Error reporting is off: @sentry/node could not be loaded', { error: errorMessage(err) });
        return false;
    }
    const sdk = sentry;
    sentry.init({
        dsn,
        environment,
        release,
        sampleRate,
        // No personal data: user details, cookies, headers, query strings, bodies or local variables. scrubEvent
        // below strips requests again, in case a default changes.
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
            stackFrameVariables: false,
        },
        integrations: (defaults) => [
            ...defaults.filter((i) => !DROPPED_INTEGRATIONS.has(i.name)),
            sdk.httpIntegration({ sessions: false }),
        ],
        beforeSend: scrubEvent,
        beforeBreadcrumb: scrubBreadcrumb,
    });
    setErrorReporter(report);
    return true;
}

// Sends queued events before the process exits (at most `timeoutMs`).
export async function flushErrorReporting(timeoutMs = 2000): Promise<void> {
    if (sentry) await sentry.close(timeoutMs).catch(() => {});
}
