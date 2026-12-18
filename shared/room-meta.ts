// SPDX-License-Identifier: AGPL-3.0-only
// Room metadata is stored by the server in LiveKit and read by both server and client.
// Shape: { host: sha256(hostKey), claimedAt: epochMs, pw?: scryptHash, wr?: true (waiting room on),
//          hosts?: [identity] (after the host role was handed over: who holds it),
//          mod?: { [MODERATION_KEYS]: true } (moderation settings that are on),
//          rec?: { id, by: identity, at: epochMs } (someone is recording the meeting in their browser),
//          srec?: { id: egressId, at: epochMs } (the server records the meeting),
//          live?: { id?: egressId, at: epochMs, starting?: true } (the meeting is streamed live, or about to be),
//          spot?: { identity, type: SPOTLIGHT_TYPES } (a host put someone's camera or screen share in the spotlight
//                 for everyone),
//          wb?: true (a host opened the whiteboard for everyone),
//          web?: true (webinar mode: people who join are view-only attendees until a host brings them on stage),
//          e2ee?: true (end-to-end encrypted: set when the meeting starts, for its whole life; the key is only in
//                 the participants' links, so the server can't record, stream or caption it),
//          startedAt?: epochMs (when the meeting started), endsAt?: epochMs (MAX_MEETING_MINUTES: when it ends) }
import { isModerator, isOneOf } from './constants.ts';

// Moderation settings, all off by default. They never apply to hosts and co-hosts.
// joinMuted / joinCameraOff: people join with their microphone / camera off (they can turn it on themselves).
// screenShareHostsOnly: only hosts and co-hosts can share their screen (enforced by LiveKit permissions).
// chatOff: only hosts and co-hosts can send chat messages and files.
// privateChatOff: participants can send private messages only to hosts and co-hosts.
// annotateHostsOnly: only hosts and co-hosts can draw on a shared screen (everyone's app ignores the others).
// whiteboardHostsOnly: only hosts and co-hosts can draw on the whiteboard; the others can only look (everyone's app
// ignores their changes).
export const MODERATION_KEYS = Object.freeze([
    'joinMuted',
    'joinCameraOff',
    'micHostsOnly',
    'cameraHostsOnly',
    'screenShareHostsOnly',
    'chatOff',
    'privateChatOff',
    'annotateHostsOnly',
    'whiteboardHostsOnly',
] as const);
export type ModerationKey = (typeof MODERATION_KEYS)[number];
export type Moderation = Record<ModerationKey, boolean>;

// What a host can put in the spotlight for everyone: someone's camera or their screen share.
export const SPOTLIGHT_TYPES = Object.freeze(['camera', 'screen'] as const);
export type SpotlightType = (typeof SPOTLIGHT_TYPES)[number];

export interface ClientRecording {
    id: string;
    by: string;
    at: number;
}
export interface ServerRecording {
    id: string;
    at: number;
}
export interface LiveStream {
    id: string;
    at: number;
    starting: boolean;
}
export interface Spotlight {
    identity: string;
    type: SpotlightType;
}

// The metadata as the server writes it (see the shape above). It's read back from LiveKit, so the functions below
// check each part before using it.
export interface RoomMeta {
    host?: string;
    claimedAt?: number;
    pw?: string;
    wr?: true;
    hosts?: string[];
    mod?: Partial<Record<ModerationKey, true>>;
    rec?: Partial<ClientRecording>;
    srec?: Partial<ServerRecording>;
    live?: { id?: string; at?: number; starting?: true };
    spot?: Partial<Spotlight>;
    wb?: true;
    web?: true;
    e2ee?: true;
    startedAt?: number;
    endsAt?: number;
}

// Something with a role: the role attribute of a participant, or '' / undefined without one.
type RoleLike = string | null | undefined;

export function parseRoomMeta(raw: string | null | undefined): RoomMeta {
    try {
        const meta: unknown = JSON.parse(raw || '{}');
        return meta && typeof meta === 'object' ? meta : {};
    } catch {
        return {};
    }
}

export function isRoomLocked(meta: RoomMeta | null | undefined): boolean {
    return Boolean(meta?.pw);
}

export function isWaitingRoomOn(meta: RoomMeta | null | undefined): boolean {
    return meta?.wr === true;
}

// { [key]: boolean } for every MODERATION_KEYS entry.
export function moderationOf(meta: RoomMeta | null | undefined): Moderation {
    // Object.fromEntries can't know its keys are exactly MODERATION_KEYS.
    return Object.fromEntries(MODERATION_KEYS.map((key) => [key, meta?.mod?.[key] === true])) as Moderation;
}

// The settings that are on, as stored in room metadata (undefined when none are).
export function storedModeration(
    settings: Partial<Record<ModerationKey, unknown>> | null | undefined,
): RoomMeta['mod'] | undefined {
    const on = MODERATION_KEYS.filter((key) => settings?.[key] === true);
    return on.length ? Object.fromEntries(on.map((key) => [key, true])) : undefined;
}

// The in-browser recording in progress ({ id, by, at }), or null. It only counts while `by` is in the meeting:
// a recording browser that crashed or lost its connection can't clear it.
export function clientRecordingOf(meta: RoomMeta | null | undefined): ClientRecording | null {
    const rec = meta?.rec;
    if (!rec || typeof rec.by !== 'string' || !rec.by) return null;
    return { id: typeof rec.id === 'string' ? rec.id : '', by: rec.by, at: Number(rec.at) || 0 };
}

// The server recording in progress ({ id, at }), or null. LiveKit's room.isRecording is also true while the
// meeting is streamed live, so the apps tell the two apart with this and liveStreamOf.
export function serverRecordingOf(meta: RoomMeta | null | undefined): ServerRecording | null {
    const srec = meta?.srec;
    if (!srec || typeof srec.id !== 'string' || !srec.id) return null;
    return { id: srec.id, at: Number(srec.at) || 0 };
}

// The live stream ({ id, at, starting }), or null. `starting` while egress connects to the streaming platform:
// nobody watches yet, so there's no LIVE badge, but LiveKit may already report the room as recorded.
export function liveStreamOf(meta: RoomMeta | null | undefined): LiveStream | null {
    const live = meta?.live;
    if (!live || typeof live !== 'object') return null;
    return {
        id: typeof live.id === 'string' ? live.id : '',
        at: Number(live.at) || 0,
        starting: live.starting === true,
    };
}

// The spotlight for everyone ({ identity, type }), or null. Each app ignores it while that person (or their
// screen share) isn't in the meeting.
export function spotlightOf(meta: RoomMeta | null | undefined): Spotlight | null {
    const spot = meta?.spot;
    if (!spot || typeof spot.identity !== 'string' || !spot.identity || !isOneOf(SPOTLIGHT_TYPES, spot.type)) {
        return null;
    }
    return { identity: spot.identity, type: spot.type };
}

export function isWhiteboardOpen(meta: RoomMeta | null | undefined): boolean {
    return meta?.wb === true;
}

export function isWebinarOn(meta: RoomMeta | null | undefined): boolean {
    return meta?.web === true;
}

export function isE2eeOn(meta: RoomMeta | null | undefined): boolean {
    return meta?.e2ee === true;
}

// { startedAt, endsAt } in epoch ms; 0 when unknown / without a time limit.
export function meetingTimesOf(meta: RoomMeta | null | undefined): { startedAt: number; endsAt: number } {
    const time = (value: unknown) => (Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : 0);
    return { startedAt: time(meta?.startedAt), endsAt: time(meta?.endsAt) };
}

export const isMeetingOver = (meta: RoomMeta | null | undefined, now = Date.now()): boolean => {
    const { endsAt } = meetingTimesOf(meta);
    return endsAt > 0 && now >= endsAt;
};

export interface MediaPerms {
    mic: boolean;
    camera: boolean;
    screen: boolean;
}

export const NO_MEDIA_PERMS: MediaPerms = Object.freeze({ mic: false, camera: false, screen: false });

export function parseMediaPerms(value: string | null | undefined): MediaPerms {
    const s = String(value || '');
    return { mic: s.includes('m'), camera: s.includes('c'), screen: s.includes('s') };
}

export const formatMediaPerms = ({ mic, camera, screen }: MediaPerms): string =>
    `${mic ? 'm' : ''}${camera ? 'c' : ''}${screen ? 's' : ''}`;

export const canUseMic = (
    settings: Moderation,
    role: RoleLike,
    perms: MediaPerms = NO_MEDIA_PERMS,
    attendee = false,
): boolean => !attendee && (isModerator(role) || !settings.micHostsOnly || perms.mic);

export const canUseCamera = (
    settings: Moderation,
    role: RoleLike,
    perms: MediaPerms = NO_MEDIA_PERMS,
    attendee = false,
): boolean => !attendee && (isModerator(role) || !settings.cameraHostsOnly || perms.camera);

export const canShareScreen = (
    settings: Moderation,
    role: RoleLike,
    perms: MediaPerms = NO_MEDIA_PERMS,
    attendee = false,
): boolean => !attendee && (isModerator(role) || !settings.screenShareHostsOnly || perms.screen);

export const effectiveMedia = (
    settings: Moderation,
    role: RoleLike,
    perms: MediaPerms = NO_MEDIA_PERMS,
    attendee = false,
): MediaPerms => ({
    mic: canUseMic(settings, role, perms, attendee),
    camera: canUseCamera(settings, role, perms, attendee),
    screen: canShareScreen(settings, role, perms, attendee),
});

// Webinar attendees (`attendee`) only watch: they never draw on shared screens or the whiteboard.
export const canAnnotate = (settings: Moderation, role: RoleLike, attendee = false): boolean =>
    !attendee && (isModerator(role) || !settings.annotateHostsOnly);

export const canDrawOnWhiteboard = (settings: Moderation, role: RoleLike, attendee = false): boolean =>
    !attendee && (isModerator(role) || !settings.whiteboardHostsOnly);

// Whether a chat message (or file) from someone with `fromRole` is allowed. `toRole` is the recipient's role
// for a private message, or undefined for a message to everyone.
export function canChat(settings: Moderation, fromRole: RoleLike, toRole?: RoleLike): boolean {
    if (isModerator(fromRole)) return true;
    if (settings.chatOff) return false;
    return toRole === undefined || !settings.privateChatOff || isModerator(toRole);
}
