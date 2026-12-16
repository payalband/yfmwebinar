// SPDX-License-Identifier: AGPL-3.0-only
// LiveKit's room events turned into the meeting's hooks (see app/meeting-features.ts), so the features follow the
// meeting without knowing LiveKit's event names. `run(hook, ...args)` runs a hook; data messages go to
// `onData` (with LiveKit's arguments) and the end of the connection to `onDisconnected(reason)`.
// Agents (the captions agent) are in the room too, but they aren't people: they only run onAgentChanged.
import { RoomEvent } from './sdk.ts';
import type {
    ConnectionQuality,
    DisconnectReason,
    LocalTrackPublication,
    Participant,
    RemoteParticipant,
    RemoteTrack,
    Room,
    RoomEventCallbacks,
} from './sdk.ts';

// The meeting hooks LiveKit's room events become (core/meeting-hooks.ts adds the meeting's own).
export interface RoomHooks {
    onParticipantJoined(p: RemoteParticipant): void;
    onParticipantLeft(p: RemoteParticipant): void;
    onAgentChanged(p: Participant): void;
    onParticipantAttributesChanged(changed: Record<string, string>, p: Participant, room: Room): void;
    onParticipantRenamed(p: Participant): void;
    onSpeakersChanged(speakers: Participant[]): void;
    onTrackSubscribed(track: RemoteTrack, p: RemoteParticipant): void;
    onTrackUnsubscribed(track: RemoteTrack, p: RemoteParticipant): void;
    onTrackChanged(p: Participant): void;
    onLocalTrackPublished(publication: LocalTrackPublication): void;
    onAudioPlaybackChanged(room: Room): void;
    onDeviceError(err: Error): void;
    onActiveDeviceChanged(room: Room): void;
    onConnectionQualityChanged(quality: ConnectionQuality, p: Participant): void;
    onReconnecting(): void;
    onReconnected(): void;
    onRoomMetadataChanged(room: Room): void;
    onRecordingStatusChanged(isRecording: boolean): void;
    onEncryptionError(p: Participant | undefined): void;
}

export type RunRoomHook = <K extends keyof RoomHooks>(hook: K, ...args: Parameters<RoomHooks[K]>) => void;

// LiveKit's RoomEvent.DataReceived listener.
export type DataListener = RoomEventCallbacks['dataReceived'];

export interface RoomEventHandlers {
    run: RunRoomHook;
    onData: DataListener;
    onDisconnected(reason?: DisconnectReason): void;
}

export function bindRoomEvents(room: Room, { run, onData, onDisconnected }: RoomEventHandlers): void {
    // Publications that change what a participant shows: their camera, microphone or screen share.
    const trackChanges = [
        RoomEvent.TrackPublished,
        RoomEvent.TrackUnpublished,
        RoomEvent.TrackMuted,
        RoomEvent.TrackUnmuted,
        RoomEvent.LocalTrackUnpublished,
    ] as const;

    // People joining, leaving, speaking, and changing their name or attributes (hand, role).
    room.on(RoomEvent.ParticipantConnected, (p) =>
        p.isAgent ? run('onAgentChanged', p) : run('onParticipantJoined', p),
    )
        .on(RoomEvent.ParticipantDisconnected, (p) =>
            p.isAgent ? run('onAgentChanged', p) : run('onParticipantLeft', p),
        )
        .on(RoomEvent.ActiveSpeakersChanged, (speakers) => run('onSpeakersChanged', speakers))
        .on(RoomEvent.ParticipantAttributesChanged, (changed, p) =>
            p.isAgent ? run('onAgentChanged', p) : run('onParticipantAttributesChanged', changed, p, room),
        )
        .on(RoomEvent.ParticipantNameChanged, (_name, p) => run('onParticipantRenamed', p));

    // Cameras, microphones and screen shares, yours and everyone else's, and your devices.
    room.on(RoomEvent.TrackSubscribed, (track, _pub, p) => run('onTrackSubscribed', track, p)).on(
        RoomEvent.TrackUnsubscribed,
        (track, _pub, p) => run('onTrackUnsubscribed', track, p),
    );
    for (const event of trackChanges) room.on(event, (_pub: unknown, p: Participant) => run('onTrackChanged', p));
    room.on(RoomEvent.LocalTrackPublished, (pub, p) => {
        run('onTrackChanged', p);
        run('onLocalTrackPublished', pub);
    })
        .on(RoomEvent.AudioPlaybackStatusChanged, () => run('onAudioPlaybackChanged', room))
        .on(RoomEvent.MediaDevicesError, (err) => run('onDeviceError', err))
        .on(RoomEvent.ActiveDeviceChanged, () => run('onActiveDeviceChanged', room));

    // The room's settings (metadata), recording status and the data messages everyone sends.
    room.on(RoomEvent.RoomMetadataChanged, () => run('onRoomMetadataChanged', room))
        .on(RoomEvent.RecordingStatusChanged, (isRecording) => run('onRecordingStatusChanged', isRecording))
        .on(RoomEvent.DataReceived, onData);

    // End-to-end encryption: someone's media can't be decrypted (they use another key), or yours can't be encrypted.
    room.on(RoomEvent.EncryptionError, (_err, p) => run('onEncryptionError', p));

    // The connection.
    room.on(RoomEvent.ConnectionQualityChanged, (quality, p) => run('onConnectionQualityChanged', quality, p))
        .on(RoomEvent.Reconnecting, () => run('onReconnecting'))
        .on(RoomEvent.SignalReconnecting, () => run('onReconnecting'))
        .on(RoomEvent.Reconnected, () => run('onReconnected'))
        .on(RoomEvent.Disconnected, onDisconnected);
}
