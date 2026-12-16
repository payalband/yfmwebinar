// SPDX-License-Identifier: AGPL-3.0-only
import { HOST_TOPIC } from '../../../shared/constants.ts';
import type { HostMessageType } from '../../../shared/constants.ts';
import type { HostMessage } from '../../../shared/protocol.ts';
import { parseHostMessage } from '../common/utils/messages.ts';
import { createEmitter } from '../common/utils/events.ts';
import type { Emitter, Listener } from '../common/utils/events.ts';
import type { DataListener } from '../infrastructure/livekit/index.ts';

export interface MessageRouter<Args extends unknown[]> {
    // Returns a function that unregisters `fn`.
    on(key: string, fn: Listener<Args>): () => void;
    route(key: string, ...args: Args): void;
}

// Messages handed to the features that registered for them, by key (a data topic, a host message type), so the
// module receiving them (room.ts) doesn't need to know those features. Handlers run in the order they registered.
// One failing must not keep the others from running, so its error is only logged.
export function createMessageRouter<Args extends unknown[]>(name: string): MessageRouter<Args> {
    const routes = new Map<string, Emitter<Args>>();

    function on(key: string, fn: Listener<Args>) {
        let emitter = routes.get(key);
        if (!emitter) routes.set(key, (emitter = createEmitter<Args>(`${name} "${key}"`)));
        return emitter.on(fn);
    }

    function route(key: string, ...args: Args) {
        routes.get(key)?.emit(...args);
    }

    return { on, route };
}

// LiveKit's RoomEvent.DataReceived arguments:
// (payload, participant, kind, topic, encryptionType, participantIdentity).
export type DataMessageArgs = Parameters<DataListener>;

// Data messages (LiveKit's RoomEvent.DataReceived), by topic. Handlers get LiveKit's arguments unchanged.
const dataMessages = createMessageRouter<DataMessageArgs>('data message');

export const onDataMessage = (topic: string, fn: Listener<DataMessageArgs>): (() => void) => dataMessages.on(topic, fn);

export const routeDataMessage: DataListener = (payload, participant, kind, topic, ...rest) => {
    if (topic !== undefined) dataMessages.route(topic, payload, participant, kind, topic, ...rest);
};

// Messages from the server on HOST_TOPIC (see HOST_MESSAGES), by type. Handlers get the parsed message. Only
// the server sends these, so one a participant sends is ignored (see parseHostMessage): nobody can fake "you
// were muted" or hide the REC badge.
const hostMessages = createMessageRouter<[HostMessage]>('host message');

// The host message of type `T`.
export type HostMessageOf<T extends HostMessageType> = Extract<HostMessage, { type: T }>;

export const onHostMessage = <T extends HostMessageType>(
    type: T,
    fn: (msg: HostMessageOf<T>) => unknown,
): (() => void) =>
    // Routed by `type`, so `fn` only ever gets messages of that type.
    hostMessages.on(type, fn as Listener<[HostMessage]>);

export const routeHostMessage: DataListener = (payload, participant, _kind, topic) => {
    const msg = parseHostMessage(payload, participant, topic);
    if (msg) hostMessages.route(msg.type, msg);
};

onDataMessage(HOST_TOPIC, routeHostMessage);
