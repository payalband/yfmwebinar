// SPDX-License-Identifier: AGPL-3.0-only
// The shared state's key-value store in Redis (see shared-state.ts for what it holds), for SCALING_MODE=distributed.
// The Redis client is only loaded then. Commands fail right away while Redis is unreachable (instead of piling up),
// and /readyz reports it, so a load balancer stops sending this instance traffic until Redis is back.
import { createLogger } from '../logger.ts';
import type { Logger } from '../logger.ts';
import type { Kv } from './shared-state.ts';
import { errorMessage } from '../util.ts';

// The parts of the `redis` package's client used here, so tests can pass a fake one (`createClient`).
export interface RedisClientOptions {
    url: string;
    disableOfflineQueue: boolean;
    socket: { connectTimeout: number; reconnectStrategy: (retries: number, cause: Error) => number | Error };
}
export interface RedisClient {
    on(event: 'ready', listener: () => void): unknown;
    on(event: 'error', listener: (err: Error) => void): unknown;
    connect(): Promise<unknown>;
    sendCommand(args: string[]): Promise<unknown>;
    close(): Promise<unknown>;
    destroy(): unknown;
}

export interface RedisKvOptions {
    url: string;
    prefix?: string;
    connectAttempts?: number;
    connectTimeoutMs?: number;
    logger?: Logger;
    createClient?: (options: RedisClientOptions) => RedisClient;
}

const createRedisClient = async (options: RedisClientOptions): Promise<RedisClient> =>
    (await import('redis')).createClient(options);

const DEL_IF_EQUALS = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
const PEXPIRE_IF_EQUALS = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
const INCR_WINDOW = `local n = redis.call('INCR', KEYS[1])
local t = redis.call('PTTL', KEYS[1])
if t < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) t = tonumber(ARGV[1]) end
return {n, t}`;

// `prefix` goes before every key, so several apps can share one Redis (e.g. with LiveKit's own keys).
// The first connection is tried `connectAttempts` times; after that, the client reconnects for as long as it takes.
export async function connectRedisKv({
    url,
    prefix = '',
    connectAttempts = 5,
    connectTimeoutMs = 5_000,
    logger: log = createLogger('redis'),
    createClient,
}: RedisKvOptions): Promise<Kv> {
    let connected = false;
    let up = false;
    const options: RedisClientOptions = {
        url,
        disableOfflineQueue: true,
        socket: {
            connectTimeout: connectTimeoutMs,
            reconnectStrategy: (retries, cause) => {
                if (!connected && retries >= connectAttempts) {
                    return new Error(`Could not connect to Redis: ${cause?.message || String(cause)}`);
                }
                return Math.min(100 * 2 ** retries, 5_000);
            },
        },
    };
    const client = createClient ? createClient(options) : await createRedisClient(options);
    client.on('ready', () => {
        if (connected && !up) log.info('Reconnected to Redis');
        connected = true;
        up = true;
    });
    client.on('error', (err) => {
        // Logged once per outage, not on every reconnect attempt.
        if (up) log.error('Lost the connection to Redis', { error: errorMessage(err) });
        up = false;
    });
    await client.connect();

    const k = (key: string) => `${prefix}${key}`;
    // Each command below knows what its reply is.
    const cmd = (args: (string | number)[]): Promise<unknown> => client.sendCommand(args.map(String));
    const evalScript = (script: string, key: string, ...args: (string | number)[]) =>
        cmd(['EVAL', script, 1, k(key), ...args]);

    return {
        get: async (key) => {
            const reply = await cmd(['GET', k(key)]);
            return typeof reply === 'string' ? reply : null;
        },
        async set(key, value, { px, nx = false } = {}) {
            const reply = await cmd(['SET', k(key), value, ...(px ? ['PX', px] : []), ...(nx ? ['NX'] : [])]);
            return reply === 'OK';
        },
        async del(...keys) {
            if (keys.length) await cmd(['DEL', ...keys.map(k)]);
        },
        pexpire: async (key, px) => (await cmd(['PEXPIRE', k(key), px])) === 1,
        delIfEquals: async (key, value) => (await evalScript(DEL_IF_EQUALS, key, value)) === 1,
        pexpireIfEquals: async (key, value, px) => (await evalScript(PEXPIRE_IF_EQUALS, key, value, px)) === 1,
        async incrWindow(key, px) {
            const reply: unknown = await evalScript(INCR_WINDOW, key, px);
            const [count, ttl] = Array.isArray(reply) ? Array.from<unknown>(reply) : [];
            return { count: Number(count), ttl: Number(ttl) };
        },
        decr: async (key) => Number(await cmd(['DECR', k(key)])),
        async sadd(key, member) {
            await cmd(['SADD', k(key), member]);
        },
        async srem(key, member) {
            await cmd(['SREM', k(key), member]);
        },
        smembers: async (key) => {
            const reply = await cmd(['SMEMBERS', k(key)]);
            return Array.isArray(reply) ? reply.map(String) : [];
        },
        scard: async (key) => Number(await cmd(['SCARD', k(key)])),
        async ping() {
            await cmd(['PING']);
        },
        async close() {
            await client.close().catch(() => client.destroy());
        },
    };
}
