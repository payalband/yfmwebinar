// SPDX-License-Identifier: AGPL-3.0-only
// The waiting room, host side: the switch, the "asking to join" card and the waiting list. This is its public API:
// other modules import from here, never from its other files.
export {
    clearWaitingList,
    initWaitingRoom,
    refreshWaiting,
    resetWaitingRoom,
    setWaitingRoomOn,
    updateKnockCard,
} from './waiting-room.ts';
