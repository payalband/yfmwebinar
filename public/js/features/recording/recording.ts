// SPDX-License-Identifier: AGPL-3.0-only
// Recording: the host's Record button, for both ways of recording – on the server (LiveKit Egress)
// or in the host's browser (see recording/*) – and the REC badge everyone sees while either records.
import { CLIENT_RECORDING_MODES, HOST_MESSAGES, isOneOf } from '../../../../shared/constants.ts';
import type { ClientRecordingMode } from '../../../../shared/constants.ts';
import { clientRecordingOf, liveStreamOf, parseRoomMeta, serverRecordingOf } from '../../../../shared/room-meta.ts';
import { ApiError, hostAction } from '../../infrastructure/api.ts';
import { els, showError } from '../../common/dom.ts';
import { locale, setI18n, t } from '../../common/i18n.ts';
import { startBrowserRecording } from './browser-recording.ts';
import { createCompositor } from './compositor.ts';
import type { CompositorLabels } from './compositor.ts';
import { pickRecorderMimeType } from './media.ts';
import { canStoreOnDisk, createStore } from './store.ts';
import type { RecordingInfo } from './store.ts';
import { createSavedList } from './saved-list.ts';
import { createUploader } from './uploader.ts';
import { onStateChange, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, formatNumber, guarded } from '../../common/utils.ts';
import { onHostMessage } from '../../core/messages.ts';
import type { HostActionResult } from '../../../../shared/api.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';
import { checked, initRecordingDialog, openRecordingDialog, renderDialog } from './dialog.ts';
import { download, recoverLeftovers, removeItem } from './library.ts';
import { clientActive, clientSupported, isRecording, local, meeting, resetMeeting, serverActive } from './session.ts';
import type { MyRecording } from './session.ts';

const RECORDING_METHODS = ['server', 'client'] as const;

// The server answers once the recorder is capturing / the file is saved (up to ~30s); this is a safety net.
const PENDING_TIMEOUT_MS = 60_000;

// ---------- The two ways of recording ----------
// Both start and stop the same way, so the button, the dialog and the REC badge don't care which one records.

const providers = {
    server: {
        async start() {
            const result = await hostAction(state.token, 'recording/start', {});
            // The server has confirmed the outcome; LiveKit's room.isRecording flag can lag several seconds behind.
            if (result.active) setRecording(true, { announce: true });
        },
        async stop() {
            const result = await hostAction(state.token, 'recording/stop', {});
            setRecording(false);
            announceSaved(result);
        },
    },
    client: {
        start: (mode: ClientRecordingMode) => startInBrowser(mode),
        stop: () => stopInBrowser(),
    },
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Tells the server the in-browser recording `id` ended, trying again a few times if the server or network
// is briefly unavailable (until it hears about it, everyone still sees REC). `409`: it already knows.
async function endOnServer(token: string, id: string): Promise<HostActionResult<'recording/client/stop'> | undefined> {
    for (const delay of [1_000, 3_000, 10_000, 0]) {
        try {
            return await hostAction(token, 'recording/client/stop', { id });
        } catch (err) {
            const status = err instanceof ApiError ? err.status : undefined;
            const retry = !status || status === 429 || status >= 500;
            if (!retry || !delay) throw err;
            await sleep(delay);
        }
    }
}

// The disk was expected but couldn't be used (private browsing, quota...): the recording is only kept in memory,
// so you're told to save it (the dialog only says so when the browser has no disk storage at all).
async function storeTellingIfInMemory(info: RecordingInfo, options: { memory: boolean }) {
    const store = await createStore(info, options);
    if (store && !store.persistent && canStoreOnDisk()) toast(t('room:recording.memoryNotice'), 'info', 10000);
    return store;
}

async function startInBrowser(mode: ClientRecordingMode): Promise<void> {
    const room = state.room;
    if (!room) return;
    // Kept for the end of the recording, which may come after leaving the meeting.
    const token = state.token;
    const attempt = { room, stop: false };
    local.starting = attempt;
    const labels: CompositorLabels = {
        screen: (name) => t('room:recording.screenOf', { name }),
        // `replace`: the count is meeting.shown formatted (i18next's own `count` is a number, for plurals).
        more: (count) => t('room:recording.more', { replace: { count: formatNumber(count, locale()) } }),
    };
    let item: MyRecording;
    try {
        item = await startBrowserRecording({
            room,
            roomName: room.name,
            mode,
            mimeType: pickRecorderMimeType((type) => MediaRecorder.isTypeSupported(type)),
            api: {
                start: (body) => hostAction(token, 'recording/client/start', body),
                stop: (id) => endOnServer(token, id),
            },
            createCompositor: (r) => createCompositor(r, { labels }),
            createStore: storeTellingIfInMemory,
            createUploader,
            MediaRecorderImpl: MediaRecorder,
            onChange: changed,
        });
    } finally {
        if (local.starting === attempt) local.starting = null;
    }
    local.mine = item;
    local.items.unshift(item);
    update({ announce: true });
    // You left the meeting, or a host stopped it, while it was local.starting.
    if (state.room !== room || attempt.stop) await stopInBrowser({ notify: !attempt.stop });
}

// The recording in this browser stopped (from the Stop button, or by itself on an error): show where it is.
function settled(item: MyRecording): void {
    if (local.mine !== item) return;
    local.mine = null;
    update({ announce: true });
    if (item.hasLocalCopy && !item.uploader && !item.error) toast(t('room:recording.readyToSave'), 'info', 8000);
    if (item.state !== 'removed') openRecordingDialog();
}

// `notify: false` when the server already knows (another host stopped it).
async function stopInBrowser({ notify = true }: { notify?: boolean } = {}): Promise<void> {
    const item = local.mine;
    if (!item) return;
    try {
        await item.stop({ notify });
    } finally {
        settled(item);
    }
}

// ---------- Record button and REC badge ----------

export function renderRecording(): void {
    const recording = isRecording();
    els.btnRecord.hidden = !(state.isModerator && (state.capabilities.recording || clientSupported()));
    els.btnRecord.classList.toggle('recording', recording);
    els.btnRecord.setAttribute('aria-pressed', String(recording));
    els.btnRecord.disabled = Boolean(meeting.pending);
    const tooltips = { start: 'startingTooltip', stop: 'savingTooltip' };
    const tooltip = (meeting.pending && tooltips[meeting.pending]) || (recording ? 'stop' : 'recordTooltip');
    setI18n(els.btnRecord, `[data-tooltip]room:recording.${tooltip}`);
    const labels = { start: 'starting', stop: 'saving' };
    setI18n(
        els.recordLabel,
        `room:recording.${(meeting.pending && labels[meeting.pending]) || (recording ? 'stop' : 'record')}`,
    );
    els.recIndicator.hidden = !recording;
    // Only hosts and co-hosts record: someone whose role was taken away stops.
    if (local.mine?.state === 'recording' && state.room && !state.isModerator) {
        toast(t('room:recording.roleLost'), 'info', 6000);
        void stopInBrowser();
    }
    renderDialog();
}

// Hosts and co-hosts get the recording controls.
onStateChange(['role'], () => renderRecording());

function update({ announce = false }: { announce?: boolean } = {}): void {
    const recording = isRecording();
    const changed = recording !== meeting.shown;
    meeting.shown = recording;
    renderRecording();
    if (announce && changed) {
        toast(t(recording ? 'room:recording.started' : 'room:recording.stopped'), 'info', 5000);
    }
}

function setPending(value: 'start' | 'stop' | null): void {
    meeting.pending = value;
    clearTimeout(meeting.pendingTimer);
    if (value) {
        meeting.pendingTimer = setTimeout(() => {
            meeting.pending = null;
            renderRecording();
            toast(t('room:recording.noResponse'), 'error');
        }, PENDING_TIMEOUT_MS);
    }
    renderRecording();
}

// Driven by LiveKit's room.isRecording, which is true while any egress (a recording or a live stream) is in the room.
export function setRecording(isRecording: boolean, { announce = false }: { announce?: boolean } = {}): void {
    meeting.egressActive = isRecording;
    update({ announce });
}

// The room metadata changed, or someone joined or left: is the server recording, or someone in their browser?
export function syncRecording({ announce = true }: { announce?: boolean } = {}): void {
    const meta = state.room ? parseRoomMeta(state.room.metadata) : null;
    meeting.clientRec = clientRecordingOf(meta);
    meeting.serverRec = serverRecordingOf(meta);
    const live = liveStreamOf(meta);
    // The live stream ended: LiveKit reports the room as recorded until its egress has left, seconds later.
    if (meeting.liveStream && !live && !meeting.serverRec) meeting.egressActive = false;
    meeting.liveStream = live;
    // Your recording is no longer noted (a host stopped it): stop, so nobody is recorded without the REC badge.
    if (local.mine?.state === 'recording') {
        if (meeting.clientRec?.id === local.mine.recordingId) local.mine.noted = true;
        else if (local.mine.noted) {
            toast(t('room:recording.stoppedByHost'), 'info', 6000);
            void stopInBrowser({ notify: false });
        }
    }
    update({ announce });
}

// On joining: what is being recorded. People who join a meeting that is being recorded are told.
export function joinedRecording(room: Room): void {
    meeting.egressActive = room.isRecording;
    syncRecording({ announce: false });
    if (meeting.shown) toast(t('room:recording.inProgress'), 'info', 6000);
    // Your own in-browser recording from before a page reload ended with that page: let everyone know.
    if (meeting.clientRec?.by === room.localParticipant.identity)
        endOnServer(state.token, meeting.clientRec.id).catch(() => {});
}

// The server says another host stopped the recording this browser makes.
function onRecordingStopRequested(): void {
    if (local.starting) local.starting.stop = true;
    if (local.mine?.state !== 'recording') return;
    toast(t('room:recording.stoppedByHost'), 'info', 6000);
    void stopInBrowser({ notify: false });
}

function announceSaved({ files = [], finalizing }: { files?: string[]; finalizing?: boolean }): void {
    if (files.length) {
        const names = files.map((f) => f.split('/').pop()).join(', ');
        toast(t('room:recording.saved', { files: names }), 'info', 8000);
    } else if (finalizing) {
        toast(t('room:recording.finalizing'), 'info', 6000);
    }
}

function onRecordClick(): void | Promise<void> {
    if (!state.room || meeting.pending) return;
    if (local.mine || !isRecording()) return openRecordingDialog();
    return confirmStop();
}

async function confirmStop(): Promise<void> {
    const ok = await confirmDialog({
        title: t('room:recording.stopTitle'),
        message: t(local.mine ? 'room:recording.stopClientMessage' : 'room:recording.stopMessage'),
        confirmText: t('room:recording.stopConfirm'),
        danger: true,
    });
    if (!ok || !state.room) return;
    return guarded('recording', async () => {
        setPending('stop');
        try {
            if (local.mine) await providers.client.stop();
            else if (serverActive()) await providers.server.stop();
            // Another host is recording in their browser: the server tells it to stop.
            else if (clientActive() && meeting.clientRec) {
                await hostAction(state.token, 'recording/client/stop', { id: meeting.clientRec.id });
            }
        } catch (err) {
            toast(errorMessage(err), 'error', 8000);
        } finally {
            setPending(null);
        }
    });
}

let renderQueued = false;
// A recording changed (a new piece, upload progress, its state).
function changed(): void {
    if (local.mine && local.mine.state !== 'recording' && local.mine.state !== 'stopping') settled(local.mine);
    for (const item of local.items) {
        const status = item.uploader?.status;
        if (status === item.lastUploadStatus) continue;
        item.lastUploadStatus = status;
        if (status === 'done') {
            toast(t('room:recording.uploaded', { file: item.uploader?.result?.file ?? '' }), 'info', 8000);
        }
        if (status === 'failed') {
            const key = item.hasLocalCopy ? 'uploadFailedLocal' : 'uploadFailed';
            toast(t(`room:recording.${key}`, { error: item.uploader?.error ?? '' }), 'error', 10_000);
        }
    }
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
        renderQueued = false;
        renderDialog();
    });
}

function startFromDialog(e: Event): Promise<void> | undefined {
    e.preventDefault();
    if (meeting.pending || !state.room || !state.isModerator || isRecording()) return;
    const method = checked(els.recordingMethods);
    const choice = checked(els.recordingModes);
    if (!isOneOf(RECORDING_METHODS, method)) return;
    // In-browser recordings need a mode (one is always picked, see applyLastChoice).
    const mode = isOneOf(CLIENT_RECORDING_MODES, choice) ? choice : undefined;
    if (method === 'client' && !mode) return;
    showError(els.recordingError, '');
    return guarded('recording', async () => {
        setPending('start');
        try {
            if (method === 'client' && mode) await providers.client.start(mode);
            else await providers.server.start();
            storage.setRecordingChoice({ method, mode });
            if (method === 'server' && els.recordingDialog.open) els.recordingDialog.close();
        } catch (err) {
            showError(els.recordingError, errorMessage(err));
        } finally {
            setPending(null);
        }
    });
}

export function resetRecording(): void {
    // Leaving the meeting (or losing the connection) ends a recording made in this browser; its file is kept.
    if (local.mine) void stopInBrowser();
    resetMeeting();
    renderRecording();
}

export function initRecording(): void {
    onHostMessage(HOST_MESSAGES.RECORDING, (msg) => setRecording(Boolean(msg.active), { announce: true }));
    onHostMessage(HOST_MESSAGES.STOP_RECORDING, onRecordingStopRequested);
    initRecordingDialog(
        createSavedList({
            list: els.recordingList,
            template: els.recordingItemTemplate,
            onDownload: fireAndForget(download),
            onRemove: fireAndForget(removeItem),
        }),
    );
    els.btnRecord.addEventListener('click', fireAndForget(onRecordClick));
    els.recordingForm.addEventListener('submit', fireAndForget(startFromDialog));
    els.recordingStop.addEventListener('click', fireAndForget(confirmStop));
    // Back online: send what's waiting right away.
    window.addEventListener('online', () => local.items.forEach((item) => item.uploader?.retryNow()));
    // Closing the page now would lose a recording (or the part not uploaded yet): ask first.
    window.addEventListener('beforeunload', (e) => {
        if (local.items.some((item) => item.atRisk)) e.preventDefault();
    });
    recoverLeftovers(changed).catch((err: unknown) => console.warn('Could not look for unsaved recordings', err));
}
