// SPDX-License-Identifier: AGPL-3.0-only
// How whiteboard messages (see sync.ts) travel between the participants: small ones as LiveKit data
// messages, big ones (and whole boards) as text streams. Everything that arrives is rate limited per sender and
// checked before `onMessage(message, identity)` sees it. The room is injected (`getRoom()`), so there's no DOM or
// app state in here.
import { WHITEBOARD_STREAM_TOPIC, WHITEBOARD_TOPIC } from '../../../../shared/constants.ts';
import { createRateLimiter } from '../../common/utils.ts';
import {
    publishData,
    registerStreamHandler,
    sendText,
    unregisterStreamHandler,
} from '../../infrastructure/livekit/index.ts';
import type { Room, StreamHandler } from '../../infrastructure/livekit/index.ts';
import { MAX_DATA_BYTES, MAX_STREAM_CHARS, byteLength, createFailureStreak, parseWhiteboardMessage } from './sync.ts';
import type { SceneMessage, WhiteboardMessage } from './sync.ts';

// Per sender: data messages and text streams handled per second, and requests for the whole board answered, so
// nobody can flood the others.
export const WHITEBOARD_RATE_LIMITS = {
    data: { max: 60, windowMs: 1000 },
    streams: { max: 10, windowMs: 1000 },
    sceneRequests: { max: 3, windowMs: 10_000 },
};
// Sends that must fail in a row before you're told about it: one lost update on a flaky connection isn't worth it.
export const SEND_FAILURE_STREAK = 3;

const limiter = ({ max, windowMs }: { max: number; windowMs: number }) => createRateLimiter(max, windowMs);

// `isEnabled()` says whether messages are taken in at all; `onSendFailures()` is called once per streak of failed
// sends (reset by the next one that goes through).
export function createWhiteboardTransport({
    getRoom,
    isEnabled,
    onMessage,
    onSendFailures = () => {},
}: {
    getRoom(): Room | null;
    isEnabled(): boolean;
    onMessage(message: WhiteboardMessage, identity: string): void;
    onSendFailures?(): void;
}) {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const dataRate = limiter(WHITEBOARD_RATE_LIMITS.data);
    const streamRate = limiter(WHITEBOARD_RATE_LIMITS.streams);
    const requestRate = limiter(WHITEBOARD_RATE_LIMITS.sceneRequests);
    const failures = createFailureStreak({ threshold: SEND_FAILURE_STREAK, onStreak: onSendFailures });

    async function attempt(send: () => Promise<unknown>, what: string): Promise<void> {
        try {
            await send();
            failures.succeeded();
        } catch (err) {
            console.warn(`Could not send ${what}`, err);
            failures.failed();
        }
    }

    // Unreliable messages (pointers) may get lost anyway: they don't count as failures.
    async function publish(
        message: WhiteboardMessage,
        { reliable = true, to }: { reliable?: boolean; to?: string } = {},
    ): Promise<void> {
        const room = getRoom();
        if (!room) return;
        const text = JSON.stringify(message);
        const destinationIdentities = to ? [to] : undefined;
        const send = (): Promise<unknown> =>
            byteLength(text) <= MAX_DATA_BYTES
                ? publishData(room, encoder.encode(text), { reliable, topic: WHITEBOARD_TOPIC, destinationIdentities })
                : sendText(room, text, { topic: WHITEBOARD_STREAM_TOPIC, destinationIdentities });
        if (!reliable) {
            await send().catch(() => {});
            return;
        }
        return attempt(send, 'a whiteboard update');
    }

    // The whole board always goes as a text stream: it's usually too big for a data message.
    function sendScene(message: SceneMessage, to: string): Promise<void> {
        const room = getRoom();
        if (!room) return Promise.resolve();
        const send = () =>
            sendText(room, JSON.stringify(message), { topic: WHITEBOARD_STREAM_TOPIC, destinationIdentities: [to] });
        return attempt(send, 'the whiteboard');
    }

    // A LiveKit data message (RoomEvent.DataReceived). Whole boards only come as text streams.
    function receiveData(payload: Uint8Array, topic: string | undefined, identity: string | undefined): void {
        if (topic !== WHITEBOARD_TOPIC || !identity || !isEnabled() || !dataRate.allow(identity)) return;
        const message = parseWhiteboardMessage(decoder.decode(payload));
        if (message && message.type !== 'scene') onMessage(message, identity);
    }

    // Requests and pointers only come as data messages.
    const receiveStream: StreamHandler<'Text'> = async (reader, { identity }) => {
        if (!identity || !isEnabled() || !streamRate.allow(identity)) {
            await reader[Symbol.asyncIterator]().return?.();
            return;
        }
        try {
            let text = '';
            for await (const chunk of reader) {
                text += chunk;
                if (text.length > MAX_STREAM_CHARS) return;
            }
            const message = parseWhiteboardMessage(text);
            if (message && message.type !== 'request' && message.type !== 'pointer') onMessage(message, identity);
        } catch (err) {
            console.warn('Could not receive a whiteboard update', err);
        }
    };

    return {
        publish,
        sendScene,
        receiveData,
        // Whether to answer `identity`'s request for the whole board.
        allowSceneRequest: (identity: string): boolean => requestRate.allow(identity),
        register(room: Room): void {
            registerStreamHandler(room, 'Text', WHITEBOARD_STREAM_TOPIC, receiveStream);
        },
        unregister(room: Room): void {
            unregisterStreamHandler(room, 'Text', WHITEBOARD_STREAM_TOPIC);
        },
        reset(): void {
            dataRate.clear();
            streamRate.clear();
            requestRate.clear();
            failures.reset();
        },
    };
}
