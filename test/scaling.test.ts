// SPDX-License-Identifier: AGPL-3.0-only
// Horizontal scaling (SCALING_MODE=distributed): several app instances sharing their state. The scenarios run with
// a store shared in memory and, when TEST_REDIS_URL is set (e.g. redis://127.0.0.1:6379), with Redis too.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configWarnings, uploadStaging, validateConfig } from '../src/config.ts';
import { createApp } from '../src/app.ts';
import { connectRedisKv } from '../src/services/redis-kv.ts';
import { createKvLock, createMemoryKv, createSharedState } from '../src/services/shared-state.ts';
import { sleep } from '../src/util.ts';
import { config, fakeRoomService, startServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';
import type { Config } from '../src/config/load.ts';
import type { Kv } from '../src/services/shared-state.ts';
import type { TestContext } from 'node:test';

const scaling = (instanceId: string): Config['scaling'] => ({
    mode: 'distributed',
    distributed: true,
    redisUrl: 'redis://redis:6379',
    keyPrefix: 'mirotalk-lk:',
    instanceId,
});
const distributedConfig = (extra: Partial<Config> = {}): Config => ({ ...config, scaling: scaling('a'), ...extra });

const WEBM = 'video/webm;codecs=vp8,opus';
const tmpDirs: string[] = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const redisUrl = process.env.TEST_REDIS_URL;
const prefixes: string[] = [];
after(async () => {
    if (!redisUrl || !prefixes.length) return;
    const { createClient } = await import('redis');
    const client = await createClient({ url: redisUrl }).connect();
    for (const prefix of prefixes) {
        for await (const keys of client.scanIterator({ MATCH: `${prefix}*` })) if (keys.length) await client.del(keys);
    }
    await client.close();
});

// A store backend: each app instance connects to it, and they all share the same data.
interface Backend {
    name: string;
    skip?: string | false;
    cluster(): { connect(): Promise<Kv>; close(): Promise<unknown> };
}

// Each backend hands out one store per app instance, all sharing the same data.
const backends: Backend[] = [
    {
        name: 'shared memory',
        cluster: () => {
            const kv = createMemoryKv({ pruneMs: 0 });
            return { connect: async () => kv, close: async () => {} };
        },
    },
    {
        name: 'Redis',
        skip: !redisUrl && 'set TEST_REDIS_URL to run against Redis',
        cluster: () => {
            const prefix = `mirotalk-lk-test-${randomBytes(4).toString('hex')}:`;
            prefixes.push(prefix);
            const clients: Awaited<ReturnType<typeof connectRedisKv>>[] = [];
            return {
                connect: async () => {
                    const kv = await connectRedisKv({ url: redisUrl ?? '', prefix });
                    clients.push(kv);
                    return kv;
                },
                close: () => Promise.all(clients.map((kv) => kv.close())),
            };
        },
    },
];

// Two app instances sharing one LiveKit and one store, like replicas behind a load balancer.
async function twoInstances(t: TestContext, backend: Backend, appConfig: Config = distributedConfig()) {
    const svc = fakeRoomService();
    const cluster = backend.cluster();
    const start = async (instanceId: string) => {
        const state = createSharedState({ kv: await cluster.connect(), distributed: true, instanceId });
        return startServer({ ...appConfig, scaling: scaling(instanceId) }, { roomService: svc, state });
    };
    const a = await start('a');
    const b = await start('b');
    t.after(async () => {
        await Promise.all([a.close(), b.close()]);
        await cluster.close();
    });
    return { svc, a, b };
}

for (const backend of backends) {
    describe(`several app instances (${backend.name})`, { skip: backend.skip }, () => {
        test('only one of two people starting the same meeting at once becomes host', async (t) => {
            const { svc, a, b } = await twoInstances(t, backend);
            // A LiveKit that answers slowly, so both requests find the room empty unless one waits for the other.
            const listRooms = svc.listRooms.bind(svc);
            svc.listRooms = async (...args: Parameters<typeof listRooms>) => {
                const rooms = await listRooms(...args);
                await sleep(30);
                return rooms;
            };
            for (let i = 0; i < 5; i++) {
                const room = `race-${i}`;
                const joins = await Promise.all([
                    a.post('/api/token', { name: 'Ann', room }),
                    b.post('/api/token', { name: 'Bob', room }),
                ]);
                const hosts = (await Promise.all(joins.map((r) => r.json()))).filter((j) => j.isHost);
                assert.equal(hosts.length, 1, room);
            }
        });

        test('a guest waiting on one instance is let in by a host on another', async (t) => {
            const { svc, a, b } = await twoInstances(t, backend);
            const room = 'wr-cluster';
            const host = await (await a.post('/api/token', { name: 'Host', room, waitingRoom: true })).json();
            svc.join(room, host.identity, [], { role: 'host' }, 'Host');

            const { knock } = await (await b.post('/api/token', { name: 'Guest', room })).json();
            assert.deepEqual(await (await a.post('/api/knock', { knock })).json(), { status: 'waiting' });
            const listed = await a.request('GET', '/api/host/waiting', undefined, { token: host.token });
            const [waiting] = (await listed.json()).waiting;
            assert.equal(waiting.name, 'Guest');

            assert.equal((await b.post('/api/host/admit', { id: waiting.id }, host.token)).status, 200);
            // Admitting twice (e.g. two co-hosts at once on different instances) lets them in once.
            assert.equal((await a.post('/api/host/admit', { id: waiting.id }, host.token)).status, 404);
            const admitted = await (await a.post('/api/knock', { knock })).json();
            assert.equal(admitted.status, 'admitted');
            assert.ok(admitted.token);
            assert.equal((await b.post('/api/knock', { knock })).status, 404);
        });

        test('rate limits count requests on every instance', async (t) => {
            const { a, b } = await twoInstances(
                t,
                backend,
                distributedConfig({ rateLimit: { windowMs: 60_000, max: 2 } }),
            );
            // The room status limiter allows 4 × RATE_LIMIT_MAX.
            const statuses: number[] = [];
            for (let i = 0; i < 9; i++) statuses.push((await (i % 2 ? a : b).request('GET', '/api/rooms/x')).status);
            assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 429]);
        });

        test('an upload continues on whichever instance gets the next piece', async (t) => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirotalk-scale-'));
            tmpDirs.push(dir);
            const clientRecording = {
                ...config.clientRecording,
                enabled: true,
                uploads: true,
                dir,
                maxBytes: 1024 * 1024,
                // No limits, as when they're left out.
                maxUploads: Infinity,
                minFreeBytes: 0,
            };
            const { svc, a, b } = await twoInstances(t, backend, distributedConfig({ clientRecording }));
            const host = await (await a.post('/api/token', { name: 'Host', room: 'up-cluster' })).json();
            svc.connect(host);
            const start = await a.post(
                '/api/host/recording/client/start',
                { mode: 'stream', mimeType: WEBM },
                host.token,
            );
            const { upload } = await start.json();
            const put = (server: { base: string }, index: number, body: string) =>
                fetch(`${server.base}/api/recordings/${upload.id}/chunks/${index}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${upload.token}` },
                    body,
                });
            const finish = (server: TestServer) =>
                server.request('POST', `/api/recordings/${upload.id}/finish`, { chunks: 2 }, { token: upload.token });

            assert.equal((await put(a, 0, 'aaa')).status, 200);
            assert.equal((await put(b, 1, 'bbb')).status, 200);
            // A piece sent again to the other instance isn't written twice.
            assert.deepEqual(await (await put(a, 1, 'bbb')).json(), { ok: true, next: 2, bytes: 6 });
            const done = await (await finish(b)).json();
            assert.equal(fs.readFileSync(path.join(dir, done.file), 'utf8'), 'aaabbb');
            assert.deepEqual(await (await finish(a)).json(), done);
        });

        test('periodic checks run on one instance at a time', async () => {
            const cluster = backend.cluster();
            try {
                const states = await Promise.all(
                    ['a', 'b'].map(async (instanceId) =>
                        createSharedState({ kv: await cluster.connect(), distributed: true, instanceId }),
                    ),
                );
                const claims = await Promise.all(states.map((s) => s.claimTask('sweep', 60_000)));
                assert.deepEqual(claims.sort(), [false, true]);
            } finally {
                await cluster.close();
            }
        });

        test('locks are kept while held, released after, and expire when their holder is gone', async () => {
            const cluster = backend.cluster();
            try {
                const kv = await cluster.connect();
                // Separate lock objects stand for separate instances. The first holds its lock for three TTLs, so it's
                // kept only by renewing it; the TTL leaves timers room to run late on a busy machine.
                const [first, second] = [0, 1].map(() => createKvLock(kv, 'test', { ttlMs: 300 }));
                const order: string[] = [];
                const held = first('r', async () => {
                    await sleep(900);
                    order.push('first');
                });
                await sleep(20);
                await second('r', async () => order.push('second'));
                await held;
                assert.deepEqual(order, ['first', 'second']);

                await kv.set('lock:test:gone', 'crashed-instance', { px: 60 });
                const startedAt = Date.now();
                assert.equal(await second('gone', async () => 'got it'), 'got it');
                assert.ok(Date.now() - startedAt >= 40);

                await kv.set('lock:test:stuck', 'other', { px: 10_000 });
                const impatient = createKvLock(kv, 'test', { waitMs: 30 });
                await assert.rejects(
                    impatient('stuck', async () => {}),
                    /Timed out waiting for the lock/,
                );
            } finally {
                await cluster.close();
            }
        });
    });
}

test('a lock backs off with jitter on its own clock and gives up after waitMs', async () => {
    const kv = createMemoryKv({ pruneMs: 0 });
    await kv.set('lock:test:busy', 'other');
    let clock = 0;
    const waits: number[] = [];
    const lock = createKvLock(kv, 'test', {
        waitMs: 300,
        now: () => clock,
        random: () => 0.5,
        wait: async (ms) => {
            waits.push(ms);
            clock += ms;
        },
        newToken: () => 'mine',
    });
    await assert.rejects(
        lock('busy', async () => {}),
        /Timed out waiting for the lock lock:test:busy/,
    );
    assert.deepEqual(waits.slice(0, 6), [7.5, 15, 30, 60, 120, 150]);
    assert.ok(clock >= 300);

    await kv.del('lock:test:busy');
    assert.equal(await lock('busy', async () => kv.get('lock:test:busy')), 'mine');
    assert.equal(await kv.get('lock:test:busy'), null);
});

test('standalone stays in memory; distributed needs the shared state', () => {
    const state = createSharedState();
    assert.equal(state.distributed, false);
    assert.equal(state.rateLimitStore('token'), undefined);
    assert.throws(() => createApp(distributedConfig(), { roomService: fakeRoomService() }), /connectSharedState/);
});

test('/readyz reports Redis with several instances', async (t) => {
    let redisDown = false;
    const state = createSharedState({ kv: createMemoryKv({ pruneMs: 0 }), distributed: true });
    const server = await startServer(distributedConfig(), {
        roomService: fakeRoomService(),
        state: {
            ...state,
            ping: async () => {
                if (redisDown) throw new Error('ECONNREFUSED');
            },
        },
    });
    t.after(server.close);
    const ready = await fetch(`${server.base}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ok', livekit: 'up', redis: 'up' });
    redisDown = true;
    const down = await fetch(`${server.base}/readyz`);
    assert.equal(down.status, 503);
    assert.equal((await down.json()).redis, 'down');
});

test('scaling settings are checked', () => {
    const s3 = { bucket: 'meetings', region: '', endpoint: '', accessKey: '', secret: '', forcePathStyle: false };
    const recording = { ...config.recording, s3 };
    const uploads = {
        ...config.clientRecording,
        enabled: true,
        uploads: true,
        dir: '/data/recordings',
        maxBytes: 1,
    };
    assert.deepEqual(validateConfig(distributedConfig()), []);
    assert.deepEqual(validateConfig({ ...config, scaling: { ...scaling('a'), mode: 'cluster', distributed: false } }), [
        'SCALING_MODE must be one of: standalone, distributed',
    ]);
    assert.match(validateConfig({ ...config, scaling: { ...scaling('a'), redisUrl: '' } })[0], /^REDIS_URL must be/);
    assert.match(validateConfig({ ...config, scaling: { ...scaling('a'), keyPrefix: 'a b' } })[0], /REDIS_KEY_PREFIX/);
    const staging = (value: string, extra: Partial<Config> = {}): Config => ({
        ...config,
        clientRecording: { ...uploads, staging: value },
        ...extra,
    });
    assert.match(validateConfig(staging('nfs'))[0], /CLIENT_RECORDING_STAGING must be one of/);
    assert.deepEqual(validateConfig(staging('s3')), ['CLIENT_RECORDING_STAGING=s3 needs S3_BUCKET']);

    // Pieces collect in S3 by default only when distributed with a bucket.
    assert.equal(uploadStaging(staging('auto')), 'disk');
    assert.equal(uploadStaging(staging('auto', { recording })), 'disk');
    assert.equal(uploadStaging(staging('auto', { recording, scaling: scaling('a') })), 's3');
    assert.equal(uploadStaging(staging('disk', { recording, scaling: scaling('a') })), 'disk');

    assert.match(configWarnings(staging('auto', { scaling: scaling('a') }))[0], /storage all of them share/);
    assert.deepEqual(configWarnings(staging('auto', { recording, scaling: scaling('a') })), []);
    const standalone = { ...scaling('a'), mode: 'standalone', distributed: false };
    assert.match(configWarnings({ ...config, scaling: standalone })[0], /REDIS_URL is set but SCALING_MODE/);
});
