// SPDX-License-Identifier: AGPL-3.0-only
// A meeting's room: creating it, connecting, disconnecting, and starting its sound when the browser blocked it.
import { ExternalE2EEKeyProvider, Room, isE2EESupported } from './sdk.ts';
import type { RoomOptions } from './sdk.ts';

// LiveKit's worker that encrypts and decrypts (served from the SDK's package, see src/static.ts).
const E2EE_WORKER_URL = '/vendor/livekit-client.e2ee.worker.js';

export { ConnectionQuality, DisconnectReason } from './sdk.ts';

export const createRoom = (options: RoomOptions): Room => new Room(options);

// Whether this browser can take part in an end-to-end encrypted meeting (it needs encoded transforms).
export const supportsE2ee = (): boolean => Boolean(isE2EESupported?.());

// A room whose media and data (chat, files, whiteboard...) everyone encrypts with `key` before sending, so the
// server only relays what it can't read. Messages the server itself sends stay readable. Encrypting is on before
// connecting, so nothing goes out in the clear.
export async function createEncryptedRoom(options: RoomOptions, key: string): Promise<Room> {
    const keyProvider = new ExternalE2EEKeyProvider();
    await keyProvider.setKey(key);
    const room = new Room({ ...options, encryption: { keyProvider, worker: new Worker(E2EE_WORKER_URL) } });
    await room.setE2EEEnabled(true);
    return room;
}

export const connectRoom = (room: Room, url: string, token: string): Promise<void> => room.connect(url, token);

export const disconnectRoom = (room: Room): Promise<void> => room.disconnect();

// Disconnects and lets go of what the room holds (e.g. its encryption worker): it can't connect again.
export const releaseRoom = (room: Room): Promise<void> => room.dispose();

// After a click, so the browser lets the meeting's sound play.
export const startRoomAudio = (room: Room): Promise<void> => room.startAudio();
