// SPDX-License-Identifier: AGPL-3.0-only
// What participants send each other besides media: data messages (small, by topic) and text / file streams.
// `options` are LiveKit's: { topic, reliable, destinationIdentities } for data, its stream options for streams.
import type { StreamKind } from '../../../../shared/protocol.ts';
import type { ByteStreamHandler, DataPublishOptions, Room, SendTextOptions, TextStreamHandler } from './sdk.ts';

export const publishData = (room: Room, payload: Uint8Array<ArrayBuffer>, options: DataPublishOptions): Promise<void> =>
    room.localParticipant.publishData(payload, options);

export const sendText = (room: Room, text: string, options?: SendTextOptions) =>
    room.localParticipant.sendText(text, options);

export type SendFileOptions = Parameters<Room['localParticipant']['sendFile']>[1];

export const sendFile = (room: Room, file: File, options?: SendFileOptions) =>
    room.localParticipant.sendFile(file, options);

// A LiveKit stream handler that may be async: LiveKit doesn't wait for it, so it handles its own errors.
type MaybeAsync<H> = H extends (...args: infer A) => void ? (...args: A) => void | Promise<void> : never;

// The handler of a stream of `kind`.
export type StreamHandler<K extends StreamKind> = MaybeAsync<K extends 'Text' ? TextStreamHandler : ByteStreamHandler>;

// A topic has one handler at a time.
export function registerStreamHandler<K extends StreamKind>(
    room: Room,
    kind: K,
    topic: string,
    handler: StreamHandler<K>,
): void;
export function registerStreamHandler(
    room: Room,
    kind: StreamKind,
    topic: string,
    handler: StreamHandler<'Text'> | StreamHandler<'Byte'>,
): void {
    // The overload pairs `kind` with its handler.
    if (kind === 'Text') {
        const onText = handler as StreamHandler<'Text'>;
        room.registerTextStreamHandler(topic, (reader, info) => void onText(reader, info));
    } else {
        const onBytes = handler as StreamHandler<'Byte'>;
        room.registerByteStreamHandler(topic, (reader, info) => void onBytes(reader, info));
    }
}

export function unregisterStreamHandler(room: Room, kind: StreamKind, topic: string): void {
    if (kind === 'Text') room.unregisterTextStreamHandler?.(topic);
    else room.unregisterByteStreamHandler?.(topic);
}
