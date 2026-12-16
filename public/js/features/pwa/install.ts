// SPDX-License-Identifier: AGPL-3.0-only
// The lobby's Install app button. Chromium browsers (Chrome, Edge, Samsung Internet...) fire `beforeinstallprompt`
// when the app can be installed: the button then opens their install dialog. iPhone and iPad have no such dialog,
// so there it explains how to add the app from the Share menu. Elsewhere, and in the installed app, it stays hidden.
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { isAppleMobile } from './platform.ts';

// Chromium's event; TypeScript's DOM library doesn't have it.
interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<unknown>;
}

function isInstallPrompt(e: Event): e is BeforeInstallPromptEvent {
    return 'prompt' in e && typeof e.prompt === 'function';
}

function runsInstalled(): boolean {
    // `navigator.standalone` is Safari's, for apps added to the home screen.
    const iosStandalone = 'standalone' in navigator && navigator.standalone === true;
    return iosStandalone || matchMedia('(display-mode: standalone)').matches;
}

export function initInstall(): void {
    if (runsInstalled()) return;
    const button = els.lobbyInstall;
    let installPrompt: BeforeInstallPromptEvent | null = null;

    window.addEventListener('beforeinstallprompt', (e) => {
        if (!isInstallPrompt(e)) return;
        // Our button instead of the browser's own install banner.
        e.preventDefault();
        installPrompt = e;
        button.hidden = false;
    });
    window.addEventListener('appinstalled', () => {
        installPrompt = null;
        button.hidden = true;
    });
    if (isAppleMobile(navigator)) button.hidden = false;

    button.addEventListener('click', () => {
        if (!installPrompt) {
            toast(t('lobby:install.ios'), 'info', 10_000);
            return;
        }
        // A prompt can be shown only once; the browser fires a new event if the app can still be installed.
        const prompt = installPrompt;
        installPrompt = null;
        button.hidden = true;
        prompt.prompt().catch((err: unknown) => console.warn('Unable to show the install dialog', err));
    });
}
