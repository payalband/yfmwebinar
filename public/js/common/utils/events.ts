// SPDX-License-Identifier: AGPL-3.0-only

export type Listener<Args extends unknown[]> = (...args: Args) => unknown;

export interface Emitter<Args extends unknown[] = []> {
    // Adds a listener; returns a function that removes it.
    on(fn: Listener<Args>): () => void;
    emit(...args: Args): void;
}

// Something others can follow (the language, the theme, the moderation settings...). `on(fn)` adds a listener and
// returns a function that removes it; `emit(...args)` calls every listener with `args`, in the order they were
// added. One failing must not keep the others from running, so its error is only logged (an async one too).
export function createEmitter<Args extends unknown[] = []>(name: string): Emitter<Args> {
    const listeners = new Set<Listener<Args>>();

    function on(fn: Listener<Args>) {
        listeners.add(fn);
        return () => {
            listeners.delete(fn);
        };
    }

    function emit(...args: Args) {
        // A copy, so a listener that adds or removes one doesn't change this run.
        for (const fn of [...listeners]) {
            const fail = (err: unknown) => console.error(`${name} listener failed`, err);
            try {
                const result = fn(...args);
                if (isPromiseLike(result)) result.then(undefined, fail);
            } catch (err) {
                fail(err);
            }
        }
    }

    return { on, emit };
}

// Whether a listener or hook returned a promise (it started async work), whose failure must be caught too.
export const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function';
