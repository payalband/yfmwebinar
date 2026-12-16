// SPDX-License-Identifier: AGPL-3.0-only
// Branding settings are written into the pages (index.html, landing.html, offline.html) and web app manifest.
// The settings are checked in config/validate.ts.

import { escapeAttr } from '../util.ts';
import type { Config } from '../config.ts';

// The BRAND_* settings.
export type BrandingSettings = Config['branding'];

// Whether any BRAND_* setting is set; without one, the files are served as they are.
export const isBranded = (brand: BrandingSettings | null | undefined): brand is BrandingSettings =>
    Boolean(brand && (brand.name || brand.logo || brand.tagline !== null));

// Every element marked data-brand="<key>" (e.g. the lobby's <h1 data-brand="name">), with its contents.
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
            // The lobby's description names the product; the home page's describes what it does, so it stays.
            .replace(
                /<meta\s+name="description"[^>]*common:description[^>]*>/,
                () => `<meta name="description" content="${escapeAttr(title)}" />`,
            )
    );
}

// An empty tagline leaves it out.
const withTagline = (html: string, tagline: string): string =>
    tagline ? fill(html, 'tagline', tagline) : html.replace(marked('tagline'), '');

function withLogo(html: string, logo: string, favicon: string): string {
    let page = html;
    const icon = favicon || logo;
    if (icon) {
        const src = escapeAttr(icon);
        page = page
            .replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="${src}" />`)
            .replace(/(<link rel="apple-touch-icon" href=")[^"]*/, (_m, start: string) => start + src)
            .replace(/(<img\b[^>]*\bdata-brand-icon\b[^>]*\bsrc=")[^"]*/g, (_m, start: string) => start + src)
            .replaceAll('src="/favicon.svg"', () => `src="${src}"`);
    }
    if (logo) {
        const src = escapeAttr(logo);
        page = page.replace(/(<img\b[^>]*\bdata-brand-logo\b[^>]*\bsrc=")[^"]*/g, (_m, start: string) => start + src);
    }
    return page;
}

export function brandPage(html: string, brand: BrandingSettings): string {
    let page = html;
    if (brand.name) page = withName(page, brand);
    if (brand.tagline !== null) page = withTagline(page, brand.tagline);
    if (brand.logo || brand.favicon) page = withLogo(page, brand.logo, brand.favicon);
    return page;
}

// The logo is the app's only icon: "any" size, as its pixel size isn't known (an SVG, or a square PNG of at least
// 512×512, suits every use).
export function brandManifest(json: string, brand: BrandingSettings): string {
    // Our own manifest.webmanifest, a JSON object.
    const manifest = JSON.parse(json) as Record<string, unknown>;
    if (brand.name) Object.assign(manifest, { name: brand.name, short_name: brand.name });
    if (brand.logo || brand.favicon) {
        manifest.icons = [{ src: brand.favicon || brand.logo, sizes: 'any', type: 'image/png', purpose: 'any' }];
    }
    return JSON.stringify(manifest, null, 2);
}
