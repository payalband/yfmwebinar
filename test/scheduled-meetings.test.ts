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

before(async () => {
    server = await startServer(authConfig(), { roomService: fakeRoomService() });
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

    // Joining a scheduled room includes its title; joining an unscheduled room omits it.
    const scheduledJoin = await server.request('POST', '/api/token', { name: 'Host', room: 'room-a' }, { cookie });
    assert.equal(scheduledJoin.status, 200);
    assert.equal((await scheduledJoin.json()).title, 'Sooner Sync');

    const adhocJoin = await server.request('POST', '/api/token', { name: 'Host', room: 'room-adhoc' }, { cookie });
    assert.equal(adhocJoin.status, 200);
    assert.equal((await adhocJoin.json()).title, undefined);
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
