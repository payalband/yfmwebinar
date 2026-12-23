// SPDX-License-Identifier: AGPL-3.0-only
// The LiveKit side of the chat. Messages and files are LiveKit text / byte streams on their own topics; private
// ones are sent only to the recipient. Everything that arrives is checked here before the chat shows it: the
// host's moderation settings (see canChat), the message length and the file size and type.
// No DOM access (unit tested in Node).
import { FILE_MAX_BYTES } from '../../../../shared/constants.ts';
import { CHAT_STREAMS, OPAQUE_FILE_TYPE, chatFileOptions, chatTextOptions } from '../../../../shared/protocol.ts';
import { canChat } from '../../../../shared/room-meta.ts';
import { displayName, isPreviewableImage, roleOf, safeFileName } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import {
    registerStreamHandler,
    sendFile,
    sendText,
    unregisterStreamHandler,
} from '../../infrastructure/livekit/index.ts';
import type { ByteStreamHandler, Room, TextStreamHandler } from '../../infrastructure/livekit/index.ts';
import type { AppState } from '../../core/state.ts';
import type { ChatParty } from './model.ts';

// What is read of LiveKit's stream readers (TextStreamReader / ByteStreamReader have these).
export interface TextReader extends AsyncIterable<string> {
    info?: { timestamp: number };
    readAll(): Promise<string>;
}
export interface ByteReader extends AsyncIterable<Uint8Array> {
    info: { name: string; mimeType: string; timestamp: number; size?: number };
}
// Who sent a stream.
type SenderInfo = Parameters<TextStreamHandler>[1];
type TextHandler = (reader: TextReader, sender: SenderInfo) => Promise<void>;
type ByteHandler = (reader: ByteReader, sender: SenderInfo) => Promise<void>;

// What the receiver reads of the session: the room (to name senders), the moderation settings and your role.
export type ChatSession = Pick<AppState, 'moderation' | 'role'> & {
    room: { getParticipantByIdentity(identity: string): ParticipantLike | undefined } | null;
};

// A message that arrived and is allowed.
export interface ReceivedMessage extends ChatParty {
    text: string;
    ts: number;
    isPrivate: boolean;
}

// A file that arrived complete and is allowed: `file.name` is made safe and `file.type` is '' unless it's a
// previewable image.
export interface ReceivedFile extends ChatParty {
    file: { name: string; size: number; type: string };
    blob: Blob;
    ts: number;
    isPrivate: boolean;
}

// A chat stream's kind, topic and handler (see registerChatStreams).
export type ChatStreamHandler =
    | readonly [kind: 'Text', topic: string, handler: TextHandler]
    | readonly [kind: 'Byte', topic: string, handler: ByteHandler];

export const MAX_MESSAGE = 2000;

// Stops LiveKit from buffering a stream that is thrown away.
const discard = (reader: TextReader | ByteReader) => reader[Symbol.asyncIterator]().return?.();

// `session` is the client's session state, read as each stream arrives. `onMessage` and `onFile` get what's
// allowed and complete. Returns the stream handlers to register (see registerChatStreams).
export function createChatReceiver({
    session,
    onMessage,
    onFile,
}: {
    session: ChatSession;
    onMessage(message: ReceivedMessage): void;
    onFile(file: ReceivedFile): void;
}): ChatStreamHandler[] {
    const participant = (info: SenderInfo) => session.room?.getParticipantByIdentity(info.identity);

    function sender(info: SenderInfo): ChatParty {
        const p = participant(info);
        return { identity: info.identity, name: p ? displayName(p) : info.identity };
    }

    // Everyone's client applies the moderation settings to what it receives, so a message that isn't allowed
    // reaches nobody even if its sender ignores them.
    const allowedFrom = (info: SenderInfo, isPrivate: boolean): boolean =>
        canChat(session.moderation, roleOf(participant(info)), isPrivate ? session.role : undefined);

    const onTextStream =
        (isPrivate: boolean): TextHandler =>
        async (reader, info) => {
            if (!allowedFrom(info, isPrivate)) {
                await discard(reader);
                return;
            }
            try {
                const text = (await reader.readAll()).slice(0, MAX_MESSAGE);
                if (!text.trim()) return;
                onMessage({ ...sender(info), text, ts: reader.info?.timestamp || Date.now(), isPrivate });
            } catch (err) {
                console.warn('Failed to read chat message', err);
            }
        };

    const onFileStream =
        (isPrivate: boolean): ByteHandler =>
        async (reader, info) => {
            const meta = reader.info;
            if ((meta.size ?? 0) > FILE_MAX_BYTES || !allowedFrom(info, isPrivate)) {
                await discard(reader);
                return;
            }
            try {
                const chunks: Uint8Array<ArrayBuffer>[] = [];
                let size = 0;
                for await (const chunk of reader) {
                    size += chunk.byteLength;
                    // Senders that understate the size are cut off too.
                    if (size > FILE_MAX_BYTES) return;
                    // (LiveKit's chunks are on a plain ArrayBuffer; one on shared memory would be copied.)
                    chunks.push(
                        chunk.buffer instanceof ArrayBuffer
                            ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                            : new Uint8Array(chunk),
                    );
                }
                if (!size) return;
                const type = isPreviewableImage(meta.mimeType) ? meta.mimeType : '';
                // Anything that isn't a safe image is stored as opaque bytes, so it can only be downloaded.
                const blob = new Blob(chunks, { type: type || OPAQUE_FILE_TYPE });
                const file = { name: safeFileName(meta.name), size, type };
                onFile({ ...sender(info), file, blob, ts: meta.timestamp || Date.now(), isPrivate });
            } catch (err) {
                console.warn('Failed to receive file', err);
            }
        };

    return CHAT_STREAMS.map(([kind, topic, isPrivate]): ChatStreamHandler =>
        kind === 'Text' ? [kind, topic, onTextStream(isPrivate)] : [kind, topic, onFileStream(isPrivate)],
    );
}

export function registerChatStreams(room: Room, handlers: readonly ChatStreamHandler[]): void {
    for (const entry of handlers) {
        if (entry[0] === 'Text') registerStreamHandler(room, entry[0], entry[1], entry[2]);
        else registerStreamHandler(room, entry[0], entry[1], entry[2]);
    }
}

export function unregisterChatStreams(room: Room, handlers: readonly ChatStreamHandler[]): void {
    for (const [kind, topic] of handlers) unregisterStreamHandler(room, kind, topic);
}

// `to` is the recipient's identity for a private message, or null for everyone.
// Skips per-message deflate-raw compression so chat messages bypass the async CompressionStream / DecompressionStream
// pipeline and go straight out as a single inline packet on Data Streams v2 clients.
export function sendChatText(room: Room, text: string, to: string | null | undefined) {
    return sendText(room, text, { ...chatTextOptions(to), compress: false });
}

export function sendChatFile(
    room: Room,
    file: File,
    to: string | null | undefined,
    onProgress: (fraction: number) => void,
) {
    return sendFile(room, file, { ...chatFileOptions(file.type, to), onProgress });
}
