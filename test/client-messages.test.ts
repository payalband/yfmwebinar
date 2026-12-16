// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOST_MESSAGES, HOST_TOPIC } from '../shared/constants.ts';
import { Encryption_Type, RemoteParticipant, Room } from 'livekit-client';
import type { HostMessage } from '../shared/protocol.ts';
import { createMessageRouter, onDataMessage, onHostMessage, routeDataMessage } from '../public/js/core/messages.ts';

// A real remote participant (LiveKit's needs a signal client: a new Room's one, never connected).
const participantNamed = (identity: string) =>
    new RemoteParticipant(new Room().engine.client, `PA_${identity}`, identity);

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test('data messages go to the handlers of their topic, with all of LiveKit arguments', () => {
    const calls: unknown[][] = [];
    const offA = onDataMessage('test.a', (...args) => calls.push(['a', ...args]));
    const offB = onDataMessage('test.b', (...args) => calls.push(['b', ...args]));
    const payload = encode({ x: 1 });
    const participant = participantNamed('p1');
    routeDataMessage(payload, participant, 0, 'test.a', Encryption_Type.GCM, 'p1');
    routeDataMessage(payload, participant, 0, 'test.unknown', Encryption_Type.GCM, 'p1');
    assert.deepEqual(calls, [['a', payload, participant, 0, 'test.a', Encryption_Type.GCM, 'p1']]);

    offA();
    routeDataMessage(payload, participant, 0, 'test.a');
    assert.equal(calls.length, 1);
    offB();
});

test('host messages from the server go to the handlers of their type; ones a participant sends are ignored', () => {
    const received: HostMessage[] = [];
    const off = onHostMessage(HOST_MESSAGES.MUTED, (msg) => received.push(msg));
    const msg = { type: HOST_MESSAGES.MUTED };
    routeDataMessage(encode(msg), undefined, 0, HOST_TOPIC);
    routeDataMessage(encode(msg), participantNamed('faker'), 0, HOST_TOPIC);
    routeDataMessage(encode({ type: HOST_MESSAGES.CAMERA_OFF }), undefined, 0, HOST_TOPIC);
    routeDataMessage(new TextEncoder().encode('not json'), undefined, 0, HOST_TOPIC);
    assert.deepEqual(received, [msg]);
    off();
});

test('a failing message handler is logged and does not stop the others', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const router = createMessageRouter('test');
    const calls: unknown[] = [];
    router.on('k', () => {
        throw new Error('boom');
    });
    router.on('k', () => Promise.reject(new Error('later')));
    router.on('k', (value) => calls.push(value));
    router.route('k', 1);
    assert.deepEqual(calls, [1]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
        errors.mock.calls.map((call) => call.arguments[0]),
        ['test "k" listener failed', 'test "k" listener failed'],
    );
});
