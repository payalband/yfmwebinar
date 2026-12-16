// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import {
    clientRecordingOf,
    isE2eeOn,
    isWebinarOn,
    liveStreamOf,
    moderationOf,
    serverRecordingOf,
    storedModeration,
} from '../../shared/room-meta.ts';
import { HttpError } from '../errors.ts';
import { hashPassword } from './rooms.ts';
import { assertPassword } from '../validation.ts';
import { fieldOf } from '../util.ts';
import type { ClientRecording, Moderation, ModerationKey, RoomMeta, Spotlight } from '../../shared/room-meta.ts';
import type { RoomGateway } from './livekit/gateway.ts';
import type { RoomMetaStore } from './room-meta-store.ts';

// The settings hosts change during a meeting, kept in the room metadata so everyone (including people who join
// later) sees them: the password, the waiting room, moderation, the spotlight, the whiteboard, webinar mode, an
// in-browser recording, and what LiveKit Egress does (a server recording, a live stream).
// `store` is the room's metadata (room-meta-store.ts).
export function createRoomSettings({
    gateway,
    store,
}: {
    gateway: Pick<RoomGateway, 'listParticipants'>;
    store: RoomMetaStore;
}) {
    const inMeeting = async (roomName: string, identity: string): Promise<boolean> => {
        try {
            return (await gateway.listParticipants(roomName)).some((p) => p.identity === identity);
        } catch (err) {
            if (fieldOf(err, 'status') === 404) return false;
            throw err;
        }
    };

    // `password` = "" removes the password. Returns whether the room is now locked.
    async function setPassword(roomName: string, password: unknown): Promise<boolean> {
        assertPassword(password, { allowEmpty: true });
        const pw = password ? await hashPassword(password) : '';
        await store.update(roomName, (meta) => {
            if (pw) meta.pw = pw;
            else delete meta.pw;
        });
        return Boolean(pw);
    }

    async function setWaitingRoom(roomName: string, enabled: boolean): Promise<boolean> {
        await store.update(roomName, (meta) => {
            if (enabled) meta.wr = true;
            else delete meta.wr;
        });
        return enabled;
    }

    // Applies `changes` ({ [MODERATION_KEYS]: boolean }) and returns the settings before and after.
    async function setModeration(
        roomName: string,
        changes: Partial<Record<ModerationKey, boolean>>,
    ): Promise<{ previous: Moderation | Record<string, never>; settings: Partial<Moderation> }> {
        let previous: Moderation | Record<string, never> = {};
        await store.update(roomName, (meta) => {
            previous = moderationOf(meta);
            const mod = storedModeration({ ...previous, ...changes });
            if (mod) meta.mod = mod;
            else delete meta.mod;
        });
        return { previous, settings: { ...previous, ...changes } };
    }

    const getModeration = async (roomName: string): Promise<Moderation> => moderationOf(await store.read(roomName));

    // Puts `spot` ({ identity, type }) in the spotlight for everyone, or clears it (null). Returns it.
    async function setSpotlight(roomName: string, spot: Spotlight | null): Promise<Spotlight | null> {
        const value: Spotlight | null = spot ? { identity: spot.identity, type: spot.type } : null;
        await store.update(roomName, (meta) => {
            if (value) meta.spot = value;
            else delete meta.spot;
        });
        return value;
    }

    // Opens the whiteboard for everyone, or closes it. Returns whether it's open.
    async function setWhiteboard(roomName: string, open: boolean): Promise<boolean> {
        await store.update(roomName, (meta) => {
            if (open) meta.wb = true;
            else delete meta.wb;
        });
        return open;
    }

    // Webinar mode: people who join from now on are view-only attendees.
    async function setWebinar(roomName: string, enabled: boolean): Promise<boolean> {
        await store.update(roomName, (meta) => {
            if (enabled) meta.web = true;
            else delete meta.web;
        });
        return enabled;
    }

    const getWebinar = async (roomName: string): Promise<boolean> => isWebinarOn(await store.read(roomName));

    // Set when the meeting starts (see startedMeetingMeta), never during it.
    const isE2ee = async (roomName: string): Promise<boolean> => isE2eeOn(await store.read(roomName));

    // ---------- In-browser recording ----------

    // `identity` starts recording in their browser, unless someone in the meeting (them included) already is.
    // Each recording gets its own `id`, so stopping one can't end a newer one.
    function startClientRecording(roomName: string, identity: string): Promise<ClientRecording> {
        return store.update(roomName, async (meta) => {
            const current = clientRecordingOf(meta);
            if (current && (await inMeeting(roomName, current.by))) throw new HttpError(409, 'alreadyRecording');
            const rec = { id: randomBytes(8).toString('hex'), by: identity, at: Date.now() };
            meta.rec = rec;
            return rec;
        });
    }

    // Ends the recording `id` (or whichever is noted, without one). Returns it ({ id, by, at }), or null if
    // that recording isn't the one in progress.
    function stopClientRecording(roomName: string, { id }: { id?: string } = {}): Promise<ClientRecording | null> {
        return store.update(roomName, (meta) => {
            const current = clientRecordingOf(meta);
            if (!current || (id && current.id !== id)) return null;
            delete meta.rec;
            return current;
        });
    }

    // The in-browser recording noted in the room, whether or not the person recording is still there.
    const getClientRecording = async (roomName: string): Promise<ClientRecording | null> =>
        clientRecordingOf(await store.read(roomName));

    // The in-browser recording in progress, if the person recording is still in the meeting.
    async function activeClientRecording(roomName: string): Promise<ClientRecording | null> {
        const current = await getClientRecording(roomName);
        return current && (await inMeeting(roomName, current.by)) ? current : null;
    }

    // ---------- Server recording and live stream (LiveKit Egress) ----------

    // Notes that egress `id` records the meeting.
    const setServerRecording = (roomName: string, id: string): Promise<void> =>
        store.update(roomName, (meta) => {
            meta.srec = { id, at: Date.now() };
        });

    // Notes the live stream: `starting` until egress `id` streams.
    const setLiveStream = (roomName: string, { id = '', starting = false } = {}): Promise<void> =>
        store.update(roomName, (meta) => {
            meta.live = { ...(id ? { id } : {}), at: Date.now(), ...(starting ? { starting: true } : {}) };
        });

    // Each returns whether there was one to clear.
    const clearNote = (
        roomName: string,
        key: 'srec' | 'live',
        current: (meta: RoomMeta) => unknown,
    ): Promise<boolean> =>
        store.update(roomName, (meta) => {
            const had = Boolean(current(meta));
            delete meta[key];
            return had;
        });
    const clearServerRecording = (roomName: string): Promise<boolean> => clearNote(roomName, 'srec', serverRecordingOf);
    const clearLiveStream = (roomName: string): Promise<boolean> => clearNote(roomName, 'live', liveStreamOf);

    // LiveKit's egress_ended webhook: egress `egressId` stopped, on its own (it failed, the platform dropped the
    // stream) or not. Its note is cleared, unless a newer recording or stream replaced it. Returns whether it was.
    async function egressEnded(roomName: string, egressId: string): Promise<boolean> {
        const noted = (meta: RoomMeta) =>
            (['srec', 'live'] as const).filter((key) => egressId && meta[key]?.id === egressId);
        if (!noted(await store.read(roomName)).length) return false;
        return store.update(roomName, (meta) => {
            const keys = noted(meta);
            for (const key of keys) delete meta[key];
            return keys.length > 0;
        });
    }

    return {
        setPassword,
        setWaitingRoom,
        setModeration,
        getModeration,
        setSpotlight,
        setWhiteboard,
        setWebinar,
        getWebinar,
        isE2ee,
        startClientRecording,
        stopClientRecording,
        getClientRecording,
        activeClientRecording,
        setServerRecording,
        clearServerRecording,
        setLiveStream,
        clearLiveStream,
        egressEnded,
    };
}

export type RoomSettings = ReturnType<typeof createRoomSettings>;
