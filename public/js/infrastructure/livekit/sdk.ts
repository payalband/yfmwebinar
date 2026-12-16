// SPDX-License-Identifier: AGPL-3.0-only
// The one place that reads the LiveKit client SDK. Its UMD bundle is loaded as a classic <script> before the app
// modules and exposes window.LivekitClient. Only the other files of infrastructure/livekit/ import this; the rest
// of the app uses infrastructure/livekit/index.ts. Under Node (unit tests) there is no SDK, so modules that don't
// need it can still be loaded there.
import type * as LivekitSdk from 'livekit-client';

// Without the SDK (Node), every member below is undefined: only code that never runs there uses them.
const sdk = (globalThis.LivekitClient ?? {}) as typeof LivekitSdk;

export const {
    Room,
    RoomEvent,
    Track,
    VideoQuality,
    VideoPresets,
    ScreenSharePresets,
    AudioPresets,
    DisconnectReason,
    ConnectionQuality,
    createLocalVideoTrack,
    createLocalScreenTracks,
    supportsAudioOutputSelection,
    ConnectionCheck,
    Checker,
    CheckStatus,
    ExternalE2EEKeyProvider,
    isE2EESupported,
} = sdk;

// The SDK's types: the objects the adapter hands out (rooms, participants, tracks, publications) and its options.
export type Room = LivekitSdk.Room;
export type Track = LivekitSdk.Track;
export type DisconnectReason = LivekitSdk.DisconnectReason;
export type ConnectionQuality = LivekitSdk.ConnectionQuality;
export type CheckStatus = LivekitSdk.CheckStatus;
export type {
    AudioCaptureOptions,
    DataPublishOptions,
    LocalAudioTrack,
    LocalParticipant,
    LocalTrack,
    LocalTrackPublication,
    LocalVideoTrack,
    Participant,
    RemoteAudioTrack,
    RemoteParticipant,
    RemoteTrack,
    RemoteTrackPublication,
    RemoteVideoTrack,
    RoomOptions,
    ScreenShareCaptureOptions,
    SendTextOptions,
    TrackPublication,
    VideoCaptureOptions,
    VideoEncoding,
    VideoResolution,
    ByteStreamHandler,
    TextStreamHandler,
    RoomEventCallbacks,
} from 'livekit-client';
export type TrackSource = LivekitSdk.Track.Source;
export type TrackKind = LivekitSdk.Track.Kind;
