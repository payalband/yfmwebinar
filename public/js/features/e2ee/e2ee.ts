// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end encryption, optional per meeting. Its key is only in the link's fragment (`#key=...`), which browsers
// never send to the server: whoever starts the meeting turns it on in the lobby (that puts a new key in the
// address bar), and the invite links carry it. Everyone's browser encrypts the meeting's media and data with it
// (see createEncryptedRoom), so the server relays what it can't read, and can't record, stream or caption it.
import { els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { displayName, e2eeFragment, e2eeKeyOf, newE2eeKey } from '../../common/utils.ts';
import { supportsE2ee } from '../../infrastructure/livekit/index.ts';
import type { Participant } from '../../infrastructure/livekit/index.ts';
import * as storage from '../../infrastructure/storage.ts';
import { onLeavingForSso } from '../auth/index.ts';

// Whose media couldn't be decrypted, told once each per meeting ('' for errors about nobody in particular).
const warned = new Set<string>();

// The key in the address bar, or null.
export const e2eeKey = (): string | null => e2eeKeyOf(location.hash);

// The fragment that gives a link the key, or ''.
export const e2eeLinkFragment = (): string => e2eeFragment(e2eeKey());

const linkRoom = (): string => new URLSearchParams(location.search).get('room') ?? '';

function setKey(key: string | null): void {
    history.replaceState(history.state, '', `${location.pathname}${location.search}${e2eeFragment(key)}`);
    els.e2eeToggle.checked = Boolean(key);
}

// Single sign-on leaves the page, and the link's fragment can't come along (it would reach the provider's page): the
// key waits in this tab until it's back (see initE2ee).
function keepKeyForSignIn(): void {
    const key = e2eeKey();
    if (key) storage.keepE2eeKey(linkRoom(), key);
}

// Why you can't join with the key you have (or haven't), or ''. Before asking (`meetingE2ee` undefined): whether
// this browser can encrypt, so it doesn't start a meeting it can't take part in. Once the server says whether the
// meeting is end-to-end encrypted: without its key you'd see and hear nobody, and a meeting that isn't encrypted is
// refused rather than joined in the clear while you expect it to be.
export function e2eeJoinProblem(meetingE2ee?: boolean): string {
    const key = e2eeKey();
    if (key && !supportsE2ee()) return t('lobby:e2ee.unsupported');
    if (meetingE2ee === true && !key) return t('lobby:e2ee.keyMissing');
    if (meetingE2ee === false && key) return t('lobby:e2ee.notEncrypted');
    return '';
}

export function showE2ee(on: boolean): void {
    els.roomE2ee.hidden = !on;
}

// Someone uses another key (an older or mistyped link), or this browser couldn't encrypt.
export function warnEncryptionError(p: Participant | undefined): void {
    const other = p && !p.isLocal ? p : null;
    const who = other?.identity ?? '';
    if (warned.has(who)) return;
    warned.add(who);
    toast(other ? t('room:e2ee.decryptFailed', { name: displayName(other) }) : t('room:e2ee.failed'), 'error', 8000);
}

export function resetE2ee(): void {
    showE2ee(false);
    warned.clear();
}

export function initE2ee(): void {
    const kept = storage.takeE2eeKey(linkRoom());
    if (kept && !e2eeKey()) setKey(e2eeKeyOf(e2eeFragment(kept)));
    els.e2eeToggle.checked = Boolean(e2eeKey());
    if (!supportsE2ee()) {
        els.e2eeToggle.disabled = true;
        setI18n(els.e2eeHint, 'lobby:e2ee.unsupported');
    }
    onLeavingForSso(keepKeyForSignIn);
    els.e2eeToggle.addEventListener('change', () => setKey(els.e2eeToggle.checked ? newE2eeKey() : null));
    // A link with (or without) a key pasted into the address bar of the open page.
    window.addEventListener('hashchange', () => {
        els.e2eeToggle.checked = Boolean(e2eeKey());
    });
}
