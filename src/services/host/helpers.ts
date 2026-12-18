// SPDX-License-Identifier: AGPL-3.0-only
// What the host services (this folder) share. Each service covers one area of what hosts and co-hosts do in a
// meeting; routes/host/ checks who may.
import { ATTENDEE_ATTRIBUTE, HOST_TOPIC, ROLE_ATTRIBUTE } from '../../../shared/constants.ts';
import { effectiveMedia, parseMediaPerms } from '../../../shared/room-meta.ts';
import { isNotFound } from '../../errors.ts';
import type { HostMessageType } from '../../../shared/constants.ts';
import type { HostMessage } from '../../../shared/protocol.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomSettings } from '../room-settings.ts';

// Someone in a meeting, as far as their role attributes go.
export interface WithAttributes {
    attributes?: Readonly<Record<string, string>>;
}

// The host messages that carry nothing but their type.
export type PlainHostMessageType = {
    [T in HostMessageType]: keyof Extract<HostMessage, { type: T }> extends 'type' ? T : never;
}[HostMessageType];

export const roleOf = (participant: WithAttributes): string => participant.attributes?.[ROLE_ATTRIBUTE] || '';
export const isAttendee = (participant: WithAttributes): boolean =>
    Boolean(participant.attributes?.[ATTENDEE_ATTRIBUTE]);

// Skips people who left mid-way.
export const ignoreNotFound = (err: unknown): void => {
    if (!isNotFound(err)) throw err;
};

// Runs `fn` for each of `items` at once. People who left mid-way are skipped rather than failing the whole
// request; any other failure is thrown. Returns how many succeeded.
export async function forEachPresent<T>(items: readonly T[], fn: (item: T) => Promise<unknown>): Promise<number> {
    const results = await Promise.allSettled(items.map(fn));
    const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected' && !isNotFound(r.reason));
    if (failure) throw failure.reason;
    return results.filter((r) => r.status === 'fulfilled').length;
}

// After an egress started, `note()` records it in the room metadata, which is what tells everyone. If that fails,
// the egress is stopped rather than left recording or streaming without anyone knowing.
export async function noteOrStop(note: () => Promise<unknown>, stop: () => Promise<unknown>): Promise<void> {
    try {
        await note();
    } catch (err) {
        await stop().catch(() => {});
        throw err;
    }
}

// A host message (HOST_MESSAGES `type`) to one participant or a list of them.
export const notifier =
    (gateway: Pick<RoomGateway, 'notifyParticipant'>) =>
    (room: string, identity: string | string[], type: PlainHostMessageType): Promise<void> => {
        const message: HostMessage = { type };
        return gateway.notifyParticipant(room, identity, HOST_TOPIC, message);
    };

// While only hosts and co-hosts may share their screen, someone whose role changed gets (or loses) the right.
// Syncs a participant's LiveKit media publish permissions to the room's moderation settings, role, and individual grants.
export const mediaSync =
    ({
        gateway,
        roomSettings,
    }: {
        gateway: Pick<RoomGateway, 'setMediaPermissions'>;
        roomSettings: Pick<RoomSettings, 'getModeration'>;
    }) =>
    async (room: string, identity: string, role: string, permsRaw?: string): Promise<void> => {
        const settings = await roomSettings.getModeration(room);
        const media = effectiveMedia(settings, role, parseMediaPerms(permsRaw));
        await gateway.setMediaPermissions(room, identity, media).catch(ignoreNotFound);
    };
