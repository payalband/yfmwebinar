// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { ERROR_CODES, HOST_MESSAGES, HOST_TOPIC } from '../../shared/constants.ts';
import { ROLE_ATTRIBUTE, isModerator } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import { CLAIM_GRACE_MS, nameKey } from './rooms.ts';
import { createSharedState, everyOnce } from './shared-state.ts';
import type { SharedState } from './shared-state.ts';
import type { Logger } from '../logger.ts';
import { errorMessage, fieldOf } from '../util.ts';
import type { JoinInfo, KnockStatus, WaitingList } from '../../shared/api.ts';
import type { HostMessage } from '../../shared/protocol.ts';
import type { RoomGateway } from './livekit/gateway.ts';

// The error a guest gets once their request is settled, kept until they poll.
interface StoredError {
    status: number;
    key: string;
    code?: string;
    values?: Record<string, unknown>;
}

interface RequestBase {
    // Public: the host admits or denies the request by it.
    id: string;
    // Secret: only the guest knows it, and polls with it.
    key: string;
    room: string;
    name: string;
    locked: boolean;
    since: number;
    seenAt: number;
}

// A settled request: let in (with the guest's join response) or turned away (with their error).
type Settled =
    { status: 'admitted'; outcome: { join: JoinInfo } } | { status: 'denied'; outcome: { error: StoredError } };

// What can happen to a request: settled, or back to waiting.
type RequestChange = { status: 'waiting' } | Settled;

type AdmittingRequest = RequestBase & { status: 'admitting'; attempt: string; admittingAt: number };

export type WaitingRequest = (RequestBase & RequestChange) | AdmittingRequest;

// Issues the join response of a guest let in.
export type IssueGuestJoin = (request: WaitingRequest) => Promise<JoinInfo>;

export interface WaitingRoomOptions {
    gateway: Pick<RoomGateway, 'listParticipants' | 'notifyParticipant'>;
    state?: SharedState;
    staleMs?: number;
    sweepMs?: number;
    graceMs?: number;
    now?: () => number;
    logger?: Logger;
}

export const MAX_WAITING = 50;

// A request whose admission never completed (the app instance letting them in stopped) is offered to the hosts
// again after this long.
const ADMITTING_TIMEOUT_MS = 60_000;
// How long the room indexes outlive their last change, in case no instance is left to clean them up.
const INDEX_KEEP_MS = 24 * 60 * 60_000;

// How the outcome of a request is kept: the join response, or the error the guest gets.
const outcome = (err: HttpError) => ({
    outcome: { error: { status: err.status, key: err.key, code: err.code, values: err.values } },
});
const errorOf = ({ status, key, code, values }: StoredError) => new HttpError(status, key, { code, values });
// The request without its state (an admission attempt, an outcome), to give it a new one.
const withoutAttempt = ({ id, key, room, name, locked, since, seenAt }: WaitingRequest): RequestBase => ({
    id,
    key,
    room,
    name,
    locked,
    since,
    seenAt,
});
const expired = () => new HttpError(404, 'knockExpired', { code: ERROR_CODES.KNOCK_EXPIRED });

// People asking to join meetings that have the waiting room on, kept in `state` (shared-state.ts): in this
// process, or in Redis shared by every app instance. Each request has a public `id` the host admits or denies it
// by, and a secret `key` only the guest knows: the guest polls with it and gets its access token once admitted.
// Guests that stop polling are dropped after `staleMs`. Closing the tab withdraws the request right away;
// this is the fallback, generous because browsers poll only about once a minute in background tabs.
// Guests waiting longer than `graceMs` for a meeting nobody is in anymore are told it has ended.
// `sweepMs` = 0 turns the periodic check off (tests call `sweep()` themselves, with their own `now`).
export function createWaitingRoom({
    gateway,
    state = createSharedState(),
    staleMs = 90_000,
    sweepMs = 10_000,
    graceMs = CLAIM_GRACE_MS,
    now = Date.now,
    logger: log = createLogger('waiting-room'),
}: WaitingRoomOptions) {
    const { kv } = state;
    // Changes to a room's requests are made one at a time.
    const withRoom = state.lock('waiting-room');
    // Only a safety net: requests are removed explicitly, and the sweep drops those nobody polls.
    const keepMs = Math.max(staleMs * 4, 10 * 60_000);
    const keys = {
        request: (key: string) => `wr:req:${key}`,
        seen: (key: string) => `wr:seen:${key}`,
        room: (room: string) => `wr:room:${room}`,
        rooms: 'wr:rooms',
    };

    // Written by save() only.
    const load = async (key: string): Promise<WaitingRequest | null> => {
        const raw = await kv.get(keys.request(key));
        if (!raw) return null;
        return JSON.parse(raw) as WaitingRequest;
    };
    const save = (request: WaitingRequest) =>
        kv.set(keys.request(request.key), JSON.stringify(request), { px: keepMs });

    // The room's requests, oldest first.
    async function requestsIn(room: string): Promise<WaitingRequest[]> {
        const requests = await Promise.all((await kv.smembers(keys.room(room))).map(load));
        return requests.filter((r): r is WaitingRequest => Boolean(r)).sort((a, b) => a.since - b.since);
    }
    const waitingIn = async (room: string) => (await requestsIn(room)).filter((r) => r.status === 'waiting');
    const findIn = async (room: string, id: string) => (await requestsIn(room)).find((r) => r.id === id);

    async function list(room: string): Promise<WaitingList['waiting']> {
        return (await waitingIn(room)).map(({ id, name, since }) => ({ id, name, since }));
    }

    // Best effort: tells every host and co-host in the meeting who is waiting now.
    async function notifyHosts(room: string): Promise<void> {
        try {
            const hosts = (await gateway.listParticipants(room))
                .filter((p) => isModerator(p.attributes?.[ROLE_ATTRIBUTE]))
                .map((p) => p.identity);
            if (!hosts.length) return;
            const message: HostMessage = { type: HOST_MESSAGES.WAITING, waiting: await list(room) };
            await gateway.notifyParticipant(room, hosts, HOST_TOPIC, message);
        } catch (err) {
            log.warn('Waiting room notification failed', { room, error: errorMessage(err) });
        }
    }

    // Called with the room locked.
    async function remove(request: WaitingRequest): Promise<void> {
        await kv.del(keys.request(request.key), keys.seen(request.key));
        await unindex(request.room, request.key);
    }
    async function unindex(room: string, key: string): Promise<void> {
        await kv.srem(keys.room(room), key);
        if (!(await kv.scard(keys.room(room)))) await kv.srem(keys.rooms, room);
    }

    // Removes the request (by its key) and returns it, or null if it's gone already.
    async function take(room: string, key: string): Promise<WaitingRequest | null> {
        return withRoom(room, async () => {
            const request = await load(key);
            if (request) await remove(request);
            return request;
        });
    }

    async function add(room: string, { name, locked }: { name: string; locked: boolean }): Promise<string> {
        const request = await withRoom(room, async () => {
            const pending = (await requestsIn(room)).filter((r) => r.status !== 'denied');
            if (pending.length >= MAX_WAITING) {
                throw new HttpError(429, 'tooManyWaiting');
            }
            const key = nameKey(name);
            if (pending.some((r) => nameKey(r.name) === key)) {
                throw new HttpError(409, 'nameTakenWaiting', { code: ERROR_CODES.NAME_TAKEN, values: { name } });
            }
            const at = now();
            const request: WaitingRequest = {
                id: randomBytes(8).toString('hex'),
                key: randomBytes(24).toString('base64url'),
                room,
                name,
                locked,
                since: at,
                seenAt: at,
                status: 'waiting',
            };
            await save(request);
            await kv.sadd(keys.room(room), request.key);
            await kv.sadd(keys.rooms, room);
            await kv.pexpire(keys.room(room), INDEX_KEEP_MS);
            await kv.pexpire(keys.rooms, INDEX_KEEP_MS);
            return request;
        });
        await notifyHosts(room);
        return request.key;
    }

    // Guest: `{ status: 'waiting' }`, or the join response once admitted. Throws once denied or expired.
    // An admitted or denied request is kept until this picks up the outcome.
    async function poll(key: string): Promise<KnockStatus> {
        const request = await load(key);
        if (!request) throw expired();
        if (request.status === 'admitted' || request.status === 'denied') {
            const settled = await take(request.room, key);
            // Another poll with the same key got it first.
            if (!settled) throw expired();
            if (settled.status === 'admitted') return { status: 'admitted', ...settled.outcome.join };
            if (settled.status === 'denied') throw errorOf(settled.outcome.error);
            // Settled requests stay settled; anything else is as good as gone.
            throw expired();
        }
        // Kept apart from the request, so polling never overwrites what a host decides meanwhile.
        await kv.set(keys.seen(key), String(now()), { px: keepMs });
        await kv.pexpire(keys.request(key), keepMs);
        return { status: 'waiting' };
    }

    async function cancel(key: string): Promise<void> {
        const request = await load(key);
        if (!request) return;
        const removed = await take(request.room, key);
        if (removed?.status === 'waiting') await notifyHosts(request.room);
    }

    // Marks a waiting request as being let in, so it can't be let in twice (e.g. by two co-hosts at once). Each
    // attempt has its own id: only that attempt may complete it.
    const claim = (room: string, id: string) =>
        withRoom(room, async (): Promise<AdmittingRequest | null> => {
            const request = await findIn(room, id);
            if (request?.status !== 'waiting') return null;
            const attempt = randomBytes(6).toString('hex');
            const admitting: AdmittingRequest = { ...request, status: 'admitting', attempt, admittingAt: now() };
            await save(admitting);
            return admitting;
        });

    // Ends the admission attempt `request` with `change`, unless something else ended it meanwhile (the guest left,
    // the meeting ended, or it took so long that the hosts were offered the request again). Returns whether it did.
    const settleAttempt = (request: AdmittingRequest, change: RequestChange): Promise<boolean> =>
        withRoom(request.room, async () => {
            const current = await load(request.key);
            if (current?.status !== 'admitting' || current.attempt !== request.attempt) return false;
            await save({ ...withoutAttempt(current), ...change });
            return true;
        });

    // `issue(request)` returns the guest's join response. If the name was taken in the meantime,
    // the guest is turned away with that error (they can pick another name and ask again).
    // Returns whether the guest was let in.
    async function admitRequest(request: AdmittingRequest, issue: IssueGuestJoin): Promise<boolean> {
        let join;
        try {
            join = await issue(request);
        } catch (err) {
            const taken = err instanceof HttpError && err.code === ERROR_CODES.NAME_TAKEN;
            await settleAttempt(request, taken ? { status: 'denied', ...outcome(err) } : { status: 'waiting' });
            throw err;
        }
        return settleAttempt(request, { status: 'admitted', outcome: { join } });
    }

    async function admit(room: string, id: string, issue: IssueGuestJoin): Promise<void> {
        const request = await claim(room, id);
        if (!request) throw new HttpError(404, 'notWaiting');
        try {
            if (!(await admitRequest(request, issue))) throw new HttpError(404, 'notWaiting');
        } finally {
            await notifyHosts(room);
        }
    }

    // Returns how many people were let in; those whose name was taken meanwhile are turned away.
    async function admitAll(room: string, issue: IssueGuestJoin): Promise<number> {
        let admitted = 0;
        try {
            for (const { id } of await waitingIn(room)) {
                const request = await claim(room, id);
                if (!request) continue;
                try {
                    if (await admitRequest(request, issue)) admitted++;
                } catch (err) {
                    if (fieldOf(err, 'code') !== ERROR_CODES.NAME_TAKEN) throw err;
                }
            }
        } finally {
            await notifyHosts(room);
        }
        return admitted;
    }

    async function deny(room: string, id: string): Promise<void> {
        await withRoom(room, async () => {
            const request = await findIn(room, id);
            if (request?.status !== 'waiting') throw new HttpError(404, 'notWaiting');
            const denied = new HttpError(403, 'knockDenied', { code: ERROR_CODES.KNOCK_DENIED });
            await save({ ...request, status: 'denied', ...outcome(denied) });
        });
        await notifyHosts(room);
    }

    // The meeting ended: everyone still waiting (or being let in) is told so.
    async function close(room: string): Promise<void> {
        const ended = new HttpError(403, 'meetingEnded', { code: ERROR_CODES.KNOCK_DENIED });
        await withRoom(room, async () => {
            for (const request of await requestsIn(room)) {
                if (request.status !== 'waiting' && request.status !== 'admitting') continue;
                await save({ ...withoutAttempt(request), status: 'denied', ...outcome(ended) });
            }
        });
    }

    // E.g. the host left without ending the meeting and everyone else left too.
    async function closeEmptyMeetings(rooms: Iterable<string>): Promise<void> {
        for (const room of rooms) {
            try {
                if (!(await gateway.listParticipants(room)).length) await close(room);
            } catch (err) {
                if (fieldOf(err, 'status') === 404) await close(room);
            }
        }
    }

    const lastSeen = async (request: WaitingRequest): Promise<number> =>
        Math.max(request.seenAt, Number(await kv.get(keys.seen(request.key))) || 0);

    // Drops requests nobody polls anymore and offers stuck admissions again. Returns whether the hosts should be told.
    async function sweepRequest(room: string, key: string, at: number): Promise<boolean> {
        const request = await load(key);
        if (!request) {
            // Expired without being removed (e.g. while no instance was running).
            await withRoom(room, () => unindex(room, key));
            return false;
        }
        if ((await lastSeen(request)) < at - staleMs) {
            const removed = await withRoom(room, async () => {
                const current = await load(key);
                if (!current || (await lastSeen(current)) >= at - staleMs) return null;
                await remove(current);
                return current;
            });
            return removed?.status === 'waiting';
        }
        if (request.status === 'admitting' && at - request.admittingAt > ADMITTING_TIMEOUT_MS) {
            return settleAttempt(request, { status: 'waiting' });
        }
        return false;
    }

    // Resolves once the hosts have been told who is still waiting.
    async function sweep() {
        const at = now();
        const changed = new Set<string>();
        const overdue = new Set<string>();
        for (const room of await kv.smembers(keys.rooms)) {
            for (const key of await kv.smembers(keys.room(room))) {
                if (await sweepRequest(room, key, at)) changed.add(room);
            }
            if ((await waitingIn(room)).some((r) => at - r.since > graceMs)) overdue.add(room);
        }
        await Promise.all([...changed].map(notifyHosts));
        await closeEmptyMeetings(overdue);
    }

    const timer = sweepMs > 0 ? everyOnce(state, 'waiting-room', sweepMs, sweep) : null;

    return {
        add,
        poll,
        cancel,
        list,
        admit,
        admitAll,
        deny,
        close,
        sweep,
        stop: () => clearInterval(timer ?? undefined),
    };
}

export type WaitingRoom = ReturnType<typeof createWaitingRoom>;
