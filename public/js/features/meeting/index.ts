// SPDX-License-Identifier: AGPL-3.0-only
// The connection to the meeting (joining, publishing, leaving) and the meeting page around the stage. This is its
// public API: other modules import from here, never from its other files.
export {
    clearRemoteAudio,
    holdAudioForCall,
    isMeetingAudioHeld,
    playRemoteAudio,
    resumeMeetingAudio,
    stopRemoteAudio,
    syncAudioPlayback,
    watchLocalMicForCall,
} from './audio.ts';
export { hideRoom, showReconnected, showReconnecting, showRoom, updateCount, warnIfUnstable } from './room-view.ts';
export { cleanupRoom, connect, hasActiveMeetingToResume, initRoom, leave, resumeMeetingAfterRefresh } from './room.ts';
