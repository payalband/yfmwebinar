// SPDX-License-Identifier: AGPL-3.0-only
import { ERROR_CODES, ROLE_ATTRIBUTE, ROLES, isModerator } from '../../shared/constants.ts';
import { isE2eeOn, isMeetingOver, isRoomLocked, parseRoomMeta, storedModeration } from '../../shared/room-meta.ts';
import { HttpError, isNotFound } from '../errors.ts';
import { assertPassword } from '../validation.ts';
import { hashHostKey, hashPassword, isHostKey, isRoomActive, nameKey, newHostKey, verifyPassword } from './rooms.ts';
import { makeIdentity } from './livekit/tokens.ts';
import { createMemoryKv } from './shared-state.ts';
import type { Kv } from './shared-state.ts';
import {
    guestEntry,
    isNameTaken,
    isRoomFull,
    isStaleHost,
    isTokenForThisMeeting,
    previousHostSession,
    roleIn,
    startedMeetingMeta,
} from './admission.ts';
import type { ParticipantLike } from './admission.ts';
import { fieldOf } from '../util.ts';
import type { MediaPerms, RoomMeta } from '../../shared/room-meta.ts';
import { ALL_MEDIA_PERMS } from './livekit/gateway.ts';
import type { RoomGateway } from './livekit/gateway.ts';
import type { Room } from './livekit/sdk.ts';
import type { RoomMetaStore } from './room-meta-store.ts';
import type { MeetingLimit } from './meeting-limit.ts';

// What someone asks to join with (see POST /api/token).
export interface AdmitRequest {
    name: string;
    password?: string;
    hostKey?: string;
    // Their previous session's identity (resumed if it's the host's).
    identity?: string;
    canStart?: boolean;
    waitingRoom?: boolean;
    webinar?: boolean;
    moderation?: RoomMeta['mod'];
    e2ee?: boolean;
}

// How they may join: as host or guest, and what with.
export interface Admission {
    isHost: boolean;
    locked: boolean;
    // The meeting is end-to-end encrypted.
    e2ee: boolean;
    media?: MediaPerms;
    // The identity to join with: the resumed session's, or a new one (none while waiting).
    identity?: string;
    // A new meeting's host key.
    hostKey?: string;
    // The guest must be let in from the waiting room.
    waiting?: true;
    // Joins a webinar view-only.
    attendee?: true;
}

export interface RoomAccessOptions {
    gateway: Pick<
        RoomGateway,
        | 'listParticipants'
        | 'setParticipantAttributes'
        | 'getRoom'
        | 'getParticipant'
        | 'updateRoomMetadata'
        | 'createRoom'
    >;
    store: RoomMetaStore;
    // Where names are held for people still connecting (shared by every app instance, see shared-state.ts).
    kv?: Pick<Kv, 'get' | 'set'>;
    hostRequired?: boolean;
    meetingLimit?: Pick<MeetingLimit, 'enabled' | 'end' | 'endsAtFor'>;
    now?: () => number;
}

export const NOT_HOST = 'notHost';

// LiveKit lists people only once they have connected, so a name is held for whoever was just given a token for it,
// for this long: two people joining at once with the same name can't both get in.
export const NAME_HOLD_MS = 30_000;

// Who may join a meeting, and who is its host. Admitting someone runs as one step per room (`store.exclusive`,
// see room-meta-store.ts), so concurrent joins can't both claim the host role.
// With `hostRequired` (host sign-in enabled), guests may only join while a host is in the meeting.
// With the waiting room on, guests who pass every other check must be admitted by the host (`waiting: true`).
// With `meetingLimit` (MAX_MEETING_MINUTES), each new meeting gets an end time, and a meeting that's over is
// ended when someone asks to join it (the request then starts, or waits for, a new one).
// The rules themselves are in admission.ts; this does the lookups and changes around them.
export function createRoomAccess({
    gateway,
    store,
    kv = createMemoryKv(),
    hostRequired = false,
    meetingLimit,
    now = Date.now,
}: RoomAccessOptions) {
    async function participantsOf(roomName: string): Promise<ParticipantLike[]> {
        try {
            return await gateway.listParticipants(roomName);
        } catch (err) {
            if (fieldOf(err, 'status') === 404) return [];
            throw err;
        }
    }

    // A role that no longer counts is removed (best effort), so nobody's app shows it anymore.
    const clearRole = (roomName: string, identity: string) =>
        gateway.setParticipantAttributes(roomName, identity, { [ROLE_ATTRIBUTE]: '' }).catch(() => {});

    // By default a co-host counts too: they keep the meeting open for guests.
    async function hostPresent(roomName: string, meta: RoomMeta, { hostsOnly = false } = {}): Promise<boolean> {
        const participants = await participantsOf(roomName);
        for (const p of participants.filter((p) => isStaleHost(meta, p))) void clearRole(roomName, p.identity);
        const roles = participants.map((p) => roleIn(meta, p));
        return roles.some((role) => (hostsOnly ? role === ROLES.HOST : isModerator(role)));
    }

    const nameHoldKey = (roomName: string, name: string) => `name-hold:${roomName}:${nameKey(name)}`;

    // Someone given a token for `name` who isn't listed yet (still connecting). `own` is the requester's previous
    // identity: their own hold (a refresh or a retry while connecting) doesn't count. Once the holder is listed,
    // isNameTaken covers them.
    async function isNameHeld(
        roomName: string,
        name: string,
        participants: ParticipantLike[],
        own: string | undefined,
    ): Promise<boolean> {
        const holder = await kv.get(nameHoldKey(roomName, name));
        return Boolean(holder) && holder !== own && !participants.some((p) => p.identity === holder);
    }

    // A name already in use, or held for someone still connecting, is refused for hosts and guests alike.
    // `participants` skips the check against a session that is being resumed, `own` is the requester's previous
    // identity (see isNameHeld).
    async function assertNameAvailable(
        roomName: string,
        name: string,
        participants: ParticipantLike[],
        own: string | undefined,
    ): Promise<void> {
        if (isNameTaken(participants, name) || (await isNameHeld(roomName, name, participants, own))) {
            throw new HttpError(409, 'nameTaken', { code: ERROR_CODES.NAME_TAKEN, values: { name } });
        }
    }

    // LiveKit refuses anyone over the room's max_participants (livekit.yaml) with nothing but a generic
    // connection error, so a full meeting is turned away here, before a token is issued.
    async function assertRoomHasSpace(room: Room | null | undefined, participants?: ParticipantLike[]): Promise<void> {
        if (!room?.maxParticipants) return;
        participants ??= await participantsOf(room.name);
        if (isRoomFull(room, participants)) {
            throw new HttpError(403, 'roomFull', { code: ERROR_CODES.ROOM_FULL });
        }
    }

    // The host coming back from the same browser tab (a refresh, or rejoining after a dropped connection)
    // sends the identity of its previous session. If that session is still listed, it is resumed: reusing
    // the identity makes LiveKit disconnect the stale session instead of showing the host twice.
    // Any other session (e.g. a second tab) has to use a name that's not in the meeting.
    async function hostResumeIdentity(
        room: Room,
        name: string,
        identity: string | undefined,
    ): Promise<string | undefined> {
        const participants = await participantsOf(room.name);
        const previous = previousHostSession(participants, identity);
        const others = participants.filter((p) => p !== previous);
        if (name) await assertNameAvailable(room.name, name, others, identity);
        await assertRoomHasSpace(room, others);
        return previous?.identity;
    }

    // Everyone joining a running meeting needs a free name and a free seat.
    async function assertCanJoin(
        roomName: string,
        room: Room | null | undefined,
        name: string,
        own?: string,
    ): Promise<void> {
        const participants = await participantsOf(roomName);
        await assertRoomHasSpace(room, participants);
        if (name) await assertNameAvailable(roomName, name, participants, own);
    }

    // Gives the person being let in an identity (`resumed`, or a new one) and holds their name for it until they
    // have connected. Someone trying again while still connecting (`own` holds the name) keeps their identity, so
    // their two tokens can't both join: LiveKit keeps only one session per identity.
    async function admitted(roomName: string, name: string, resumed?: string, own?: string): Promise<string> {
        if (!name) return resumed ?? makeIdentity(name);
        const key = nameHoldKey(roomName, name);
        const retrying = own && (await kv.get(key)) === own ? own : undefined;
        const identity = resumed ?? retrying ?? makeIdentity(name);
        await kv.set(key, identity, { px: NAME_HOLD_MS });
        return identity;
    }

    // Whether guests can join right now.
    async function isOpen(roomName: string, room: Room | null | undefined, meta: RoomMeta): Promise<boolean> {
        return isRoomActive(room, meta) && (!hostRequired || (await hostPresent(roomName, meta)));
    }

    // The first person to start an empty room becomes host and may lock it; others need the password.
    // `canStart` is false for guests when host sign-in is enabled: they can only join while a host is present.
    // Names are checked only after the password, so outsiders can't probe who is in a locked meeting.
    // `waitingRoom` turns the waiting room on, `webinar` turns webinar mode on, `moderation` sets the moderation
    // settings and `e2ee` makes it end-to-end encrypted when this request starts a new meeting. `shareScreen` says whether the person may share their
    // screen, `attendee` that they join a webinar view-only.
    async function admit(
        roomName: string,
        {
            name,
            password,
            hostKey,
            identity,
            canStart = true,
            waitingRoom = false,
            webinar = false,
            moderation,
            e2ee = false,
        }: AdmitRequest,
    ): Promise<Admission> {
        let existing = await gateway.getRoom(roomName);
        let meta = parseRoomMeta(existing?.metadata);
        if (existing && meetingLimit?.enabled && isMeetingOver(meta)) {
            await meetingLimit.end(roomName);
            existing = null;
            meta = {};
        }
        const locked = isRoomLocked(meta);
        const active = isRoomActive(existing, meta);
        const encrypted = isE2eeOn(meta);

        // With host sign-in, a host key (kept by the host's browser across refreshes) only counts while signed in.
        if (existing && active && (!hostRequired || canStart) && isHostKey(hostKey, meta.host)) {
            const resumed = await hostResumeIdentity(existing, name, identity);
            return {
                isHost: true,
                locked,
                e2ee: encrypted,
                media: ALL_MEDIA_PERMS,
                ...(resumed ? { identity: resumed } : {}),
            };
        }

        // A signed-in host takes over a running meeting that has no host; co-hosts can't hand out the host role.
        const takeOver =
            hostRequired && canStart && active && !(await hostPresent(roomName, meta, { hostsOnly: true }));
        if (!takeOver && (await isOpen(roomName, existing, meta))) {
            if (locked) {
                if (!password) {
                    throw new HttpError(401, 'passwordRequired', { code: ERROR_CODES.PASSWORD_REQUIRED });
                }
                if (!(await verifyPassword(password, meta.pw))) {
                    throw new HttpError(403, 'wrongPassword', { code: ERROR_CODES.PASSWORD_INVALID });
                }
            }
            await assertCanJoin(roomName, existing, name, identity);
            return {
                isHost: false,
                locked,
                e2ee: encrypted,
                ...guestEntry(meta, { trusted: hostRequired && canStart }),
            };
        }

        if (!canStart) {
            throw new HttpError(403, 'hostNotJoined', { code: ERROR_CODES.MEETING_NOT_STARTED });
        }
        // Start a new meeting, or (host sign-in) take over a running one whose host has left,
        // keeping its password unless a new one is given.
        assertPassword(password, { allowEmpty: true });
        // A signed-in host taking over a running meeting joins people who are already there.
        if (active) await assertCanJoin(roomName, existing, name, identity);
        else await assertRoomHasSpace(existing);
        const key = newHostKey();
        const at = now();
        // When host sign-in is required, new meetings start with guest media & annotations locked until host/co-host allows.
        const initialModeration =
            hostRequired && !active
                ? storedModeration({
                      micHostsOnly: true,
                      cameraHostsOnly: true,
                      screenShareHostsOnly: true,
                      annotateHostsOnly: true,
                      ...moderation,
                  })
                : moderation;
        const started = startedMeetingMeta(meta, {
            active,
            hostKey: key,
            pwHash: password ? await hashPassword(password) : undefined,
            waitingRoom,
            webinar,
            moderation: initialModeration,
            e2ee,
            now: at,
            endsAt: meetingLimit?.endsAtFor(at),
        });
        const metadata = JSON.stringify(started);
        if (existing) await gateway.updateRoomMetadata(roomName, metadata);
        else await gateway.createRoom(roomName, metadata);
        return {
            isHost: true,
            hostKey: key,
            locked: Boolean(started.pw),
            e2ee: isE2eeOn(started),
            media: ALL_MEDIA_PERMS,
        };
    }

    // The host role moves to `identity`. The host key is replaced, so the old host's browser doesn't get the
    // role back on a refresh, and from now on only `identity` (plus sessions started with the new host key,
    // see addHost) counts as host.
    async function handOver(roomName: string, identity: string): Promise<void> {
        await store.update(roomName, (meta) => {
            meta.host = hashHostKey(newHostKey());
            meta.hosts = [identity];
        });
    }

    // A session that joined with the current host key after a handover.
    async function addHost(roomName: string, identity: string): Promise<void> {
        await store.update(roomName, (meta) => {
            if (meta.hosts && !meta.hosts.includes(identity)) meta.hosts = [...meta.hosts, identity].slice(-20);
        });
    }

    // Replaces the host key, so only the browser that gets the new one becomes host again after a refresh.
    async function rotateHostKey(roomName: string): Promise<string> {
        const key = newHostKey();
        await store.update(roomName, (meta) => {
            meta.host = hashHostKey(key);
        });
        return key;
    }

    // Someone's role right now: their `role` attribute, which changes when the host makes someone co-host or
    // hands the host role over. Only people in the meeting have one. Pass the caller's own token claims to
    // also check that a host token isn't from before the room was re-claimed (e.g. an earlier meeting with
    // the same name); LiveKit gave a session joined with it the token's host attribute, which is removed.
    async function currentRole(
        roomName: string,
        identity: string,
        { tokenRole, notBeforeSec }: { tokenRole?: string; notBeforeSec?: number } = {},
    ): Promise<string> {
        const room = await gateway.getRoom(roomName);
        const meta = parseRoomMeta(room?.metadata);
        if (!room || !meta.host) throw new HttpError(404, 'meetingNotFound');
        const participant = await gateway.getParticipant(roomName, identity).catch((err: unknown) => {
            if (isNotFound(err)) return null;
            throw err;
        });
        if (!participant) return '';
        if (isStaleHost(meta, participant)) {
            await clearRole(roomName, identity);
            return '';
        }
        const role = roleIn(meta, participant);
        if (role !== ROLES.HOST || tokenRole !== ROLES.HOST) return role;
        if (isTokenForThisMeeting(meta, notBeforeSec)) return role;
        await clearRole(roomName, identity);
        return '';
    }

    return {
        // Unless they must wait to be let in, the person gets their identity and their name is held for them, in
        // the same step as the checks, so two people joining at once can't both get it.
        admit: (roomName: string, credentials: AdmitRequest): Promise<Admission> =>
            store.exclusive(roomName, async () => {
                const admission = await admit(roomName, credentials);
                if (admission.waiting) return admission;
                const identity = await admitted(roomName, credentials.name, admission.identity, credentials.identity);
                return { ...admission, identity };
            }),
        isStarted: async (roomName: string): Promise<boolean> => {
            const room = await gateway.getRoom(roomName);
            return isOpen(roomName, room, parseRoomMeta(room?.metadata));
        },
        // A host or co-host is in the meeting now (the support widget's "we are online").
        isHostPresent: async (roomName: string): Promise<boolean> => {
            const room = await gateway.getRoom(roomName);
            if (!room) return false;
            return hostPresent(roomName, parseRoomMeta(room.metadata));
        },
        handOver,
        addHost,
        rotateHostKey,
        currentRole,
        // A guest let in from the waiting room: their name and seat are checked again (someone with the same name
        // may have joined while they waited, or the meeting filled up). Returns the identity they join with.
        letIn: (roomName: string, name: string): Promise<string> =>
            store.exclusive(roomName, async () => {
                await assertCanJoin(roomName, await gateway.getRoom(roomName), name);
                return admitted(roomName, name);
            }),
    };
}

export type RoomAccess = ReturnType<typeof createRoomAccess>;
