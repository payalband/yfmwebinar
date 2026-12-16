// SPDX-License-Identifier: AGPL-3.0-only
import compression from 'compression';
import express from 'express';
import { toOrigins } from './config/parse.ts';
import { createServices } from './container.ts';
import { errorHandler } from './errors.ts';
import { languageMiddleware } from './i18n.ts';
import { requestLogger } from './logger.ts';
import { requestId } from './middleware/request-id.ts';
import { securityHeaders } from './middleware/security.ts';
import { mountApi } from './routes/index.ts';
import { statsOrigin } from './services/stats.ts';
import { mountStatic, readEmojiMartStyleHash, statsFor } from './static.ts';
import type { Config } from './config.ts';
import type { ServiceOverrides } from './container.ts';
import type { Express } from 'express';

export { readEmojiMartStyleHash };

// The Express app: services (container.ts), the API (routes/index.ts) and the web app (static.ts).
// `overrides` replace external services, e.g. with in-memory fakes in tests: `roomService` / `egressClient` /
// `dispatchClient` instead of LiveKit's clients, `storeInS3(filePath, key, contentType)` instead of the S3 upload
// of browser recordings, and `lookup` instead of node:dns for the hosts live streams go to.
// `true` (older configs) means one proxy, never "trust every X-Forwarded-For hop".
const trustedProxies = (value: Config['trustProxy'] | true) => (value === true ? 1 : value);

export function createApp(config: Config, overrides: ServiceOverrides = {}): Express {
    const services = createServices(config, overrides);
    const stats = statsFor(config);

    const app = express();
    app.disable('x-powered-by');
    const trustProxy = trustedProxies(config.trustProxy);
    if (trustProxy) app.set('trust proxy', trustProxy);

    app.use('/api', requestId());
    app.use('/api', requestLogger());
    app.use('/api', languageMiddleware());
    app.use(
        securityHeaders(config.livekit.url, {
            // statsFor() only returns settings whose origin is valid.
            extraOrigins: stats ? [statsOrigin(stats.src)].filter((origin): origin is string => origin !== null) : [],
            styleHashes: [readEmojiMartStyleHash()],
            embedOrigins: toOrigins(config.embed.allowedOrigins),
            remoteImages: Boolean(config.hostAuth.oidc?.avatars),
        }),
    );
    app.use(compression());
    app.use(express.json({ limit: '2kb' }));

    mountApi(app, { config, services });
    mountStatic(app, { config, whiteboard: services.whiteboard });

    app.use(errorHandler);
    return app;
}
