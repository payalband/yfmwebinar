// SPDX-License-Identifier: AGPL-3.0-only
// The meeting's control bar: microphone (with push-to-talk), camera, screen share, the More menu and the "You're
// muted" hint. This is its public API: other modules import from here, never from its other files.
export { initControls, setCameraOn, setMicrophoneOn, setMoreMenuOpen, updateControls } from './controls.ts';
export { resetMutedHint, syncMutedHint } from './muted-hint.ts';
