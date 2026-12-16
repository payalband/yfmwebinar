// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attendanceCsv, csvCell, csvSeparator } from '../public/js/features/attendance/report.ts';
import { clientT, config, fakeRoomService, sendLivekitEvent, startServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

const room = { sid: 'RM_att', name: 'att-room' };
// 2026-01-01T00:00:00Z plus `s` seconds, as LiveKit sends times.
const at = (s: number) => String(1767225600 + s);

async function presence(
    base: string,
    event: 'participant_joined' | 'participant_left',
    { id, sid, identity, name, joined, left, role, kind }: Record<string, string | number | undefined> & { id: string },
) {
    const res = await sendLivekitEvent(base, {
        event,
        id,
        createdAt: at(Number(left ?? joined)),
        room,
        participant: {
            sid,
            identity,
            name,
            joinedAt: at(Number(joined)),
            ...(role ? { attributes: { role } } : {}),
            ...(kind ? { kind } : {}),
        },
    });
    assert.equal(res.status, 200);
}

const report = (server: TestServer, token?: string) =>
    server.request('GET', '/api/attendance', undefined, token ? { token } : {});

// The webhook route answers before it notes the event.
async function reportOnceNoted(server: TestServer, token: string, count: number) {
    for (let i = 0; i < 100; i++) {
        const res = await report(server, token);
        const body = res.ok ? await res.json() : null;
        if (body?.attendees.length === count) return body;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`the report never had ${count} visits`);
}

test("a meeting's hosts get its attendance report, during the meeting and after leaving it", async () => {
    const svc = fakeRoomService();
    const server = await startServer(config, { roomService: svc });
    try {
        const host = await (await server.post('/api/token', { name: 'Alice', room: room.name })).json();
        const guest = await (await server.post('/api/token', { name: 'Bob', room: room.name })).json();
        assert.equal(host.attendance, true);
        svc.connect(host);
        svc.connect(guest);
        assert.equal((await report(server, host.token)).status, 404);

        const alice = { sid: 'PA_1', identity: host.identity, name: 'Alice', joined: 0, role: 'host' };
        const bob = { sid: 'PA_2', identity: guest.identity, name: 'Bob', joined: 60 };
        await presence(server.base, 'participant_joined', { id: 'EV_1', ...alice });
        await presence(server.base, 'participant_joined', { id: 'EV_2', ...bob });
        // Sent again by LiveKit, and an agent that isn't a person.
        await presence(server.base, 'participant_joined', { id: 'EV_2', ...bob });
        await presence(server.base, 'participant_joined', {
            id: 'EV_3',
            sid: 'PA_3',
            identity: 'agent',
            joined: 5,
            kind: 'AGENT',
        });

        const live = await reportOnceNoted(server, host.token, 2);
        assert.deepEqual(live.attendees, [
            {
                identity: host.identity,
                name: 'Alice',
                role: 'host',
                joinedAt: '2026-01-01T00:00:00.000Z',
                leftAt: null,
                duration: null,
            },
            {
                identity: guest.identity,
                name: 'Bob',
                role: '',
                joinedAt: '2026-01-01T00:01:00.000Z',
                leftAt: null,
                duration: null,
            },
        ]);
        assert.equal((await report(server, guest.token)).status, 403);
        assert.equal((await report(server)).status, 401);

        // Bob leaves and comes back; then the meeting ends.
        await presence(server.base, 'participant_left', { id: 'EV_4', ...bob, left: 300 });
        await presence(server.base, 'participant_joined', { id: 'EV_5', ...bob, sid: 'PA_4', joined: 400 });
        await presence(server.base, 'participant_left', { id: 'EV_6', ...bob, sid: 'PA_4', joined: 400, left: 900 });
        await presence(server.base, 'participant_left', { id: 'EV_7', ...alice, left: 1000 });
        svc.rooms.delete(room.name);

        const after = await reportOnceNoted(server, host.token, 3);
        assert.equal(after.room, room.name);
        assert.deepEqual(
            after.attendees.map((a: { name: string; leftAt: string; duration: number }) => [
                a.name,
                a.leftAt,
                a.duration,
            ]),
            [
                ['Alice', '2026-01-01T00:16:40.000Z', 1000],
                ['Bob', '2026-01-01T00:05:00.000Z', 240],
                ['Bob', '2026-01-01T00:15:00.000Z', 500],
            ],
        );
        assert.equal((await report(server, guest.token)).status, 403);
    } finally {
        await server.close();
    }
});

test('without ATTENDANCE_ENABLED there is no attendance report', async () => {
    const server = await startServer({ ...config, attendance: { enabled: false } }, { roomService: fakeRoomService() });
    try {
        const host = await (await server.post('/api/token', { name: 'Alice', room: 'att-off' })).json();
        assert.equal(host.attendance, false);
        assert.equal((await report(server, host.token)).status, 404);
    } finally {
        await server.close();
    }
});

test('the CSV has a row per visit, in local time, and names that are safe to open in a spreadsheet', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
        const csv = attendanceCsv(
            [
                {
                    identity: 'a',
                    name: 'Alice',
                    role: 'host',
                    joinedAt: '2026-01-01T00:00:00.000Z',
                    leftAt: '2026-01-01T01:02:05.000Z',
                    duration: 3725,
                },
                {
                    identity: 'b',
                    name: '=HYPERLINK("x")',
                    role: 'cohost',
                    joinedAt: '2026-01-01T00:01:00.000Z',
                    leftAt: null,
                    duration: null,
                },
            ],
            clientT(),
        );
        assert.equal(
            csv,
            'Name,Role,Joined,Left,Duration\r\n' +
                'Alice,Host,2026-01-01 00:00:00,2026-01-01 01:02:05,1:02:05\r\n' +
                `"'=HYPERLINK(""x"")",Co-host,2026-01-01 00:01:00,,\r\n`,
        );
    } finally {
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
    }
    assert.equal(csvCell('Smith, Ann'), '"Smith, Ann"');
    assert.equal(csvCell('-1'), "'-1");
    // Where Excel expects ";" (the decimal mark is a comma).
    assert.equal(csvSeparator('en-US'), ',');
    assert.equal(csvSeparator('it-IT'), ';');
    assert.equal(csvSeparator('de'), ';');
    assert.equal(csvCell('Smith; Ann', ';'), '"Smith; Ann"');
    assert.equal(csvCell('Smith, Ann', ';'), 'Smith, Ann');
    const row = {
        identity: 'a',
        name: 'Ann',
        role: '',
        joinedAt: '2026-01-01T00:00:00.000Z',
        leftAt: null,
        duration: null,
    };
    assert.match(attendanceCsv([row], clientT(), ';'), /^Name;Role;Joined;Left;Duration\r\nAnn;;[\d-]+ [\d:]+;;\r\n$/);
});
