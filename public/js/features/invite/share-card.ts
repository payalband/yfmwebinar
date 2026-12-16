// SPDX-License-Identifier: AGPL-3.0-only
// "Your meeting's ready" card (bottom left) helping the host invite people, like Google Meet.
// "Add to calendar & send invitation" opens the Invite people dialog.
import { copyInvite, inviteUrl } from './link.ts';
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { openRoomInvite, renderQr } from './invite.ts';
import { state } from '../../core/state.ts';
import { fieldOf, fireAndForget } from '../../common/utils.ts';

const canShare = typeof navigator.share === 'function';

export function showShareCard() {
    const url = inviteUrl();
    els.shareCardUrl.textContent = url.replace(/^https?:\/\//, '');
    els.shareCardUrl.title = url;
    els.shareCardLocked.hidden = !state.locked;
    setQrOpen(false);
    els.shareCard.hidden = false;
}

export function hideShareCard() {
    els.shareCard.hidden = true;
}

function setQrOpen(open: boolean) {
    els.shareCardQr.hidden = !open;
    els.shareCardQrToggle.setAttribute('aria-expanded', String(open));
    els.shareCardQrToggle.classList.toggle('active', open);
}

async function toggleQr() {
    if (!els.shareCardQr.hidden) {
        setQrOpen(false);
        return;
    }
    try {
        await renderQr(els.shareCardQrImg, inviteUrl());
        setQrOpen(true);
    } catch (err) {
        console.warn('QR code unavailable', err);
    }
}

// The system share sheet where available (mobile, Safari, Edge), otherwise copy the link.
async function addOthers() {
    if (!canShare) return copyInvite();
    try {
        await navigator.share({
            title: t('room:shareCard.shareTitle', { room: els.roomName.textContent }),
            url: inviteUrl(),
        });
    } catch (err) {
        if (fieldOf(err, 'name') !== 'AbortError') void copyInvite();
    }
}

async function copyLink() {
    if (!(await copyInvite())) return;
    els.shareCardCopy.classList.add('copied');
    setTimeout(() => els.shareCardCopy.classList.remove('copied'), 1500);
}

export function initShareCard() {
    els.shareCardClose.addEventListener('click', hideShareCard);
    els.shareCardInvite.addEventListener('click', fireAndForget(addOthers));
    els.shareCardCopy.addEventListener('click', fireAndForget(copyLink));
    els.shareCardQrToggle.addEventListener('click', fireAndForget(toggleQr));
    els.shareCardCalendar.addEventListener('click', openRoomInvite);
}
