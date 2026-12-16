// SPDX-License-Identifier: AGPL-3.0-only
// Minimal structured logger: JSON lines in production (easy to ship to Loki/ELK/CloudWatch),
// readable text in development. No request bodies or secrets are ever passed in here.
import { OIDC_CALLBACK_PATH } from './config/constants.ts';

import type { RequestHandler } from 'express';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export type LogLevel = keyof typeof LEVELS;
// What a log line says besides its message (never request bodies or secrets).
export type LogFields = Record<string, unknown>;
export type ErrorReporter = (scope: string, msg: string, fields: LogFields) => void;

export interface Logger {
    debug(msg: string, fields?: LogFields): void;
    info(msg: string, fields?: LogFields): void;
    warn(msg: string, fields?: LogFields): void;
    error(msg: string, fields?: LogFields): void;
}

const isLevel = (name: string | undefined): name is LogLevel => name !== undefined && Object.hasOwn(LEVELS, name);
const levelOf = (name: string | undefined): number | undefined => (isLevel(name) ? LEVELS[name] : undefined);

const settings = { level: levelOf(process.env.LOG_LEVEL) ?? LEVELS.info, json: false };

let errorReporter: ErrorReporter | null = null;

export function configureLogger({ level = 'info', format = 'pretty' }: { level?: string; format?: string } = {}): void {
    settings.level = levelOf(level) ?? LEVELS.info;
    settings.json = format === 'json';
}

// `fn(scope, msg, fields)` is called for every error log, whatever LOG_LEVEL is (see services/error-reporting.ts).
export function setErrorReporter(fn: ErrorReporter | null): void {
    errorReporter = fn;
}

function serialize(value: unknown): unknown {
    if (value instanceof Error) return { message: value.message, ...(value.stack ? { stack: value.stack } : {}) };
    return value;
}

function write(level: Exclude<LogLevel, 'silent'>, scope: string, msg: string, fields: LogFields = {}): void {
    if (level === 'error' && errorReporter) {
        try {
            errorReporter(scope, msg, fields);
        } catch {
            // Reporting must never break logging.
        }
    }
    if (LEVELS[level] < settings.level) return;
    const data = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, serialize(v)]));
    const out = level === 'error' || level === 'warn' ? console.error : console.log;
    if (settings.json) {
        out(JSON.stringify({ time: new Date().toISOString(), level, scope, msg, ...data }));
        return;
    }
    const extras = Object.entries(data)
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' ');
    out(`${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${extras ? ` ${extras}` : ''}`);
}

export function createLogger(scope: string): Logger {
    return {
        debug: (msg, fields) => write('debug', scope, msg, fields),
        info: (msg, fields) => write('info', scope, msg, fields),
        warn: (msg, fields) => write('warn', scope, msg, fields),
        error: (msg, fields) => write('error', scope, msg, fields),
    };
}

// The single sign-on callback's query holds the provider's one-time authorization code.
const SECRET_QUERY_PATHS = [OIDC_CALLBACK_PATH];

const loggedUrl = (url: string): string => {
    const i = url.indexOf('?');
    return i >= 0 && SECRET_QUERY_PATHS.includes(url.slice(0, i)) ? `${url.slice(0, i)}?…` : url;
};

// One line per API request: method, path, status and duration (never bodies or headers).
export function requestLogger(): RequestHandler {
    const log = createLogger('http');
    return (req, res, next) => {
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
            log[level](`${req.method} ${loggedUrl(req.originalUrl)}`, {
                status: res.statusCode,
                ms: Math.round(ms),
                ip: req.ip,
                ...(req.id ? { requestId: req.id } : {}),
            });
        });
        next();
    };
}
