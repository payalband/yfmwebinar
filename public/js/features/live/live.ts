// SPDX-License-Identifier: AGPL-3.0-only
// Live streaming: the host's Go live button and dialog, and the LIVE badge everyone sees while the meeting is
// streamed (room metadata, see liveStreamOf). The server streams through LiveKit Egress; the stream key goes to
// the server once and is never kept in the browser.
import { HOST_MESSAGES } from '../../../../shared/constants.ts';
import { liveStreamOf, parseRoomMeta } from '../../../../shared/room-meta.ts';
import type { LiveStream } from '../../../../shared/room-meta.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { els, showError } from '../../common/dom.ts';
import { onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import { onStateChange, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { openModal } from '../../common/ui/focus.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, guarded } from '../../common/utils.ts';
import { onHostMessage } from '../../core/messages.ts';
import type { HostMessageOf } from '../../core/messages.ts';

// Each platform's RTMP(S) server; the stream key is added as the URL's last part.
// Where hosts stream to: the platform's name (custom: a server you give) and its RTMP(S) URL.
const PLATFORMS: Record<string, { name?: string; url: string }> = {
    youtube: { name: 'YouTube', url: 'rtmp://a.rtmp.youtube.com/live2' },
    twitch: { name: 'Twitch', url: 'rtmp://live.twitch.tv/app' },
    facebook: { name: 'Facebook', url: 'rtmps://live-api-s.facebook.com:443/rtmp' },
    custom: { url: '' },
};

// What the live stream feature holds for one meeting; leaving replaces it (see resetLive).
interface LiveSession {
    // liveStreamOf(room metadata)
    live: LiveStream | null;
    // Whether the LIVE badge is on.
    shown: boolean;
    // While a request is in flight.
    pending: 'start' | 'stop' | null;
}

const newSession = (): LiveSession => ({ live: null, shown: false, pending: null });

let session = newSession();

// The stream form, kept from one meeting to the next: the platform the URL field is filled in for, and what you typed
// for a custom server (kept while you try the presets).
const form = { filledFor: '', customUrl: '' };

const isLive = () => Boolean(session.live && !session.live.starting);

// Another host starting a stream doesn't lock the button: the server answers that the meeting is already streamed.
export function renderLive(): void {
    const on = isLive();
    const busy = session.pending;
    els.btnLive.hidden = !(state.isModerator && state.capabilities.streaming);
    els.btnLive.classList.toggle('recording', on);
    els.btnLive.setAttribute('aria-pressed', String(on));
    els.btnLive.disabled = Boolean(busy);
    const labels = { start: 'starting', stop: 'stopping' };
    const label = (busy && labels[busy]) || (on ? 'stop' : 'goLive');
    setI18n(els.liveLabel, `room:streaming.${label}`);
    setI18n(els.btnLive, `[data-tooltip]room:streaming.${busy ? `${label}Tooltip` : on ? 'stop' : 'goLiveTooltip'}`);
    els.liveIndicator.hidden = !on;
    els.liveStart.disabled = Boolean(busy);
    // Someone else went live meanwhile, or you're no longer a host.
    if (els.liveDialog.open && (on || !state.isModerator)) els.liveDialog.close();
}

// Hosts and co-hosts get the live stream controls.
onStateChange(['role'], () => renderLive());

// The room metadata changed: is the meeting streamed live? Everyone is told when it goes live or stops.
export function syncLive({ announce = true } = {}): void {
    session.live = state.room ? liveStreamOf(parseRoomMeta(state.room.metadata)) : null;
    const on = isLive();
    if (on !== session.shown) {
        session.shown = on;
        if (announce) toast(t(on ? 'room:streaming.started' : 'room:streaming.stopped'), 'info', 5000);
    }
    renderLive();
}

// On joining: people who join a meeting that is being streamed are told.
export function joinedLive(): void {
    syncLive({ announce: false });
    if (session.shown) toast(t('room:streaming.inProgress'), 'info', 6000);
}

// The server says the live stream stopped on its own (hosts only): the platform may refuse a wrong stream key
// only after it seemed to start.
function onStreamFailed({ error }: HostMessageOf<typeof HOST_MESSAGES.STREAM_FAILED>) {
    if (!state.isModerator) return;
    const reason = typeof error === 'string' && error ? error : t('room:streaming.unknownError');
    toast(t('room:streaming.failed', { error: reason }), 'error', 12_000);
}

// ---------- Dialog ----------

function renderPlatforms() {
    const selected = els.livePlatform.value;
    els.livePlatform.replaceChildren(
        ...Object.entries(PLATFORMS).map(([id, platform]) => {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = platform.name || t('room:streaming.platforms.custom');
            return option;
        }),
    );
    if (selected) els.livePlatform.value = selected;
}

function renderPlatform() {
    const id = els.livePlatform.value;
    setI18n(els.liveHelp, `room:streaming.help.${id}`);
    setI18n(els.liveUrl, '[placeholder]room:streaming.urlPlaceholder');
}

function choosePlatform(id: string | undefined) {
    if (form.filledFor === 'custom') form.customUrl = els.liveUrl.value.trim();
    form.filledFor = id && PLATFORMS[id] ? id : 'youtube';
    els.livePlatform.value = form.filledFor;
    els.liveUrl.value = PLATFORMS[form.filledFor]?.url || form.customUrl;
    renderPlatform();
}

function openLiveDialog() {
    if (!state.isModerator || isLive()) return;
    const choice = storage.getLiveChoice();
    form.customUrl = typeof choice.url === 'string' ? choice.url : '';
    form.filledFor = '';
    choosePlatform(choice.platform);
    els.liveKey.value = '';
    showError(els.liveError, '');
    renderLive();
    openModal(els.liveDialog, { focus: els.liveKey });
}

function setPending(value: typeof session.pending) {
    session.pending = value;
    renderLive();
}

function goLive(e: SubmitEvent) {
    e.preventDefault();
    if (session.pending || !state.room || !state.isModerator || isLive()) return;
    const platform = els.livePlatform.value;
    const url = els.liveUrl.value.trim();
    const key = els.liveKey.value.trim();
    showError(els.liveError, '');
    if (!url) {
        showError(els.liveError, t('room:streaming.urlRequired'));
        return els.liveUrl.focus();
    }
    // The URL of a custom server may carry the stream key; the platforms' never do.
    if (!key && platform !== 'custom') {
        showError(els.liveError, t('room:streaming.keyRequired'));
        return els.liveKey.focus();
    }
    return guarded('live', async () => {
        setPending('start');
        try {
            await hostAction(state.token, 'stream/start', { url, key });
            storage.setLiveChoice({ platform, ...(platform === 'custom' ? { url: withoutKey(url, key) } : {}) });
            els.liveKey.value = '';
            if (els.liveDialog.open) els.liveDialog.close();
        } catch (err) {
            showError(els.liveError, errorMessage(err));
        } finally {
            setPending(null);
        }
    });
}

// A custom URL is remembered without anything that could be the stream key: only up to its first path part.
function withoutKey(url: string, key: string): string {
    if (key) return url;
    const parsed = URL.parse(url);
    if (!parsed) return '';
    const app = parsed.pathname.split('/').find(Boolean);
    return `${parsed.protocol}//${parsed.host}${app ? `/${app}` : ''}`;
}

async function confirmStop() {
    const ok = await confirmDialog({
        title: t('room:streaming.stopTitle'),
        message: t('room:streaming.stopMessage'),
        confirmText: t('room:streaming.stopConfirm'),
        danger: true,
    });
    if (!ok || !state.room) return;
    return guarded('live', async () => {
        setPending('stop');
        try {
            await hostAction(state.token, 'stream/stop', {});
        } catch (err) {
            toast(errorMessage(err), 'error', 8000);
        } finally {
            setPending(null);
        }
    });
}

function onLiveClick() {
    if (!state.room || session.pending) return;
    return isLive() ? confirmStop() : openLiveDialog();
}

export function resetLive() {
    session = newSession();
    if (els.liveDialog.open) els.liveDialog.close();
    els.liveKey.value = '';
    renderLive();
}

export function initLive() {
    onHostMessage(HOST_MESSAGES.STREAM_FAILED, onStreamFailed);
    renderPlatforms();
    onLanguageChanged(renderPlatforms);
    els.btnLive.addEventListener('click', fireAndForget(onLiveClick));
    els.livePlatform.addEventListener('change', () => choosePlatform(els.livePlatform.value));
    els.liveForm.addEventListener('submit', fireAndForget(goLive));
    els.liveClose.addEventListener('click', () => els.liveDialog.close());
    // The key isn't left in the page once the dialog is closed.
    els.liveDialog.addEventListener('close', () => {
        els.liveKey.value = '';
    });
}
