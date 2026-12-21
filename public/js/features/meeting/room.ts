// SPDX-License-Identifier: AGPL-3.0-only
// The connection to the meeting: joining, publishing your camera and microphone, leaving and cleaning up. LiveKit's
// events become the meeting's hooks (infrastructure/livekit/room-events.ts); app/meeting-features.ts says which feature does what
// with them, and in which order.
import { localEffectiveMedia } from '../moderation/index.ts';
import {
    CAMERA_RESOLUTION,
    DisconnectReason,
    bindRoomEvents,
    connectRoom,
    createEncryptedRoom,
    createRoom as createLivekitRoom,
    disconnectRoom,
    publishCamera,
    releaseRoom,
    publishTracks,
    setCamera,
    setMicrophone,
    setScreenShare,
} from '../../infrastructure/livekit/index.ts';
import type { LocalTrack, Room, RoomOptions } from '../../infrastructure/livekit/index.ts';
import { hostAction } from '../../infrastructure/api.ts';
import * as storage from '../../infrastructure/storage.ts';
import type { ActiveMeeting } from '../../infrastructure/storage.ts';
import { ALL_KINDS, canSelectSpeaker, deviceOption } from '../media/index.ts';
import { els, hasHomePage } from '../../common/dom.ts';
import { isDenoiseOn } from '../media/index.ts';
import { onLanguageChanged, t } from '../../common/i18n.ts';
import { endedByTimeLimit } from '../meeting-timer/index.ts';
import { takeLobbyScreen } from '../media/index.ts';
import { startPreview, startPreviewMic, stopPreview, stopPreviewMic, takePreviewTrack } from '../media/index.ts';
import { initRoomAudio, syncAudioPlayback, watchLocalMicForCall } from './audio.ts';
import { hideLobbyForHome, hideRoom, showReconnected, showReconnecting, updateCount } from './room-view.ts';
import { acquireWakeLock, initWakeLock } from './wake-lock.ts';
import { NO_CAPABILITIES, setState, state } from '../../core/state.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, guarded, mediaErrorMessage, remotePeople, sleep } from '../../common/utils.ts';
import { screenShareFailed } from '../media/index.ts';
import { routeDataMessage } from '../../core/messages.ts';
import { meetingHooks } from '../../core/meeting-hooks.ts';
import { feedbackClosed } from '../feedback/index.ts';
import { auth } from '../auth/index.ts';

// LiveKit disconnect reason -> message key (room:disconnect.*).
const DISCONNECT_MESSAGES: Partial<Record<DisconnectReason, string>> = {
    [DisconnectReason.CLIENT_INITIATED]: 'clientInitiated',
    [DisconnectReason.DUPLICATE_IDENTITY]: 'duplicateIdentity',
    [DisconnectReason.PARTICIPANT_REMOVED]: 'removed',
    [DisconnectReason.ROOM_DELETED]: 'roomDeleted',
    [DisconnectReason.JOIN_FAILURE]: 'joinFailure',
};

// Disconnect reasons that must never trigger an automatic rejoin.
const TERMINAL_DISCONNECT_REASONS = new Set<DisconnectReason>([
    DisconnectReason.CLIENT_INITIATED,
    DisconnectReason.DUPLICATE_IDENTITY,
    DisconnectReason.PARTICIPANT_REMOVED,
    DisconnectReason.ROOM_DELETED,
    DisconnectReason.ROOM_CLOSED,
    DisconnectReason.JOIN_FAILURE,
]);

// Backoff for rejoining with the saved token when the server rejects a stale session resume
// (e.g. "could not restart participant" after a mobile OS froze the background tab).
const REJOIN_DELAYS_MS = [1000, 2500, 5000, 7500, 10_000];
const MAX_REJOIN_ATTEMPTS = 12;

type ConnectInfo = ActiveMeeting;

// Set while the host is ending the meeting, so the resulting disconnect gets its own message.
let endingMeeting = false;
// Set once you click to leave, so the resulting disconnect takes you home rather than back to the lobby.
let leaving = false;
// Saved session info for silent auto-rejoin after unexpected disconnects.
let lastJoin: ConnectInfo | null = null;
let rejoinTimer: ReturnType<typeof setTimeout> | null = null;
let rejoinAttempts = 0;
let autoRejoining = false;
let rejoinInFlight = false;
let lastDisconnectReason: DisconnectReason | undefined;

function cancelRejoin(clearSession: boolean): void {
    if (rejoinTimer) {
        clearTimeout(rejoinTimer);
        rejoinTimer = null;
    }
    autoRejoining = false;
    rejoinAttempts = 0;
    lastDisconnectReason = undefined;
    if (clearSession) {
        lastJoin = null;
        storage.clearActiveMeeting();
    }
}

function keepReconnectingView(): void {
    els.lobby.hidden = true;
    els.room.hidden = false;
    showReconnecting();
    void acquireWakeLock();
}

function finishUnexpectedDisconnect(reason?: DisconnectReason): void {
    const guestOnly = auth.enabled && !auth.user;
    cancelRejoin(true);
    if (guestOnly) hideLobbyForHome({ restoreOnBack: false });
    const type = reason === DisconnectReason.CLIENT_INITIATED ? 'info' : 'error';
    toast(t(`room:disconnect.${(reason !== undefined && DISCONNECT_MESSAGES[reason]) || 'other'}`), type);
    if (guestOnly) {
        void leaveToLogin({ delayMs: 2000 });
        return;
    }
    void startPreview();
    void startPreviewMic();
}

function finishManualLeave(): void {
    const guestOnly = auth.enabled && !auth.user;
    cancelRejoin(true);
    hideRoom();
    if (hasHomePage()) {
        hideLobbyForHome({ restoreOnBack: !guestOnly });
        void (guestOnly ? leaveToLogin() : goHome());
        return;
    }
    if (guestOnly) {
        hideLobbyForHome({ restoreOnBack: false });
        void leaveToLogin();
        return;
    }
    void startPreview();
    void startPreviewMic();
}

function scheduleRejoin(reason?: DisconnectReason): void {
    if (rejoinTimer) clearTimeout(rejoinTimer);
    lastDisconnectReason = reason;
    const delay = REJOIN_DELAYS_MS[Math.min(rejoinAttempts, REJOIN_DELAYS_MS.length - 1)] ?? 10_000;
    rejoinTimer = setTimeout(() => {
        rejoinTimer = null;
        void attemptAutoRejoin(reason);
    }, delay);
}

async function attemptAutoRejoin(reason?: DisconnectReason): Promise<void> {
    if (!autoRejoining || rejoinInFlight || leaving || endingMeeting) return;
    const info = lastJoin;
    if (!info || rejoinAttempts >= MAX_REJOIN_ATTEMPTS) {
        finishUnexpectedDisconnect(reason);
        return;
    }
    rejoinInFlight = true;
    rejoinAttempts += 1;
    try {
        await connect(info, { isRejoin: true });
        if (autoRejoining) {
            cancelRejoin(false);
            showReconnected();
        }
    } catch (err) {
        console.warn('Auto-rejoin failed', err);
        cleanupRoom();
        if (!autoRejoining || leaving || endingMeeting || !lastJoin) return;
        if (rejoinAttempts >= MAX_REJOIN_ATTEMPTS) {
            finishUnexpectedDisconnect(reason);
            return;
        }
        keepReconnectingView();
        scheduleRejoin(reason);
    } finally {
        rejoinInFlight = false;
    }
}

// After you leave on purpose, the home page, once you've answered the rating dialog if it asks. Back in the browser
// returns to the meeting's lobby.
async function goHome(): Promise<void> {
    await feedbackClosed();
    location.assign('/');
}

// When host sign-in is enabled, non-admin users who leave a meeting go straight to `/` (the sign-in gate) so they
// can't return to the lobby / room creation page.
async function leaveToLogin({ delayMs = 0 } = {}): Promise<void> {
    await feedbackClosed();
    if (delayMs) await sleep(delayMs);
    location.replace('/');
}

// Keeps retrying with capped backoff (instead of giving up after ~44s) so mobile users returning from
// backgrounding or network blips stay in the meeting until they explicitly leave.
const RECONNECT_DELAYS_MS = [0, 300, 1200, 2700, 4800, 7000, 10_000];
const MAX_FIRST_RETRY_JITTER_MS = 500;
const meetingReconnectPolicy: NonNullable<RoomOptions['reconnectPolicy']> = {
    nextRetryDelayInMs({ retryCount }) {
        const base = RECONNECT_DELAYS_MS[Math.min(retryCount, RECONNECT_DELAYS_MS.length - 1)] ?? 10_000;
        if (retryCount === 0 && base === 0) return Math.random() * MAX_FIRST_RETRY_JITTER_MS;
        return Math.round(base * (0.5 + Math.random()));
    },
};

// `e2eeKey` (end-to-end encrypted meetings) encrypts everything you send with it, and decrypts what others send.
async function createRoom(e2eeKey: string | null): Promise<Room> {
    const [video, audio, output] = await Promise.all(ALL_KINDS.map((kind) => deviceOption(kind)));
    const options: RoomOptions = {
        adaptiveStream: true,
        dynacast: true,
        // Don't disconnect on pagehide/beforeunload (mobile app switching, backgrounding, bfcache).
        disconnectOnPageLeave: false,
        reconnectPolicy: meetingReconnectPolicy,
        videoCaptureDefaults: { resolution: CAMERA_RESOLUTION, ...video },
        // The browser's own noise suppression is turned off while Longpipe's AI noise suppression handles it.
        audioCaptureDefaults: {
            echoCancellation: true,
            noiseSuppression: !isDenoiseOn(),
            autoGainControl: true,
            ...audio,
        },
        ...(canSelectSpeaker && output?.deviceId ? { audioOutput: { deviceId: output.deviceId.exact } } : {}),
        publishDefaults: { simulcast: true },
    };
    return e2eeKey ? createEncryptedRoom(options, e2eeKey) : createLivekitRoom(options);
}

export async function connect(info: ConnectInfo, { isRejoin = false } = {}): Promise<void> {
    const {
        url,
        token,
        room: roomName,
        isHost,
        recording,
        clientRecording,
        recordingUploads,
        streaming,
        captions,
        whiteboard,
        feedback,
        attendance,
        e2eeKey = null,
    } = info;
    if (!isRejoin) cancelRejoin(false);
    const room = await createRoom(e2eeKey);
    if (isRejoin && !autoRejoining) {
        await releaseRoom(room).catch(() => {});
        return;
    }
    setState({ room });
    bindRoomEvents(room, { run: meetingHooks.run, onData: routeDataMessage, onDisconnected });
    meetingHooks.run('onRoomCreated', room);

    await connectRoom(room, url, token);
    if (isRejoin && !autoRejoining) {
        await disconnectRoom(room).catch(() => {});
        return;
    }
    lastJoin = info;
    storage.setActiveMeeting(info);

    setState({
        token,
        capabilities: {
            recording: Boolean(recording),
            clientRecording: Boolean(clientRecording),
            recordingUploads: Boolean(recordingUploads),
            streaming: Boolean(streaming),
            captions: Boolean(captions),
            whiteboard: Boolean(whiteboard),
            attendance: Boolean(attendance),
        },
    });
    meetingHooks.run('onConnected', room, { room: roomName, isHost, e2ee: Boolean(e2eeKey), feedback });

    await publishInitialMedia(room);
    watchLocalMicForCall(room);
    syncAudioPlayback(room);
    meetingHooks.run('onMediaPublished', room);
}

// The host can have people join with their microphone and / or camera off. Your own preferences are kept for next time.
// Webinar attendees can't publish anything until they're brought on stage.
async function publishInitialMedia(room: Room): Promise<void> {
    stopPreviewMic();
    if (state.attendee) {
        stopPreview();
        takeLobbyScreen().forEach((track) => track.stop());
        toast(t('room:webinar.joinedAsAttendee'), 'info', 8000);
        return;
    }
    const perms = localEffectiveMedia();
    const { joinMuted, joinCameraOff } = state.isModerator ? {} : state.moderation;
    const camOn = state.camOn && !joinCameraOff && perms.camera;
    const micOn = state.micOn && !joinMuted && perms.mic;
    const turnedOff = [
        state.micOn && !micOn && perms.mic && 'Muted',
        state.camOn && !camOn && perms.camera && 'CameraOff',
    ].filter((part): part is string => Boolean(part));
    if (turnedOff.length) toast(t(`room:moderation.joined${turnedOff.join('')}`), 'info', 6000);
    else if ((state.micOn && !perms.mic) || (state.camOn && !perms.camera)) {
        toast(t('room:moderation.mediaHostsOnly'), 'info', 6000);
    }
    if (camOn) {
        try {
            // Reuse the lobby preview track so the camera doesn't restart.
            const previewTrack = takePreviewTrack();
            if (previewTrack) await publishCamera(room, previewTrack);
            else await setCamera(room, true);
        } catch (err) {
            toast(mediaErrorMessage(err, 'camera', t), 'error');
        }
    } else {
        stopPreview();
    }
    if (micOn) {
        try {
            await setMicrophone(room, true);
        } catch (err) {
            toast(mediaErrorMessage(err, 'microphone', t), 'error');
        }
    }
    await publishLobbyScreen(room);
}

// A screen picked in the lobby is shared right away, unless the host lets only hosts share.
async function publishLobbyScreen(room: Room): Promise<void> {
    const tracks = takeLobbyScreen();
    if (!tracks.length) return;
    if (!localEffectiveMedia().screen) {
        tracks.forEach((track: LocalTrack) => track.stop());
        toast(t('room:moderation.screenShareHostsOnly'), 'info', 6000);
        return;
    }
    try {
        await publishTracks(room, tracks);
    } catch (err) {
        tracks.forEach((track) => track.stop());
        await setScreenShare(room, false).catch(() => {});
        screenShareFailed(err);
    }
}

function onDisconnected(reason?: DisconnectReason): void {
    const wasInRoom = !els.room.hidden;
    const endedByMe =
        endingMeeting && (reason === DisconnectReason.CLIENT_INITIATED || reason === DisconnectReason.ROOM_DELETED);
    const timeUp = reason === DisconnectReason.ROOM_DELETED && endedByTimeLimit();
    const byChoice = leaving || endedByMe;
    const canRejoin =
        wasInRoom &&
        !byChoice &&
        lastJoin !== null &&
        (reason === undefined || !TERMINAL_DISCONNECT_REASONS.has(reason));
    const guestOnly = auth.enabled && !auth.user;
    if (canRejoin && !autoRejoining) {
        autoRejoining = true;
        rejoinAttempts = 0;
    }
    cleanupRoom();
    if (!wasInRoom) {
        if (!autoRejoining) cancelRejoin(true);
        return;
    }
    if (canRejoin) {
        keepReconnectingView();
        scheduleRejoin(reason);
        return;
    }
    cancelRejoin(true);
    if (byChoice && hasHomePage()) {
        hideLobbyForHome({ restoreOnBack: !guestOnly });
        void (guestOnly ? leaveToLogin() : goHome());
        return;
    }
    if (guestOnly) hideLobbyForHome({ restoreOnBack: false });
    if (endedByMe) toast(t('room:disconnect.endedByYou'), 'info');
    else if (timeUp) toast(t('room:disconnect.timeLimit'), 'info');
    else {
        const type = reason === DisconnectReason.CLIENT_INITIATED ? 'info' : 'error';
        toast(t(`room:disconnect.${(reason !== undefined && DISCONNECT_MESSAGES[reason]) || 'other'}`), type);
    }
    if (guestOnly) {
        void leaveToLogin({ delayMs: byChoice ? 0 : 2000 });
        return;
    }
    void startPreview();
    void startPreviewMic();
}

function endMeeting(room: Room): Promise<void> {
    return guarded('end-meeting', async () => {
        els.btnLeave.disabled = true;
        endingMeeting = true;
        cancelRejoin(true);
        try {
            await hostAction(state.token, 'end', {});
            if (state.room === room) await disconnectRoom(room);
        } catch (err) {
            endingMeeting = false;
            if (state.room === room) toast(errorMessage(err), 'error');
        } finally {
            els.btnLeave.disabled = false;
        }
    });
}

// A host leaving a meeting with others in it chooses whether to end it for everyone.
async function leave(): Promise<void> {
    const room = state.room;
    if (!room) {
        if (autoRejoining || rejoinTimer) finishManualLeave();
        return;
    }
    if (!state.isHost || !remotePeople(room).length) {
        leaving = true;
        cancelRejoin(true);
        await disconnectRoom(room);
        return;
    }
    const choice = await confirmDialog({
        title: t('room:leave.title'),
        message: t('room:leave.message'),
        confirmText: t('room:leave.endForAll'),
        altText: t('room:leave.justLeave'),
        danger: true,
    });
    if (state.room !== room) return;
    if (choice === 'alt') {
        leaving = true;
        cancelRejoin(true);
        await disconnectRoom(room);
    } else if (choice) await endMeeting(room);
}

export function cleanupRoom(): void {
    const room = state.room;
    meetingHooks.run('onLeaving', room);
    setState({ room: null });
    if (room) {
        room.removeAllListeners();
        meetingHooks.run('onRoomClosed', room);
        releaseRoom(room).catch(() => {});
    }
    endingMeeting = false;
    leaving = false;
    setState({ token: '', capabilities: NO_CAPABILITIES });
    meetingHooks.run('onLeft');
}

function getResumableMeeting(): ActiveMeeting | null {
    const saved = storage.getActiveMeeting();
    if (!saved) return null;
    // showRoom() always puts ?room=<name> in the URL; navigating away to / or another room clears it.
    const urlRoom = new URLSearchParams(location.search).get('room');
    if (urlRoom !== saved.room) {
        storage.clearActiveMeeting();
        return null;
    }
    return saved;
}

export const hasActiveMeetingToResume = (): boolean => getResumableMeeting() !== null;

export async function resumeMeetingAfterRefresh(): Promise<boolean> {
    const saved = getResumableMeeting();
    if (!saved) return false;
    autoRejoining = true;
    keepReconnectingView();
    try {
        await connect(saved, { isRejoin: true });
        if (!autoRejoining) return true;
        cancelRejoin(false);
        showReconnected();
        return true;
    } catch (err) {
        console.warn('Resume after refresh failed', err);
        cleanupRoom();
        cancelRejoin(true);
        return false;
    }
}

export function initRoom(): void {
    onLanguageChanged(updateCount);
    els.btnLeave.addEventListener('click', fireAndForget(leave));
    initRoomAudio();
    initWakeLock();
    // Retry immediately when the user switches back to the meeting tab during auto-rejoin.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && autoRejoining && rejoinTimer) {
            clearTimeout(rejoinTimer);
            rejoinTimer = null;
            void attemptAutoRejoin(lastDisconnectReason);
        }
    });
}
