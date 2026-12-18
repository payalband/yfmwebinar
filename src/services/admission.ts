// SPDX-License-Identifier: AGPL-3.0-only
// The rules for who may join a meeting and in which role, as plain functions of the room's metadata and the
// participants in it. room-access.ts does the I/O (LiveKit, the room's metadata store) around them.
import { ROLE_ATTRIBUTE, ROLES } from '../../shared/constants.ts';
import {
    clientRecordingOf,
    effectiveMedia,
    isE2eeOn,
    isWaitingRoomOn,
    isWebinarOn,
    meetingTimesOf,
    moderationOf,
    spotlightOf,
    storedModeration,
} from '../../shared/room-meta.ts';
import { hashHostKey, nameKey } from './rooms.ts';
import { isServiceParticipant } from './livekit/gateway.ts';
import type { MediaPerms, RoomMeta } from '../../shared/room-meta.ts';
import type { ParticipantInfo, Room } from './livekit/sdk.ts';

// A participant as LiveKit lists it, as far as the rules are concerned.
export type ParticipantLike = Pick<ParticipantInfo, 'identity' | 'name' | 'attributes' | 'kind'>;

// How someone may join a running meeting as a guest (see guestEntry).
export interface GuestEntry {
    media: MediaPerms;
    waiting?: true;
    attendee?: true;
}

export interface StartedMeetingOptions {
    active: boolean;
    hostKey: string;
    pwHash?: string;
    waitingRoom: boolean;
    webinar: boolean;
    moderation: RoomMeta['mod'] | undefined;
    e2ee: boolean;
    now: number;
    endsAt?: number;
}

// Roles are participant attributes, which participants can't change themselves. After the host role was
// handed over, only the people listed in `meta.hosts` are hosts: anyone else with the host attribute got it
// from a host token issued before the handover (e.g. the old host reconnecting with their join token).
export const isStaleHost = (meta: RoomMeta, participant: ParticipantLike): boolean =>
    participant.attributes?.[ROLE_ATTRIBUTE] === ROLES.HOST &&
    Array.isArray(meta.hosts) &&
    !meta.hosts.includes(participant.identity);

export const roleIn = (meta: RoomMeta, participant: ParticipantLike): string =>
    isStaleHost(meta, participant) ? '' : participant.attributes?.[ROLE_ATTRIBUTE] || '';

// Two people with the same display name in one meeting would be indistinguishable.
export const isNameTaken = (participants: readonly ParticipantLike[], name: string): boolean => {
    const key = nameKey(name);
    return participants.some((p) => p.name && nameKey(p.name) === key);
};

// Recorders, captions and other service participants don't take a seat.
export const isRoomFull = (
    room: Pick<Room, 'maxParticipants'> | null | undefined,
    participants: readonly ParticipantLike[],
): boolean => {
    const max = room?.maxParticipants ?? 0;
    return Boolean(max) && participants.filter((p) => !isServiceParticipant(p)).length >= max;
};

// The host's previous session (same browser tab) that is still listed, so it can be resumed.
export const previousHostSession = <P extends ParticipantLike>(
    participants: readonly P[],
    identity: string | undefined,
): P | null =>
    (identity && participants.find((p) => p.identity === identity && p.attributes?.[ROLE_ATTRIBUTE] === ROLES.HOST)) ||
    null;

// How a guest joins a running meeting. Signed-in hosts (`trusted`) skip the waiting room and join a webinar on stage.
export function guestEntry(meta: RoomMeta, { trusted }: { trusted: boolean }): GuestEntry {
    const waiting = isWaitingRoomOn(meta) && !trusted;
    const attendee = isWebinarOn(meta) && !trusted;
    return {
        media: effectiveMedia(moderationOf(meta), ''),
        ...(waiting ? { waiting: true as const } : {}),
        ...(attendee ? { attendee: true as const } : {}),
    };
}

// The metadata of a meeting a host starts, or takes over while it runs (`active`) when its host has left: a taken
// over meeting keeps its password (unless `pwHash` replaces it), settings, start and end time, a co-host's
// in-browser recording and the spotlight. `endsAt` is the end of a new meeting under MAX_MEETING_MINUTES.
// End-to-end encryption is only chosen by whoever starts the meeting: everyone in it already uses (or doesn't
// use) the key from their link.
export function startedMeetingMeta(
    meta: RoomMeta,
    { active, hostKey, pwHash, waitingRoom, webinar, moderation, e2ee, now, endsAt }: StartedMeetingOptions,
): RoomMeta {
    const pw = pwHash || (active ? meta.pw : undefined);
    const wr = waitingRoom || (active && isWaitingRoomOn(meta));
    const web = webinar || (active && isWebinarOn(meta));
    const encrypted = active ? isE2eeOn(meta) : e2ee;
    const mod = active && meta.mod ? storedModeration(meta.mod) : moderation;
    const rec = active ? clientRecordingOf(meta) : null;
    const spot = active ? spotlightOf(meta) : null;
    const times = meetingTimesOf(meta);
    const startedAt = (active && times.startedAt) || now;
    const ends = active ? times.endsAt : endsAt;
    return {
        host: hashHostKey(hostKey),
        claimedAt: now,
        startedAt,
        ...(ends ? { endsAt: ends } : {}),
        ...(pw ? { pw } : {}),
        ...(wr ? { wr: true as const } : {}),
        ...(web ? { web: true as const } : {}),
        ...(encrypted ? { e2ee: true as const } : {}),
        ...(mod ? { mod } : {}),
        ...(rec ? { rec } : {}),
        ...(spot ? { spot } : {}),
    };
}

// Whether a host token was issued for this meeting rather than an earlier one with the same name. `nbf` is in
// whole seconds and the meeting is claimed just before the host's token is issued.
export const isTokenForThisMeeting = (meta: RoomMeta, notBeforeSec: number | undefined): boolean =>
    notBeforeSec !== undefined && Boolean(notBeforeSec) && notBeforeSec * 1000 >= Number(meta.claimedAt) - 1000;
