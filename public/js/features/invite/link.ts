// SPDX-License-Identifier: AGPL-3.0-only
// Links to a room: the invite dialog, the share card and the lobby's "Schedule for later" share them.
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { toast } from '../../common/ui/toast.ts';
import { e2eeLinkFragment } from '../e2ee/index.ts';

// The link to a room (by default the one you're in), with the key of an end-to-end encrypted meeting.
export const inviteUrl = (room = els.roomName.textContent) =>
    `${location.origin}${location.pathname}?room=${encodeURIComponent(room)}${e2eeLinkFragment()}`;

// Resolves true when the link was copied to the clipboard.
export async function copyInvite(url = inviteUrl(), locked = state.locked) {
    try {
        await navigator.clipboard.writeText(url);
        toast(t(locked ? 'room:invite.copiedLocked' : 'room:invite.copied'));
        return true;
    } catch {
        window.prompt(t('room:invite.prompt'), url);
        return false;
    }
}
