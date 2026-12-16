// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from '../public/js/core/lifecycle.ts';

interface TestHooks {
    onJoin(x?: number): unknown;
    onLeave(): unknown;
    onReset(): unknown;
}

test('lifecycle runs each hook in registration order, with its arguments, skipping features without it', () => {
    const lifecycle = createLifecycle<TestHooks>();
    const calls: string[] = [];
    lifecycle.register({ name: 'a', onJoin: (x) => calls.push(`a:${x}`), onLeave: () => calls.push('a:leave') });
    lifecycle.register({ name: 'b', onLeave: () => calls.push('b:leave') });
    lifecycle.register({ name: 'c', onJoin: (x) => calls.push(`c:${x}`) });
    lifecycle.run('onJoin', 1);
    lifecycle.run('onLeave');
    assert.deepEqual(calls, ['a:1', 'c:1', 'a:leave', 'b:leave']);
    assert.deepEqual(lifecycle.names('onLeave'), ['a', 'b']);
});

test('lifecycle isolates a failing hook and logs it', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const lifecycle = createLifecycle<TestHooks>();
    const calls: string[] = [];
    lifecycle.register({
        name: 'broken',
        onReset: () => {
            throw new Error('boom');
        },
    });
    lifecycle.register({ name: 'async', onReset: () => Promise.reject(new Error('later')) });
    lifecycle.register({ name: 'fine', onReset: () => calls.push('fine') });
    lifecycle.run('onReset');
    assert.deepEqual(calls, ['fine']);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
        errors.mock.calls.map((call) => call.arguments[0]),
        ['broken: onReset failed', 'async: onReset failed'],
    );
});

test('lifecycle unregisters features and requires a name', () => {
    const lifecycle = createLifecycle<TestHooks>();
    const calls: string[] = [];
    const unregister = lifecycle.register({ name: 'a', onJoin: () => calls.push('a') });
    unregister();
    unregister();
    lifecycle.run('onJoin');
    assert.deepEqual(calls, []);
    assert.throws(() => lifecycle.register({ name: '', onJoin() {} }), TypeError);
});
