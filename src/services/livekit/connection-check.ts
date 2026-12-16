// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { AccessToken, RoomConfiguration, TrackSource } from 'livekit-server-sdk';
import type { ConnectionCheckInfo } from '../../../shared/api.ts';
import type { RoomGateway, RoomTimeouts } from './gateway.ts';

// Each run of the lobby's network check gets its own throwaway LiveKit room. The "." makes these invalid meeting
// names (ROOM_NAME_RE), so they can never clash with a meeting, and they're left out of webhooks and metrics.
export const CHECK_ROOM_PREFIX = 'netcheck.';

export const isCheckRoom = (name: unknown): boolean => typeof name === 'string' && name.startsWith(CHECK_ROOM_PREFIX);

// Close a check's room soon after it leaves, rather than after the meetings' empty_timeout.
const CHECK_ROOM_TIMEOUTS: RoomTimeouts = Object.freeze({ emptyTimeout: 30, departureTimeout: 5 });

// Tokens for the network check: join a fresh room and publish a test video stream, nothing else.
// Nobody else can join that room, so the token can't be used to send media to anyone.
export interface CheckTokenIssuerOptions {
    gateway: Pick<RoomGateway, 'createRoom'>;
    livekitUrl: string;
    apiKey: string;
    apiSecret: string;
    ttl?: string;
}

export function createCheckTokenIssuer({
    gateway,
    livekitUrl,
    apiKey,
    apiSecret,
    ttl = '10m',
}: CheckTokenIssuerOptions): () => Promise<ConnectionCheckInfo> {
    return async function issueCheckToken() {
        const id = randomBytes(8).toString('hex');
        const room = `${CHECK_ROOM_PREFIX}${id}`;
        // Created up front, as meetings are: a LiveKit server with room.auto_create off won't create it on join.
        await gateway.createRoom(room, '', CHECK_ROOM_TIMEOUTS);
        const at = new AccessToken(apiKey, apiSecret, { identity: `netcheck-${id}`, ttl });
        at.addGrant({
            room,
            roomJoin: true,
            canPublish: true,
            canPublishSources: [TrackSource.CAMERA],
            canSubscribe: false,
            canPublishData: false,
            canUpdateOwnMetadata: false,
        });
        // If the room closes before the check joins, a server that auto-creates rooms makes it again with these.
        at.roomConfig = new RoomConfiguration(CHECK_ROOM_TIMEOUTS);
        return { url: livekitUrl, token: await at.toJwt() };
    };
}
