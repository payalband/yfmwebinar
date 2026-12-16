// SPDX-License-Identifier: AGPL-3.0-only
import { CAPTIONS_ATTRIBUTE } from '../../shared/constants.ts';
import { HttpError, isNotFound, livekitError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import { createKeyedLock } from './rooms.ts';
import { sleep } from '../util.ts';
import { PARTICIPANT_KINDS } from './livekit/gateway.ts';
import type { RoomGateway } from './livekit/gateway.ts';
import type { DispatchService } from './livekit/clients.ts';
import type { ParticipantInfo } from './livekit/sdk.ts';
import type { KeyedLock } from './rooms.ts';
import type { Logger } from '../logger.ts';
import type { Config } from '../config.ts';

// CAPTIONS_* settings, plus timings tests shorten.
export type CaptionsSettings = Pick<Config['captions'], 'agentName'> & {
    pollMs?: number;
    startTimeoutMs?: number;
    redispatchMs?: number;
};

type AgentDispatch = Awaited<ReturnType<DispatchService['listDispatch']>>[number];

const isCaptioner = (p: Pick<ParticipantInfo, 'kind' | 'attributes'>): boolean =>
    p.kind === PARTICIPANT_KINDS.AGENT && Boolean(p.attributes?.[CAPTIONS_ATTRIBUTE]);

const UNAVAILABLE = 'captionsUnavailable';

// A dispatch no worker took. LiveKit offers a dispatched job to the workers once; one that turns it down
// (e.g. busy, or just finishing a job in this room) leaves it pending forever.
const unassigned = (d: AgentDispatch): boolean => !d.state?.jobs?.length;

// Live captions through a LiveKit Agents worker that registered as `agentName` (agent/main.py).
// Turning captions on dispatches the agent to the room; it's on once the agent is in the room.
export function createCaptions({
    dispatchClient,
    gateway,
    captions,
    lock = createKeyedLock(),
    logger: log = createLogger('captions'),
}: {
    dispatchClient: DispatchService;
    gateway: Pick<RoomGateway, 'listParticipants' | 'removeParticipant'>;
    captions: CaptionsSettings;
    lock?: KeyedLock;
    logger?: Logger;
}) {
    const withRoomLock = lock;
    const { agentName } = captions;
    const pollMs = captions.pollMs ?? 500;
    const startTimeoutMs = captions.startTimeoutMs ?? 20_000;
    const redispatchMs = captions.redispatchMs ?? 5000;

    async function call<T>(fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (err) {
            throw livekitError(err, 'meetingNotFound');
        }
    }

    const captioners = async (room: string) => (await gateway.listParticipants(room)).filter(isCaptioner);
    const dispatches = async (room: string) =>
        (await call(() => dispatchClient.listDispatch(room))).filter((d) => d.agentName === agentName);
    const removeDispatches = async (room: string) => {
        for (const d of await dispatches(room)) await call(() => dispatchClient.deleteDispatch(d.id, room));
    };
    const dispatch = (room: string) => call(() => dispatchClient.createDispatch(room, agentName));

    // Dispatches again while no worker has taken the job. A job that was taken is waited for: its agent may
    // still be starting.
    async function waitForCaptioner(room: string): Promise<boolean> {
        const deadline = Date.now() + startTimeoutMs;
        let dispatchedAt = Date.now();
        for (;;) {
            if ((await captioners(room)).length) return true;
            if (Date.now() >= deadline) return false;
            if (Date.now() - dispatchedAt >= redispatchMs && (await dispatches(room)).every(unassigned)) {
                await removeDispatches(room);
                await dispatch(room);
                dispatchedAt = Date.now();
            }
            await sleep(pollMs);
        }
    }

    return {
        // Resolves once the agent is in the room, so captions aren't shown as on while no worker took the job.
        start: (room: string): Promise<{ active: boolean }> =>
            withRoomLock(room, async () => {
                if ((await captioners(room)).length) throw new HttpError(409, 'captionsAlreadyOn');
                // Left over from a start that timed out.
                await removeDispatches(room);
                await dispatch(room);
                if (await waitForCaptioner(room)) return { active: true };
                log.error('No captions agent joined the room', {
                    room,
                    agentName,
                    hint: 'start the captions agent (docker compose --profile captions) with the same CAPTIONS_AGENT_NAME',
                });
                await removeDispatches(room).catch(() => {});
                throw new HttpError(503, UNAVAILABLE);
            }),

        stop: (room: string): Promise<{ active: boolean }> =>
            withRoomLock(room, async () => {
                const agents = await captioners(room);
                await removeDispatches(room);
                if (!agents.length) throw new HttpError(409, 'captionsNotOn');
                await Promise.all(
                    agents.map((p) =>
                        gateway.removeParticipant(room, p.identity).catch((err: unknown) => {
                            if (!isNotFound(err)) throw err;
                        }),
                    ),
                );
                return { active: false };
            }),
    };
}

export type Captions = ReturnType<typeof createCaptions>;
