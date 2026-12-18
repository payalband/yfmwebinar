// SPDX-License-Identifier: AGPL-3.0-only
import { PERMS_ATTRIBUTE, ROLE_ATTRIBUTE, ROLES } from '../../../shared/constants.ts';
import { HttpError } from '../../errors.ts';
import { ignoreNotFound, isAttendee, mediaSync, roleOf } from './helpers.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomAccess } from '../room-access.ts';
import type { RoomSettings } from '../room-settings.ts';

// Co-hosts and handing the host role over. Hosts and co-hosts are always on stage, so an attendee given a role
// is brought on stage.
export function createRoleControls({
    gateway,
    roomAccess,
    roomSettings,
}: {
    gateway: RoomGateway;
    roomAccess: Pick<RoomAccess, 'currentRole' | 'handOver' | 'rotateHostKey'>;
    roomSettings: Pick<RoomSettings, 'getModeration'>;
}) {
    const syncMedia = mediaSync({ gateway, roomSettings });

    async function setCohost(room: string, identity: string, enabled: boolean): Promise<void> {
        const participant = await gateway.getParticipant(room, identity);
        if ((await roomAccess.currentRole(room, identity)) === ROLES.HOST) throw new HttpError(409, 'alreadyHost');
        const role = enabled ? ROLES.COHOST : '';
        await gateway.setParticipantAttributes(room, identity, { [ROLE_ATTRIBUTE]: role });
        if (enabled && isAttendee(participant)) await gateway.setOnStage(room, identity, true);
        else await syncMedia(room, identity, role, participant.attributes?.[PERMS_ATTRIBUTE]);
    }

    // Hands the host role over; the old host stays in the meeting as a regular participant, as does anyone
    // else who was host (e.g. the old host's other tab). The new host's browser asks for its own host key
    // (rotateHostKey), so it stays host after a refresh.
    async function transferHost(room: string, identity: string): Promise<void> {
        const participant = await gateway.getParticipant(room, identity);
        // Recorded first: the new host's browser asks for its host key as soon as it sees its new role.
        await roomAccess.handOver(room, identity);
        await gateway.setParticipantAttributes(room, identity, { [ROLE_ATTRIBUTE]: ROLES.HOST });
        if (isAttendee(participant)) await gateway.setOnStage(room, identity, true);
        else await syncMedia(room, identity, ROLES.HOST, participant.attributes?.[PERMS_ATTRIBUTE]);
        const formerHosts = (await gateway.listParticipants(room)).filter(
            (p) => p.identity !== identity && roleOf(p) === ROLES.HOST,
        );
        await Promise.all(
            formerHosts.map(async (p) => {
                try {
                    await gateway.setParticipantAttributes(room, p.identity, { [ROLE_ATTRIBUTE]: '' });
                    await syncMedia(room, p.identity, '', p.attributes?.[PERMS_ATTRIBUTE]);
                } catch (err) {
                    ignoreNotFound(err);
                }
            }),
        );
    }

    // Lets someone who was made host stay host after a page refresh. Each call replaces the previous key.
    const rotateHostKey = (room: string): Promise<string> => roomAccess.rotateHostKey(room);

    return { setCohost, transferHost, rotateHostKey };
}

export type RoleControls = ReturnType<typeof createRoleControls>;
