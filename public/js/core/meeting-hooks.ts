// SPDX-License-Identifier: AGPL-3.0-only
import { createLifecycle } from './lifecycle.ts';
import type { FeedbackSettings } from '../../../shared/api.ts';
import type { Room, RoomHooks } from '../infrastructure/livekit/index.ts';

// What onConnected gets about the meeting you joined (from the join response).
export interface JoinedMeeting {
    room: string;
    title?: string;
    isHost: boolean;
    // End-to-end encrypted.
    e2ee: boolean;
    // Whether to ask you to rate the meeting once you leave it, and how.
    feedback: FeedbackSettings | null;
}

// The meeting's hooks: what features do as the meeting goes on. room.ts runs them (LiveKit's events become hooks in
// infrastructure/livekit/room-events.ts, which declares those: RoomHooks); app/meeting-features.ts registers each
// feature's, in the order they run:
//   onRoomCreated(room)                 the room exists, before connecting
//   onConnected(room, joined)           joined (the join response: room name, isHost...)
//   onMediaPublished(room)              your camera / microphone (as allowed) are published
//   onParticipantJoined(p)              someone joined; agents (captions) only run onAgentChanged
//   onParticipantLeft(p)                someone left
//   onAgentChanged(p)                   an agent joined, left or changed
//   onParticipantAttributesChanged(changed, p, room)
//   onParticipantRenamed(p)
//   onSpeakersChanged(speakers)
//   onTrackSubscribed(track, p)         you receive someone's camera, microphone or screen share
//   onTrackUnsubscribed(track, p)       ...and no longer
//   onTrackChanged(p)                   someone's (or your) camera, microphone or screen share went on, off, muted...
//   onLocalTrackPublished(publication)  your camera / microphone / screen share is published
//   onAudioPlaybackChanged(room)        the browser allowed (or blocked) playing the meeting's sound
//   onDeviceError(err)                  a camera / microphone couldn't be used
//   onActiveDeviceChanged(room)         you picked another camera, microphone or speaker
//   onConnectionQualityChanged(quality, p)
//   onReconnecting()                    the connection dropped, LiveKit is reconnecting
//   onReconnected()
//   onRoomMetadataChanged(room)         the room's settings changed
//   onRecordingStatusChanged(isRecording)  LiveKit's recording status (egress)
//   onEncryptionError(p)                someone's media can't be decrypted (another key), or yours encrypted (no p)
//   onLeaving(room)                     about to leave, the room is still set (null if you never joined)
//   onRoomClosed(room)                  the room's listeners are removed, before it disconnects
//   onLeft()                            left (or failed to join): reset to the lobby
// The order matters (e.g. the role is known before the controls that depend on it render), so a feature can
// have several entries to take its place in each phase.
export interface MeetingHooks extends RoomHooks {
    onRoomCreated(room: Room): void;
    onConnected(room: Room, joined: JoinedMeeting): void;
    onMediaPublished(room: Room): void;
    onLeaving(room: Room | null): void;
    onRoomClosed(room: Room): void;
    onLeft(): void;
}

export const meetingHooks = createLifecycle<MeetingHooks>();
