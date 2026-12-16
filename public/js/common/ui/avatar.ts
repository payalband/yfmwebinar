// SPDX-License-Identifier: AGPL-3.0-only
// Someone's avatar: their initials on their colour, with their picture on top when they have one (signed-in hosts,
// see pictureOf). The initials stay underneath, so they show while it loads and if it can't be loaded.
import { initials } from '../utils.ts';

// Pictures that didn't load (removed, or blocked on this network): not asked for again in this meeting.
const failed = new Set<string>();

// Shows `name`'s initials and `picture` in `el`. Rows and tiles are rendered again on every change, so it only
// touches the element when the initials or the picture change (the picture doesn't reload or flicker).
export function renderAvatar(el: HTMLElement, name: string, picture = ''): void {
    const text = initials(name);
    const shown = picture && !failed.has(picture) ? picture : '';
    if (el.dataset.initials === text && (el.dataset.picture ?? '') === shown) return;
    el.dataset.initials = text;
    el.dataset.picture = shown;
    el.textContent = text;
    el.classList.toggle('has-picture', Boolean(shown));
    if (!shown) return;
    // The picture-in-picture window has its own document.
    const img = el.ownerDocument.createElement('img');
    img.className = 'avatar-picture';
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    // Some providers (e.g. Google's) refuse pictures requested from other sites.
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
        failed.add(shown);
        // Rendered again meanwhile: this picture is no longer shown.
        if (img.parentNode !== el) return;
        img.remove();
        el.classList.remove('has-picture');
        el.dataset.picture = '';
    });
    img.src = shown;
    el.append(img);
}
