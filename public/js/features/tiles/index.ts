// SPDX-License-Identifier: AGPL-3.0-only
// The stage's video tiles and their layout. Other features add to the tiles with extendTiles. This is its public API:
// other modules import from here, never from its other files.
export {
    activeRoomSpotlight,
    clearTiles,
    extendTiles,
    getStageSnapshot,
    initTiles,
    removeParticipant,
    setConnectionQuality,
    setWhiteboardShown,
    syncParticipant,
    syncRoomSpotlight,
    updateSpeakers,
} from './tiles.ts';
export type { StageSnapshot, Tile, TileHooks, TileType } from './tiles.ts';
