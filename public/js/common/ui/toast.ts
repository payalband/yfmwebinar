// SPDX-License-Identifier: AGPL-3.0-only
import { els } from '../dom.ts';

export type ToastType = 'info' | 'error';

// `icon` is optional trusted SVG markup shown before the message.
export function toast(message: string, type: ToastType = 'info', ms = 3500, icon = ''): void {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    if (icon) {
        const iconEl = document.createElement('span');
        iconEl.className = 'toast-icon';
        iconEl.innerHTML = icon;
        const text = document.createElement('span');
        text.textContent = message;
        el.classList.add('has-icon');
        el.append(iconEl, text);
    } else {
        el.textContent = message;
    }
    els.toasts.append(el);
    setTimeout(() => el.remove(), ms);
}
