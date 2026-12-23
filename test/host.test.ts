// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TrackSource } from 'livekit-server-sdk';
import { HOST_MESSAGES } from '../shared/constants.ts';
import { at, config, fakeRoomService, participantOf, roomMeta, roomOf, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

const postToken = (body: Record<string, unknown>) => server.post('/api/token', body);
const hostPost = (action: string, token: string | null, body: unknown = {}) =>
    server.post(`/api/host/${action}`, body, token ?? undefined);

test('host endpoints require a valid host token', async () => {
    const host = await (await postToken({ name: 'Host', room: 'mod-auth' })).json();
    const guest = await (await postToken({ name: 'Guest', room: 'mod-auth' })).json();
    svc.connect(host);
    svc.connect(guest);

    assert.equal((await hostPost('kick', null, { identity: guest.identity })).status, 401);
    assert.equal((await hostPost('kick', 'not-a-jwt', { identity: guest.identity })).status, 401);
    assert.equal((await hostPost('kick', guest.token, { identity: host.identity })).status, 403);
    assert.equal((await hostPost('kick', host.token, { identity: host.identity })).status, 400);
    assert.equal((await hostPost('kick', host.token, { identity: 'ghost' })).status, 404);

    // A host token from before the room was re-claimed is no longer honored.
    const meta = roomMeta(svc, 'mod-auth');
    roomOf(svc, 'mod-auth').metadata = JSON.stringify({ ...meta, claimedAt: Date.now() + 10_000 });
    assert.equal((await hostPost('kick', host.token, { identity: guest.identity })).status, 403);
    // The host has to be in the meeting.
    roomOf(svc, 'mod-auth').metadata = JSON.stringify(meta);
    roomOf(svc, 'mod-auth').participants.delete(host.identity);
    assert.equal((await hostPost('kick', host.token, { identity: guest.identity })).status, 403);
});

test('host can mute, remove and lock', async () => {
    const host = await (await postToken({ name: 'Host', room: 'mod-room' })).json();
    const guest = await (await postToken({ name: 'Guest', room: 'mod-room' })).json();
    svc.connect(host);
    svc.connect(guest, [
        { sid: 'TR_mic', source: TrackSource.MICROPHONE, muted: false },
        { sid: 'TR_cam', source: TrackSource.CAMERA, muted: false },
    ]);
    svc.calls.length = 0;

    const mute = await hostPost('mute', host.token, { identity: guest.identity });
    assert.equal(mute.status, 200);
    assert.deepEqual(svc.calls[0], ['mute', 'mod-room', guest.identity, 'TR_mic', true]);
    assert.deepEqual(svc.calls[1].slice(0, 3), ['data', 'mod-room', guest.identity]);
    assert.equal(svc.calls.length, 2);

    assert.equal((await hostPost('lock', host.token, { password: 'ab' })).status, 400);
    const lock = await hostPost('lock', host.token, { password: 'letmein' });
    assert.equal(lock.status, 200);
    assert.equal((await lock.json()).locked, true);
    assert.equal((await postToken({ name: 'Late', room: 'mod-room' })).status, 401);
    assert.equal((await postToken({ name: 'Late', room: 'mod-room', password: 'letmein' })).status, 200);

    const unlock = await hostPost('lock', host.token, { password: '' });
    assert.equal((await unlock.json()).locked, false);
    assert.equal((await postToken({ name: 'Later', room: 'mod-room' })).status, 200);

    const kick = await hostPost('kick', host.token, { identity: guest.identity });
    assert.equal(kick.status, 200);
    assert.deepEqual(svc.calls.at(-1), ['kick', 'mod-room', guest.identity]);
});

test('host and co-hosts can mute everyone except hosts and co-hosts', async () => {
    const host = await (await postToken({ name: 'Host', room: 'mute-all' })).json();
    const cohost = await (await postToken({ name: 'Cohost', room: 'mute-all' })).json();
    const a = await (await postToken({ name: 'A', room: 'mute-all' })).json();
    const b = await (await postToken({ name: 'B', room: 'mute-all' })).json();
    const c = await (await postToken({ name: 'C', room: 'mute-all' })).json();
    const mic = (sid: string, muted = false) => ({ sid, source: TrackSource.MICROPHONE, muted });
    svc.connect(host, [mic('TR_host')]);
    svc.connect(cohost, [mic('TR_cohost')]);
    svc.join('mute-all', a.identity, [mic('TR_a'), { sid: 'TR_a_cam', source: TrackSource.CAMERA, muted: false }]);
    svc.join('mute-all', b.identity, [mic('TR_b', true)]);
    svc.join('mute-all', c.identity, [mic('TR_c')]);
    assert.equal((await hostPost('cohost', host.token, { identity: cohost.identity, enabled: true })).status, 200);
    assert.equal(
        (await hostPost('permissions', host.token, { identity: a.identity, mic: true, camera: true })).status,
        200,
    );
    svc.calls.length = 0;

    assert.equal((await hostPost('mute-all', a.token)).status, 403);
    const res = await hostPost('mute-all', host.token);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).muted, 2);

    const mutes = svc.calls.filter(([type]) => type === 'mute').map(([, , identity, sid]) => [identity, sid]);
    assert.deepEqual(
        mutes.sort(),
        [
            [a.identity, 'TR_a'],
            [c.identity, 'TR_c'],
        ].sort(),
    );
    const notified = svc.calls.filter(([type]) => type === 'data').map(([, , identity]) => identity);
    assert.deepEqual(notified.sort(), [a.identity, c.identity].sort());
    assert.equal(JSON.parse(svc.rooms.get('mute-all')?.metadata || '{}').mod?.micHostsOnly, true);
    assert.equal(participantOf(svc, 'mute-all', a.identity).attributes?.perms, 'c');
    assert.deepEqual(
        participantOf(svc, 'mute-all', a.identity).permission?.canPublishSources?.includes(TrackSource.MICROPHONE),
        false,
    );
    assert.deepEqual(
        participantOf(svc, 'mute-all', c.identity).permission?.canPublishSources?.includes(TrackSource.MICROPHONE),
        false,
    );
    assert.equal(participantOf(svc, 'mute-all', cohost.identity).permission?.canPublishSources?.length ?? 0, 0);
});

test("host can turn off one participant's camera", async () => {
    const room = 'camera-off-one';
    const host = await (await postToken({ name: 'Host', room })).json();
    const guest = await (await postToken({ name: 'Guest', room })).json();
    svc.connect(host);
    svc.connect(guest, [
        { sid: 'TR_mic', source: TrackSource.MICROPHONE, muted: false },
        { sid: 'TR_cam', source: TrackSource.CAMERA, muted: false },
    ]);
    svc.calls.length = 0;

    assert.equal((await hostPost('camera-off', guest.token, { identity: host.identity })).status, 403);
    assert.equal((await hostPost('camera-off', host.token, { identity: host.identity })).status, 400);
    const res = await hostPost('camera-off', host.token, { identity: guest.identity });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).stopped, 1);
    assert.deepEqual(svc.calls[0], ['mute', room, guest.identity, 'TR_cam', true]);
    assert.deepEqual(svc.calls[1].slice(0, 3), ['data', room, guest.identity]);
    assert.equal(at(JSON.parse(String(svc.calls[1]?.[3])), 'type'), HOST_MESSAGES.CAMERA_OFF);
    assert.equal(svc.calls.length, 2);

    // Nothing to turn off, so they aren't told the host turned it off.
    const camera = participantOf(svc, room, guest.identity).tracks?.[1];
    assert(camera);
    camera.muted = true;
    svc.calls.length = 0;
    const again = await hostPost('camera-off', host.token, { identity: guest.identity });
    assert.equal((await again.json()).stopped, 0);
    assert.equal(svc.calls.length, 0);
});

test("host and co-hosts can turn off everyone's camera except hosts and co-hosts", async () => {
    const room = 'camera-off-all';
    const host = await (await postToken({ name: 'Host', room })).json();
    const cohost = await (await postToken({ name: 'Cohost', room })).json();
    const a = await (await postToken({ name: 'A', room })).json();
    const b = await (await postToken({ name: 'B', room })).json();
    const cam = (sid: string, muted = false) => ({ sid, source: TrackSource.CAMERA, muted });
    svc.connect(host, [cam('TR_host')]);
    svc.connect(cohost, [cam('TR_cohost')]);
    svc.join(room, a.identity, [cam('TR_a'), { sid: 'TR_a_mic', source: TrackSource.MICROPHONE, muted: false }]);
    svc.join(room, b.identity, [cam('TR_b', true)]);
    assert.equal((await hostPost('cohost', host.token, { identity: cohost.identity, enabled: true })).status, 200);
    assert.equal(
        (await hostPost('permissions', host.token, { identity: a.identity, mic: true, camera: true })).status,
        200,
    );
    svc.calls.length = 0;

    assert.equal((await hostPost('camera-off-all', a.token)).status, 403);
    const res = await hostPost('camera-off-all', host.token);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).stopped, 1);

    const mutes = svc.calls.filter(([type]) => type === 'mute');
    assert.deepEqual(mutes, [['mute', room, a.identity, 'TR_a', true]]);
    const [data] = svc.calls.filter(([type]) => type === 'data');
    assert.equal(data[2], a.identity);
    assert.equal(at(JSON.parse(String(data?.[3])), 'type'), HOST_MESSAGES.CAMERA_OFF);
    assert.equal(JSON.parse(svc.rooms.get(room)?.metadata || '{}').mod?.cameraHostsOnly, true);
    assert.equal(participantOf(svc, room, a.identity).attributes?.perms, 'm');
    assert.deepEqual(
        participantOf(svc, room, a.identity).permission?.canPublishSources?.includes(TrackSource.CAMERA),
        false,
    );
    assert.deepEqual(
        participantOf(svc, room, b.identity).permission?.canPublishSources?.includes(TrackSource.CAMERA),
        false,
    );
    assert.equal(participantOf(svc, room, cohost.identity).permission?.canPublishSources?.length ?? 0, 0);
});

test('host and co-host can ask a participant to unmute or turn on camera (auto-granting when restricted)', async (t) => {
    const roomService = fakeRoomService();
    const own = await startServer(config, { roomService });
    t.after(() => own.close());
    const room = 'media-on-req';
    const host = await (
        await own.post('/api/token', {
            name: 'Host',
            room,
            moderation: { micHostsOnly: true, cameraHostsOnly: true },
        })
    ).json();
    const guest = await (await own.post('/api/token', { name: 'Guest', room })).json();
    roomService.connect(host);
    roomService.connect(guest);
    roomService.calls.length = 0;

    assert.equal((await own.post('/api/host/unmute', { identity: host.identity }, guest.token)).status, 403);
    assert.equal((await own.post('/api/host/camera-on', { identity: host.identity }, guest.token)).status, 403);

    const unmuteRes = await own.post('/api/host/unmute', { identity: guest.identity }, host.token);
    assert.equal(unmuteRes.status, 200);
    const unmuteMsg = roomService.calls.find(([type]) => type === 'data');
    assert.equal(unmuteMsg?.[2], guest.identity);
    assert.equal(at(JSON.parse(String(unmuteMsg?.[3])), 'type'), HOST_MESSAGES.UNMUTE_REQUEST);
    assert.equal(participantOf(roomService, room, guest.identity).attributes?.perms, 'm');

    roomService.calls.length = 0;
    const camRes = await own.post('/api/host/camera-on', { identity: guest.identity }, host.token);
    assert.equal(camRes.status, 200);
    const camMsg = roomService.calls.find(([type]) => type === 'data');
    assert.equal(camMsg?.[2], guest.identity);
    assert.equal(at(JSON.parse(String(camMsg?.[3])), 'type'), HOST_MESSAGES.CAMERA_ON_REQUEST);
    assert.equal(participantOf(roomService, room, guest.identity).attributes?.perms, 'mc');
});

test('host and co-hosts can ask everyone to unmute or turn on camera (lifting room restrictions)', async (t) => {
    const roomService = fakeRoomService();
    const own = await startServer(config, { roomService });
    t.after(() => own.close());
    const room = 'media-on-all';
    const host = await (
        await own.post('/api/token', {
            name: 'Host',
            room,
            moderation: { micHostsOnly: true, cameraHostsOnly: true },
        })
    ).json();
    const cohost = await (await own.post('/api/token', { name: 'Cohost', room })).json();
    const off = await (await own.post('/api/token', { name: 'Off', room })).json();
    const on = await (await own.post('/api/token', { name: 'On', room })).json();
    const attendee = await (await own.post('/api/token', { name: 'Attendee', room })).json();
    roomService.connect(host);
    roomService.connect(cohost);
    roomService.join(room, off.identity, [
        { sid: 'TR_off_mic', source: TrackSource.MICROPHONE, muted: true },
        { sid: 'TR_off_cam', source: TrackSource.CAMERA, muted: true },
    ]);
    roomService.join(room, on.identity, [
        { sid: 'TR_on_mic', source: TrackSource.MICROPHONE, muted: false },
        { sid: 'TR_on_cam', source: TrackSource.CAMERA, muted: false },
    ]);
    roomService.join(room, attendee.identity, []);
    participantOf(roomService, room, attendee.identity).attributes.attendee = '1';
    roomOf(roomService, room).participants.set('agent', { identity: 'agent', kind: 4, tracks: [], attributes: {} });
    assert.equal(
        (await own.post('/api/host/cohost', { identity: cohost.identity, enabled: true }, host.token)).status,
        200,
    );
    roomService.calls.length = 0;

    assert.equal((await own.post('/api/host/unmute-all', {}, off.token)).status, 403);
    assert.equal((await own.post('/api/host/camera-on-all', {}, off.token)).status, 403);

    const unmuteRes = await own.post('/api/host/unmute-all', {}, host.token);
    assert.equal(unmuteRes.status, 200);
    assert.equal((await unmuteRes.json()).asked, 2);
    const unmuted = roomService.calls.filter(([type]) => type === 'data');
    assert.deepEqual(unmuted.map(([, , id]) => id).sort(), [cohost.identity, off.identity].sort());
    for (const call of unmuted) {
        assert.equal(at(JSON.parse(String(call[3])), 'type'), HOST_MESSAGES.UNMUTE_REQUEST);
    }
    assert.equal(JSON.parse(roomService.rooms.get(room)?.metadata || '{}').mod?.micHostsOnly, undefined);
    assert.deepEqual(
        participantOf(roomService, room, off.identity).permission?.canPublishSources?.includes(TrackSource.MICROPHONE),
        true,
    );
    assert.equal(participantOf(roomService, room, attendee.identity).permission?.canPublishSources?.length ?? 0, 0);

    roomService.calls.length = 0;
    const camRes = await own.post('/api/host/camera-on-all', {}, cohost.token);
    assert.equal(camRes.status, 200);
    assert.equal((await camRes.json()).asked, 2);
    const cams = roomService.calls.filter(([type]) => type === 'data');
    assert.deepEqual(cams.map(([, , id]) => id).sort(), [host.identity, off.identity].sort());
    for (const call of cams) {
        assert.equal(at(JSON.parse(String(call[3])), 'type'), HOST_MESSAGES.CAMERA_ON_REQUEST);
    }
    assert.equal(JSON.parse(roomService.rooms.get(room)?.metadata || '{}').mod?.cameraHostsOnly, undefined);
    assert.equal(participantOf(roomService, room, off.identity).permission?.canPublishSources?.length ?? 0, 0);
});

test('host can remove everyone; co-hosts keep the host and other co-hosts', async (t) => {
    // Its own server: this file's other tests already use most of the shared one's rate limit.
    const roomService = fakeRoomService();
    const own = await startServer(config, { roomService });
    t.after(() => own.close());
    const token = async (name: string) => (await own.post('/api/token', { name, room: 'kick-all' })).json();
    const kickAll = (tok: string) => own.post('/api/host/kick-all', {}, tok);
    const host = await token('Host');
    const a = await token('A');
    const b = await token('B');
    const c = await token('C');
    for (const p of [host, a, b, c]) roomService.connect(p);
    const participants = roomOf(roomService, 'kick-all').participants;
    participantOf(roomService, 'kick-all', a.identity).attributes.role = 'cohost';
    participantOf(roomService, 'kick-all', b.identity).attributes.role = 'cohost';
    participants.set('agent', { identity: 'agent', kind: 4, tracks: [], attributes: {} });
    participants.set('egress', { identity: 'egress', kind: 2, tracks: [], attributes: {} });
    // An ingress (e.g. a streamed-in video) is a regular participant here.
    participants.set('ingress', { identity: 'ingress', kind: 1, tracks: [], attributes: {} });
    const kicked = () => roomService.calls.filter(([type]) => type === 'kick').map(([, , identity]) => identity);

    assert.equal((await kickAll(c.token)).status, 403);
    roomService.calls.length = 0;
    const byCohost = await kickAll(a.token);
    assert.equal(byCohost.status, 200);
    assert.equal((await byCohost.json()).removed, 2);
    assert.deepEqual(kicked().sort(), [c.identity, 'ingress'].sort());

    roomService.calls.length = 0;
    const byHost = await kickAll(host.token);
    assert.equal((await byHost.json()).removed, 2);
    assert.deepEqual(kicked().sort(), [a.identity, b.identity].sort());
    assert.deepEqual([...participants.keys()].sort(), [host.identity, 'agent', 'egress'].sort());
});

test('only the host can end the meeting for everyone', async () => {
    const host = await (await postToken({ name: 'Host', room: 'end-all' })).json();
    const guest = await (await postToken({ name: 'Guest', room: 'end-all' })).json();
    svc.connect(host);
    svc.connect(guest);

    assert.equal((await hostPost('end', guest.token)).status, 403);
    assert.ok(svc.rooms.has('end-all'));

    const res = await hostPost('end', host.token);
    assert.equal(res.status, 200);
    assert.deepEqual(svc.calls.at(-1), ['delete', 'end-all']);
    assert.ok(!svc.rooms.has('end-all'));
});

test('co-hosts can moderate, but not end the meeting, change roles or remove hosts', async () => {
    const room = 'cohost-room';
    const host = await (await postToken({ name: 'Host', room })).json();
    const a = await (await postToken({ name: 'A', room })).json();
    const b = await (await postToken({ name: 'B', room })).json();
    svc.connect(host);
    svc.connect(a);
    svc.connect(b, [{ sid: 'TR_b', source: TrackSource.MICROPHONE, muted: false }]);
    const role = (identity: string) => participantOf(svc, room, identity).attributes.role;

    assert.equal((await hostPost('cohost', a.token, { identity: a.identity, enabled: true })).status, 403);
    assert.equal((await hostPost('cohost', host.token, { identity: a.identity })).status, 400);
    assert.equal((await hostPost('cohost', host.token, { identity: a.identity, enabled: true })).status, 200);
    assert.equal(role(a.identity), 'cohost');

    assert.equal((await hostPost('mute', a.token, { identity: b.identity })).status, 200);
    assert.equal((await hostPost('lock', a.token, { password: 'letmein' })).status, 200);
    assert.equal((await hostPost('kick', a.token, { identity: host.identity })).status, 403);
    const actions: [string, object][] = [
        ['end', {}],
        ['transfer', { identity: b.identity }],
        ['cohost', { identity: b.identity, enabled: true }],
        ['host-key', {}],
    ];
    for (const [action, body] of actions) {
        assert.equal((await hostPost(action, a.token, body)).status, 403, action);
    }
    assert.equal((await hostPost('cohost', a.token, { identity: host.identity, enabled: false })).status, 403);
    assert.equal(role(host.identity), 'host');

    await hostPost('cohost', host.token, { identity: b.identity, enabled: true });
    assert.equal((await hostPost('kick', a.token, { identity: b.identity })).status, 403);
    assert.equal((await hostPost('cohost', host.token, { identity: a.identity, enabled: false })).status, 200);
    assert.equal(role(a.identity), undefined);
    assert.equal((await hostPost('mute', a.token, { identity: b.identity })).status, 403);
    // The host can remove a co-host.
    assert.equal((await hostPost('kick', host.token, { identity: b.identity })).status, 200);
});

test('the host can hand the host role over', async () => {
    const room = 'transfer-room';
    const host = await (await postToken({ name: 'Host', room })).json();
    const guest = await (await postToken({ name: 'Guest', room })).json();
    svc.connect(host);
    svc.connect(guest);
    const role = (identity: string) => participantOf(svc, room, identity).attributes.role;

    assert.equal((await hostPost('transfer', guest.token, { identity: guest.identity })).status, 403);
    assert.equal((await hostPost('transfer', host.token, { identity: 'ghost' })).status, 404);
    assert.equal(role(host.identity), 'host');

    assert.equal((await hostPost('transfer', host.token, { identity: guest.identity })).status, 200);
    assert.equal(role(guest.identity), 'host');
    assert.equal(role(host.identity), undefined);
    assert.equal((await hostPost('mute', host.token, { identity: guest.identity })).status, 403);

    // The old host reconnecting with their join token, which still carries the host role, gets nothing back.
    svc.connect(host);
    assert.equal(role(host.identity), 'host');
    assert.equal((await hostPost('host-key', host.token)).status, 403);
    assert.equal(role(host.identity), undefined);

    // The new host's browser gets a host key; the old host's key no longer makes anyone host.
    const keyRes = await hostPost('host-key', guest.token);
    assert.equal(keyRes.status, 200);
    const { hostKey } = await keyRes.json();
    const oldKey = await (await postToken({ name: 'Old', room, hostKey: host.hostKey })).json();
    assert.equal(oldKey.isHost, false);
    const refreshed = await (await postToken({ name: 'Guest', room, hostKey, identity: guest.identity })).json();
    assert.equal(refreshed.isHost, true);
    assert.equal(refreshed.identity, guest.identity);

    // Handed back, the old host's join token counts again.
    assert.equal((await hostPost('transfer', refreshed.token, { identity: host.identity })).status, 200);
    assert.equal(role(guest.identity), undefined);
    assert.equal((await hostPost('end', host.token)).status, 200);
    assert.ok(!svc.rooms.has(room));
});

test('hosts and co-hosts put a camera or screen share in the spotlight for everyone', async (t) => {
    // Its own server: this file's other tests already use most of the shared one's rate limit.
    const svc = fakeRoomService();
    const own = await startServer(config, { roomService: svc });
    t.after(() => own.close());
    const room = 'spotlight-room';
    const token = async (name: string) => (await own.post('/api/token', { name, room })).json();
    const hostPost = (action: string, tok: string, body: unknown = {}) => own.post(`/api/host/${action}`, body, tok);
    const host = await token('Host');
    const a = await token('A');
    const b = await token('B');
    svc.connect(host);
    svc.connect(a);
    svc.connect(b);
    const spot = () => roomMeta(svc, room).spot;

    assert.equal((await hostPost('spotlight', a.token, { identity: b.identity })).status, 403);
    assert.equal((await hostPost('spotlight', host.token, { identity: 'ghost' })).status, 404);
    assert.equal((await hostPost('spotlight', host.token, { identity: b.identity, type: 'mic' })).status, 400);
    assert.equal((await hostPost('spotlight', host.token, {})).status, 400);
    assert.equal(spot(), undefined);

    const res = await hostPost('spotlight', host.token, { identity: b.identity });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).spotlight, { identity: b.identity, type: 'camera' });
    assert.deepEqual(spot(), { identity: b.identity, type: 'camera' });

    // A co-host may spotlight anyone, themselves included, and clear it.
    await hostPost('cohost', host.token, { identity: a.identity, enabled: true });
    assert.equal((await hostPost('spotlight', a.token, { identity: a.identity, type: 'screen' })).status, 200);
    assert.deepEqual(spot(), { identity: a.identity, type: 'screen' });
    const cleared = await hostPost('spotlight', a.token, { identity: null });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).spotlight, null);
    assert.equal(spot(), undefined);
});
