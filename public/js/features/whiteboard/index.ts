// SPDX-License-Identifier: AGPL-3.0-only
// The shared whiteboard (Excalidraw), synced over LiveKit. This is its public API: other modules import from here,
// never from its other files.
export {
    initWhiteboard,
    onWhiteboardParticipantLeft,
    registerWhiteboard,
    resetWhiteboard,
    syncWhiteboard,
    unregisterWhiteboard,
} from './whiteboard.ts';
