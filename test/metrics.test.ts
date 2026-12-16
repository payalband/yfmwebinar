// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EgressStatus } from 'livekit-server-sdk';
import { createLivekitProbe } from '../src/services/metrics.ts';
import { config, fakeEgressClient, fakeRoomService, recordingConfig, streamingConfig, withApp } from './helpers.ts';
import type { FakeRoomService } from './helpers.ts';
import type { Config } from '../src/config/load.ts';

const metricsConfig = (base: Config = config, metrics: Partial<Config['metrics']> = {}): Config => ({
    ...base,
    metrics: { ...base.metrics, enabled: true, cacheMs: 0, ...metrics },
});

const down = (svc: FakeRoomService): FakeRoomService => {
    svc.listRooms = async () => {
        throw new Error('connect ECONNREFUSED');
    };
    return svc;
};

const sample = (text: string, name: string): string | undefined => text.match(new RegExp(`^${name} (\\S+)$`, 'm'))?.[1];

test('GET /readyz reports whether LiveKit is reachable', async () => {
    await withApp(
        { ...config, metrics: { ...config.metrics, cacheMs: 0 } },
        { roomService: fakeRoomService() },
        async (post, { base }) => {
            const res = await fetch(`${base}/readyz`);
            assert.equal(res.status, 200);
            assert.deepEqual(await res.json(), { status: 'ok', livekit: 'up' });
        },
    );
    await withApp(config, { roomService: down(fakeRoomService()) }, async (post, { base }) => {
        const res = await fetch(`${base}/readyz`);
        assert.equal(res.status, 503);
        assert.deepEqual(await res.json(), { status: 'unavailable', livekit: 'down' });
        assert.equal((await fetch(`${base}/healthz`)).status, 200);
    });
});

test('GET /metrics is off unless METRICS_ENABLED', async () => {
    await withApp(config, { roomService: fakeRoomService() }, async (post, { base }) => {
        const res = await fetch(`${base}/metrics`);
        assert.equal(res.status, 404);
        assert.doesNotMatch(await res.text(), /mirotalk_/);
    });
});

test('GET /metrics reports rooms, participants, egress jobs and process stats', async () => {
    const svc = fakeRoomService();
    const egress = fakeEgressClient();
    await withApp(
        metricsConfig(recordingConfig()),
        { roomService: svc, egressClient: egress },
        async (post, { base }) => {
            await svc.createRoom({ name: 'a' });
            await svc.createRoom({ name: 'b' });
            svc.join('a', 'alice');
            svc.join('a', 'bob');
            svc.join('b', 'carol');
            egress.egresses.push(
                { egressId: 'EG_1', roomName: 'a', status: EgressStatus.EGRESS_ACTIVE },
                { egressId: 'EG_2', roomName: 'b', status: EgressStatus.EGRESS_COMPLETE },
            );

            const res = await fetch(`${base}/metrics`);
            assert.equal(res.status, 200);
            assert.match(res.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4/);
            const text = await res.text();
            assert.equal(sample(text, 'mirotalk_livekit_up'), '1');
            assert.equal(sample(text, 'mirotalk_rooms'), '2');
            assert.equal(sample(text, 'mirotalk_participants'), '3');
            assert.equal(sample(text, 'mirotalk_egress_jobs\\{status="active"\\}'), '1');
            assert.equal(sample(text, 'mirotalk_egress_jobs\\{status="starting"\\}'), '0');
            assert.equal(sample(text, 'mirotalk_live_streams'), '0');
            assert.ok(sample(text, 'process_cpu_user_seconds_total'));
        },
    );
});

test('GET /metrics counts live streams, also with only live streaming on', async () => {
    const svc = fakeRoomService();
    const egress = fakeEgressClient();
    await withApp(
        metricsConfig(streamingConfig()),
        { roomService: svc, egressClient: egress },
        async (post, { base }) => {
            egress.egresses.push(
                { egressId: 'EG_1', roomName: 'a', status: EgressStatus.EGRESS_ACTIVE, streamResults: [{ url: 'x' }] },
                { egressId: 'EG_2', roomName: 'b', status: EgressStatus.EGRESS_ACTIVE },
            );
            const text = await (await fetch(`${base}/metrics`)).text();
            assert.equal(sample(text, 'mirotalk_egress_jobs\\{status="active"\\}'), '2');
            assert.equal(sample(text, 'mirotalk_live_streams'), '1');
        },
    );
});

test('GET /metrics leaves out counts while LiveKit is unreachable', async () => {
    await withApp(metricsConfig(), { roomService: down(fakeRoomService()) }, async (post, { base }) => {
        const text = await (await fetch(`${base}/metrics`)).text();
        assert.equal(sample(text, 'mirotalk_livekit_up'), '0');
        assert.equal(sample(text, 'mirotalk_rooms'), undefined);
        assert.equal(sample(text, 'mirotalk_participants'), undefined);
        assert.doesNotMatch(text, /mirotalk_egress_jobs/);
    });
});

test('GET /metrics requires METRICS_TOKEN when set', async () => {
    const appConfig = metricsConfig(config, { token: 'scrape-me' });
    await withApp(appConfig, { roomService: fakeRoomService() }, async (post, { base }) => {
        const get = (auth?: string) => fetch(`${base}/metrics`, auth ? { headers: { Authorization: auth } } : {});
        assert.equal((await get()).status, 401);
        assert.equal((await get('Bearer wrong')).status, 401);
        assert.equal((await get('Bearer scrape-me')).status, 200);
    });
});

test('LiveKit probe caches results and shares concurrent requests', async () => {
    const svc = fakeRoomService();
    let calls = 0;
    const listRooms = svc.listRooms.bind(svc);
    svc.listRooms = (...args: Parameters<typeof listRooms>) => {
        calls++;
        return listRooms(...args);
    };
    const probe = createLivekitProbe({ roomService: svc, cacheMs: 60_000 });
    await Promise.all([probe(), probe(), probe()]);
    await probe();
    assert.equal(calls, 1);
});

test('LiveKit probe times out a hanging LiveKit', async () => {
    const svc = fakeRoomService();
    svc.listRooms = () => new Promise(() => {});
    const probe = createLivekitProbe({ roomService: svc, cacheMs: 0, timeoutMs: 10 });
    assert.deepEqual(await probe(), { up: false });
});
