// SPDX-License-Identifier: AGPL-3.0-only
import { CAMERA_RESOLUTION, supportsAudioOutputSelection } from '../../infrastructure/livekit/index.ts';
import type { LocalVideoTrack, Track } from '../../infrastructure/livekit/index.ts';
import * as storage from '../../infrastructure/storage.ts';
import { fireAndForget } from '../../common/utils.ts';

// The device a track is opened with: a saved one that still exists, else the browser's default ({}).
export interface DeviceOption {
    deviceId?: { exact: string };
}

// A camera track: yours (LiveKit's, or a plain one), or someone else's.
export type CameraTrack = LocalVideoTrack | Track | MediaStreamTrack;

export const canSelectSpeaker: boolean = supportsAudioOutputSelection();
export const ALL_KINDS: MediaDeviceKind[] = ['videoinput', 'audioinput', 'audiooutput'];
export const DEVICE_KINDS: MediaDeviceKind[] = canSelectSpeaker ? ALL_KINDS : ['videoinput', 'audioinput'];
// The i18next context for each kind's messages (e.g. errors:media.notFound_camera).
export const KIND_CONTEXT: Record<MediaDeviceKind, string> = {
    videoinput: 'camera',
    audioinput: 'microphone',
    audiooutput: 'speaker',
};

const selected: Record<string, string> = Object.fromEntries(ALL_KINDS.map((kind) => [kind, storage.getDevice(kind)]));

export const getSelectedDevice = (kind: MediaDeviceKind): string => selected[kind] ?? '';

export function saveDevice(kind: MediaDeviceKind, deviceId: string): void {
    selected[kind] = deviceId;
    storage.setDevice(kind, deviceId);
}

// Use an exact constraint only for saved devices that still exist, so a removed device falls back to default.
export async function deviceOption(kind: MediaDeviceKind): Promise<DeviceOption> {
    const id = selected[kind];
    if (!id || !navigator.mediaDevices?.enumerateDevices) return {};
    try {
        const ofKind = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind);
        if (ofKind.some((d) => d.deviceId === id)) return { deviceId: { exact: id } };
        if (ofKind.some((d) => d.deviceId)) saveDevice(kind, '');
    } catch (err) {
        console.warn('Unable to validate device', kind, err);
    }
    return {};
}

const touchScreen = window.matchMedia?.('(pointer: coarse)');
let cameraCount = 0;
const cameraWatchers = new Set<() => void>();

// Phones and tablets with a front and a back camera get a button to switch between them.
export const canSwitchCamera = (): boolean => Boolean(touchScreen?.matches) && cameraCount > 1;

export const watchCameras = (fn: () => void): void => {
    cameraWatchers.add(fn);
};

// Before camera permission some browsers list only one camera, so count again once the camera runs.
export async function countCameras(): Promise<void> {
    try {
        const devices = (await navigator.mediaDevices?.enumerateDevices?.()) || [];
        cameraCount = devices.filter((d) => d.kind === 'videoinput').length;
    } catch {
        cameraCount = 0;
    }
    cameraWatchers.forEach((fn) => fn());
}

navigator.mediaDevices?.addEventListener?.('devicechange', fireAndForget(countCameras));

// A LiveKit track is asked for its camera's settings, not those of a virtual background drawn on top of it.
export function isBackCamera(track: CameraTrack | null | undefined): boolean {
    if (!track) return false;
    const settings =
        ('getSourceTrackSettings' in track && track.getSourceTrackSettings()) ||
        ('getSettings' in track && track.getSettings()) ||
        undefined;
    return settings?.facingMode === 'environment';
}

// Flips a local camera track between the front and the back camera, and remembers the one picked.
export async function switchCamera(track: LocalVideoTrack): Promise<void> {
    const facingMode = isBackCamera(track) ? 'user' : 'environment';
    try {
        await track.restartTrack({ resolution: CAMERA_RESOLUTION, facingMode });
    } catch (err) {
        // The old camera is already stopped by then; bring it back.
        await track.restartTrack().catch(() => {});
        throw err;
    }
    const { deviceId } = track.getSourceTrackSettings();
    if (deviceId) saveDevice('videoinput', deviceId);
}

// ---------- Camera streams outside LiveKit (the Settings preview) ----------

// A stream of the camera `deviceId` only, for showing it.
export const openCamera = (deviceId: string): Promise<MediaStream> =>
    navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: deviceId } } });

export const stopStream = (stream: MediaStream | null | undefined): void =>
    stream?.getTracks().forEach((track) => track.stop());

// The camera feed of a LiveKit track while it runs (not muted, not ended), or null.
export function liveMediaTrack(track: Track | null | undefined): MediaStreamTrack | null {
    const mst = track && !track.isMuted ? track.mediaStreamTrack : null;
    return mst?.readyState === 'live' ? mst : null;
}

// Calls `fn` when a device is plugged in or removed.
export const onDevicesChanged = (fn: () => void): void =>
    navigator.mediaDevices?.addEventListener?.('devicechange', fn);

// Browsers hide device labels/ids until permission is granted, so ask once when needed.
export async function listDevices(requestPermissions: boolean): Promise<MediaDeviceInfo[]> {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return [];
    const devices = await md.enumerateDevices();
    if (!requestPermissions) return devices;
    const missing = (kind: MediaDeviceKind) => devices.some((d) => d.kind === kind && !d.label);
    const video = missing('videoinput');
    const audio = missing('audioinput');
    if (!video && !audio) return devices;
    const probe = async (constraints: MediaStreamConstraints) => {
        const stream = await md.getUserMedia(constraints);
        stream.getTracks().forEach((t) => t.stop());
    };
    try {
        await probe({ video, audio });
    } catch {
        if (video) await probe({ video: true }).catch(() => {});
        if (audio) await probe({ audio: true }).catch(() => {});
    }
    return md.enumerateDevices();
}
