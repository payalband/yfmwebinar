// SPDX-License-Identifier: AGPL-3.0-only
// The Redis store's side of the shared state with a fake client: the commands it sends and how it reads their
// replies, its reconnect policy and what it logs. test/scaling.test.ts runs it against a real Redis (TEST_REDIS_URL).
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectRedisKv } from '../src/services/redis-kv.ts';
import type { RedisClient, RedisClientOptions } from '../src/services/redis-kv.ts';
import type { Logger } from '../src/logger.ts';

function fakeRedis(reply: (args: string[]) => unknown = () => null) {
    const sent: string[][] = [];
    const events = new EventEmitter();
    const calls = { close: 0, destroy: 0 };
    let options: RedisClientOptions | undefined;
    let closeFails = false;
    const client: RedisClient = {
        on(event: 'ready' | 'error', listener: (() => void) | ((err: Error) => void)) {
            events.on(event, listener);
            return client;
        },
        connect: () => {
            events.emit('ready');
            return Promise.resolve();
        },
        sendCommand: (args) => {
            sent.push(args);
            return Promise.resolve(reply(args));
        },
        close: () => {
            calls.close++;
            return closeFails ? Promise.reject(new Error('closed')) : Promise.resolve();
        },
        destroy: () => calls.destroy++,
    };
    return {
        sent,
        calls,
        ready: () => events.emit('ready'),
        fail: (err: Error) => events.emit('error', err),
        failClose: () => (closeFails = true),
        options: () => options,
        createClient: (opts: RedisClientOptions) => {
            options = opts;
            return client;
        },
    };
}

function recordingLogger() {
    const lines: string[] = [];
    const log: Logger = {
        debug: () => {},
        info: (msg) => lines.push(`info ${msg}`),
        warn: (msg) => lines.push(`warn ${msg}`),
        error: (msg) => lines.push(`error ${msg}`),
    };
    return { log, lines };
}

test('every key gets the prefix and each command its Redis arguments', async () => {
    const redis = fakeRedis();
    const kv = await connectRedisKv({ url: 'redis://x', prefix: 'app:', createClient: redis.createClient });
    await kv.get('a');
    await kv.set('b', 'v');
    await kv.set('c', 'v', { px: 500, nx: true });
    await kv.del();
    await kv.del('d', 'e');
    await kv.pexpire('f', 100);
    await kv.decr('g');
    await kv.sadd('h', 'm');
    await kv.srem('h', 'm');
    await kv.smembers('h');
    await kv.scard('h');
    await kv.ping();
    assert.deepEqual(redis.sent, [
        ['GET', 'app:a'],
        ['SET', 'app:b', 'v'],
        ['SET', 'app:c', 'v', 'PX', '500', 'NX'],
        ['DEL', 'app:d', 'app:e'],
        ['PEXPIRE', 'app:f', '100'],
        ['DECR', 'app:g'],
        ['SADD', 'app:h', 'm'],
        ['SREM', 'app:h', 'm'],
        ['SMEMBERS', 'app:h'],
        ['SCARD', 'app:h'],
        ['PING'],
    ]);
});

test('replies are read as the store promises', async () => {
    const replies: Record<string, unknown> = {
        GET: 'value',
        SET: 'OK',
        PEXPIRE: 1,
        DECR: '3',
        SMEMBERS: ['a', 1],
        SCARD: '2',
        EVAL: [4, 900],
    };
    const kv = await connectRedisKv({
        url: 'redis://x',
        createClient: fakeRedis((args) => replies[args[0] ?? '']).createClient,
    });
    assert.equal(await kv.get('k'), 'value');
    assert.equal(await kv.set('k', 'v'), true);
    assert.equal(await kv.pexpire('k', 1), true);
    assert.equal(await kv.decr('k'), 3);
    assert.deepEqual(await kv.smembers('k'), ['a', '1']);
    assert.equal(await kv.scard('k'), 2);
    assert.deepEqual(await kv.incrWindow('k', 1000), { count: 4, ttl: 900 });

    const empty = await connectRedisKv({ url: 'redis://x', createClient: fakeRedis(() => null).createClient });
    assert.equal(await empty.get('k'), null);
    assert.equal(await empty.set('k', 'v', { nx: true }), false);
    assert.equal(await empty.pexpire('k', 1), false);
    assert.deepEqual(await empty.smembers('k'), []);
    assert.deepEqual(await empty.incrWindow('k', 1000), { count: NaN, ttl: NaN });
});

test('compare-and-change commands run as scripts on the prefixed key', async () => {
    const redis = fakeRedis((args) => (args[0] === 'EVAL' ? 1 : null));
    const kv = await connectRedisKv({ url: 'redis://x', prefix: 'p:', createClient: redis.createClient });
    assert.equal(await kv.delIfEquals('lock', 'token'), true);
    assert.equal(await kv.pexpireIfEquals('lock', 'token', 300), true);
    await kv.incrWindow('rate', 60_000);
    assert.deepEqual(
        redis.sent.map(([cmd, , keys, key, ...args]) => [cmd, keys, key, ...args]),
        [
            ['EVAL', '1', 'p:lock', 'token'],
            ['EVAL', '1', 'p:lock', 'token', '300'],
            ['EVAL', '1', 'p:rate', '60000'],
        ],
    );
});

test('the first connection gives up after `connectAttempts`; later outages reconnect with a capped backoff', async () => {
    const redis = fakeRedis();
    await connectRedisKv({
        url: 'redis://x',
        connectAttempts: 3,
        connectTimeoutMs: 250,
        createClient: redis.createClient,
    });
    const options = redis.options();
    assert.ok(options);
    assert.equal(options.url, 'redis://x');
    assert.equal(options.disableOfflineQueue, true);
    assert.equal(options.socket.connectTimeout, 250);
    // Connected once (the fake's connect() is ready at once): it keeps trying, waiting longer each time.
    const retry = options.socket.reconnectStrategy;
    assert.deepEqual(
        [0, 1, 2, 10, 100].map((n) => retry(n, new Error('down'))),
        [100, 200, 400, 5_000, 5_000],
    );

    const neverReady = fakeRedis();
    const createClient = (opts: RedisClientOptions) => {
        const client = neverReady.createClient(opts);
        return { ...client, on: () => client, connect: () => Promise.resolve() };
    };
    await connectRedisKv({ url: 'redis://x', connectAttempts: 3, createClient });
    const firstRetry = neverReady.options()?.socket.reconnectStrategy;
    assert.equal(firstRetry?.(2, new Error('refused')), 400);
    const gaveUp = firstRetry?.(3, new Error('refused'));
    assert.ok(gaveUp instanceof Error);
    assert.equal(gaveUp.message, 'Could not connect to Redis: refused');
});

test('an outage is logged once, and so is reconnecting', async () => {
    const redis = fakeRedis();
    const { log, lines } = recordingLogger();
    await connectRedisKv({ url: 'redis://x', logger: log, createClient: redis.createClient });
    redis.fail(new Error('ECONNRESET'));
    redis.fail(new Error('ECONNREFUSED'));
    redis.ready();
    redis.ready();
    assert.deepEqual(lines, ['error Lost the connection to Redis', 'info Reconnected to Redis']);
});

test('close() falls back to destroying the connection', async () => {
    const redis = fakeRedis();
    const kv = await connectRedisKv({ url: 'redis://x', createClient: redis.createClient });
    await kv.close();
    assert.deepEqual(redis.calls, { close: 1, destroy: 0 });
    redis.failClose();
    await kv.close();
    assert.deepEqual(redis.calls, { close: 2, destroy: 1 });
});
