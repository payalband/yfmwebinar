// SPDX-License-Identifier: AGPL-3.0-only
import { parseRoomMeta } from '../../shared/room-meta.ts';
import type { RoomMeta } from '../../shared/room-meta.ts';
import { createKeyedLock } from './rooms.ts';
import type { KeyedLock } from './rooms.ts';
import type { RoomGateway } from './livekit/gateway.ts';

// The app's state for each meeting is its LiveKit room metadata (see shared/room-meta.ts for its shape).
// Every change is a read-modify-write serialized per room by `lock` (in this process, or across app instances,
// see shared-state.ts), so concurrent requests can't overwrite each other's changes, and `exclusive` lets a caller
// (e.g. admitting someone, which may claim the host role) run several reads and writes as one step (without
// calling `update` for the same room inside it, which would wait for itself).
export function createRoomMetaStore(
    gateway: Pick<RoomGateway, 'getRoom' | 'updateRoomMetadata'>,
    { lock = createKeyedLock() }: { lock?: KeyedLock } = {},
) {
    const exclusive = lock;

    // The room's metadata ({} for a room that doesn't exist).
    const read = async (roomName: string): Promise<RoomMeta> =>
        parseRoomMeta((await gateway.getRoom(roomName))?.metadata);

    // `mutate(meta)` changes `meta` in place and may return a value, which is returned once the metadata is saved.
    const update = <T>(roomName: string, mutate: (meta: RoomMeta) => T | Promise<T>): Promise<T> =>
        exclusive(roomName, async () => {
            const meta = await read(roomName);
            const result = await mutate(meta);
            await gateway.updateRoomMetadata(roomName, JSON.stringify(meta));
            return result;
        });

    return { read, update, exclusive };
}

export type RoomMetaStore = ReturnType<typeof createRoomMetaStore>;
