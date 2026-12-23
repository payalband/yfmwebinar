// SPDX-License-Identifier: AGPL-3.0-only
import { PERMS_ATTRIBUTE, isModerator } from '../../../shared/constants.ts';
import { effectiveMedia, moderationOf, parseMediaPerms, storedModeration } from '../../../shared/room-meta.ts';
import { HttpError } from '../../errors.ts';
import { isServiceParticipant } from '../livekit/gateway.ts';
import { ignoreNotFound, isAttendee, roleOf } from './helpers.ts';
import type { ModerationKey, Spotlight } from '../../../shared/room-meta.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomSettings } from '../room-settings.ts';
import type { WaitingRoom } from '../waiting-room.ts';

// The settings of a running meeting that everyone sees (kept in the room metadata, see room-settings.ts), and
// ending it.
export function createMeetingControls({
    gateway,
    roomSettings,
    waitingRoom,
    onEnd,
}: {
    gateway: RoomGateway;
    roomSettings: RoomSettings;
    waitingRoom: Pick<WaitingRoom, 'close'>;
    onEnd?: (room: string) => Promise<void>;
}) {
    // Marks the meeting ended before closing the room so nobody can rejoin or recreate it.
    async function end(room: string): Promise<void> {
        await onEnd?.(room);
        await gateway.deleteRoom(room);
        await waitingRoom.close(room);
    }

    // `password` = "" removes the password. Returns whether the room is now locked.
    const lock = (room: string, password: unknown): Promise<boolean> => roomSettings.setPassword(room, password);

    // Applies `changes` (see MODERATION_KEYS) and returns the settings. Hosts and co-hosts are never restricted,
    // so turning "only hosts share their screen" on or off changes everyone else's LiveKit permission right away
    // (except webinar attendees', who can't publish anything until they're brought on stage).
    async function moderate(room: string, changes: Partial<Record<ModerationKey, boolean>>) {
        const { previous, settings } = await roomSettings.setModeration(room, changes);
        const mediaChanged =
            previous.micHostsOnly !== settings.micHostsOnly ||
            previous.cameraHostsOnly !== settings.cameraHostsOnly ||
            previous.screenShareHostsOnly !== settings.screenShareHostsOnly;
        if (mediaChanged) {
            const people = (await gateway.listParticipants(room)).filter(
                (p) => !isServiceParticipant(p) && !isModerator(roleOf(p)) && !isAttendee(p),
            );
            const mod = moderationOf({ mod: storedModeration(settings) });
            await Promise.all(
                people.map((p) => {
                    const media = effectiveMedia(mod, '', parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]));
                    return gateway.setMediaPermissions(room, p.identity, media).catch(ignoreNotFound);
                }),
            );
        }
        return settings;
    }

    // `target` ({ identity, type }) goes in everyone's spotlight, or null clears it. Returns the spotlight.
    async function spotlight(room: string, target: Spotlight | null): Promise<Spotlight | null> {
        if (target && isServiceParticipant(await gateway.getParticipant(room, target.identity))) {
            throw new HttpError(400, 'invalidParticipant');
        }
        return roomSettings.setSpotlight(room, target);
    }

    // Opens the whiteboard for everyone or closes it; the drawing itself is only in the participants' browsers.
    const setWhiteboard = (room: string, open: boolean): Promise<boolean> => roomSettings.setWhiteboard(room, open);

    return { end, lock, moderate, spotlight, setWhiteboard };
}

export type MeetingControls = ReturnType<typeof createMeetingControls>;
