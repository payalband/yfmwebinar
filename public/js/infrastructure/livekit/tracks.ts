// SPDX-License-Identifier: AGPL-3.0-only
// What participants publish: their camera, microphone and screen share, as track publications (LiveKit's objects,
// passed around as they are: tiles attach their tracks to <video> elements).
import { RoomEvent, Track, VideoQuality } from './sdk.ts';
import type { Participant, RemoteTrackPublication, Room, TrackPublication } from './sdk.ts';

export const isAudioTrack = (track: Track): boolean => track.kind === Track.Kind.Audio;

export const isCameraPublication = (pub: TrackPublication): boolean => pub.source === Track.Source.Camera;
export const isMicrophonePublication = (pub: TrackPublication): boolean => pub.source === Track.Source.Microphone;

export const cameraOf = (p: Participant): TrackPublication | undefined => p.getTrackPublication(Track.Source.Camera);
export const microphoneOf = (p: Participant): TrackPublication | undefined =>
    p.getTrackPublication(Track.Source.Microphone);
export const screenShareOf = (p: Participant): TrackPublication | undefined =>
    p.getTrackPublication(Track.Source.ScreenShare);

// A publication whose track is there and not muted, or null.
const live = (pub: TrackPublication | undefined): TrackPublication | null => (pub?.track && !pub.isMuted ? pub : null);
export const liveCamera = (p: Participant): TrackPublication | null => live(cameraOf(p));
export const liveScreenShare = (p: Participant): TrackPublication | null => live(screenShareOf(p));

// The sound a participant sends that's playing: their microphone and their screen share's audio.
export function liveAudioTracks(p: Participant): MediaStreamTrack[] {
    return [Track.Source.Microphone, Track.Source.ScreenShareAudio]
        .map((source) => p.getTrackPublication(source)?.track?.mediaStreamTrack)
        .filter((track): track is MediaStreamTrack => track?.readyState === 'live');
}

// Keeps a remote video coming while it isn't shown on the page or the tab is in the background (adaptive stream
// would pause it), e.g. for a recording.
export function keepReceiving(pub: TrackPublication): void {
    if (pub.track && !pub.track.isLocal && isRemote(pub)) pub.setEnabled(true);
}

// Someone else's publication (yours have no setEnabled: they're always sent).
const isRemote = (pub: TrackPublication): pub is RemoteTrackPublication => 'setEnabled' in pub;

// Hands the video back to adaptive stream (there's no public API to undo setEnabled: this resets the SDK's own
// `requestedDisabled`, a protected field). `track` is the one kept coming: by now the publication may have lost it.
export function stopKeepingReceiving(pub: TrackPublication, track: Track): void {
    if (!track.isLocal && Reflect.get(pub, 'requestedDisabled') === false) {
        Reflect.set(pub, 'requestedDisabled', undefined);
        if (isRemote(pub)) pub.emitTrackUpdate();
    }
}

// How you receive other people's cameras: as adaptive stream picks for each tile ('high'), never above the
// smallest simulcast layer ('low'), or not at all ('off').
export type CameraReception = 'high' | 'low' | 'off';

export function receiveCamera(p: Participant, reception: CameraReception): void {
    const pub = cameraOf(p);
    if (!pub || !isRemote(pub)) return;
    const subscribed = reception !== 'off';
    if (pub.isDesired !== subscribed) pub.setSubscribed(subscribed);
    // Only a subscribed track takes a quality (the SDK refuses it otherwise).
    if (subscribed) pub.setVideoQuality(reception === 'low' ? VideoQuality.LOW : VideoQuality.HIGH);
}

// Someone's camera that's on, but that you chose not to receive (receiveCamera 'off').
export function cameraNotReceived(p: Participant): boolean {
    const pub = cameraOf(p);
    return Boolean(pub && isRemote(pub) && !pub.isDesired && !pub.isMuted);
}

// Everything that changes who's in the room and what they show or play.
const MEDIA_EVENTS = [
    RoomEvent?.ParticipantConnected,
    RoomEvent?.ParticipantDisconnected,
    RoomEvent?.TrackSubscribed,
    RoomEvent?.TrackUnsubscribed,
    RoomEvent?.TrackMuted,
    RoomEvent?.TrackUnmuted,
    RoomEvent?.LocalTrackPublished,
    RoomEvent?.LocalTrackUnpublished,
    RoomEvent?.ParticipantNameChanged,
    RoomEvent?.Reconnected,
] as const;

// Calls `fn` whenever that changes, until the returned function is called.
export function onRoomMediaChanged(room: Room, fn: () => void): () => void {
    MEDIA_EVENTS.forEach((event) => room.on(event, fn));
    return () => MEDIA_EVENTS.forEach((event) => room.off(event, fn));
}
