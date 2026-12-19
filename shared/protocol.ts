// SPDX-License-Identifier: AGPL-3.0-only
// What participants send each other over LiveKit, beyond the topics in constants.ts: the options of the chat's
// text and file streams and the JSON payload of data messages such as reactions. Shared by the Node server and
// the browser client, so that what one side sends and the other parses can't drift apart.
import {
    CHAT_TOPIC,
    DM_FILE_TOPIC,
    DM_TOPIC,
    FILE_TOPIC,
    MEDIA_REQUEST_KINDS,
    REACTIONS,
    isOneOf,
} from './constants.ts';
import type { HOST_MESSAGES, MediaRequestKind, Reaction } from './constants.ts';

// The MIME type of a shared file that isn't a previewable image: opaque bytes, which can only be downloaded.
export const OPAQUE_FILE_TYPE = 'application/octet-stream';

// The kinds of LiveKit data streams: text, and bytes (files).
export type StreamKind = 'Text' | 'Byte';

// The chat's LiveKit streams: [kind, topic, isPrivate].
export const CHAT_STREAMS: readonly (readonly [StreamKind, string, boolean])[] = Object.freeze([
    Object.freeze(['Text', CHAT_TOPIC, false] as const),
    Object.freeze(['Text', DM_TOPIC, true] as const),
    Object.freeze(['Byte', FILE_TOPIC, false] as const),
    Object.freeze(['Byte', DM_FILE_TOPIC, true] as const),
]);

// Someone waiting in the waiting room, as hosts see them (`since`: when they asked, in ms).
export interface WaitingGuest {
    id: string;
    name: string;
    since: number;
}

// What the server sends on HOST_TOPIC (never participants), told apart by `type`.
export type HostMessage =
    | { type: typeof HOST_MESSAGES.MUTED }
    | { type: typeof HOST_MESSAGES.CAMERA_OFF }
    | { type: typeof HOST_MESSAGES.UNMUTE_REQUEST }
    | { type: typeof HOST_MESSAGES.CAMERA_ON_REQUEST }
    | { type: typeof HOST_MESSAGES.HAND_LOWERED }
    | { type: typeof HOST_MESSAGES.STOP_RECORDING }
    | { type: typeof HOST_MESSAGES.RECORDING; active: boolean }
    | { type: typeof HOST_MESSAGES.WAITING; waiting: WaitingGuest[] }
    | { type: typeof HOST_MESSAGES.STREAM_FAILED; error: string };

// The options of a chat text stream (LiveKit's sendText) and of a shared file (its sendFile).
export interface ChatTextOptions {
    topic: string;
    destinationIdentities?: string[];
}
export interface ChatFileOptions extends ChatTextOptions {
    mimeType: string;
}

// LiveKit sendText options for a chat message. `to` is the recipient's identity for a private message, or null
// for everyone; private messages are sent only to the recipient.
export function chatTextOptions(to: string | null | undefined): ChatTextOptions {
    return to ? { topic: DM_TOPIC, destinationIdentities: [to] } : { topic: CHAT_TOPIC };
}

// LiveKit sendFile options (without progress reporting) for a shared file of `mimeType`, like chatTextOptions.
export function chatFileOptions(mimeType: string | null | undefined, to?: string | null): ChatFileOptions {
    return {
        topic: to ? DM_FILE_TOPIC : FILE_TOPIC,
        mimeType: mimeType || OPAQUE_FILE_TYPE,
        ...(to ? { destinationIdentities: [to] } : {}),
    };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const encodeJson = (value: unknown): Uint8Array<ArrayBuffer> => encoder.encode(JSON.stringify(value));

// The JSON value of a data message's payload, or null when it isn't JSON.
export function decodeJson(payload: Uint8Array): unknown {
    try {
        return JSON.parse(decoder.decode(payload));
    } catch {
        return null;
    }
}

// A reaction on REACTION_TOPIC: { emoji }.
export const encodeReaction = (emoji: Reaction): Uint8Array<ArrayBuffer> => encodeJson({ emoji });

// The emoji of a reaction, or null unless it's one of REACTIONS.
export function decodeReaction(payload: Uint8Array): Reaction | null {
    const json = decodeJson(payload);
    const emoji = json && typeof json === 'object' && 'emoji' in json ? json.emoji : undefined;
    return isOneOf(REACTIONS, emoji) ? emoji : null;
}

// A participant's request to use a restricted media track, or a moderator's decline on PERMISSION_REQUEST_TOPIC.
export type MediaRequestMessage =
    { action: 'request'; kind: MediaRequestKind } | { action: 'deny'; kind: MediaRequestKind };

export const encodeMediaRequest = (action: 'request' | 'deny', kind: MediaRequestKind): Uint8Array<ArrayBuffer> =>
    encodeJson({ action, kind });

export function decodeMediaRequest(payload: Uint8Array): MediaRequestMessage | null {
    const json = decodeJson(payload);
    if (!json || typeof json !== 'object') return null;
    const action = 'action' in json ? json.action : undefined;
    const kind = 'kind' in json ? json.kind : undefined;
    if ((action !== 'request' && action !== 'deny') || !isOneOf(MEDIA_REQUEST_KINDS, kind)) return null;
    return { action, kind };
}
