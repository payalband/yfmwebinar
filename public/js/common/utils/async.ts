// SPDX-License-Identifier: AGPL-3.0-only
// Timing and concurrency: rate limits, cancellable waits and guarding against double clicks.

export interface RateLimiter {
    // Whether one more event for `key` is allowed at `now` (and counts it if so).
    allow(key: string, now?: number): boolean;
    // How many keys are being tracked.
    readonly size: number;
    clear(): void;
}

// At most `max` events per key (e.g. data messages per sender) within any `windowMs`. Keys that have gone quiet
// are dropped, so people who left the meeting aren't kept in memory.
export function createRateLimiter(max: number, windowMs: number): RateLimiter {
    const recent = new Map<string, number[]>(); // key -> timestamps within the window
    return {
        allow(key, now = Date.now()) {
            // Never empty: a key's list is only stored right after a timestamp was added to it.
            for (const [k, times] of recent) if (now - times.at(-1)! >= windowMs) recent.delete(k);
            const times = (recent.get(key) || []).filter((t) => now - t < windowMs);
            if (times.length >= max) return false;
            times.push(now);
            recent.set(key, times);
            return true;
        },
        get size() {
            return recent.size;
        },
        clear: () => recent.clear(),
    };
}

// Resolves after `ms`, or rejects with the signal's reason as soon as `signal` is aborted.
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                const reason: unknown = signal.reason;
                reject(reason instanceof Error ? reason : new Error(String(reason)));
            },
            { once: true },
        );
    });
}

// `fn` as a listener that returns nothing, for event listeners and hooks that don't wait for a promise. `fn` handles
// its own errors; one it doesn't is reported as an unhandled rejection (the e2e tests fail on those).
export const fireAndForget =
    <A extends unknown[]>(fn: (...args: A) => unknown) =>
    (...args: A): void => {
        void fn(...args);
    };

const busy = new Set<string>();

// Runs `fn` unless a call with the same key is still in flight (prevents double clicks).
export async function guarded(key: string, fn: () => unknown): Promise<void> {
    if (busy.has(key)) return;
    busy.add(key);
    try {
        await fn();
    } finally {
        busy.delete(key);
    }
}
