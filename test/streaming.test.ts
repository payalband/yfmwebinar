// SPDX-License-Identifier: AGPL-3.0-only
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EgressStatus, EncodingOptionsPreset, StreamProtocol } from 'livekit-server-sdk';
import {
    at,
    config,
    fakeEgressClient,
    fakeLookup,
    fakeRoomService,
    recordingConfig,
    roomMeta,
    roomOf,
    startedWith,
    streamOutput,
    streamingConfig,
    withApp,
} from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';
import type { ListEgressOptions } from 'livekit-server-sdk';

let svc: FakeRoomService;
before(() => {
    svc = fakeRoomService();
});

const YOUTUBE = 'rtmp://a.rtmp.youtube.com/live2';
const meta = (room: string) => roomMeta(svc, room);

async function joinAsHost(post: TestServer['post'], room: string) {
    const host = await (await post('/api/token', { name: 'Host', room })).json();
    svc.connect(host);
    return host;
}

test('live streaming endpoints are disabled unless configured', async () => {
    await withApp(config, { roomService: svc }, async (post) => {
        const host = await joinAsHost(post, 'no-live');
        assert.equal(host.streaming, false);
        const res = await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, host.token);
        assert.equal(res.status, 503);
        assert.match((await res.json()).error, /Live streaming is not enabled/);
    });
});

test('a host streams the meeting live and ends it; the room metadata tells everyone', async () => {
    const egress = fakeEgressClient();
    await withApp(streamingConfig(), { roomService: svc, egressClient: egress, lookup: fakeLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-room');
        const guest = await (await post('/api/token', { name: 'Guest', room: 'live-room' })).json();
        assert.equal(host.streaming, true);
        assert.equal(host.recording, false);
        assert.equal((await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, guest.token)).status, 403);
        assert.equal((await post('/api/host/stream/stop', {}, host.token)).status, 409);

        const start = await post('/api/host/stream/start', { url: `${YOUTUBE}/`, key: ' abcd-1234 ' }, host.token);
        assert.equal(start.status, 200);
        assert.deepEqual(await start.json(), { ok: true, egressId: 'EG_0', active: true });
        const { output, opts } = startedWith(egress.egresses[0]);
        assert.equal(streamOutput(output).protocol, StreamProtocol.RTMP);
        assert.deepEqual(streamOutput(output).urls, [`${YOUTUBE}/abcd-1234`]);
        assert.equal(opts.layout, 'speaker');
        assert.equal(opts.encodingOptions, EncodingOptionsPreset.H264_720P_30);
        const { live } = meta('live-room');
        assert.equal(at(live, 'id'), 'EG_0');
        assert.equal(at(live, 'starting'), undefined);
        assert.ok(Number(at(live, 'at')) > 0);
        assert.doesNotMatch(roomOf(svc, 'live-room').metadata ?? '', /abcd-1234/);

        assert.equal((await post('/api/host/stream/start', { url: YOUTUBE, key: 'other' }, host.token)).status, 409);

        const stop = await post('/api/host/stream/stop', {}, host.token);
        assert.deepEqual(await stop.json(), { ok: true, stopped: 1 });
        assert.equal(meta('live-room').live, undefined);
        assert.equal((await post('/api/host/stream/stop', {}, host.token)).status, 409);
        assert.equal((await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, host.token)).status, 200);
    });
});

test('a LIVE badge left by a stream that ended unnoticed can be cleared', async () => {
    const egress = fakeEgressClient();
    await withApp(streamingConfig(), { roomService: svc, egressClient: egress, lookup: fakeLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-stale');
        await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, host.token);
        egress.egresses[0].status = EgressStatus.EGRESS_FAILED;
        assert.deepEqual(await (await post('/api/host/stream/stop', {}, host.token)).json(), { ok: true, stopped: 0 });
        assert.equal(meta('live-stale').live, undefined);
    });
});

test('server recording and live streaming run side by side', async () => {
    const egress = fakeEgressClient();
    const deps = { roomService: svc, egressClient: egress, lookup: fakeLookup };
    await withApp(streamingConfig({}, recordingConfig()), deps, async (post) => {
        const host = await joinAsHost(post, 'rec-live');
        assert.equal((await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, host.token)).status, 200);
        // The live stream isn't a recording.
        assert.equal((await post('/api/host/recording/stop', {}, host.token)).status, 409);
        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
        assert.equal(at(meta('rec-live'), 'srec', 'id'), 'EG_1');

        const stopped = await (await post('/api/host/recording/stop', {}, host.token)).json();
        assert.deepEqual(stopped.files, ['/out/rec-live-2026-01-01T000000.mp4']);
        assert.equal(meta('rec-live').srec, undefined);
        assert.equal(at(meta('rec-live'), 'live', 'id'), 'EG_0');
        assert.equal(egress.egresses[0].status, EgressStatus.EGRESS_ACTIVE);

        // Nor is a recording a live stream.
        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
        assert.deepEqual(await (await post('/api/host/stream/stop', {}, host.token)).json(), { ok: true, stopped: 1 });
        assert.equal(egress.egresses[2].status, EgressStatus.EGRESS_ACTIVE);
        assert.equal((await post('/api/host/stream/stop', {}, host.token)).status, 409);
    });
});

test('a live stream the platform refuses is reported and leaves no LIVE badge', async () => {
    const egress = fakeEgressClient({
        startStatus: EgressStatus.EGRESS_FAILED,
        startError: 'rtmp output failed: connection refused',
    });
    await withApp(streamingConfig(), { roomService: svc, egressClient: egress, lookup: fakeLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-fail');
        const res = await post('/api/host/stream/start', { url: YOUTUBE, key: 'wrong' }, host.token);
        assert.equal(res.status, 502);
        assert.match((await res.json()).error, /The live stream could not start: rtmp output failed/);
        assert.equal(meta('live-fail').live, undefined);
    });
});

test('a live stream that fails as soon as it is active is not left as LIVE', async () => {
    const egress = fakeEgressClient();
    // Egress reports the stream active, then the platform refuses it (before the server notes it).
    const list = egress.listEgress.bind(egress);
    egress.listEgress = async (options?: ListEgressOptions) => {
        const found = (await list(options)).map((e) => e.clone());
        if (options?.egressId) egress.egresses.forEach((e) => (e.status = EgressStatus.EGRESS_FAILED));
        return found;
    };
    await withApp(streamingConfig(), { roomService: svc, egressClient: egress, lookup: fakeLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-race');
        assert.equal((await post('/api/host/stream/start', { url: YOUTUBE, key: 'k' }, host.token)).status, 200);
        assert.equal(meta('live-race').live, undefined);
    });
});

test('live streams go only to public hosts, or to STREAMING_ALLOWED_HOSTS', async () => {
    const egress = fakeEgressClient();
    await withApp(streamingConfig(), { roomService: svc, egressClient: egress, lookup: fakeLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-hosts');
        const cases: [{ url: string; key: string }, number][] = [
            [{ url: 'https://a.rtmp.youtube.com/live2', key: 'k' }, 400],
            [{ url: 'rtmp://a.rtmp.youtube.com', key: '' }, 400],
            [{ url: YOUTUBE, key: 'with space' }, 400],
            [{ url: 'rtmp://user:pw@a.rtmp.youtube.com/live2', key: 'k' }, 400],
            [{ url: 'rtmp://127.0.0.1/live', key: 'k' }, 403],
            [{ url: 'rtmp://2130706433/live', key: 'k' }, 403],
            [{ url: 'rtmp://[::1]:1935/live', key: 'k' }, 403],
            [{ url: 'rtmp://198.18.0.1/live', key: 'k' }, 403],
            [{ url: 'rtmp://239.1.2.3/live', key: 'k' }, 403],
            [{ url: 'rtmp://[::ffff:10.0.0.1]/live', key: 'k' }, 403],
            [{ url: 'rtmp://[64:ff9b::a00:1]/live', key: 'k' }, 403],
            [{ url: 'rtmp://[2002:a00:1::1]/live', key: 'k' }, 403],
            [{ url: 'rtmp://localhost/live', key: 'k' }, 403],
            [{ url: 'rtmp://media.internal/live', key: 'k' }, 403],
            [{ url: 'rtmp://nowhere.invalid/live', key: 'k' }, 400],
        ];
        for (const [body, status] of cases) {
            assert.equal((await post('/api/host/stream/start', body, host.token)).status, status, body.url);
        }
        assert.equal(egress.egresses.length, 0);
        assert.equal(meta('live-hosts').live, undefined);
    });

    const allowed = streamingConfig({ allowedHosts: ['*.contribute.live-video.net', 'media.internal'] });
    const noLookup = async () => assert.fail('STREAMING_ALLOWED_HOSTS needs no DNS lookups');
    await withApp(allowed, { roomService: svc, egressClient: egress, lookup: noLookup }, async (post) => {
        const host = await joinAsHost(post, 'live-allowed');
        const start = (url: string) => post('/api/host/stream/start', { url, key: 'k' }, host.token);
        const notAllowed = await start(YOUTUBE);
        assert.equal(notAllowed.status, 403);
        assert.match((await notAllowed.json()).error, /a\.rtmp\.youtube\.com is not allowed/);
        assert.equal((await start('rtmp://media.internal/live')).status, 200);
        await post('/api/host/stream/stop', {}, host.token);
        assert.equal((await start('rtmps://sfo.contribute.live-video.net/app')).status, 200);
    });
});
