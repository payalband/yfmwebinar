// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EgressStatus, EncodingOptionsPreset } from 'livekit-server-sdk';
import {
    config,
    fakeEgressClient,
    fakeRoomService,
    fileOutput,
    recordingConfig,
    startServer,
    startedWith,
    withApp,
} from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

const postToken = (body: Record<string, unknown>) => server.post('/api/token', body);
const hostPost = (action: string, token: string, body: unknown = {}) => server.post(`/api/host/${action}`, body, token);

test('recording endpoints are disabled unless configured', async () => {
    const host = await (await postToken({ name: 'Host', room: 'no-rec' })).json();
    svc.connect(host);
    assert.equal(host.recording, false);
    const res = await hostPost('recording/start', host.token);
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /not enabled/);
});

test('host can start and stop a local recording', async () => {
    const egress = fakeEgressClient();
    await withApp(recordingConfig(), { roomService: svc, egressClient: egress }, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'rec-room' })).json();
        svc.connect(host);
        const guest = await (await post('/api/token', { name: 'Guest', room: 'rec-room' })).json();
        assert.equal(host.recording, true);

        svc.calls.length = 0;
        const broadcasts = () =>
            svc.calls
                .filter(([type, room, to]) => type === 'data' && room === 'rec-room' && to === '*')
                .map((c) => c[3]);
        assert.equal((await post('/api/host/recording/start', {}, guest.token)).status, 403);
        assert.equal((await post('/api/host/recording/stop', {}, host.token)).status, 409);

        const start = await post('/api/host/recording/start', {}, host.token);
        assert.equal(start.status, 200);
        assert.deepEqual(await start.json(), { ok: true, egressId: 'EG_0', active: true });
        const { output, opts } = startedWith(egress.egresses[0]);
        assert.equal(fileOutput(output).filepath, '/out/rec-room-{time}.mp4');
        assert.equal(fileOutput(output).output.case, undefined);
        assert.equal(opts.layout, 'grid');
        assert.equal(opts.encodingOptions, EncodingOptionsPreset.H264_720P_30);
        assert.deepEqual(broadcasts(), ['{"type":"recording","active":true}']);

        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 409);

        const stop = await post('/api/host/recording/stop', {}, host.token);
        assert.equal(stop.status, 200);
        assert.deepEqual(await stop.json(), {
            ok: true,
            stopped: 1,
            files: ['/out/rec-room-2026-01-01T000000.mp4'],
            finalizing: false,
        });
        assert.deepEqual(broadcasts().at(-1), '{"type":"recording","active":false}');

        // A new recording may start while the previous file is still being finalized.
        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
    });
});

test('recordings upload to S3 when configured', async () => {
    const egress = fakeEgressClient();
    const s3 = {
        bucket: 'meetings',
        region: 'eu-west-1',
        endpoint: '',
        accessKey: 'AK',
        secret: 'SK',
        forcePathStyle: true,
    };
    await withApp(recordingConfig({ s3 }), { roomService: svc, egressClient: egress }, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 's3-room' })).json();
        svc.connect(host);
        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
        const file = fileOutput(startedWith(egress.egresses[0]).output);
        assert.equal(file.filepath, 's3-room-{time}.mp4');
        assert.equal(file.output.case, 's3');
        assert.equal(file.output.case === 's3' ? file.output.value.bucket : undefined, 'meetings');
        assert.equal(file.output.case === 's3' ? file.output.value.forcePathStyle : undefined, true);
    });
});

test('recording start reports why the recorder failed', async () => {
    const egress = fakeEgressClient({
        startStatus: EgressStatus.EGRESS_ABORTED,
        startError: 'Start signal not received',
    });
    await withApp(recordingConfig(), { roomService: svc, egressClient: egress }, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'rec-fail' })).json();
        svc.connect(host);
        const res = await post('/api/host/recording/start', {}, host.token);
        assert.equal(res.status, 502);
        assert.match((await res.json()).error, /could not connect to the meeting media/);
        // The failed egress doesn't block a retry.
        assert.equal((await post('/api/host/recording/stop', {}, host.token)).status, 409);
    });
});

test('recording reports an unavailable egress service', async () => {
    const egress = fakeEgressClient();
    egress.failWith = new Error('no response from egress service');
    await withApp(recordingConfig(), { roomService: svc, egressClient: egress }, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'rec-down' })).json();
        svc.connect(host);
        const res = await post('/api/host/recording/start', {}, host.token);
        assert.equal(res.status, 503);
        assert.match((await res.json()).error, /recording service is unavailable/);
    });
});

test('recording quality picks the encoding preset and file format', async () => {
    const cases: [string, { encodingOptions?: EncodingOptionsPreset; audioOnly?: boolean; ext: string }][] = [
        ['1080p', { encodingOptions: EncodingOptionsPreset.H264_1080P_30, ext: 'mp4' }],
        ['audio', { audioOnly: true, ext: 'ogg' }],
    ];
    for (const [quality, expected] of cases) {
        const egress = fakeEgressClient();
        await withApp(recordingConfig({ quality }), { roomService: svc, egressClient: egress }, async (post) => {
            const host = await (await post('/api/token', { name: 'Host', room: `rec-${quality}` })).json();
            svc.connect(host);
            assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
            const { output, opts } = startedWith(egress.egresses[0]);
            assert.ok(fileOutput(output).filepath.endsWith(`.${expected.ext}`), quality);
            if (expected.encodingOptions !== undefined) assert.equal(opts.encodingOptions, expected.encodingOptions);
            if (expected.audioOnly) assert.equal(opts.audioOnly, true);
        });
    }
});
