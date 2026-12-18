// SPDX-License-Identifier: AGPL-3.0-only
// The service worker (sw.js) provides offline support. The browser's own controls handle app installation.
import { fireAndForget } from '../../common/utils.ts';
export function initPwa() {
    // Suppress Chrome/Android's automatic "Install app" prompt banner on mobile while keeping offline support.
    window.addEventListener('beforeinstallprompt', (e) => e.preventDefault());
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    const register = () =>
        navigator.serviceWorker
            .register('/sw.js', { scope: '/' })
            .catch((err: unknown) => console.warn('Unable to register the service worker', err));
    // After the page has loaded, so it doesn't compete with it.
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', fireAndForget(register), { once: true });
}
