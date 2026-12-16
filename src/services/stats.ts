// SPDX-License-Identifier: AGPL-3.0-only
// Optional privacy-friendly analytics (Umami or a compatible tracker), injected into index.html.

import { escapeAttr, httpOrigin } from '../util.ts';
import type { Config } from '../config.ts';

// The STATS_* settings.
export type StatsSettings = Config['stats'];

export const statsOrigin = httpOrigin;

// Room names travel in the query string (?room=...), so the search and hash are never reported.
export function statsScriptTag({ src, id }: Pick<StatsSettings, 'src' | 'id'>): string {
    return (
        `<script defer src="${escapeAttr(src)}" data-website-id="${escapeAttr(id)}" ` +
        `data-exclude-search="true" data-exclude-hash="true"></script>`
    );
}

export function injectStats(html: string, stats: StatsSettings | null | undefined): string {
    if (!stats?.enabled) return html;
    return html.replace('</head>', `    ${statsScriptTag(stats)}\n    </head>`);
}
