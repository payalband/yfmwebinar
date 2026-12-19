// SPDX-License-Identifier: AGPL-3.0-only
// Your own media: opening a camera or screen, publishing it, turning your microphone / camera / screen share on and
// off, and switching devices.
import {
    AudioPresets,
    ScreenSharePresets,
    Track,
    VideoPresets,
    createLocalScreenTracks,
    createLocalVideoTrack,
} from './sdk.ts';
import type {
    LocalAudioTrack,
    LocalParticipant,
    LocalTrack,
    LocalTrackPublication,
    LocalVideoTrack,
    Room,
    ScreenShareCaptureOptions,
    VideoCaptureOptions,
    VideoResolution,
} from './sdk.ts';

export { supportsAudioOutputSelection } from './sdk.ts';

// The resolution cameras are opened with: the lobby preview, the published camera and a switched camera.
export const CAMERA_RESOLUTION: VideoResolution | undefined = VideoPresets?.h720.resolution;

export const createCameraTrack = (deviceOptions: VideoCaptureOptions = {}): Promise<LocalVideoTrack> =>
    createLocalVideoTrack({ resolution: CAMERA_RESOLUTION, ...deviceOptions });

export const createScreenTracks = (options?: ScreenShareCaptureOptions): Promise<LocalTrack[]> =>
    createLocalScreenTracks(options);

const local = (room: Room): LocalParticipant => room.localParticipant;

export const isMicrophoneOn = (room: Room | null | undefined): boolean =>
    Boolean(room?.localParticipant.isMicrophoneEnabled);
export const isCameraOn = (room: Room | null | undefined): boolean => Boolean(room?.localParticipant.isCameraEnabled);
export const isScreenSharing = (room: Room | null | undefined): boolean =>
    Boolean(room?.localParticipant.isScreenShareEnabled);

export const setMicrophone = (room: Room, on: boolean): Promise<LocalTrackPublication | undefined> =>
    local(room).setMicrophoneEnabled(on);
export const setCamera = (room: Room, on: boolean): Promise<LocalTrackPublication | undefined> =>
    local(room).setCameraEnabled(on);
export const setScreenShare = (
    room: Room,
    on: boolean,
    options?: ScreenShareCaptureOptions,
): Promise<LocalTrackPublication | undefined> => local(room).setScreenShareEnabled(on, options);

// Publishes an already open camera (the lobby preview), so the camera doesn't restart.
export const publishCamera = (room: Room, track: LocalVideoTrack): Promise<LocalTrackPublication> =>
    local(room).publishTrack(track, { source: Track.Source.Camera });

// Publishes tracks you opened yourself (e.g. a screen picked in the lobby), one after another.
export async function publishTracks(room: Room, tracks: readonly LocalTrack[]): Promise<void> {
    for (const track of tracks) await local(room).publishTrack(track);
}

// Publishes a picture (and its sound) you made yourself, e.g. a video file playing, as your screen share: at 30 fps,
// and the sound as music (no DTX, which would cut quiet passages). Turning the screen share off unpublishes and
// stops both.
export async function publishAsScreenShare(
    room: Room,
    video: MediaStreamTrack,
    audio?: MediaStreamTrack,
): Promise<void> {
    await local(room).publishTrack(video, {
        source: Track.Source.ScreenShare,
        screenShareEncoding: ScreenSharePresets.h1080fps30.encoding,
    });
    if (audio) {
        await local(room).publishTrack(audio, {
            source: Track.Source.ScreenShareAudio,
            audioPreset: AudioPresets.musicHighQuality,
            dtx: false,
        });
    }
}

// Unpublishes (and so stops) everything you publish, e.g. when a host moves you to a webinar's audience.
export function unpublishAll(room: Room): void {
    const lp = local(room);
    lp.trackPublications.forEach((pub) => {
        if (pub.track) lp.unpublishTrack(pub.track).catch(() => {});
    });
}

// `kind` is a MediaDeviceKind ('audioinput', 'videoinput', 'audiooutput').
export const switchDevice = (room: Room, kind: MediaDeviceKind, deviceId: string): Promise<boolean> =>
    room.switchActiveDevice(kind, deviceId);

// Your published camera / microphone track in `room`, if any.
export const localCameraTrack = (room: Room | null | undefined): LocalVideoTrack | undefined =>
    room?.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
export const localMicrophoneTrack = (room: Room | null | undefined): LocalAudioTrack | undefined =>
    room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
// The browser track of your published screen share, if any.
export const localScreenShareTrack = (room: Room | null | undefined): MediaStreamTrack | undefined =>
    room?.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
// Whether your active screen share includes a system/tab audio track.
export const hasLocalScreenShareAudio = (room: Room | null | undefined): boolean =>
    Boolean(room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track);
