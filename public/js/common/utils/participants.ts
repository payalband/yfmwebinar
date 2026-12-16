// SPDX-License-Identifier: AGPL-3.0-only
// Who is in the meeting: names, avatars, roles (set by the server as participant attributes) and the order of the
// People list. No DOM access (unit tested in Node).
import {
    ATTENDEE_ATTRIBUTE,
    AVATAR_ATTRIBUTE,
    HAND_ATTRIBUTE,
    ROLE_ATTRIBUTE,
    ROLES,
} from '../../../../shared/constants.ts';

// A LiveKit participant, as far as these helpers use it (common/ comes before the LiveKit adapter, so it describes
// the shape rather than naming LiveKit's class; real participants fit it).
export interface ParticipantLike {
    identity: string;
    name?: string;
    attributes?: Readonly<Record<string, string>>;
    isLocal?: boolean;
    isAgent?: boolean;
}

// A LiveKit room, as far as remotePeople uses it.
export interface RoomLike<P extends ParticipantLike = ParticipantLike> {
    remoteParticipants: ReadonlyMap<string, P>;
}

// LiveKit participants always have an identity, the fallback when they joined without a name.
export function displayName(p: ParticipantLike): string {
    return p.name || p.identity;
}

// A participant's role attribute (set by the server): 'host', 'cohost' or ''.
export const roleOf = (p: ParticipantLike | null | undefined): string => p?.attributes?.[ROLE_ATTRIBUTE] || '';

// When the participant raised their hand (ms since epoch, set by the server), or 0.
export const handRaisedAt = (p: ParticipantLike | null | undefined): number =>
    Number(p?.attributes?.[HAND_ATTRIBUTE]) || 0;

// A webinar attendee (set by the server): they watch and have no tile until a host brings them on stage.
export const isAttendee = (p: ParticipantLike | null | undefined): boolean =>
    Boolean(p?.attributes?.[ATTENDEE_ATTRIBUTE]);

// A signed-in host's picture (set by the server from their single sign-on), or '' to show their initials.
export function pictureOf(p: ParticipantLike | null | undefined): string {
    const picture = p?.attributes?.[AVATAR_ATTRIBUTE] || '';
    return picture.startsWith('https://') ? picture : '';
}

// The people in the meeting besides you: remote participants without agents (the captions agent).
export const remotePeople = <P extends ParticipantLike>(room: RoomLike<P> | null | undefined): P[] =>
    [...(room?.remoteParticipants.values() ?? [])].filter((p) => !p.isAgent);

const ROLE_RANK: Record<string, number> = { [ROLES.HOST]: 1, [ROLES.COHOST]: 2 };

// The People list's order: raised hands first, in the order they were raised; then you, the host, co-hosts,
// everyone else on stage and webinar attendees, each alphabetically.
export function compareParticipants(a: ParticipantLike, b: ParticipantLike): number {
    const handA = handRaisedAt(a) || Infinity;
    const handB = handRaisedAt(b) || Infinity;
    if (handA !== handB) return handA < handB ? -1 : 1;
    const rank = (p: ParticipantLike) => (p.isLocal ? 0 : ROLE_RANK[roleOf(p)] || (isAttendee(p) ? 4 : 3));
    return rank(a) - rank(b) || displayName(a).localeCompare(displayName(b));
}

export function initials(name: string): string {
    return (
        name
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((w) => Array.from(w)[0])
            .join('') || '?'
    );
}

export function colorFor(str: string): string {
    let h = 0;
    for (const ch of str) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
    return `hsl(${h} 55% 45%)`;
}
