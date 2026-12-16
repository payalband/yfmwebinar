// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomGateway } from '../src/services/livekit/gateway.ts';
import { createMeetingLimit } from '../src/services/meeting-limit.ts';
import { authConfig, config, fakeRoomService, roomMeta, roomOf, startServer } from './helpers.ts';
import type { FakeRoomService } from './helpers.ts';
import type { Config } from '../src/config/load.ts';

const MINUTE = 60_000;
const limitConfig = (base: Config = config, maxMinutes = 30): Config => ({ ...base, meetingLimit: { maxMinutes } });
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
// The meeting's start and end time (ms), from the room metadata.
const metaOf = (svc: FakeRoomService, room: string) => {
    const meta = roomMeta(svc, room);
    return { startedAt: num(meta.startedAt), endsAt: num(meta.endsAt) };
};
const setMeta = (svc: FakeRoomService, room: string, changes: Record<string, unknown>) => {
    roomOf(svc, room).metadata = JSON.stringify({ ...roomMeta(svc, room), ...changes });
};

test('a new meeting gets its start time, and an end time with MAX_MEETING_MINUTES', async () => {
    const svc = fakeRoomService();
    const cases: [Config, string][] = [
        [config, 'tl-none'],
        [limitConfig(), 'tl-limit'],
    ];
    for (const [appConfig, room] of cases) {
        const server = await startServer(appConfig, { roomService: svc });
        try {
            const before = Date.now();
            assert.equal((await server.post('/api/token', { name: 'Host', room })).status, 200);
            const { startedAt, endsAt } = metaOf(svc, room);
            assert(startedAt !== undefined);
            assert.ok(startedAt >= before && startedAt <= Date.now());
            assert.equal(endsAt, appConfig.meetingLimit.maxMinutes ? startedAt + 30 * MINUTE : undefined);
        } finally {
            await server.close();
        }
    }
});

test('a signed-in host taking over a meeting keeps its start and end time', async () => {
    const svc = fakeRoomService();
    const room = 'tl-takeover';
    const server = await startServer(limitConfig(authConfig()), { roomService: svc });
    try {
        const login = await server.post('/api/auth/login', { username: 'alice', password: 'wonderland' });
        const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
        const join = async (name: string) =>
            (await server.request('POST', '/api/token', { name, room }, { cookie })).json();

        const alice = await join('Alice');
        svc.connect(alice);
        svc.join(room, 'guest-1');
        setMeta(svc, room, { startedAt: Date.now() - 10 * MINUTE, endsAt: Date.now() + 20 * MINUTE });
        const times = metaOf(svc, room);

        roomOf(svc, room).participants.delete(alice.identity);
        const bob = await join('Bob');
        assert.equal(bob.isHost, true);
        assert.notEqual(bob.hostKey, alice.hostKey);
        assert.equal(metaOf(svc, room).startedAt, times.startedAt);
        assert.equal(metaOf(svc, room).endsAt, times.endsAt);
    } finally {
        await server.close();
    }
});

test('joining a meeting that is over ends it and starts a new one', async () => {
    const svc = fakeRoomService();
    const room = 'tl-over';
    const server = await startServer(limitConfig(), { roomService: svc });
    try {
        const host = await (await server.post('/api/token', { name: 'Host', room })).json();
        svc.connect(host);
        setMeta(svc, room, { endsAt: Date.now() - 1000 });

        const next = await (await server.post('/api/token', { name: 'Guest', room })).json();
        assert.equal(next.isHost, true);
        assert.ok(svc.calls.some(([type, name]) => type === 'delete' && name === room));
        assert.equal(roomOf(svc, room).participants.size, 0);
        assert.ok((metaOf(svc, room).endsAt ?? 0) > Date.now());
    } finally {
        await server.close();
    }
});

test('the time limit check ends only the meetings that are over', async () => {
    const svc = fakeRoomService();
    const now = Date.now();
    await svc.createRoom({ name: 'over', metadata: JSON.stringify({ endsAt: now - 1 }) });
    await svc.createRoom({ name: 'running', metadata: JSON.stringify({ endsAt: now + MINUTE }) });
    await svc.createRoom({ name: 'unlimited', metadata: JSON.stringify({ startedAt: now - 600 * MINUTE }) });
    await svc.createRoom({ name: 'no-meta', metadata: '' });
    const closed: string[] = [];
    const limit = createMeetingLimit({
        gateway: createRoomGateway(svc),
        waitingRoom: {
            close: async (room: string) => {
                closed.push(room);
            },
        },
        maxMinutes: 30,
        intervalMs: 60 * MINUTE,
    });
    try {
        assert.deepEqual(await limit.sweep(now), ['over']);
        assert.deepEqual([...svc.rooms.keys()].sort(), ['no-meta', 'running', 'unlimited']);
        assert.deepEqual(closed, ['over']);
        // Ending a meeting that another app instance already ended is fine.
        await limit.end('over');
        assert.deepEqual(await limit.sweep(now + 2 * MINUTE), ['running']);
    } finally {
        limit.stop();
    }
});
