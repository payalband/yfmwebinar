// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFinalCaption } from '../public/js/features/captions/transcript.ts';

test('only the first final per utterance enters the transcript, in final receipt order', () => {
    const lines = new Map<string, string>();
    const local = { identity: 'local', name: 'Zoë', isLocal: true };
    const remote = { identity: 'guest', name: '李' };
    const localCaption = { identity: local.identity, id: 'one', text: 'Grüße!', final: true };
    const remoteCaption = { identity: remote.identity, id: 'one', text: '你好！', final: true };

    assert.equal(appendFinalCaption(lines, 'agent', { ...localCaption, final: false }, local), false);
    assert.equal(lines.size, 0);
    assert.equal(appendFinalCaption(lines, 'agent', remoteCaption, remote), true);
    remote.name = 'New display name';
    assert.equal(appendFinalCaption(lines, 'agent', localCaption, local), true);
    assert.equal(appendFinalCaption(lines, 'agent', remoteCaption, remote), false);
    assert.equal(appendFinalCaption(lines, 'agent', { ...localCaption, final: false }, local), false);
    assert.deepEqual([...lines.values()], ['李: 你好！', 'Zoë: Grüße!']);
});

test('a restarted captioner can reuse an utterance ID, and unnamed speakers use their identity', () => {
    const lines = new Map<string, string>();
    const speaker = { identity: 'guest' };
    const caption = { identity: speaker.identity, id: 'one', text: 'Before the break', final: true };
    appendFinalCaption(lines, 'first-agent', caption, speaker);
    appendFinalCaption(lines, 'second-agent', { ...caption, text: 'After the break' }, speaker);
    assert.deepEqual([...lines.values()], ['guest: Before the break', 'guest: After the break']);
});
