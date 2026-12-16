// SPDX-License-Identifier: AGPL-3.0-only
import { EgressStatus } from '../livekit/sdk.ts';
import { HOST_MESSAGES, HOST_TOPIC, isModerator } from '../../../shared/constants.ts';
import { HttpError } from '../../errors.ts';
import { createKeyedLock } from '../rooms.ts';
import { isStreamEgress, withoutUrls } from '../livekit/egress.ts';
import { noteOrStop, roleOf } from './helpers.ts';
import type { KeyedLock } from '../rooms.ts';
import type { HostMessage } from '../../../shared/protocol.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { EgressInfo } from '../livekit/sdk.ts';
import type { RoomSettings } from '../room-settings.ts';
import type { Streamer } from '../streaming.ts';
import type { StreamTarget } from '../../validation.ts';

// Live streams of the meeting (`streamer`, through LiveKit Egress). Everyone sees the LIVE badge from the room
// metadata (see liveStreamOf), which LiveKit's egress_ended webhook clears if the stream ends on its own.
export function createStreamingControls({
    roomSettings,
    streamer,
    lock = createKeyedLock(),
}: {
    roomSettings: RoomSettings;
    streamer: Streamer;
    lock?: KeyedLock;
}) {
    const withStreamLock = lock;

    // `target` ({ url, host }) is where to stream (see parseStreamTarget). Returns { egressId, active }.
    async function startStream(
        room: string,
        { url, host }: StreamTarget,
    ): Promise<{ egressId: string; active: boolean }> {
        await streamer.checkHost(host);
        return withStreamLock(room, async () => {
            if (await streamer.active(room)) throw new HttpError(409, 'alreadyStreaming');
            // Noted before egress joins: from then on, LiveKit reports the room as recorded, which the apps must not
            // take for a recording.
            await roomSettings.setLiveStream(room, { starting: true });
            let result;
            try {
                result = await streamer.start(room, url);
            } catch (err) {
                await roomSettings.clearLiveStream(room).catch(() => {});
                throw err;
            }
            await noteOrStop(
                () => roomSettings.setLiveStream(room, { id: result.egressId }),
                async () => {
                    await streamer.stop(room);
                    await roomSettings.clearLiveStream(room);
                },
            );
            // It may have failed, and LiveKit's webhook have come, before it was noted.
            if (!(await streamer.active(room))) await roomSettings.clearLiveStream(room);
            return result;
        });
    }

    // Also clears a LIVE badge left by a stream that ended without LiveKit's webhook. Returns { stopped }.
    function stopStream(room: string): Promise<{ stopped: number }> {
        return withStreamLock(room, async () => {
            const stopped = await streamer.stop(room);
            const noted = await roomSettings.clearLiveStream(room);
            if (!stopped && !noted) throw new HttpError(409, 'notStreaming');
            return { stopped };
        });
    }

    return { startStream, stopStream };
}

// LiveKit's egress_ended webhook: a recording or live stream stopped, on its own (it failed, the platform
// dropped the stream, the meeting ended) or not. It no longer shows as REC / LIVE (unless a newer one replaced
// it), and the hosts are told why a live stream failed: the platform may only refuse it once egress is active.
export function createEgressEndedHandler({
    gateway,
    roomSettings,
}: {
    gateway: Pick<RoomGateway, 'listParticipants' | 'notifyParticipant'>;
    roomSettings: Pick<RoomSettings, 'egressEnded'>;
}): (info: EgressInfo) => Promise<void> {
    return async function egressEnded(info) {
        const room = info.roomName;
        if (!(await roomSettings.egressEnded(room, info.egressId))) return;
        if (!isStreamEgress(info) || info.status === EgressStatus.EGRESS_COMPLETE) return;
        const hosts = (await gateway.listParticipants(room))
            .filter((p) => isModerator(roleOf(p)))
            .map((p) => p.identity);
        if (hosts.length) {
            const message: HostMessage = {
                type: HOST_MESSAGES.STREAM_FAILED,
                error: withoutUrls(info.error).slice(0, 300),
            };
            await gateway.notifyParticipant(room, hosts, HOST_TOPIC, message);
        }
    };
}

export type StreamingControls = ReturnType<typeof createStreamingControls>;
