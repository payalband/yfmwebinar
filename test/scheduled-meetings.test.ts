// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduledMeetings } from '../src/services/scheduled-meetings.ts';
import { authConfig, fakeRoomService, startServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

let server: TestServer;
let roomService: ReturnType<typeof fakeRoomService>;

before(async () => {
    roomService = fakeRoomService();
    server = await startServer(authConfig(), { roomService });
});

after(() => server.close());

const sessionFrom = (res: Response): string | undefined => res.headers.get('set-cookie')?.split(';')[0];

test('scheduled meetings API requires signed-in admin and supports create, list, and delete', async () => {
    assert.equal((await server.request('GET', '/api/scheduled-meetings')).status, 403);
    assert.equal(
        (
            await server.request('POST', '/api/scheduled-meetings', {
                room: 'team-sync',
                title: 'Team Sync',
                startAt: Date.now() + 60_000,
                durationMinutes: 60,
                timeZone: 'UTC',
            })
        ).status,
        403,
    );
    assert.equal((await server.request('DELETE', '/api/scheduled-meetings/abc')).status, 403);

    const login = await server.request('POST', '/api/auth/login', { username: 'alice', password: 'wonderland' });
    const cookie = sessionFrom(login);
    assert.ok(cookie);

    const empty = await server.request('GET', '/api/scheduled-meetings', undefined, { cookie });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { meetings: [] });

    const invalid = await server.request(
        'POST',
        '/api/scheduled-meetings',
        { room: 'bad room!', title: 'X', startAt: 1000, durationMinutes: 60, timeZone: 'UTC' },
        { cookie },
    );
    assert.equal(invalid.status, 400);

    const later = Date.now() + 120_000;
    const sooner = Date.now() + 60_000;
    const firstRes = await server.request(
        'POST',
        '/api/scheduled-meetings',
        { room: 'room-b', title: 'Later Sync', startAt: later, durationMinutes: 30, timeZone: 'UTC', locked: true },
        { cookie },
    );
    assert.equal(firstRes.status, 201);
    const first = await firstRes.json();

    const secondRes = await server.request(
        'POST',
        '/api/scheduled-meetings',
        { room: 'room-a', title: 'Sooner Sync', startAt: sooner },
        { cookie },
    );
    assert.equal(secondRes.status, 201);
    const second = await secondRes.json();
    assert.equal(second.durationMinutes, 0);
    assert.equal(second.timeZone, 'Asia/Kolkata');

    const listed = await (await server.request('GET', '/api/scheduled-meetings', undefined, { cookie })).json();
    assert.deepEqual(
        listed.meetings.map((m: { id: string }) => m.id),
        [second.id, first.id],
    );

    const del = await server.request('DELETE', `/api/scheduled-meetings/${first.id}`, undefined, { cookie });
    assert.equal(del.status, 200);
    assert.deepEqual(await del.json(), { ok: true });

    assert.equal(
        (await server.request('DELETE', `/api/scheduled-meetings/${first.id}`, undefined, { cookie })).status,
        404,
    );

    const remaining = await (await server.request('GET', '/api/scheduled-meetings', undefined, { cookie })).json();
    assert.equal(remaining.meetings.length, 1);
    assert.equal(remaining.meetings[0].room, 'room-a');

    // Before its scheduled start time, neither hosts nor guests can start or join a scheduled room.
    const statusBefore = await (await server.request('GET', '/api/rooms/room-a')).json();
    assert.deepEqual(statusBefore, { started: false });

    const guestEarly = await server.request('POST', '/api/token', { name: 'Guest', room: 'room-a' });
    assert.equal(guestEarly.status, 403);
    assert.equal((await guestEarly.json()).code, 'MEETING_NOT_STARTED_YET');

    const hostEarly = await server.request('POST', '/api/token', { name: 'Host', room: 'room-a' }, { cookie });
    assert.equal(hostEarly.status, 403);
    const earlyBody = await hostEarly.json();
    assert.equal(earlyBody.code, 'MEETING_NOT_STARTED_YET');
    assert.match(earlyBody.error, /scheduled start time/i);

    // Once the scheduled start time has arrived, joining works and includes its title.
    const liveRes = await server.request(
        'POST',
        '/api/scheduled-meetings',
        { room: 'room-live', title: 'Live Sync', startAt: Date.now() - 1000 },
        { cookie },
    );
    assert.equal(liveRes.status, 201);

    const scheduledJoin = await server.request('POST', '/api/token', { name: 'Host', room: 'room-live' }, { cookie });
    assert.equal(scheduledJoin.status, 200);
    const liveJoin = await scheduledJoin.json();
    assert.equal(liveJoin.title, 'Live Sync');

    // After the host ends the meeting for everyone, nobody (host or guest) can join or restart it.
    roomService.join('room-live', liveJoin.identity, [], { role: 'host' }, 'Host');
    const endLive = await server.request('POST', '/api/host/end', {}, { token: liveJoin.token });
    assert.equal(endLive.status, 200);
    assert.deepEqual(await (await server.request('GET', '/api/rooms/room-live')).json(), {
        started: false,
        ended: true,
    });
    const hostAfterEnd = await server.request('POST', '/api/token', { name: 'Host', room: 'room-live' }, { cookie });
    assert.equal(hostAfterEnd.status, 403);
    assert.equal((await hostAfterEnd.json()).code, 'MEETING_ENDED');
    const guestAfterEnd = await server.request('POST', '/api/token', { name: 'Guest', room: 'room-live' });
    assert.equal(guestAfterEnd.status, 403);
    assert.equal((await guestAfterEnd.json()).code, 'MEETING_ENDED');

    const adhocJoin = await server.request('POST', '/api/token', { name: 'Host', room: 'room-adhoc' }, { cookie });
    assert.equal(adhocJoin.status, 200);
    const adhocBody = await adhocJoin.json();
    assert.equal(adhocBody.title, undefined);

    roomService.join('room-adhoc', adhocBody.identity, [], { role: 'host' }, 'Host');
    const endAdhoc = await server.request('POST', '/api/host/end', {}, { token: adhocBody.token });
    assert.equal(endAdhoc.status, 200);
    const adhocRejoin = await server.request('POST', '/api/token', { name: 'Guest', room: 'room-adhoc' });
    assert.equal(adhocRejoin.status, 403);
    assert.equal((await adhocRejoin.json()).code, 'MEETING_ENDED');
});

test('scheduled meetings persist to disk across service instances', async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mirotalk-sched-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'scheduled.json');

    const first = createScheduledMeetings({ filePath, now: () => 1000 });
    const created = await first.create({
        room: 'standup-1',
        title: 'Standup',
        startAt: 2_000_000,
        durationMinutes: 30,
        timeZone: 'UTC',
        locked: false,
    });

    const second = createScheduledMeetings({ filePath });
    const list = await second.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, created.id);
    assert.equal(list[0].room, 'standup-1');
    assert.equal((await second.findByRoom('standup-1'))?.title, 'Standup');
    assert.equal(await second.findByRoom('missing-room'), null);

    assert.equal(await second.remove(created.id), true);
    const third = createScheduledMeetings({ filePath });
    assert.deepEqual(await third.list(), []);
});

test('scheduled meetings still succeed in memory when the disk path is not writable', async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mirotalk-sched-ro-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const blockerFile = path.join(dir, 'not-a-dir');
    await writeFile(blockerFile, 'blocked', 'utf8');

    const svc = createScheduledMeetings({ filePath: path.join(blockerFile, 'scheduled.json'), now: () => 2000 });
    const created = await svc.create({
        room: 'fallback-room',
        title: 'Fallback Sync',
        startAt: 3_000_000,
        durationMinutes: 0,
        timeZone: 'Asia/Kolkata',
        locked: false,
    });
    assert.equal(created.room, 'fallback-room');
    assert.equal((await svc.list()).length, 1);
    assert.equal(await svc.remove(created.id), true);
    assert.deepEqual(await svc.list(), []);
});
