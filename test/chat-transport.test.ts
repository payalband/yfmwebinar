// SPDX-License-Identifier: AGPL-3.0-only
// The chat's LiveKit side (public/js/features/chat/transport.ts): what arrives is checked before the chat shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_TOPIC, DM_FILE_TOPIC, DM_TOPIC, FILE_MAX_BYTES, FILE_TOPIC } from '../shared/constants.ts';
import { moderationOf } from '../shared/room-meta.ts';
import { MAX_MESSAGE, createChatReceiver, sendChatText } from '../public/js/features/chat/transport.ts';
import type { ChatSession, ReceivedFile, ReceivedMessage } from '../public/js/features/chat/transport.ts';
import type { Room } from '../public/js/infrastructure/livekit/index.ts';
import type { ParticipantLike } from '../public/js/common/utils.ts';
import type { Moderation } from '../shared/room-meta.ts';
import type { ConversationState, LastItem } from '../public/js/features/chat/model.ts';
import {
    chatFileOptions,
    chatTextOptions,
    decodeMediaRequest,
    decodeReaction,
    encodeMediaRequest,
    encodeReaction,
} from '../shared/protocol.ts';
import {
    GROUP_WINDOW_MS,
    PUBLIC,
    composerTarget,
    continuesGroup,
    noteMessage,
    privateChatItems,
    unreadCounts,
} from '../public/js/features/chat/model.ts';

const people: Record<string, ParticipantLike> = {
    host: { identity: 'host', name: 'Hana', attributes: { role: 'host' } },
    guest: { identity: 'guest', name: 'Gil', attributes: {} },
};

// What the chat was given: messages and files.
type Received = Partial<ReceivedMessage & ReceivedFile>;

function receiver({
    moderation = {},
    role = '',
}: { moderation?: Partial<Moderation>; role?: ChatSession['role'] } = {}) {
    const received: Received[] = [];
    const session: ChatSession = {
        room: { getParticipantByIdentity: (identity: string) => people[identity] },
        moderation: { ...moderationOf(null), ...moderation },
        role,
    };
    const handlers = createChatReceiver({
        session,
        onMessage: (msg) => received.push(msg),
        onFile: (msg) => received.push(msg),
    });
    const entryFor = (topic: string) => {
        const entry = handlers.find(([, t]) => t === topic);
        if (!entry) throw new Error(`no handler for ${topic}`);
        return entry;
    };
    const textHandler = (topic: string) => {
        const entry = entryFor(topic);
        if (entry[0] !== 'Text') throw new Error(`${topic} is not a text stream`);
        return entry[2];
    };
    const byteHandler = (topic: string) => {
        const entry = entryFor(topic);
        if (entry[0] !== 'Byte') throw new Error(`${topic} is not a byte stream`);
        return entry[2];
    };
    return { received, textHandler, byteHandler };
}

// LiveKit stream readers: `discarded` is set when the stream is thrown away unread.
function textReader(text: string, timestamp = 1000) {
    const reader = {
        info: { timestamp },
        discarded: false,
        readAll: async () => text,
        // Only thrown away here (read with readAll()).
        [Symbol.asyncIterator]: (): AsyncIterator<string> => ({
            next: async () => ({ done: true, value: undefined }),
            return: async () => {
                reader.discarded = true;
                return { done: true, value: undefined };
            },
        }),
    };
    return reader;
}

function byteReader(chunks: Uint8Array[], info: { size: number; name?: string; mimeType?: string }) {
    const reader = {
        info: { timestamp: 1000, name: '', mimeType: '', ...info },
        discarded: false,
        [Symbol.asyncIterator]: (): AsyncIterator<Uint8Array> => {
            let i = 0;
            return {
                next: async () => {
                    const value = chunks[i++];
                    return value ? { value, done: false } : { done: true, value: undefined };
                },
                return: async () => {
                    if (!i) reader.discarded = true;
                    return { done: true, value: undefined };
                },
            };
        },
    };
    return reader;
}

test('chat messages: trimmed to the maximum length, blank ones dropped, sender named', async () => {
    const { received, textHandler } = receiver();
    await textHandler(CHAT_TOPIC)(textReader('x'.repeat(MAX_MESSAGE + 10)), { identity: 'guest' });
    await textHandler(CHAT_TOPIC)(textReader('   '), { identity: 'guest' });
    await textHandler(DM_TOPIC)(textReader('psst'), { identity: 'stranger' });
    assert.equal(received.length, 2);
    assert.equal(received[0]?.text?.length, MAX_MESSAGE);
    assert.deepEqual(
        { ...received[0], text: '' },
        { identity: 'guest', name: 'Gil', text: '', ts: 1000, isPrivate: false },
    );
    // Someone who already left is shown by their identity.
    assert.deepEqual(received[1], { identity: 'stranger', name: 'stranger', text: 'psst', ts: 1000, isPrivate: true });
});

test('chat messages the moderation settings forbid are thrown away unread', async () => {
    const chatOff = receiver({ moderation: { chatOff: true } });
    const fromGuest = textReader('hi');
    await chatOff.textHandler(CHAT_TOPIC)(fromGuest, { identity: 'guest' });
    await chatOff.textHandler(CHAT_TOPIC)(textReader('hi all'), { identity: 'host' });
    assert.equal(fromGuest.discarded, true);
    assert.deepEqual(
        chatOff.received.map((m) => m.identity),
        ['host'],
    );

    // Private messages between participants are off; to a host they're fine.
    const privateOff = receiver({ moderation: { privateChatOff: true } });
    await privateOff.textHandler(DM_TOPIC)(textReader('to a guest'), { identity: 'guest' });
    const asHost = receiver({ moderation: { privateChatOff: true }, role: 'host' });
    await asHost.textHandler(DM_TOPIC)(textReader('to the host'), { identity: 'guest' });
    assert.equal(privateOff.received.length, 0);
    assert.equal(asHost.received.length, 1);
});

test('files: size limits, safe names, and only images keep their type', async () => {
    const { received, byteHandler } = receiver();
    const tooBig = byteReader([new Uint8Array(1)], { size: FILE_MAX_BYTES + 1, name: 'big.bin' });
    await byteHandler(FILE_TOPIC)(tooBig, { identity: 'guest' });
    assert.equal(tooBig.discarded, true);

    // A sender that understates the size is cut off once more than the limit arrives.
    const sneaky = [new Uint8Array(FILE_MAX_BYTES), new Uint8Array(1)];
    await byteHandler(FILE_TOPIC)(byteReader(sneaky, { size: 10, name: 'sneaky.bin' }), { identity: 'guest' });
    assert.equal(received.length, 0);

    const html = byteReader([new TextEncoder().encode('<script>')], {
        size: 8,
        name: '../x.html',
        mimeType: 'text/html',
    });
    await byteHandler(DM_FILE_TOPIC)(html, { identity: 'guest' });
    const png = byteReader([new Uint8Array(4)], { size: 4, name: 'photo.png', mimeType: 'image/png' });
    await byteHandler(FILE_TOPIC)(png, { identity: 'host' });

    assert.equal(received.length, 2);
    assert.deepEqual(received[0]?.file, { name: '_x.html', size: 8, type: '' });
    assert.equal(received[0]?.blob?.type, 'application/octet-stream');
    assert.equal(received[0]?.isPrivate, true);
    assert.deepEqual(received[1]?.file, { name: 'photo.png', size: 4, type: 'image/png' });
    assert.equal(received[1]?.blob?.type, 'image/png');
});

test('what goes over LiveKit keeps its wire format: chat stream options and reactions', () => {
    assert.deepEqual(chatTextOptions(null), { topic: CHAT_TOPIC });
    assert.deepEqual(chatTextOptions('bob'), { topic: DM_TOPIC, destinationIdentities: ['bob'] });
    assert.deepEqual(chatFileOptions('', null), { topic: FILE_TOPIC, mimeType: 'application/octet-stream' });
    assert.deepEqual(chatFileOptions('image/png', 'bob'), {
        topic: DM_FILE_TOPIC,
        mimeType: 'image/png',
        destinationIdentities: ['bob'],
    });
    assert.equal(new TextDecoder().decode(encodeReaction('👍')), '{"emoji":"👍"}');
    assert.equal(decodeReaction(encodeReaction('👍')), '👍');
    assert.equal(decodeReaction(new TextEncoder().encode('{"emoji":"💣"}')), null);
    assert.equal(decodeReaction(new TextEncoder().encode('not json')), null);
    assert.deepEqual(decodeMediaRequest(encodeMediaRequest('request', 'mic')), { action: 'request', kind: 'mic' });
    assert.deepEqual(decodeMediaRequest(encodeMediaRequest('deny', 'camera')), { action: 'deny', kind: 'camera' });
    assert.equal(decodeMediaRequest(new TextEncoder().encode('{"action":"allow","kind":"mic"}')), null);
    assert.equal(decodeMediaRequest(new TextEncoder().encode('{"action":"request","kind":"bogus"}')), null);
});

test('chat rules: grouping, unread counts and what the message box allows', () => {
    const last: LastItem = { type: 'msg', identity: 'ana', ts: 1000 };
    assert.equal(continuesGroup(last, { identity: 'ana', ts: 1000 + GROUP_WINDOW_MS - 1 }), true);
    assert.equal(continuesGroup(last, { identity: 'ana', ts: 1000 + GROUP_WINDOW_MS }), false);
    assert.equal(continuesGroup(last, { identity: 'bo', ts: 1001 }), false);
    assert.equal(continuesGroup({ type: 'event' }, { identity: 'ana', ts: 1001 }), false);

    const everyone: ConversationState = { key: PUBLIC, unread: 0, lastTs: 0, preview: null };
    const dm: ConversationState = { key: 'bo', unread: 0, lastTs: 0, preview: null };
    noteMessage(dm, { mine: false, ts: 5 }, 'hi\n  there', { visibleKey: PUBLIC });
    noteMessage(everyone, { mine: false, ts: 6 }, 'seen', { visibleKey: PUBLIC });
    noteMessage(everyone, { mine: true, ts: 7 }, 'mine', { visibleKey: 'bo' });
    assert.deepEqual(dm.preview, { mine: false, text: 'hi there', isFile: false });
    assert.deepEqual(unreadCounts([everyone, dm]), { publicUnread: 0, privateUnread: 1, total: 1 });

    assert.equal(composerTarget({ canWrite: true, to: null }), 'everyone');
    assert.equal(composerTarget({ canWrite: false, to: null }), 'off');
    assert.equal(composerTarget({ canWrite: true, to: { present: false, allowed: false } }), 'left');
    assert.equal(composerTarget({ canWrite: false, to: { present: true, allowed: true } }), 'private');
    assert.equal(composerTarget({ canWrite: true, to: { present: true, allowed: false } }), 'privateOff');
    assert.equal(composerTarget({ canWrite: false, to: { present: true, allowed: false } }), 'off');
});

test('the private chats list has everyone you may write to and everyone you already wrote with', () => {
    const items = privateChatItems(
        [
            { identity: 'ana', name: 'Ana', allowed: true },
            { identity: 'bo', name: 'Bo', allowed: false },
        ],
        [
            { identity: 'cy', name: 'Cy', present: false, lastTs: 9 },
            { identity: 'bo', name: 'Bo', present: true, lastTs: 0 },
        ],
    );
    assert.deepEqual(items, [
        { identity: 'ana', name: 'Ana', here: true, lastTs: 0 },
        { identity: 'cy', name: 'Cy', here: false, lastTs: 9 },
    ]);
});

test('sendChatText skips compression for low-latency delivery', async () => {
    const sent: [string, unknown][] = [];
    const room = {
        localParticipant: {
            sendText: (text: string, options: unknown) => {
                sent.push([text, options]);
                return Promise.resolve();
            },
        },
    } as unknown as Room; // minimal fake for sendChatText
    await sendChatText(room, 'hello', null);
    await sendChatText(room, 'psst', 'bob');
    assert.deepEqual(sent, [
        ['hello', { topic: CHAT_TOPIC, compress: false }],
        ['psst', { topic: DM_TOPIC, destinationIdentities: ['bob'], compress: false }],
    ]);
});
