// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ParticipantInfo } from 'livekit-server-sdk';
import type { JoinInfo } from '../shared/api.ts';
import { ERROR_CODES, HOST_MESSAGES } from '../shared/constants.ts';
import { createWaitingRoom } from '../src/services/waiting-room.ts';
import type { WaitingRoomOptions } from '../src/services/waiting-room.ts';
import { authConfig, config, fakeRoomService, isRecord, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

const json = async (res: Response) => ({ status: res.status, body: await res.json() });
const token = (body: Record<string, unknown>) => server.post('/api/token', body);
const poll = (knock: string) => server.post('/api/knock', { knock });
const host = (action: string, body: unknown, hostToken: string) => server.post(`/api/host/${action}`, body, hostToken);
const waitingList = async (hostToken: string) =>
    (await (await server.request('GET', '/api/host/waiting', undefined, { token: hostToken })).json()).waiting;
// The waiting lists the hosts were sent (HOST_MESSAGES.WAITING data messages).
const waitingMessages = () =>
    svc.calls.flatMap(([type, , to, payload]) => {
        const message: unknown = type === 'data' && typeof payload === 'string' ? JSON.parse(payload) : null;
        return isRecord(message) && message.type === HOST_MESSAGES.WAITING && Array.isArray(message.waiting)
            ? [{ to, waiting: message.waiting }]
            : [];
    });

// A meeting's room metadata, as the fake LiveKit has it.
const metaOf = (room: string): Record<string, unknown> => {
    const meta: unknown = JSON.parse(svc.rooms.get(room)?.metadata ?? '{}');
    return isRecord(meta) ? meta : {};
};

// The fake LiveKit room `room` (it must exist).
const roomOf = (room: string) => {
    const found = svc.rooms.get(room);
    assert(found, `no room ${room}`);
    return found;
};

// A meeting whose host is in the room, with the waiting room on.
async function meetingWithWaitingRoom(room: string, extra: Record<string, unknown> = {}) {
    const hostJoin = await (await token({ name: 'Host', room, waitingRoom: true, ...extra })).json();
    svc.join(room, hostJoin.identity, [], { role: 'host' }, 'Host');
    return hostJoin;
}

test('a guest knocks, the host is told and lets them in', async () => {
    const room = 'wr-admit';
    const { token: hostToken, identity: hostIdentity } = await meetingWithWaitingRoom(room);
    assert.equal(metaOf(room).wr, true);

    svc.calls.length = 0;
    const knock = await json(await token({ name: 'Guest', room }));
    assert.equal(knock.status, 202);
    assert.equal(knock.body.waiting, true);
    assert.equal(knock.body.token, undefined);
    assert.ok(knock.body.knock);

    // Only hosts are notified, with the people waiting (never their secret keys).
    const [message] = waitingMessages();
    assert.equal(message.to, hostIdentity);
    assert.deepEqual(
        message?.waiting.map((w) => (isRecord(w) ? w.name : undefined)),
        ['Guest'],
    );
    assert.ok(!JSON.stringify(message).includes(knock.body.knock));
    const [waiting] = await waitingList(hostToken);
    assert.equal(waiting.name, 'Guest');

    assert.deepEqual((await json(await poll(knock.body.knock))).body, { status: 'waiting' });
    assert.equal((await host('admit', { id: waiting.id }, hostToken)).status, 200);
    assert.deepEqual(await waitingList(hostToken), []);

    const admitted = await json(await poll(knock.body.knock));
    assert.equal(admitted.status, 200);
    assert.equal(admitted.body.status, 'admitted');
    assert.equal(admitted.body.isHost, false);
    assert.equal(admitted.body.name, 'Guest');
    assert.ok(admitted.body.token && admitted.body.identity);

    // The key is single use.
    const again = await json(await poll(knock.body.knock));
    assert.equal(again.status, 404);
    assert.equal(again.body.code, ERROR_CODES.KNOCK_EXPIRED);
});

test('guests of an end-to-end encrypted meeting know it before they wait, and once let in', async () => {
    const room = 'wr-e2ee';
    const { token: hostToken } = await meetingWithWaitingRoom(room, { e2ee: true });
    const knock = await json(await token({ name: 'Guest', room }));
    assert.equal(knock.body.e2ee, true);
    const [waiting] = await waitingList(hostToken);
    assert.equal((await host('admit', { id: waiting.id }, hostToken)).status, 200);
    const admitted = await json(await poll(knock.body.knock));
    assert.equal(admitted.body.status, 'admitted');
    assert.equal(admitted.body.e2ee, true);
});

test('the host can turn people away, and guests can stop waiting', async () => {
    const room = 'wr-deny';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    const ann = (await (await token({ name: 'Ann', room })).json()).knock;
    const bob = (await (await token({ name: 'Bob', room })).json()).knock;

    const [annWaiting] = await waitingList(hostToken);
    assert.equal((await host('deny', { id: annWaiting.id }, hostToken)).status, 200);
    const denied = await json(await poll(ann));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, ERROR_CODES.KNOCK_DENIED);
    assert.equal((await host('admit', { id: annWaiting.id }, hostToken)).status, 404);

    assert.equal((await server.post('/api/knock/cancel', { knock: bob })).status, 200);
    assert.deepEqual(await waitingList(hostToken), []);
    assert.equal((await poll(bob)).status, 404);

    // Closing the page sends the cancel with navigator.sendBeacon(), as text/plain.
    const cy = (await (await token({ name: 'Cy', room })).json()).knock;
    const beacon = await fetch(`${server.base}/api/knock/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ knock: cy }),
    });
    assert.equal(beacon.status, 200);
    assert.deepEqual(await waitingList(hostToken), []);
    assert.equal((await server.post('/api/knock', { knock: '../etc' })).status, 400);
});

test('only the host manages the waiting room', async () => {
    const room = 'wr-guest';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    assert.equal((await host('waiting-room', { enabled: false }, hostToken)).status, 200);
    const guest = await (await token({ name: 'Guest', room })).json();
    assert.ok(guest.token, 'joins directly while the waiting room is off');

    const actions: [string, object][] = [
        ['waiting-room', { enabled: true }],
        ['admit-all', {}],
        ['admit', { id: 'abc' }],
        ['deny', { id: 'abc' }],
    ];
    for (const [action, body] of actions) {
        assert.equal((await host(action, body, guest.token)).status, 403, action);
    }
    assert.equal((await host('waiting-room', { enabled: 'yes' }, hostToken)).status, 400);
});

test('turning the waiting room off lets everyone waiting in', async () => {
    const room = 'wr-off';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    const knocks: string[] = [];
    for (const name of ['Ann', 'Bob']) knocks.push((await (await token({ name, room })).json()).knock);

    const res = await json(await host('waiting-room', { enabled: false }, hostToken));
    assert.deepEqual(res.body, { ok: true, enabled: false, admitted: 2 });
    assert.equal(metaOf(room).wr, undefined);
    for (const knock of knocks) assert.equal((await (await poll(knock)).json()).status, 'admitted');
});

test('locked rooms still need the password before knocking, and names stay unique', async () => {
    const room = 'wr-locked';
    const { token: hostToken } = await meetingWithWaitingRoom(room, { password: 'secret-pw' });
    assert.equal((await token({ name: 'Guest', room })).status, 401);
    assert.equal((await token({ name: 'Guest', room, password: 'nope' })).status, 403);

    const knock = (await (await token({ name: 'Guest', room, password: 'secret-pw' })).json()).knock;
    const twin = await json(await token({ name: ' guest ', room, password: 'secret-pw' }));
    assert.equal(twin.status, 409);
    assert.equal(twin.body.code, ERROR_CODES.NAME_TAKEN);

    // Someone named "Guest" got in another way meanwhile: the waiting guest is turned away with NAME_TAKEN.
    svc.join(room, 'guest-other', [], {}, 'Guest');
    const [waiting] = await waitingList(hostToken);
    assert.equal((await host('admit', { id: waiting.id }, hostToken)).status, 409);
    const res = await json(await poll(knock));
    assert.equal(res.status, 409);
    assert.equal(res.body.code, ERROR_CODES.NAME_TAKEN);
});

test('a guest let in holds their name while they connect', async () => {
    const room = 'wr-hold';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    const knock = (await (await token({ name: 'Guest', room })).json()).knock;
    const [waiting] = await waitingList(hostToken);
    assert.equal((await host('admit', { id: waiting.id }, hostToken)).status, 200);

    const twin = await json(await token({ name: 'guest', room }));
    assert.equal(twin.status, 409);
    assert.equal(twin.body.code, ERROR_CODES.NAME_TAKEN);
    assert.equal((await json(await poll(knock))).body.status, 'admitted');
});

test('a guest stays waiting while the meeting is full', async () => {
    const room = 'wr-full';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    roomOf(room).maxParticipants = 2;
    const knock = (await (await token({ name: 'Guest', room })).json()).knock;

    svc.join(room, 'other', [], {}, 'Other');
    const [waiting] = await waitingList(hostToken);
    const admit = await json(await host('admit', { id: waiting.id }, hostToken));
    assert.equal(admit.status, 403);
    assert.equal(admit.body.code, ERROR_CODES.ROOM_FULL);
    assert.deepEqual((await json(await poll(knock))).body, { status: 'waiting' });
    // Nobody else can even knock until a seat frees up.
    assert.equal((await json(await token({ name: 'Late', room }))).body.code, ERROR_CODES.ROOM_FULL);

    roomOf(room).participants.delete('other');
    assert.equal((await host('admit', { id: waiting.id }, hostToken)).status, 200);
    assert.equal((await json(await poll(knock))).body.status, 'admitted');
});

test('people still waiting are told when the host ends the meeting', async () => {
    const room = 'wr-end';
    const { token: hostToken } = await meetingWithWaitingRoom(room);
    const knock = (await (await token({ name: 'Guest', room })).json()).knock;
    assert.equal((await host('end', {}, hostToken)).status, 200);
    const res = await json(await poll(knock));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'The meeting has ended.');
});

test('signed-in hosts skip the waiting room', async () => {
    const authSvc = fakeRoomService();
    const authServer = await startServer(authConfig(), { roomService: authSvc });
    try {
        const login = await authServer.post('/api/auth/login', { username: 'alice', password: 'wonderland' });
        const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
        const asHost = (body: Record<string, unknown>) => authServer.request('POST', '/api/token', body, { cookie });
        const first = await (await asHost({ name: 'Alice', room: 'wr-auth', waitingRoom: true })).json();
        authSvc.join('wr-auth', first.identity, [], { role: 'host' }, 'Alice');

        assert.equal((await authServer.post('/api/token', { name: 'Guest', room: 'wr-auth' })).status, 202);
        const second = await asHost({ name: 'Alice 2', room: 'wr-auth' });
        assert.equal(second.status, 200);
        assert.ok((await second.json()).token);
    } finally {
        await authServer.close();
    }
});

// The meeting's host, as LiveKit lists them.
const hostParticipant = () => new ParticipantInfo({ identity: 'h', attributes: { role: 'host' } });

// What a guest who is let in gets (only the token matters here).
const joinInfo = (joinToken: string): JoinInfo => ({
    token: joinToken,
    url: '',
    identity: '',
    name: '',
    room: 'r',
    isHost: false,
    locked: false,
    attendee: false,
    e2ee: false,
    recording: false,
    streaming: false,
    clientRecording: false,
    recordingUploads: false,
    captions: false,
    whiteboard: false,
    feedback: null,
    attendance: false,
});

test('guests waiting for a meeting everyone has left are told it has ended', async () => {
    let participants = [hostParticipant()];
    let now = 0;
    const gateway: WaitingRoomOptions['gateway'] = {
        listParticipants: async () => participants,
        notifyParticipant: async () => {},
    };
    const waitingRoom = createWaitingRoom({ gateway, staleMs: 10_000, sweepMs: 0, graceMs: 20, now: () => now });
    const key = await waitingRoom.add('r', { name: 'Ann', locked: false });
    now = 60;
    await waitingRoom.sweep();
    assert.deepEqual(await waitingRoom.poll(key), { status: 'waiting' });
    participants = [];
    now = 120;
    await waitingRoom.sweep();
    await assert.rejects(waitingRoom.poll(key), {
        code: ERROR_CODES.KNOCK_DENIED,
        message: 'The meeting has ended.',
    });
});

test('guests who stop polling are dropped and the host is told', async () => {
    const calls: number[] = [];
    let now = 0;
    const gateway: WaitingRoomOptions['gateway'] = {
        listParticipants: async () => [hostParticipant()],
        notifyParticipant: async (_room, _to, _topic, payload) => {
            calls.push(isRecord(payload) && Array.isArray(payload.waiting) ? payload.waiting.length : -1);
        },
    };
    const waitingRoom = createWaitingRoom({ gateway, staleMs: 30, sweepMs: 0, now: () => now });
    const key = await waitingRoom.add('r', { name: 'Ann', locked: false });
    assert.equal((await waitingRoom.list('r')).length, 1);
    now = 20;
    await waitingRoom.sweep();
    assert.equal((await waitingRoom.list('r')).length, 1);
    now = 80;
    await waitingRoom.sweep();
    assert.deepEqual(await waitingRoom.list('r'), []);
    assert.deepEqual(calls, [1, 0]);
    await assert.rejects(waitingRoom.poll(key), { code: ERROR_CODES.KNOCK_EXPIRED });
});

test('guests let in from the waiting room get the screen share rule of the moment', async () => {
    const room = 'wr-share';
    const { token: hostToken } = await meetingWithWaitingRoom(room, { moderation: { screenShareHostsOnly: true } });
    const knock = await json(await token({ name: 'Guest', room }));
    const [waiting] = await waitingList(hostToken);
    await host('admit', { id: waiting.id }, hostToken);
    const { body } = await json(await poll(knock.body.knock));
    const claims = JSON.parse(Buffer.from(body.token.split('.')[1], 'base64url').toString());
    assert.deepEqual(claims.video.canPublishSources, ['camera', 'microphone']);
});

test('an admission that is overtaken (the meeting ended, or it took too long and the host decided) lets nobody in', async () => {
    let now = 0;
    const gateway: WaitingRoomOptions['gateway'] = {
        listParticipants: async () => [hostParticipant()],
        notifyParticipant: async () => {},
    };
    const waitingRoom = createWaitingRoom({ gateway, sweepMs: 0, now: () => now });
    // Lets the guest in once `finish()` is called; `started` resolves once the admission is under way.
    const slowIssue = () => {
        let finish = () => {};
        let begin = () => {};
        const issued = new Promise<void>((resolve) => (finish = () => resolve()));
        const started = new Promise<void>((resolve) => (begin = () => resolve()));
        const issue = () => {
            begin();
            return issued.then(() => joinInfo('join-token'));
        };
        return { issue, finish, started };
    };

    const ann = await waitingRoom.add('r', { name: 'Ann', locked: false });
    const [annWaiting] = await waitingRoom.list('r');
    const first = slowIssue();
    const admitting = waitingRoom.admit('r', annWaiting.id, first.issue);
    await waitingRoom.close('r');
    first.finish();
    await assert.rejects(admitting, { status: 404 });
    await assert.rejects(waitingRoom.poll(ann), { message: 'The meeting has ended.' });

    const bob = await waitingRoom.add('r', { name: 'Bob', locked: false });
    const [bobWaiting] = await waitingRoom.list('r');
    const second = slowIssue();
    const stuck = waitingRoom.admit('r', bobWaiting.id, second.issue);
    await second.started;
    now = 61_000;
    await waitingRoom.poll(bob);
    await waitingRoom.sweep();
    assert.deepEqual(await waitingRoom.list('r'), [{ id: bobWaiting.id, name: 'Bob', since: 0 }]);
    await waitingRoom.deny('r', bobWaiting.id);
    second.finish();
    await assert.rejects(stuck, { status: 404 });
    await assert.rejects(waitingRoom.poll(bob), { code: ERROR_CODES.KNOCK_DENIED });
});
