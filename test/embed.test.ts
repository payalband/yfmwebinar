// SPDX-License-Identifier: AGPL-3.0-only
// The Embed API's messages (public/js/features/embed/messages.ts): only known, complete commands get through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedParticipant, parseEmbedCommand } from '../public/js/features/embed/messages.ts';

test('a site may send the Embed API commands', () => {
    assert.deepEqual(parseEmbedCommand({ type: 'mirotalk:join' }), { type: 'mirotalk:join' });
    assert.deepEqual(parseEmbedCommand({ type: 'mirotalk:leave', extra: 1 }), { type: 'mirotalk:leave' });
    assert.deepEqual(parseEmbedCommand({ type: 'mirotalk:set-microphone', on: false }), {
        type: 'mirotalk:set-microphone',
        on: false,
    });
    assert.deepEqual(parseEmbedCommand({ type: 'mirotalk:set-camera', on: true }), {
        type: 'mirotalk:set-camera',
        on: true,
    });
});

test("anything else a page posts isn't a command", () => {
    for (const data of [
        null,
        'mirotalk:join',
        {},
        { type: 'mirotalk:left' },
        { type: 'mirotalk:set-microphone' },
        { type: 'mirotalk:set-camera', on: 'false' },
    ]) {
        assert.equal(parseEmbedCommand(data), null, JSON.stringify(data));
    }
});

test('people are described by their identity and name, the identity when they have none', () => {
    assert.deepEqual(embedParticipant({ identity: 'a1', name: 'Alex' }), { identity: 'a1', name: 'Alex' });
    assert.deepEqual(embedParticipant({ identity: 'a1', name: '' }), { identity: 'a1', name: 'a1' });
});
