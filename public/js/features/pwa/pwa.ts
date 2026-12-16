// SPDX-License-Identifier: AGPL-3.0-only
// Installable app (PWA): with the web app manifest (manifest.webmanifest), the service worker (sw.js) lets the
// browser install the app in its own window, with a dock / home screen icon. Browsers allow service workers on
// HTTPS (and localhost) only; elsewhere the app works as before, just without being installable.
import { fireAndForget } from '../../common/utils.ts';
import { initInstall } from './install.ts';
export function initPwa() {
    initInstall();
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    const register = () =>
        navigator.serviceWorker
            .register('/sw.js', { scope: '/' })
            .catch((err: unknown) => console.warn('Unable to register the service worker', err));
    // After the page has loaded, so it doesn't compete with it.
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', fireAndForget(register), { once: true });
}
