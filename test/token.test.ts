// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import {
    captionsConfig,
    config,
    fakeDispatchClient,
    fakeEgressClient,
    fakeLookup,
    fakeRoomService,
    recordingConfig,
    roomMeta,
    roomOf,
    startServer,
    streamingConfig,
    withApp,
} from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;
let base: string;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
    base = server.base;
});

after(() => server.close());

const postToken = (body: Record<string, unknown>) => server.post('/api/token', body);

test('POST /api/token returns a valid LiveKit JWT', async () => {
    const res = await postToken({ name: 'Alex', room: 'demo-room' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const data = await res.json();
    assert.equal(data.url, config.livekit.url);
    assert.equal(data.room, 'demo-room');
    assert.match(data.identity, /^alex-[0-9a-f]{8}$/);
    assert.equal(data.isHost, true);
    assert.equal(data.locked, false);

    const claims = await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(data.token);
    assert.equal(claims.sub, data.identity);
    assert.equal(claims.name, 'Alex');
    assert.equal(claims.video?.room, 'demo-room');
    assert.equal(claims.video?.roomJoin, true);
    assert.equal(claims.video?.canPublishData, true);
    assert.equal(claims.video?.roomAdmin, undefined);
    assert.equal(claims.attributes?.role, 'host');
});

test('first participant becomes host, others join as guests', async () => {
    const host = await (await postToken({ name: 'Host', room: 'open-room' })).json();
    assert.equal(host.isHost, true);
    assert.ok(host.hostKey);

    const guest = await (await postToken({ name: 'Guest', room: 'open-room', password: 'ignored' })).json();
    assert.equal(guest.isHost, false);
    assert.equal(guest.hostKey, undefined);
    const claims = await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(guest.token);
    assert.equal(claims.attributes, undefined);

    const again = await (
        await postToken({ name: 'Host', room: 'open-room', hostKey: host.hostKey, identity: host.identity })
    ).json();
    assert.equal(again.isHost, true);
});

test('room password is required for locked rooms', async () => {
    assert.equal((await postToken({ name: 'Host', room: 'short-pw', password: 'abc' })).status, 400);

    const host = await (await postToken({ name: 'Host', room: 'locked-room', password: 'open-sesame' })).json();
    assert.equal(host.isHost, true);
    assert.equal(host.locked, true);
    assert.doesNotMatch(roomOf(svc, 'locked-room').metadata ?? '', /open-sesame/);

    const missing = await postToken({ name: 'Guest', room: 'locked-room' });
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).code, 'PASSWORD_REQUIRED');

    const wrong = await postToken({ name: 'Guest', room: 'locked-room', password: 'nope' });
    assert.equal(wrong.status, 403);
    assert.equal((await wrong.json()).code, 'PASSWORD_INVALID');

    const ok = await postToken({ name: 'Guest', room: 'locked-room', password: 'open-sesame' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).isHost, false);

    const hostAgain = await postToken({
        name: 'Host',
        room: 'locked-room',
        hostKey: host.hostKey,
        identity: host.identity,
    });
    assert.equal(hostAgain.status, 200);
    assert.equal((await hostAgain.json()).isHost, true);
});

test('a name already in the meeting is rejected, after the password check', async () => {
    const host = await (await postToken({ name: 'Ana Lee', room: 'names-room', password: 'open-sesame' })).json();
    svc.join('names-room', host.identity, [], { role: 'host' }, 'Ana Lee');

    // Outsiders without the password learn nothing about who is inside.
    const noPassword = await postToken({ name: 'Ana Lee', room: 'names-room' });
    assert.equal((await noPassword.json()).code, 'PASSWORD_REQUIRED');

    for (const name of ['Ana Lee', '  ana   LEE ']) {
        const res = await postToken({ name, room: 'names-room', password: 'open-sesame' });
        assert.equal(res.status, 409, name);
        assert.equal((await res.json()).code, 'NAME_TAKEN');
    }
    const other = await postToken({ name: 'Ana Leen', room: 'names-room', password: 'open-sesame' });
    assert.equal(other.status, 200);

    // Another tab of the host (same host key, no previous session) can't reuse a name in the meeting...
    for (const name of ['Ana Lee', 'ana lee']) {
        const rejoin = await postToken({ name, room: 'names-room', hostKey: host.hostKey });
        assert.equal(rejoin.status, 409, name);
        assert.equal((await rejoin.json()).code, 'NAME_TAKEN');
    }
    // ...but the same tab (refresh, or rejoining after a dropped connection) resumes its stale session.
    const resumed = await postToken({
        name: 'Ana Lee',
        room: 'names-room',
        hostKey: host.hostKey,
        identity: host.identity,
    });
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).identity, host.identity);

    // A guest's session can't be resumed, so its name stays taken.
    const guest = await (await postToken({ name: 'Bo', room: 'names-room', password: 'open-sesame' })).json();
    svc.join('names-room', guest.identity, [], {}, 'Bo');
    const asGuest = await postToken({
        name: 'bo',
        room: 'names-room',
        hostKey: host.hostKey,
        identity: guest.identity,
    });
    assert.equal((await asGuest.json()).code, 'NAME_TAKEN');
    const guestAgain = await postToken({
        name: 'Bo',
        room: 'names-room',
        password: 'open-sesame',
        identity: guest.identity,
    });
    assert.equal((await guestAgain.json()).code, 'NAME_TAKEN');

    // Once the first session has left, the host gets back in with the role. The tab still holds the name (it may
    // just not have connected yet), so it keeps its identity.
    roomOf(svc, 'names-room').participants.delete(host.identity);
    const back = await postToken({
        name: 'Ana Lee',
        room: 'names-room',
        hostKey: host.hostKey,
        identity: host.identity,
    });
    assert.equal(back.status, 200);
    const backData = await back.json();
    assert.equal(backData.isHost, true);
    assert.equal(backData.identity, host.identity);
});

test('a name is held for someone who got a token and is still connecting', async () => {
    const room = 'held-names';
    await postToken({ name: 'Host', room });
    const first = await (await postToken({ name: 'Ana', room })).json();

    // Two people joining at once: the second asks before LiveKit lists the first.
    const twin = await postToken({ name: ' ana ', room });
    assert.equal(twin.status, 409);
    assert.equal((await twin.json()).code, 'NAME_TAKEN');

    // The same tab trying again (it sends its last identity) isn't blocked by its own hold, and keeps its identity:
    // LiveKit lets only one session use it, so its two tokens can't both join.
    const retry = await postToken({ name: 'Ana', room, identity: first.identity });
    assert.equal(retry.status, 200);
    const { identity } = await retry.json();
    assert.equal(identity, first.identity);

    // Once connected, the name is taken by the participant.
    svc.join(room, identity, [], {}, 'Ana');
    assert.equal((await postToken({ name: 'Ana', room, identity })).status, 409);
});

test('a full room turns people away before a token is issued', async () => {
    const host = await (await postToken({ name: 'Host', room: 'full-room' })).json();
    roomOf(svc, 'full-room').maxParticipants = 2;
    svc.connect(host);
    svc.connect(await (await postToken({ name: 'Guest', room: 'full-room' })).json());
    // Like LiveKit, the captions agent and recorders don't take a seat.
    roomOf(svc, 'full-room').participants.set('agent', { identity: 'agent', kind: 4, attributes: {} });
    roomOf(svc, 'full-room').participants.set('egress', { identity: 'egress', kind: 2, attributes: {} });

    const full = await postToken({ name: 'Late', room: 'full-room' });
    assert.equal(full.status, 403);
    assert.deepEqual(await full.json(), { error: 'This meeting is full. Please try again later.', code: 'ROOM_FULL' });
    // The host's other tab needs a seat too, but resuming the host's own session reuses it.
    const otherTab = await postToken({ name: 'Host 2', room: 'full-room', hostKey: host.hostKey });
    assert.equal((await otherTab.json()).code, 'ROOM_FULL');
    const resumed = await postToken({
        name: 'Host',
        room: 'full-room',
        hostKey: host.hostKey,
        identity: host.identity,
    });
    assert.equal(resumed.status, 200);

    roomOf(svc, 'full-room').participants.delete(host.identity);
    assert.equal((await postToken({ name: 'Late', room: 'full-room' })).status, 200);
});

test('an inactive room can be claimed again by a new host', async () => {
    await postToken({ name: 'Old', room: 'reuse-room', password: 'old-pass' });
    const meta = roomMeta(svc, 'reuse-room');
    roomOf(svc, 'reuse-room').metadata = JSON.stringify({ ...meta, claimedAt: Date.now() - 120_000 });

    const res = await postToken({ name: 'New', room: 'reuse-room' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.isHost, true);
    assert.equal(data.locked, false);
});

test('token endpoint reports LiveKit outages', async () => {
    const roomService = {
        ...fakeRoomService(),
        listRooms: async () => {
            throw new Error('ECONNREFUSED');
        },
    };
    await withApp(config, { roomService }, async (post) => {
        const res = await post('/api/token', { name: 'Alex', room: 'down' });
        assert.equal(res.status, 503);
    });
});

test('a bug calling LiveKit is a server error, not an outage; network failures are outages', async () => {
    const failing = (err: Error) => ({
        ...fakeRoomService(),
        listRooms: async () => {
            throw err;
        },
    });
    const bug = new TypeError('roomService.listRooms is not a function');
    const network = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
    const cases: [Error, number][] = [
        [bug, 500],
        [network, 503],
    ];
    for (const [err, status] of cases) {
        await withApp(config, { roomService: failing(err) }, async (post) => {
            assert.equal((await post('/api/token', { name: 'Alex', room: 'down' })).status, status, err.message);
        });
    }
});

test('end-to-end encryption is chosen when a meeting starts; the server never records, streams or captions it', async () => {
    const svc = fakeRoomService();
    const cfg = streamingConfig({}, { ...recordingConfig(), captions: captionsConfig().captions });
    const deps = {
        roomService: svc,
        egressClient: fakeEgressClient(),
        dispatchClient: fakeDispatchClient(svc),
        lookup: fakeLookup,
    };
    const features = ({ e2ee, recording, streaming, captions }: Record<string, unknown>) => ({
        e2ee,
        recording,
        streaming,
        captions,
    });
    await withApp(cfg, deps, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'e2ee-room', e2ee: true })).json();
        svc.connect(host);
        assert.deepEqual(features(host), { e2ee: true, recording: false, streaming: false, captions: false });
        assert.equal(roomMeta(svc, 'e2ee-room').e2ee, true);
        // Only whoever starts the meeting chooses.
        assert.equal((await (await post('/api/token', { name: 'Guest', room: 'e2ee-room' })).json()).e2ee, true);

        const refused = {
            'recording/start': {},
            'stream/start': { url: 'rtmp://a.rtmp.youtube.com/live2', key: 'k' },
            'captions/start': {},
        };
        for (const [action, body] of Object.entries(refused)) {
            const res = await post(`/api/host/${action}`, body, host.token);
            assert.equal(res.status, 409, action);
            assert.match((await res.json()).error, /end-to-end encrypted/);
        }

        const plain = await (await post('/api/token', { name: 'Host', room: 'plain-room' })).json();
        assert.deepEqual(features(plain), { e2ee: false, recording: true, streaming: true, captions: true });
        const late = await (await post('/api/token', { name: 'Guest', room: 'plain-room', e2ee: true })).json();
        assert.equal(late.e2ee, false);
        assert.equal(roomMeta(svc, 'plain-room').e2ee, undefined);
    });
});

test('POST /api/token validates input', async () => {
    assert.equal((await postToken({ name: 'Alex', room: 'bad room!' })).status, 400);
    assert.equal((await postToken({ name: '   ', room: 'ok' })).status, 400);
    const bad = await fetch(`${base}/api/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
    });
    assert.equal(bad.status, 400);
});

// Keep last: it exhausts the shared server's rate limit.
test('POST /api/token is rate limited', async () => {
    let last: Response | undefined;
    for (let i = 0; i < config.rateLimit.max + 1; i++) last = await postToken({ name: 'Rate', room: 'rl' });
    assert.equal(last?.status, 429);
});
