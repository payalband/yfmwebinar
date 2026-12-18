// SPDX-License-Identifier: AGPL-3.0-only
// What each feature does as the meeting goes on (the hooks are listed in core/meeting-hooks.ts), in the order it
// runs: the order matters, e.g. the role is known before the controls that depend on it render, so a feature can
// have several entries to take its place in each phase. Loaded once by main.ts.
import { PERMS_ATTRIBUTE, ROLE_ATTRIBUTE, ROLES } from '../../../shared/constants.ts';
import {
    addPresenceEvent,
    registerChat,
    resetChat,
    unregisterChat,
    updateChatRecipients,
} from '../features/chat/index.ts';
import { setMoreMenuOpen, updateControls } from '../features/controls/index.ts';
import { applyDataSaver, applyDataSaverToRoom, offerDataSaver, resetDataSaver } from '../features/data-saver/index.ts';
import { resetE2ee, showE2ee, warnEncryptionError } from '../features/e2ee/index.ts';
import {
    embedJoined,
    embedLeft,
    embedMediaChanged,
    embedParticipantJoined,
    embedParticipantLeft,
} from '../features/embed/index.ts';
import { askFeedback, startFeedback } from '../features/feedback/index.ts';
import { offerAttendance, startAttendance } from '../features/attendance/index.ts';
import { applyLocalEffects, stopFileShare } from '../features/media/index.ts';
import { t } from '../common/i18n.ts';
import { isCameraPublication } from '../infrastructure/livekit/index.ts';
import type { Participant } from '../infrastructure/livekit/index.ts';
import { onHandAttributeChanged, updateHandButton } from '../features/hand/index.ts';
import {
    onRoleAttributeChanged,
    resetHost,
    roomLocked,
    roomModeration,
    roomWaitingRoom,
    setLocked,
    setRole,
    syncPermissionRequests,
} from '../features/host/index.ts';
import { closeInvite } from '../features/invite/index.ts';
import { startMeetingTimer, stopMeetingTimer, syncMeetingTimer } from '../features/meeting-timer/index.ts';
import { notifyPermsChanged, resetModeration, setModeration } from '../features/moderation/index.ts';
import { resetMutedHint, syncMutedHint } from '../features/controls/index.ts';
import { resetStats, setStatsReconnecting } from '../features/stats/index.ts';
import { resetNotes } from '../features/notes/index.ts';
import { refreshPeople, resetPeople, setPeopleSpeaking } from '../features/people/index.ts';
import { closePip, disablePip, enablePip } from '../features/pip/index.ts';
import { resetReactions } from '../features/reactions/index.ts';
import { joinedLive, resetLive, syncLive } from '../features/live/index.ts';
import { joinedRecording, resetRecording, setRecording, syncRecording } from '../features/recording/index.ts';
import { resetCaptions, syncCaptions } from '../features/captions/index.ts';
import { clearRemoteAudio, playRemoteAudio, stopRemoteAudio, syncAudioPlayback } from '../features/meeting/index.ts';
import {
    hideRoom,
    showReconnected,
    showReconnecting,
    showRoom,
    updateCount,
    warnIfUnstable,
} from '../features/meeting/index.ts';
import { refreshDevicesIfOpen, setSettingsOpen, updateCameraPreview } from '../features/settings/index.ts';
import { hideShareCard, showShareCard } from '../features/invite/index.ts';
import { state } from '../core/state.ts';
import {
    clearTiles,
    removeParticipant,
    setConnectionQuality,
    syncParticipant,
    syncRoomSpotlight,
    updateSpeakers,
} from '../features/tiles/index.ts';
import { playSound } from '../features/sounds/index.ts';
import { closeConfirm } from '../common/ui/confirm.ts';
import { toast } from '../common/ui/toast.ts';
import { displayName, isAttendee, mediaErrorMessage, remotePeople, roleOf } from '../common/utils.ts';
import { refreshWaiting, setWaitingRoomOn } from '../features/waiting-room/index.ts';
import {
    onAttendeeAttributeChanged,
    resetWebinar,
    roomWebinar,
    setAttendee,
    setWebinarOn,
} from '../features/webinar/index.ts';
import {
    onWhiteboardParticipantLeft,
    registerWhiteboard,
    resetWhiteboard,
    syncWhiteboard,
    unregisterWhiteboard,
} from '../features/whiteboard/index.ts';
import { meetingHooks } from '../core/meeting-hooks.ts';
import type { MeetingHooks } from '../core/meeting-hooks.ts';
import type { FeatureHooks } from '../core/lifecycle.ts';

// Agents (the captions agent) are in the room too, but they aren't people: no tile, no People entry.
function updatePerson(p: Participant): void {
    if (p.isAgent) return;
    syncParticipant(p);
    refreshPeople();
}

// Webinar attendees coming and going aren't announced: the audience can be large.
function announcePresence(p: Participant, kind: 'joined' | 'left'): void {
    if (isAttendee(p)) return;
    toast(t(`room:presence.${kind}`, { name: displayName(p) }));
    addPresenceEvent({ identity: p.identity, name: displayName(p), kind });
    void playSound(kind);
}

const register = (name: string, hooks: FeatureHooks<MeetingHooks>) => meetingHooks.register({ name, ...hooks });

// Before connecting, so no message sent right after joining is missed.
register('chat', { onRoomCreated: registerChat, onRoomClosed: unregisterChat });
register('whiteboard', { onRoomCreated: registerWhiteboard, onRoomClosed: unregisterWhiteboard });

// Joining.
register('role', {
    // The role attribute comes from the token; it can change during the meeting.
    onConnected: (room, { isHost }) => setRole(roleOf(room.localParticipant) || (isHost ? ROLES.HOST : '')),
});
register('attendee', { onConnected: (room) => setAttendee(isAttendee(room.localParticipant)) });
register('moderation', { onConnected: (room) => setModeration(roomModeration(room)) });
register('lock', { onConnected: (room) => setLocked(roomLocked(room)) });
register('waiting room', { onConnected: (room) => setWaitingRoomOn(roomWaitingRoom(room)) });
register('webinar', { onConnected: (room) => setWebinarOn(roomWebinar(room)) });
register('e2ee', { onConnected: (_room, { e2ee }) => showE2ee(e2ee) });
register('waiting list', { onConnected: () => refreshWaiting() });
register('recording', { onConnected: (room) => joinedRecording(room) });
register('live', { onConnected: () => joinedLive() });
register('captions', { onConnected: () => syncCaptions() });
register('room view', { onConnected: (_room, { room: roomName }) => showRoom(roomName) });
register('meeting timer', { onConnected: (room) => startMeetingTimer(room) });
register('whiteboard sync', { onConnected: () => syncWhiteboard() });
register('share card', {
    onConnected: (room) => {
        if (state.isHost && !remotePeople(room).length) showShareCard();
    },
});
// Before the tiles: the cameras you chose not to receive show as such.
register('data saver', { onConnected: applyDataSaverToRoom });
register('tiles', {
    onConnected: (room) => {
        syncParticipant(room.localParticipant);
        remotePeople(room).forEach(syncParticipant);
        syncRoomSpotlight();
    },
});
register('participant count', { onConnected: () => updateCount() });
register('people', { onConnected: () => refreshPeople() });
register('chat recipients', { onConnected: () => updateChatRecipients() });
register('pip', { onConnected: () => enablePip() });
register('feedback', { onConnected: (_room, { room, feedback }) => startFeedback(room, feedback) });
register('attendance', { onConnected: (_room, { room }) => startAttendance(room) });
// Last: the site embedding the meeting hears of it once it's all set up.
register('embed', { onConnected: embedJoined });
register('controls', { onMediaPublished: () => updateControls() });
register('hand', { onMediaPublished: () => updateHandButton() });
register('embed', { onMediaPublished: embedMediaChanged });

// People joining, leaving, speaking, and changing their name or attributes (hand, role).
register('captions agent', { onAgentChanged: () => syncCaptions() });
register('share card', { onParticipantJoined: () => hideShareCard() });
register('person', {
    onParticipantJoined: updatePerson,
    onParticipantAttributesChanged: (_changed, p) => updatePerson(p),
    onParticipantRenamed: updatePerson,
});
register('tiles', {
    onParticipantLeft: (p) => removeParticipant(p.identity),
    onSpeakersChanged: (speakers) => updateSpeakers(speakers),
});
register('whiteboard', { onParticipantLeft: (p) => onWhiteboardParticipantLeft(p.identity) });
register('people', {
    onParticipantLeft: () => {
        refreshPeople();
        syncPermissionRequests();
    },
    onSpeakersChanged: (speakers) => setPeopleSpeaking(speakers),
});
register('participant count', { onParticipantJoined: () => updateCount(), onParticipantLeft: () => updateCount() });
register('chat recipients', {
    onParticipantJoined: () => updateChatRecipients(),
    onParticipantLeft: () => updateChatRecipients(),
    onParticipantRenamed: () => updateChatRecipients(),
});
// Someone recording in their browser who leaves takes the recording with them.
register('recording', { onParticipantJoined: () => syncRecording(), onParticipantLeft: () => syncRecording() });
register('presence', {
    onParticipantJoined: (p) => announcePresence(p, 'joined'),
    onParticipantLeft: (p) => announcePresence(p, 'left'),
});
register('embed', { onParticipantJoined: embedParticipantJoined, onParticipantLeft: embedParticipantLeft });
register('hand', { onParticipantAttributesChanged: onHandAttributeChanged });
register('role', { onParticipantAttributesChanged: onRoleAttributeChanged });
register('attendee', {
    onParticipantAttributesChanged: (changed, p) => {
        if (onAttendeeAttributeChanged(changed, p)) updateControls();
    },
});
register('role views', {
    onParticipantAttributesChanged: (changed, p, room) => {
        if (PERMS_ATTRIBUTE in changed && p.isLocal) notifyPermsChanged(changed[PERMS_ATTRIBUTE]);
        if (PERMS_ATTRIBUTE in changed || ROLE_ATTRIBUTE in changed) syncPermissionRequests();
        if (!(ROLE_ATTRIBUTE in changed)) return;
        // Your role decides which host controls the other tiles show.
        if (p.isLocal) remotePeople(room).forEach(syncParticipant);
        // Who you may write to privately can depend on their role.
        else updateChatRecipients();
    },
});

// Cameras, microphones and screen shares, yours and everyone else's, and your devices.
register('audio', {
    onTrackSubscribed: playRemoteAudio,
    onTrackUnsubscribed: stopRemoteAudio,
    onAudioPlaybackChanged: syncAudioPlayback,
});
// Before the tiles update: a camera someone just published is received the way you chose.
register('data saver', { onTrackChanged: applyDataSaver });
register('person', {
    onTrackSubscribed: (_track, p) => updatePerson(p),
    onTrackUnsubscribed: (_track, p) => updatePerson(p),
    onTrackChanged: updatePerson,
});
register('controls', { onTrackChanged: (p) => p.isLocal && updateControls() });
register('settings', { onTrackChanged: (p) => p.isLocal && updateCameraPreview() });
register('embed', { onTrackChanged: (p) => p.isLocal && embedMediaChanged(state.room) });
register('effects', {
    onLocalTrackPublished: async (pub) => {
        await applyLocalEffects(pub);
        if (isCameraPublication(pub)) void updateCameraPreview();
    },
});
register('devices', { onDeviceError: (err) => toast(mediaErrorMessage(err, 'device', t), 'error') });
register('settings', { onActiveDeviceChanged: () => refreshDevicesIfOpen() });
register('muted hint', { onActiveDeviceChanged: () => syncMutedHint() });
// A camera picked in settings can be the back one, which isn't mirrored.
register('tiles', { onActiveDeviceChanged: (room) => syncParticipant(room.localParticipant) });

// The connection.
register('tiles', { onConnectionQualityChanged: (quality, p) => setConnectionQuality(p.identity, quality) });
register('connection', {
    onConnectionQualityChanged: warnIfUnstable,
    onReconnecting: showReconnecting,
    onReconnected: showReconnected,
});
register('data saver', { onConnectionQualityChanged: offerDataSaver });

register('stats', {
    onReconnecting: () => setStatsReconnecting(true),
    onReconnected: () => setStatsReconnecting(false),
});

// End-to-end encryption.
register('e2ee', { onEncryptionError: warnEncryptionError });

// The room's settings (metadata).
register('lock', { onRoomMetadataChanged: (room) => setLocked(roomLocked(room)) });
register('waiting room', { onRoomMetadataChanged: (room) => setWaitingRoomOn(roomWaitingRoom(room)) });
register('webinar', { onRoomMetadataChanged: (room) => setWebinarOn(roomWebinar(room)) });
register('moderation', {
    onRoomMetadataChanged: (room) => setModeration(roomModeration(room), { announce: true }),
});
register('recording', {
    onRoomMetadataChanged: () => syncRecording(),
    onRecordingStatusChanged: (isRecording) => setRecording(isRecording, { announce: true }),
});
register('live', { onRoomMetadataChanged: () => syncLive() });
register('meeting timer', { onRoomMetadataChanged: (room) => syncMeetingTimer(room) });
register('tiles', { onRoomMetadataChanged: () => syncRoomSpotlight({ announce: true }) });
register('whiteboard', { onRoomMetadataChanged: () => syncWhiteboard({ announce: true }) });
register('people', { onRoomMetadataChanged: () => refreshPeople() });

// Leaving. The stage has to be back in the page before the tiles are cleared.
register('pip', { onLeaving: () => closePip() });
register('pip', { onLeaving: () => disablePip() });
// Before the role is reset: hosts and co-hosts can still download the attendance report from the lobby.
register('attendance', { onLeft: () => offerAttendance() });
register('meeting timer', { onLeft: () => stopMeetingTimer() });
register('host', { onLeft: () => resetHost() });
register('webinar', { onLeft: () => resetWebinar() });
register('moderation', { onLeft: () => resetModeration() });
register('recording', { onLeft: () => resetRecording() });
register('live', { onLeft: () => resetLive() });
register('captions', { onLeft: () => resetCaptions() });
register('e2ee', { onLeft: () => resetE2ee() });
register('confirm', { onLeft: () => closeConfirm() });
register('tiles', { onLeft: () => clearTiles() });
register('whiteboard', { onLeft: () => resetWhiteboard() });
register('audio', { onLeft: clearRemoteAudio });
register('file share', { onLeft: () => stopFileShare() });
register('chat', { onLeft: () => resetChat() });
register('people', { onLeft: () => resetPeople() });
register('stats', { onLeft: resetStats });
register('notes', { onLeft: () => resetNotes() });
register('reactions', { onLeft: () => resetReactions() });
register('muted hint', { onLeft: () => resetMutedHint() });
register('data saver', { onLeft: () => resetDataSaver() });
register('hand', { onLeft: () => updateHandButton() });
register('settings', { onLeft: () => setSettingsOpen(false) });
register('more menu', { onLeft: () => setMoreMenuOpen(false) });
register('share card', { onLeft: () => hideShareCard() });
register('invite', { onLeft: () => closeInvite() });
register('room view', { onLeft: hideRoom });
register('embed', { onLeft: embedLeft });
// Last: the lobby is back behind the dialog.
register('feedback', { onLeft: () => askFeedback() });
