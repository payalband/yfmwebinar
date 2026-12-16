// SPDX-License-Identifier: AGPL-3.0-only
import { isPromiseLike } from '../common/utils/events.ts';

// The hooks of a lifecycle (an interface of methods), by name: what each one is called with. A hook's result is
// ignored (a promise's failure is logged).
export type Hooks<H> = { [K in keyof H]: (...args: never[]) => unknown };

// A feature's hook may return anything, a promise too: run() doesn't wait for it, but logs its failure.
type AnyResult<F> = F extends (...args: infer A) => unknown ? (...args: A) => unknown : never;

// The hooks a feature has, each optional.
export type FeatureHooks<H extends Hooks<H>> = { [K in keyof H]?: AnyResult<H[K]> };

// A feature taking part in a lifecycle: its name and the hooks it has.
export type LifecycleFeature<H extends Hooks<H>> = { name: string } & FeatureHooks<H>;

export interface Lifecycle<H extends Hooks<H>> {
    // Returns a function that unregisters the feature.
    register(feature: LifecycleFeature<H>): () => void;
    run<K extends keyof H & string>(hook: K, ...args: Parameters<H[K]>): void;
    // The names of the features that have `hook`, in the order run() calls them.
    names(hook: keyof H & string): string[];
}

// A registry of features that take part in a lifecycle (e.g. a meeting: joined, people coming and going, left).
// Each feature is `{ name, onSomething(...args) }`; `run('onSomething', ...args)` calls that hook of every feature
// that has it, in the order they were registered. A feature failing must not keep the others from running (a
// broken reset would otherwise leave the rest of the page in the meeting), so each hook's error is only logged.
export function createLifecycle<H extends Hooks<H>>(): Lifecycle<H> {
    const features: LifecycleFeature<H>[] = [];

    function register(feature: LifecycleFeature<H>) {
        if (!feature?.name) throw new TypeError('A lifecycle feature needs a name');
        features.push(feature);
        return () => {
            const index = features.indexOf(feature);
            if (index !== -1) features.splice(index, 1);
        };
    }

    function run<K extends keyof H & string>(hook: K, ...args: Parameters<H[K]>) {
        // A copy, so a hook that registers or unregisters a feature doesn't change this run.
        for (const feature of [...features]) {
            const fn: unknown = feature[hook];
            if (typeof fn !== 'function') continue;
            const fail = (err: unknown) => console.error(`${feature.name}: ${hook} failed`, err);
            try {
                const result: unknown = Reflect.apply(fn, undefined, args);
                if (isPromiseLike(result)) result.then(undefined, fail);
            } catch (err) {
                fail(err);
            }
        }
    }

    const names = (hook: keyof H & string) =>
        features.filter((feature) => typeof feature[hook] === 'function').map((f) => f.name);

    return { register, run, names };
}
