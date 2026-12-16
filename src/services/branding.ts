// SPDX-License-Identifier: AGPL-3.0-only
// Custom branding (BRAND_*): the app's name, the lobby's tagline and the logo, written into the pages (index.html,
// landing.html, offline.html) and the web app manifest in place of MiroTalk LK's. Only what names the site changes:
// the home page's texts about MiroTalk LK and the footer's attribution stay. The settings are checked in
// config/validate.ts.

import { escapeAttr } from '../util.ts';
import type { Config } from '../config.ts';

// The BRAND_* settings.
export type BrandingSettings = Config['branding'];

// Whether any BRAND_* setting is set; without one, the files are served as they are.
export const isBranded = (brand: BrandingSettings | null | undefined): brand is BrandingSettings =>
    Boolean(brand && (brand.name || brand.logo || brand.tagline !== null));

// Every element marked data-brand="<key>" (e.g. the lobby's <h1 data-brand="name">), with its contents, which may
// hold elements of the same tag one level deep (<span data-brand="name">MiroTalk <span>LK</span></span>).
const marked = (key: string): RegExp =>
    new RegExp(
        `<(\\w+)([^>]*?)\\s+data-brand="${key}"([^>]*)>(?:<\\1\\b[^>]*>[\\s\\S]*?</\\1>|(?!</?\\1\\b)[\\s\\S])*</\\1>`,
        'g',
    );

// Fills the marked elements with `text`, dropping their data-i18n so the translations don't put the original back.
function fill(html: string, key: string, text: string): string {
    return html.replace(marked(key), (_m, tag: string, before: string, after: string) => {
        const attrs = `${before}${after}`.replace(/\s+data-i18n="[^"]*"/, '');
        return `<${tag}${attrs} data-brand="${key}">${escapeAttr(text)}</${tag}>`;
    });
}

function withName(html: string, brand: BrandingSettings): string {
    const name = escapeAttr(brand.name);
    const title = [brand.name, brand.tagline].filter(Boolean).join(' - ');
    return (
        fill(fill(html, 'name', brand.name), 'title', title)
            .replace(
                /(<meta name="(?:application-name|apple-mobile-web-app-title)" content=")[^"]*/g,
                (_m, start: string) => start + name,
            )
            // The lobby's description names MiroTalk LK; the home page's describes what it does, so it stays.
            .replace(
                /<meta\s+name="description"[^>]*common:description[^>]*>/,
                () => `<meta name="description" content="${escapeAttr(title)}" />`,
            )
    );
}

// An empty tagline leaves it out.
const withTagline = (html: string, tagline: string): string =>
    tagline ? fill(html, 'tagline', tagline) : html.replace(marked('tagline'), '');

function withLogo(html: string, logo: string): string {
    const src = escapeAttr(logo);
    return html
        .replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="${src}" />`)
        .replace(/(<link rel="apple-touch-icon" href=")[^"]*/, (_m, start: string) => start + src)
        .replaceAll('src="/favicon.svg"', () => `src="${src}"`);
}

export function brandPage(html: string, brand: BrandingSettings): string {
    let page = html;
    if (brand.name) page = withName(page, brand);
    if (brand.tagline !== null) page = withTagline(page, brand.tagline);
    if (brand.logo) page = withLogo(page, brand.logo);
    return page;
}

// The logo is the app's only icon: "any" size, as its pixel size isn't known (an SVG, or a square PNG of at least
// 512×512, suits every use).
export function brandManifest(json: string, brand: BrandingSettings): string {
    // Our own manifest.webmanifest, a JSON object.
    const manifest = JSON.parse(json) as Record<string, unknown>;
    if (brand.name) Object.assign(manifest, { name: brand.name, short_name: brand.name });
    if (brand.logo) manifest.icons = [{ src: brand.logo, sizes: 'any', purpose: 'any' }];
    return JSON.stringify(manifest, null, 2);
}
