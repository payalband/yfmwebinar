// SPDX-License-Identifier: AGPL-3.0-only
// The state app instances share: per-room locks, rate limits, the waiting room, recording uploads in progress and
// which instance runs the periodic checks. Standalone (SCALING_MODE=standalone, the default) it all stays in this
// process, as it always has; distributed (SCALING_MODE=distributed) it lives in Redis (REDIS_URL), so any number of
// app instances can run behind a load balancer. See https://docs.mirotalk.com/mirotalk-lk/scaling/.
import { randomBytes } from 'node:crypto';
import { createLogger } from '../logger.ts';
import { createKeyedLock } from './rooms.ts';
import { sleep } from '../util.ts';
import type { KeyedLock } from './rooms.ts';
import type { Logger } from '../logger.ts';
import type { Config } from '../config.ts';
import type { IncrementResponse, Options as RateLimitOptions, Store as RateLimitStore } from 'express-rate-limit';

export interface KvSetOptions {
    // Time to live, in ms.
    px?: number;
    // Only if the key doesn't exist.
    nx?: boolean;
}

// The key-value store the shared state lives in (the port): in this process (createMemoryKv) or Redis
// (redis-kv.ts). Values are strings, or sets of strings.
export interface Kv {
    get(key: string): Promise<string | null>;
    // Returns whether it was set (with `nx`, only if the key didn't exist).
    set(key: string, value: string, options?: KvSetOptions): Promise<boolean>;
    del(...keys: string[]): Promise<void>;
    pexpire(key: string, px: number): Promise<boolean>;
    delIfEquals(key: string, value: string): Promise<boolean>;
    pexpireIfEquals(key: string, value: string, px: number): Promise<boolean>;
    incrWindow(key: string, px: number): Promise<{ count: number; ttl: number }>;
    decr(key: string): Promise<number>;
    sadd(key: string, member: string): Promise<void>;
    srem(key: string, member: string): Promise<void>;
    smembers(key: string): Promise<string[]>;
    scard(key: string): Promise<number>;
    ping(): Promise<void>;
    close(): Promise<void>;
}

interface MemoryEntry {
    value: string | Set<string>;
    // 0: never.
    expiresAt: number;
}

export interface KvLockOptions {
    ttlMs?: number;
    waitMs?: number;
    now?: () => number;
    random?: () => number;
    wait?: (ms: number) => Promise<void>;
    newToken?: () => string;
    logger?: Logger;
}

const defaultLog = createLogger('shared-state');
const newLockToken = () => randomBytes(12).toString('base64url');

// A key-value store with the few Redis commands the app needs (redis-kv.ts is the Redis one). Values are strings,
// or sets of strings; `px` is a time to live in milliseconds. This one keeps everything in this process.
export function createMemoryKv({ now = Date.now, pruneMs = 60_000 } = {}): Kv {
    const entries = new Map<string, MemoryEntry>();

    const entry = (key: string): MemoryEntry | null => {
        const e = entries.get(key);
        if (e?.expiresAt && e.expiresAt <= now()) {
            entries.delete(key);
            return null;
        }
        return e ?? null;
    };
    const setOf = (key: string): Set<string> | null => {
        const e = entry(key);
        return e?.value instanceof Set ? e.value : null;
    };
    const ttlOf = (e: MemoryEntry) => (e.expiresAt ? Math.max(0, e.expiresAt - now()) : -1);

    const timer = pruneMs > 0 ? setInterval(() => [...entries.keys()].forEach(entry), pruneMs) : null;
    timer?.unref();

    return {
        async get(key) {
            const e = entry(key);
            return typeof e?.value === 'string' ? e.value : null;
        },
        async set(key, value, { px, nx = false } = {}) {
            if (nx && entry(key)) return false;
            entries.set(key, { value: String(value), expiresAt: px ? now() + px : 0 });
            return true;
        },
        async del(...keys) {
            keys.forEach((key) => entries.delete(key));
        },
        async pexpire(key, px) {
            const e = entry(key);
            if (e) e.expiresAt = now() + px;
            return Boolean(e);
        },
        // For locks: only the holder (who knows `value`) releases or extends them.
        async delIfEquals(key, value) {
            if (entry(key)?.value !== value) return false;
            entries.delete(key);
            return true;
        },
        async pexpireIfEquals(key, value, px) {
            const e = entry(key);
            if (e?.value !== value) return false;
            e.expiresAt = now() + px;
            return true;
        },
        // A counter that starts a `px` window when it's first incremented. Returns { count, ttl }.
        async incrWindow(key, px) {
            const e = entry(key);
            if (!e) {
                entries.set(key, { value: '1', expiresAt: now() + px });
                return { count: 1, ttl: px };
            }
            e.value = String(Number(e.value) + 1);
            if (!e.expiresAt) e.expiresAt = now() + px;
            return { count: Number(e.value), ttl: ttlOf(e) };
        },
        async decr(key) {
            const e = entry(key);
            if (!e) {
                entries.set(key, { value: '-1', expiresAt: 0 });
                return -1;
            }
            e.value = String(Number(e.value) - 1);
            return Number(e.value);
        },
        async sadd(key, member) {
            let set = setOf(key);
            if (!set) {
                set = new Set<string>();
                entries.set(key, { value: set, expiresAt: 0 });
            }
            set.add(String(member));
        },
        async srem(key, member) {
            const set = setOf(key);
            set?.delete(String(member));
            if (set && !set.size) entries.delete(key);
        },
        // In the order they were added (Redis doesn't keep an order).
        async smembers(key) {
            return [...(setOf(key) ?? [])];
        },
        async scard(key) {
            return setOf(key)?.size ?? 0;
        },
        async ping() {},
        async close() {
            clearInterval(timer ?? undefined);
        },
    };
}

// A lock per key across every instance sharing `kv`. Waiters in this process queue up locally first, so only one
// of them at a time asks the store. The lock is extended while `fn` runs (stopping a recording can take a while)
// and expires after `ttlMs` if this instance dies holding it. An instance that stalls longer than that (or a store
// that lost the key) loses it while `fn` still runs: that is logged as an error, as another instance may then take
// it at the same time. The clock, randomness and waiting can be replaced (tests).
export function createKvLock(
    kv: Kv,
    namespace: string,
    {
        ttlMs = 15_000,
        waitMs = 120_000,
        now = Date.now,
        random = Math.random,
        wait = sleep,
        newToken = newLockToken,
        logger: log = defaultLog,
    }: KvLockOptions = {},
): KeyedLock {
    const local = createKeyedLock();

    async function acquire(lockKey: string, token: string) {
        const deadline = now() + waitMs;
        let delay = 5;
        while (!(await kv.set(lockKey, token, { px: ttlMs, nx: true }))) {
            if (now() >= deadline) throw new Error(`Timed out waiting for the lock ${lockKey}`);
            // Exponential backoff with jitter, so instances waiting for the same lock don't retry in step.
            await wait(delay + random() * delay);
            delay = Math.min(delay * 2, 100);
        }
    }

    return <T>(key: string, fn: () => Promise<T>): Promise<T> =>
        local(key, async () => {
            const lockKey = `lock:${namespace}:${key}`;
            const token = newToken();
            await acquire(lockKey, token);
            let held = true;
            const extend = async () => {
                try {
                    const extended = await kv.pexpireIfEquals(lockKey, token, ttlMs);
                    if (!extended && held) log.error('Lost a lock while holding it', { lock: lockKey });
                } catch (err) {
                    log.warn('Could not extend a lock', { lock: lockKey, error: err });
                }
            };
            const renew = setInterval(() => void extend(), Math.max(1, Math.floor(ttlMs / 3)));
            renew.unref();
            try {
                return await fn();
            } finally {
                held = false;
                clearInterval(renew);
                await kv
                    .delIfEquals(lockKey, token)
                    .catch((err: unknown) => log.warn('Could not release a lock', { lock: lockKey, error: err }));
            }
        });
}

// express-rate-limit store on `kv`, so a client's requests count the same on every instance.
export class KvRateLimitStore implements RateLimitStore {
    localKeys = false;
    kv: Kv;
    prefix: string;
    windowMs: number;

    constructor(kv: Kv, name: string) {
        this.kv = kv;
        this.prefix = `rl:${name}:`;
        this.windowMs = 60_000;
    }

    init(options: RateLimitOptions): void {
        this.windowMs = options.windowMs;
    }

    async increment(key: string): Promise<IncrementResponse> {
        const { count, ttl } = await this.kv.incrWindow(this.prefix + key, this.windowMs);
        return { totalHits: count, resetTime: new Date(Date.now() + (ttl >= 0 ? ttl : this.windowMs)) };
    }

    async decrement(key: string): Promise<void> {
        await this.kv.decr(this.prefix + key);
    }

    async resetKey(key: string): Promise<void> {
        await this.kv.del(this.prefix + key);
    }
}

// `distributed`: `kv` is shared by several app instances (Redis). Standalone, locks and rate limits stay exactly
// as they were in a single process (in-process locks, express-rate-limit's own memory store).
export interface SharedState {
    distributed: boolean;
    instanceId: string;
    kv: Kv;
    // `lock(namespace)(key, fn)` runs `fn` alone for `key` (within `namespace`).
    lock(namespace: string): KeyedLock;
    claimTask(name: string, everyMs: number): Promise<boolean>;
    rateLimitStore(name: string): KvRateLimitStore | undefined;
    ping(): Promise<void>;
    close(): Promise<void>;
}

export interface SharedStateOptions {
    kv?: Kv | null;
    distributed?: boolean;
    instanceId?: string;
    lockOptions?: KvLockOptions;
}

export function createSharedState({
    kv = null,
    distributed = false,
    instanceId = 'local',
    lockOptions,
}: SharedStateOptions = {}): SharedState {
    const store = kv ?? createMemoryKv();
    return {
        distributed,
        instanceId,
        kv: store,
        // `lock(key, fn)` runs `fn` alone for `key` (within `namespace`).
        lock: (namespace) => (distributed ? createKvLock(store, namespace, lockOptions) : createKeyedLock()),
        // Whether this instance runs the periodic task `name` now: always standalone; distributed, only one
        // instance does in each `everyMs`.
        claimTask: async (name, everyMs) =>
            !distributed || store.set(`task:${name}`, instanceId, { px: Math.max(1, everyMs - 500), nx: true }),
        // An express-rate-limit store for the limiter `name`; undefined (its default memory store) standalone.
        rateLimitStore: (name) => (distributed ? new KvRateLimitStore(store, name) : undefined),
        ping: () => store.ping(),
        close: () => store.close(),
    };
}

// Runs `task` every `everyMs` on one instance at a time (see claimTask), skipping a turn while the previous run
// still goes on. Returns the timer (unref'd).
export function everyOnce(
    state: Pick<SharedState, 'claimTask'>,
    name: string,
    everyMs: number,
    task: () => unknown,
    { logger: log = defaultLog }: { logger?: Logger } = {},
): NodeJS.Timeout {
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try {
            if (await state.claimTask(name, everyMs)) await task();
        } catch (err) {
            log.warn('Periodic check failed', { task: name, error: err });
        } finally {
            running = false;
        }
    };
    const timer = setInterval(() => void run(), everyMs);
    timer.unref();
    return timer;
}

// The shared state for `scaling` (config.scaling): Redis when distributed, which must answer before the app starts.
export async function connectSharedState(scaling: Config['scaling'] | undefined): Promise<SharedState> {
    if (!scaling?.distributed) return createSharedState();
    const { connectRedisKv } = await import('./redis-kv.ts');
    const kv = await connectRedisKv({ url: scaling.redisUrl, prefix: scaling.keyPrefix });
    return createSharedState({ kv, distributed: true, instanceId: scaling.instanceId });
}
