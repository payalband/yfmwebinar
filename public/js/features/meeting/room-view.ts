// SPDX-License-Identifier: AGPL-3.0-only
// The meeting page around the stage: showing it in place of the lobby, its title and room name, the participant
// count and the connection status (reconnecting, unstable).
import { ConnectionQuality } from '../../infrastructure/livekit/index.ts';
import type { Participant } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { locale, setI18n, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { toast } from '../../common/ui/toast.ts';
import { formatNumber, remotePeople } from '../../common/utils.ts';
import { acquireWakeLock, releaseWakeLock } from './wake-lock.ts';

// The app's name, as the server wrote it into the page (BRAND_NAME).
const appName = (): string => document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content ?? '';

export function setStatus(key: string): void {
    if (key) setI18n(els.connectionStatus, key);
    els.connectionStatus.hidden = !key;
}

export function updateCount(): void {
    if (!state.room) return;
    els.participantCount.textContent = formatNumber(remotePeople(state.room).length + 1, locale());
}

// The address bar keeps the room's link (with any end-to-end encryption key); the header shows the meeting title when
// scheduled, or the room name otherwise.
export function showRoom(roomName: string, title?: string): void {
    const displayTitle = title?.trim() || roomName;
    history.replaceState(null, '', `${location.pathname}?room=${encodeURIComponent(roomName)}${location.hash}`);
    document.title = `${displayTitle} · ${appName()}`;
    els.roomName.textContent = displayTitle;
    els.roomName.title = displayTitle;
    els.barRoom.textContent = roomName;
    els.lobby.hidden = true;
    els.room.hidden = false;
    void acquireWakeLock();
}

export function hideRoom(): void {
    void releaseWakeLock();
    setStatus('');
    els.startAudio.hidden = true;
    els.room.hidden = true;
    els.lobby.hidden = false;
    document.title = appName();
}

// Leaving for the home page: the lobby stays hidden, so it doesn't flash while that page loads. Back may restore this
// page as it was (the browser's back/forward cache), so the lobby shows again then unless `restoreOnBack` is false.
export function hideLobbyForHome({ restoreOnBack = true } = {}): void {
    els.lobby.hidden = true;
    if (!restoreOnBack) return;
    window.addEventListener(
        'pageshow',
        (e) => {
            if (e.persisted) els.lobby.hidden = false;
        },
        { once: true },
    );
}

export const showReconnecting = (): void => setStatus('room:connection.reconnecting');

export function showReconnected(): void {
    setStatus('');
    toast(t('room:connection.reconnected'));
}

// Your own connection getting poor is worth telling; everyone's quality shows on their tile.
export function warnIfUnstable(quality: ConnectionQuality, p: Participant): void {
    if (p.isLocal && quality === ConnectionQuality.Poor) toast(t('room:connection.unstable'), 'error');
}
