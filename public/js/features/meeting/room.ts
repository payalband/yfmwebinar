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
import type { JoinInfo } from '../../../../shared/api.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { ALL_KINDS, canSelectSpeaker, deviceOption } from '../media/index.ts';
import { els, hasHomePage } from '../../common/dom.ts';
import { isDenoiseOn } from '../media/index.ts';
import { onLanguageChanged, t } from '../../common/i18n.ts';
import { endedByTimeLimit } from '../meeting-timer/index.ts';
import { takeLobbyScreen } from '../media/index.ts';
import { startPreview, startPreviewMic, stopPreview, stopPreviewMic, takePreviewTrack } from '../media/index.ts';
import { initRoomAudio, syncAudioPlayback, watchLocalMicForCall } from './audio.ts';
import { hideLobbyForHome, updateCount } from './room-view.ts';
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

// Set while the host is ending the meeting, so the resulting disconnect gets its own message.
let endingMeeting = false;
// Set once you click to leave, so the resulting disconnect takes you home rather than back to the lobby.
let leaving = false;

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

// `e2eeKey` (end-to-end encrypted meetings) encrypts everything you send with it, and decrypts what others send.
async function createRoom(e2eeKey: string | null): Promise<Room> {
    const [video, audio, output] = await Promise.all(ALL_KINDS.map((kind) => deviceOption(kind)));
    const options: RoomOptions = {
        adaptiveStream: true,
        dynacast: true,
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

export async function connect({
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
}: Pick<
    JoinInfo,
    | 'url'
    | 'token'
    | 'room'
    | 'isHost'
    | 'recording'
    | 'clientRecording'
    | 'recordingUploads'
    | 'streaming'
    | 'captions'
    | 'whiteboard'
    | 'feedback'
    | 'attendance'
> & { e2eeKey?: string | null }): Promise<void> {
    const room = await createRoom(e2eeKey);
    setState({ room });
    bindRoomEvents(room, { run: meetingHooks.run, onData: routeDataMessage, onDisconnected });
    meetingHooks.run('onRoomCreated', room);

    await connectRoom(room, url, token);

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
    const guestOnly = auth.enabled && !auth.user;
    cleanupRoom();
    if (!wasInRoom) return;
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
    if (!room) return;
    if (!state.isHost || !remotePeople(room).length) {
        leaving = true;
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

export function initRoom(): void {
    onLanguageChanged(updateCount);
    els.btnLeave.addEventListener('click', fireAndForget(leave));
    initRoomAudio();
    window.addEventListener('pagehide', () => {
        if (state.room) void disconnectRoom(state.room);
    });
}
