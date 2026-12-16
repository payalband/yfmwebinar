// SPDX-License-Identifier: AGPL-3.0-only
import { isMeetingOver, parseRoomMeta } from '../../shared/room-meta.ts';
import { isNotFound } from '../errors.ts';
import { fieldOf } from '../util.ts';
import { createLogger } from '../logger.ts';
import { createSharedState, everyOnce } from './shared-state.ts';
import type { SharedState } from './shared-state.ts';
import type { Logger } from '../logger.ts';
import type { RoomGateway } from './livekit/gateway.ts';
import type { WaitingRoom } from './waiting-room.ts';

export interface MeetingLimitOptions {
    gateway: Pick<RoomGateway, 'deleteRoom' | 'listRooms'>;
    // People still in the waiting room are told the meeting ended.
    waitingRoom?: Pick<WaitingRoom, 'close'> | null;
    maxMinutes?: number;
    intervalMs?: number;
    state?: SharedState;
    logger?: Logger;
}

export interface MeetingLimit {
    enabled: boolean;
    // When a meeting starting at `now` ends, or undefined without a time limit.
    endsAtFor(now: number): number | undefined;
    end(roomName: string): Promise<void>;
    // Ends every meeting that's over and returns their names.
    sweep(now?: number): Promise<string[]>;
    stop(): void;
}

// MAX_MEETING_MINUTES: a meeting gets its end time (room metadata `endsAt`) when it starts. Everyone's app counts
// down and warns before then; the server ends every meeting that's over, checking every `intervalMs` (on one app
// instance at a time, see shared-state.ts).
export function createMeetingLimit({
    gateway,
    waitingRoom,
    maxMinutes = 0,
    intervalMs = 15_000,
    state = createSharedState(),
    logger: log = createLogger('meeting-limit'),
}: MeetingLimitOptions): MeetingLimit {
    const enabled = maxMinutes > 0;

    // When a meeting starting at `now` ends, or undefined without a time limit.
    const endsAtFor = (now: number) => (enabled ? now + maxMinutes * 60_000 : undefined);

    // Disconnects everyone; people in the waiting room are told the meeting ended.
    async function end(roomName: string) {
        try {
            await gateway.deleteRoom(roomName);
            log.info('Meeting reached its time limit', { room: roomName });
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
        await waitingRoom?.close(roomName);
    }

    // Ends every meeting that's over and returns their names.
    async function sweep(now = Date.now()) {
        const rooms = await gateway.listRooms();
        const over = rooms.filter((r) => isMeetingOver(parseRoomMeta(r.metadata), now)).map((r) => r.name);
        const results = await Promise.allSettled(over.map(end));
        results
            .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
            .forEach((r) =>
                log.warn('Could not end a meeting over its time limit', { error: fieldOf(r.reason, 'message') }),
            );
        return over;
    }

    const timer = enabled ? everyOnce(state, 'meeting-limit', intervalMs, sweep) : null;

    return { enabled, endsAtFor, end, sweep, stop: () => clearInterval(timer ?? undefined) };
}
