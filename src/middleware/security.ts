// SPDX-License-Identifier: AGPL-3.0-only
import helmet from 'helmet';
import type { RequestHandler } from 'express';

function origins(wsUrl: string): string[] {
    try {
        const u = new URL(wsUrl);
        return [`${u.protocol}//${u.host}`, `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}`];
    } catch {
        return [];
    }
}

// The browser must be allowed to reach LiveKit over both WebSocket and HTTP(S).
// Video effects / noise suppression (longpipe) run in blob workers & worklets, compile WebAssembly,
// stream model weights from its CDN and fetch uploaded backgrounds from blob: URLs.
const LONGPIPE_CDN = 'https://cdn.longpipe.dev';

// `extraOrigins` (e.g. the analytics server) may load scripts and receive beacons; `styleHashes` are the
// hashes of inline stylesheets that may be applied (emoji-mart's, see readEmojiMartStyleHash in static.ts).
// `embedOrigins` may show the app in an <iframe>; X-Frame-Options can't list them, so it's dropped then
// (browsers that know frame-ancestors ignore it anyway). `remoteImages` allows images from any https:// site: signed-in
// hosts' pictures, hosted by their single sign-on provider (whichever that is) or Gravatar.
export function securityHeaders(
    livekitUrl: string,
    {
        extraOrigins = [],
        styleHashes = [],
        embedOrigins = [],
        remoteImages = false,
    }: { extraOrigins?: string[]; styleHashes?: string[]; embedOrigins?: string[]; remoteImages?: boolean } = {},
): RequestHandler[] {
    const csp = helmet({
        contentSecurityPolicy: {
            useDefaults: true,
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'", 'blob:', "'wasm-unsafe-eval'", ...extraOrigins],
                styleSrc: ["'self'", ...styleHashes],
                imgSrc: ["'self'", 'data:', 'blob:', ...(remoteImages ? ['https:'] : [])],
                mediaSrc: ["'self'", 'blob:', 'mediastream:'],
                connectSrc: ["'self'", ...origins(livekitUrl), LONGPIPE_CDN, 'blob:', ...extraOrigins],
                workerSrc: ["'self'", 'blob:'],
                frameAncestors: ["'self'", ...embedOrigins],
                upgradeInsecureRequests: null,
            },
        },
        crossOriginEmbedderPolicy: false,
        ...(embedOrigins.length && { xFrameOptions: false }),
    });

    const permissionsPolicy: RequestHandler = (req, res, next) => {
        res.setHeader(
            'Permissions-Policy',
            'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self)',
        );
        next();
    };

    return [csp, permissionsPolicy];
}
