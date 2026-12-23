// SPDX-License-Identifier: AGPL-3.0-only
import config, { configWarnings, validateConfig } from './config.ts';
import { createApp } from './app.ts';
import { configureLogger, createLogger } from './logger.ts';
import { flushErrorReporting, initErrorReporting } from './services/error-reporting.ts';
import { connectSharedState } from './services/shared-state.ts';

configureLogger(config.log);
const log = createLogger('server');

const errors = validateConfig(config);
if (errors.length) {
    log.error('Invalid configuration. Copy .env.example to .env and fill in your LiveKit credentials.', { errors });
    process.exit(1);
}
for (const warning of configWarnings(config)) log.warn(warning);

const errorReporting = await initErrorReporting(config.errorReporting);

// With SCALING_MODE=distributed, the app instances share their state in Redis, which must be reachable first.
let state;
try {
    state = await connectSharedState(config.scaling);
} catch (err) {
    log.error('Could not connect to Redis (REDIS_URL), which SCALING_MODE=distributed needs', { error: err });
    await flushErrorReporting();
    process.exit(1);
}

const app = createApp(config, { state });

const server = app.listen(config.port, config.host, () => {
    const urlHost = ['0.0.0.0', '::'].includes(config.host) ? 'localhost' : config.host;
    const formattedUrlHost = urlHost.includes(':') ? `[${urlHost}]` : urlHost;
    log.info('Server listening', {
        env: config.nodeEnv,
        url: `http://${formattedUrlHost}:${config.port}`,
        livekit: config.livekit.url,
        scaling: config.scaling.mode,
        ...(config.scaling.distributed ? { instance: config.scaling.instanceId } : {}),
        hostSignIn: config.hostAuth.users.length > 0 || Boolean(config.hostAuth.oidc),
        sso: config.hostAuth.oidc ? config.hostAuth.oidc.issuer : false,
        recording: config.recording.enabled,
        streaming: config.streaming.enabled,
        clientRecording: config.clientRecording.enabled,
        captions: config.captions.enabled,
        whiteboard: config.whiteboard.enabled,
        meetingLimitMinutes: config.meetingLimit.maxMinutes,
        webhooks: config.webhooks.urls.length,
        metrics: config.metrics.enabled,
        stats: config.stats.enabled,
        errorReporting,
    });
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

const shutdown = (signal: NodeJS.Signals) => {
    log.info('Shutting down', { signal });
    server.close(() => void Promise.allSettled([state.close(), flushErrorReporting()]).finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Crash on programming errors (the container restarts us) instead of running in an unknown state,
// after giving the error report a moment to be sent.
const crash = (msg: string, error: unknown) => {
    log.error(msg, { error });
    void flushErrorReporting().finally(() => process.exit(1));
};
process.on('unhandledRejection', (reason) => crash('Unhandled promise rejection', reason));
process.on('uncaughtException', (err) => crash('Uncaught exception', err));
