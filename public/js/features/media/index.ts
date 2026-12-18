// SPDX-License-Identifier: AGPL-3.0-only
// Cameras, microphones and speakers: devices, the lobby preview, backgrounds, noise suppression, screen sharing. This
// is its public API: other modules import from here, never from its other files.
export {
    ALL_KINDS,
    canSelectSpeaker,
    canSwitchCamera,
    DEVICE_KINDS,
    deviceOption,
    getSelectedDevice,
    isBackCamera,
    KIND_CONTEXT,
    listDevices,
    liveMediaTrack,
    onDevicesChanged,
    openCamera,
    saveDevice,
    stopStream,
    switchCamera,
    watchCameras,
} from './devices.ts';
export type { CameraTrack } from './devices.ts';
export {
    addCustomBackground,
    applyCameraEffect,
    applyLocalEffects,
    applyMicEffect,
    canAddCustomBackground,
    customBackgroundsReady,
    customBackgroundsSupported,
    denoiseSupported,
    getBackground,
    getBackgroundImages,
    isDenoiseOn,
    MAX_CUSTOM_BACKGROUNDS,
    MAX_UPLOAD_MB,
    pauseCameraEffect,
    preloadEffects,
    removeCustomBackground,
    resumeCameraEffect,
    setBackground,
    setDenoise,
    unlockEffectsAudio,
    videoEffectsSupported,
} from './effects.ts';
export type { BackgroundImage } from './effects.ts';
export { watchAudioLevel } from './audio-level.ts';
export type { AudioLevel } from './audio-level.ts';
export { initLobbyScreen, takeLobbyScreen } from './lobby-screen.ts';
export { startPreviewMic, stopPreviewMic } from './preview-mic.ts';
export {
    getPreviewTrack,
    restartPreviewIfOn,
    startPreview,
    stopPreview,
    switchPreviewCamera,
    takePreviewTrack,
} from './preview.ts';
export { SCREEN_SHARE_OPTIONS, screenShareFailed } from './screen-share.ts';
export { fileShareSupported, shareVideoFile, stopFileShare, unlockFileShareAudio } from './file-share.ts';
