// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TrackSource } from 'livekit-server-sdk';
import { ATTENDEE_ATTRIBUTE, HAND_ATTRIBUTE } from '../shared/constants.ts';
import { at, config, fakeRoomService, participantOf, roomMeta, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

const join = async (body: Record<string, unknown>) => (await server.post('/api/token', body)).json();
const hostPost = (action: string, token: string, body: unknown = {}) => server.post(`/api/host/${action}`, body, token);
const claims = ({ token }: { token: string }): unknown =>
    JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
const participant = (room: string, identity: string) => participantOf(svc, room, identity);
const isAttendee = (room: string, identity: string) =>
    Boolean(participant(room, identity).attributes[ATTENDEE_ATTRIBUTE]);
const canPublish = (room: string, identity: string) => participant(room, identity).permission?.canPublish;
const webinarOn = (room: string) => roomMeta(svc, room).web === true;

// A webinar whose host and one attendee are in the room.
async function webinar(room: string) {
    const host = await join({ name: 'Host', room, webinar: true });
    const guest = await join({ name: 'Guest', room });
    svc.connect(host);
    svc.connect(guest);
    return { host, guest };
}

test('in a webinar, guests join as view-only attendees while hosts are on stage', async () => {
    const room = 'webinar-join';
    const { host, guest } = await webinar(room);
    assert.ok(webinarOn(room));

    assert.equal(host.attendee, false);
    assert.equal(at(claims(host), 'video', 'canPublish'), true);
    assert.equal(at(claims(host), 'attributes', ATTENDEE_ATTRIBUTE), undefined);

    assert.equal(guest.attendee, true);
    assert.equal(at(claims(guest), 'video', 'canPublish'), false);
    assert.equal(at(claims(guest), 'video', 'canPublishData'), true);
    assert.equal(at(claims(guest), 'video', 'canSubscribe'), true);
    assert.equal(at(claims(guest), 'attributes', ATTENDEE_ATTRIBUTE), '1');

    // The host coming back with their host key is still on stage.
    const again = await join({ name: 'Host 2', room, hostKey: host.hostKey });
    assert.equal(again.attendee, false);
    assert.equal(at(claims(again), 'video', 'canPublish'), true);

    // Without webinar mode nobody is an attendee.
    const open = await join({ name: 'Host', room: 'webinar-none' });
    const other = await join({ name: 'Guest', room: 'webinar-none' });
    assert.equal(webinarOn('webinar-none'), false);
    assert.equal(other.attendee, false);
    assert.equal(at(claims(other), 'video', 'canPublish'), true);
    assert.equal(open.attendee, false);
});

test('hosts bring attendees on stage and move them back to the audience', async () => {
    const room = 'webinar-stage';
    const { host, guest } = await webinar(room);
    const stage = (token: string, identity: string, onStage: unknown) =>
        hostPost('stage', token, { identity, onStage });
    await server.post('/api/hand', { raised: true }, guest.token);
    assert.ok(participant(room, guest.identity).attributes[HAND_ATTRIBUTE]);

    assert.equal((await stage(guest.token, guest.identity, true)).status, 403);
    assert.equal((await stage(host.token, guest.identity, 'yes')).status, 400);
    assert.equal((await stage(host.token, host.identity, false)).status, 400);
    assert.equal((await stage(host.token, 'nobody', true)).status, 404);

    // On stage: they may publish, and their raised hand is answered.
    let res = await stage(host.token, guest.identity, true);
    assert.deepEqual(await res.json(), { ok: true, onStage: true, changed: true });
    assert.equal(isAttendee(room, guest.identity), false);
    assert.equal(canPublish(room, guest.identity), true);
    assert.deepEqual(participant(room, guest.identity).permission?.canPublishSources, []);
    assert.equal(participant(room, guest.identity).attributes[HAND_ATTRIBUTE], undefined);
    assert.equal((await (await stage(host.token, guest.identity, true)).json()).changed, false);

    // Back to the audience: LiveKit takes their right to publish away.
    res = await stage(host.token, guest.identity, false);
    assert.deepEqual(await res.json(), { ok: true, onStage: false, changed: true });
    assert.equal(isAttendee(room, guest.identity), true);
    assert.equal(canPublish(room, guest.identity), false);

    // Co-hosts can do it too, but hosts and co-hosts always stay on stage.
    const cohost = await join({ name: 'Co', room });
    svc.connect(cohost);
    await hostPost('cohost', host.token, { identity: cohost.identity, enabled: true });
    assert.equal(isAttendee(room, cohost.identity), false);
    assert.equal(canPublish(room, cohost.identity), true);
    assert.equal((await stage(cohost.token, guest.identity, true)).status, 200);
    res = await stage(cohost.token, host.identity, false);
    assert.equal(res.status, 409);
    assert.equal((await stage(host.token, cohost.identity, false)).status, 409);

    // Moving someone to the audience needs webinar mode.
    await hostPost('webinar', host.token, { enabled: false });
    assert.equal((await stage(host.token, guest.identity, false)).status, 409);
});

test('turning webinar mode on affects people who join later; turning it off brings everyone on stage', async () => {
    const room = 'webinar-toggle';
    const host = await join({ name: 'Host', room });
    const early = await join({ name: 'Early', room });
    svc.connect(host);
    svc.connect(early);

    assert.equal((await hostPost('webinar', early.token, { enabled: true })).status, 403);
    assert.equal((await hostPost('webinar', host.token, { enabled: 'yes' })).status, 400);
    let res = await hostPost('webinar', host.token, { enabled: true });
    assert.deepEqual(await res.json(), { ok: true, enabled: true, onStage: 0 });
    assert.ok(webinarOn(room));
    assert.equal(isAttendee(room, early.identity), false);

    const late = await join({ name: 'Late', room });
    const later = await join({ name: 'Later', room });
    svc.connect(late);
    svc.connect(later);
    assert.equal(late.attendee, true);

    res = await hostPost('webinar', host.token, { enabled: false });
    assert.deepEqual(await res.json(), { ok: true, enabled: false, onStage: 2 });
    assert.equal(webinarOn(room), false);
    for (const p of [late, later]) {
        assert.equal(isAttendee(room, p.identity), false);
        assert.equal(canPublish(room, p.identity), true);
    }
    assert.equal((await join({ name: 'Last', room })).attendee, false);
});

test('attendees get screen sharing only as the moderation settings allow, once on stage', async () => {
    const room = 'webinar-share';
    const { host, guest } = await webinar(room);
    const speaker = await join({ name: 'Speaker', room });
    svc.connect(speaker);
    await hostPost('stage', host.token, { identity: speaker.identity, onStage: true });

    // Changing who may share their screen leaves attendees unable to publish anything.
    svc.calls.length = 0;
    await hostPost('moderation', host.token, { screenShareHostsOnly: true });
    const permissions = svc.calls.filter(([type]) => type === 'permission').map(([, , id]) => id);
    assert.deepEqual(permissions, [speaker.identity]);
    assert.equal(canPublish(room, guest.identity), undefined);

    await hostPost('stage', host.token, { identity: guest.identity, onStage: true });
    assert.deepEqual(participant(room, guest.identity).permission?.canPublishSources, [
        TrackSource.CAMERA,
        TrackSource.MICROPHONE,
    ]);

    // Made host straight from the audience: on stage, screen sharing included.
    const viewer = await join({ name: 'Viewer', room });
    svc.connect(viewer);
    await hostPost('transfer', host.token, { identity: viewer.identity });
    assert.equal(isAttendee(room, viewer.identity), false);
    assert.equal(canPublish(room, viewer.identity), true);
    assert.deepEqual(participant(room, viewer.identity).permission?.canPublishSources, []);
});

test('guests let in from the waiting room join a webinar as attendees', async () => {
    const room = 'webinar-waiting';
    const host = await join({ name: 'Host', room, webinar: true, waitingRoom: true });
    svc.connect(host);
    const { knock } = await join({ name: 'Guest', room });
    const [waiting] = (
        await (await server.request('GET', '/api/host/waiting', undefined, { token: host.token })).json()
    ).waiting;
    assert.equal((await hostPost('admit', host.token, { id: waiting.id })).status, 200);
    const admitted = await (await server.post('/api/knock', { knock })).json();
    assert.equal(admitted.attendee, true);
    assert.equal(at(claims(admitted), 'video', 'canPublish'), false);
});
