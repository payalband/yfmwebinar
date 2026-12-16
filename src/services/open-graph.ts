// SPDX-License-Identifier: AGPL-3.0-only
// Open Graph / Twitter Card tags for link previews (chat apps, social networks), injected into index.html.
// The settings (OG_*) are checked in config/validate.ts.

import { escapeAttr } from '../util.ts';
import type { Config } from '../config.ts';
import type { Request } from 'express';

// The OG_* settings.
export type OpenGraphSettings = Config['openGraph'];

// Crawlers need absolute URLs: OG_URL when set, otherwise the address the page was requested on.
export function requestOrigin(req: Request, og: Pick<OpenGraphSettings, 'url'>): string {
    if (og.url) return og.url.replace(/\/+$/, '');
    return URL.parse(`${req.protocol}://${req.get('host')}`)?.origin ?? '';
}

export function openGraphTags(og: OpenGraphSettings, origin: string): string[] {
    const base = `${origin}/`;
    const image = URL.parse(og.image, base)?.href ?? og.image;
    const tags: [string, string, string][] = [
        ['property', 'og:type', 'website'],
        ['property', 'og:site_name', og.siteName],
        ['property', 'og:title', og.title],
        ['property', 'og:description', og.description],
        ['property', 'og:url', URL.parse(base)?.href ?? base],
        ['property', 'og:image', image],
        ['property', 'og:image:alt', og.imageAlt],
        ['name', 'twitter:card', 'summary_large_image'],
        ['name', 'twitter:title', og.title],
        ['name', 'twitter:description', og.description],
        ['name', 'twitter:image', image],
        ['name', 'twitter:image:alt', og.imageAlt],
    ];
    if (og.twitterSite) tags.push(['name', 'twitter:site', og.twitterSite]);
    return tags
        .filter(([, , content]) => content)
        .map(([attr, key, content]) => `<meta ${attr}="${key}" content="${escapeAttr(content)}" />`);
}

export function injectOpenGraph(html: string, og: OpenGraphSettings | null | undefined, origin: string): string {
    if (!og?.enabled) return html;
    const tags = openGraphTags(og, origin).map((tag) => `    ${tag}\n    `);
    return html.replace('</head>', `${tags.join('')}</head>`);
}
