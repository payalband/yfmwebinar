// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { HAND_ATTRIBUTE, HOST_MESSAGES } from '../shared/constants.ts';
import { config, fakeRoomService, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

async function meeting(room: string) {
    const host = await (await server.post('/api/token', { name: 'Host', room })).json();
    const guest = await (await server.post('/api/token', { name: 'Guest', room })).json();
    svc.join(room, host.identity, [], { role: 'host' }, 'Host');
    svc.join(room, guest.identity, [], {}, 'Guest');
    return { host, guest };
}

const attributesOf = (room: string, identity: string): Record<string, string> => {
    const participant = svc.rooms.get(room)?.participants.get(identity);
    assert(participant);
    return participant.attributes;
};
const raise = (token: string | undefined, raised = true) => server.post('/api/hand', { raised }, token);

test('participants raise and lower their own hand without touching other attributes', async () => {
    const { host, guest } = await meeting('hand-self');

    assert.equal((await raise(undefined)).status, 401);
    assert.equal((await raise('not-a-jwt')).status, 401);
    assert.equal((await server.post('/api/hand', { raised: 'yes' }, guest.token)).status, 400);

    const before = Date.now();
    const res = await raise(guest.token);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, raised: true });
    assert.ok(Number(attributesOf('hand-self', guest.identity)[HAND_ATTRIBUTE]) >= before);

    // The host's role attribute survives raising and lowering a hand.
    assert.equal((await raise(host.token)).status, 200);
    assert.equal((await raise(host.token, false)).status, 200);
    assert.deepEqual(attributesOf('hand-self', host.identity), { role: 'host' });

    assert.equal((await raise(guest.token, false)).status, 200);
    assert.deepEqual(attributesOf('hand-self', guest.identity), {});
});

test('a participant who is no longer in the meeting cannot raise a hand', async () => {
    const { guest } = await meeting('hand-gone');
    const room = svc.rooms.get('hand-gone');
    assert(room);
    room.participants.delete(guest.identity);
    assert.equal((await raise(guest.token)).status, 404);
});

test("only the host can lower someone else's hand, and the participant is told", async () => {
    const { host, guest } = await meeting('hand-host');
    await raise(guest.token);
    await raise(host.token);
    const lower = (token: string, identity: string) => server.post('/api/host/lower-hand', { identity }, token);

    assert.equal((await lower(guest.token, host.identity)).status, 403);
    assert.ok(attributesOf('hand-host', host.identity)[HAND_ATTRIBUTE]);
    assert.equal((await lower(host.token, host.identity)).status, 400);

    svc.calls.length = 0;
    const res = await lower(host.token, guest.identity);
    assert.deepEqual(await res.json(), { ok: true, lowered: true });
    assert.equal(attributesOf('hand-host', guest.identity)[HAND_ATTRIBUTE], undefined);
    const call = svc.calls.find(([type]) => type === 'data');
    assert(call);
    const [, , to, payload] = call;
    assert(typeof payload === 'string');
    assert.equal(to, guest.identity);
    assert.equal(JSON.parse(payload).type, HOST_MESSAGES.HAND_LOWERED);

    // Nothing to lower: no attribute update and no notification.
    svc.calls.length = 0;
    assert.deepEqual(await (await lower(host.token, guest.identity)).json(), { ok: true, lowered: false });
    assert.deepEqual(svc.calls, []);
});
