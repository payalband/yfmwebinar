// SPDX-License-Identifier: AGPL-3.0-only
import { PERMS_ATTRIBUTE, isModerator } from '../../../shared/constants.ts';
import { effectiveMedia, parseMediaPerms } from '../../../shared/room-meta.ts';
import { HttpError } from '../../errors.ts';
import { isServiceParticipant } from '../livekit/gateway.ts';
import { forEachPresent, isAttendee, roleOf } from './helpers.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomAccess } from '../room-access.ts';
import type { RoomSettings } from '../room-settings.ts';

// Webinar mode: while it's on, people who join are view-only attendees until a host brings them on stage.
export function createWebinarControls({
    gateway,
    roomAccess,
    roomSettings,
}: {
    gateway: RoomGateway;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
    roomSettings: Pick<RoomSettings, 'getModeration' | 'setWebinar' | 'getWebinar'>;
}) {
    // Brings attendees on stage, with screen sharing as the moderation settings allow participants. Returns how
    // many were brought on stage.
    async function bringOnStage(room: string, identities: string[]): Promise<number> {
        const settings = await roomSettings.getModeration(room);
        return forEachPresent(identities, async (identity) => {
            const p = await gateway.getParticipant(room, identity);
            const media = effectiveMedia(settings, roleOf(p), parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]));
            await gateway.setOnStage(room, identity, true, { media });
        });
    }

    // Turning it off brings every attendee on stage, like turning the waiting room off lets everyone in. Returns
    // how many were brought on stage.
    async function setWebinar(room: string, enabled: boolean): Promise<number> {
        await roomSettings.setWebinar(room, enabled);
        if (enabled) return 0;
        const attendees = (await gateway.listParticipants(room)).filter(
            (p) => !isServiceParticipant(p) && isAttendee(p),
        );
        return bringOnStage(
            room,
            attendees.map((p) => p.identity),
        );
    }

    // Brings an attendee on stage (`onStage`), e.g. after they raised their hand, or moves someone on stage back
    // to the audience (only while webinar mode is on; hosts and co-hosts always stay on stage). Returns whether
    // anything changed.
    async function setStage(room: string, identity: string, onStage: boolean): Promise<boolean> {
        const participant = await gateway.getParticipant(room, identity);
        if (isServiceParticipant(participant)) throw new HttpError(400, 'invalidParticipant');
        if (isAttendee(participant) !== onStage) return false;
        if (onStage) return (await bringOnStage(room, [identity])) > 0;
        if (isModerator(await roomAccess.currentRole(room, identity))) throw new HttpError(409, 'hostsStayOnStage');
        if (!(await roomSettings.getWebinar(room))) throw new HttpError(409, 'webinarOff');
        await gateway.setOnStage(room, identity, false);
        return true;
    }

    return { setWebinar, setStage };
}

export type WebinarControls = ReturnType<typeof createWebinarControls>;
