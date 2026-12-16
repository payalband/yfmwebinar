// SPDX-License-Identifier: AGPL-3.0-only
import { HAND_ATTRIBUTE, HOST_MESSAGES, ROLES, isModerator } from '../../../shared/constants.ts';
import { HttpError } from '../../errors.ts';
import { isServiceParticipant } from '../livekit/gateway.ts';
import { forEachPresent, notifier, roleOf } from './helpers.ts';
import type { PlainHostMessageType } from './helpers.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomAccess } from '../room-access.ts';

// Microphones, cameras and hands of the people in a meeting, and removing them from it.
export function createParticipantControls({
    gateway,
    roomAccess,
}: {
    gateway: RoomGateway;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
}) {
    const notify = notifier(gateway);
    const notifyAll = (room: string, identities: string[], type: PlainHostMessageType) =>
        Promise.all(identities.map((id) => notify(room, id, type)));

    // Return whether anything was muted / turned off.
    async function mute(room: string, identity: string): Promise<number> {
        const muted = await gateway.muteMicrophone(room, identity);
        if (muted) await notify(room, identity, HOST_MESSAGES.MUTED);
        return muted;
    }

    async function turnOffCamera(room: string, identity: string): Promise<number> {
        const stopped = await gateway.muteCamera(room, identity);
        if (stopped) await notify(room, identity, HOST_MESSAGES.CAMERA_OFF);
        return stopped;
    }

    // Everyone but `except`. Return how many people were muted / had their camera turned off.
    async function muteAll(room: string, except: string): Promise<number> {
        const muted = await gateway.muteAllMicrophones(room, except);
        await notifyAll(room, muted, HOST_MESSAGES.MUTED);
        return muted.length;
    }

    async function turnOffAllCameras(room: string, except: string): Promise<number> {
        const stopped = await gateway.muteAllCameras(room, except);
        await notifyAll(room, stopped, HOST_MESSAGES.CAMERA_OFF);
        return stopped.length;
    }

    // Returns whether the hand was raised.
    async function lowerHand(room: string, identity: string): Promise<boolean> {
        const participant = await gateway.getParticipant(room, identity);
        const raised = Boolean(participant.attributes?.[HAND_ATTRIBUTE]);
        if (raised) {
            await gateway.setParticipantAttributes(room, identity, { [HAND_ATTRIBUTE]: '' });
            await notify(room, identity, HOST_MESSAGES.HAND_LOWERED);
        }
        return raised;
    }

    // `byRole` is the caller's role: co-hosts can't remove the host or each other.
    async function remove(room: string, identity: string, byRole: string): Promise<void> {
        if (byRole !== ROLES.HOST && isModerator(await roomAccess.currentRole(room, identity))) {
            throw new HttpError(403, 'cohostCannotRemove');
        }
        await gateway.removeParticipant(room, identity);
    }

    // Removes everyone except `self`, the captions agent and recorders; co-hosts also keep the host and other
    // co-hosts. Returns how many left.
    async function removeEveryone(room: string, { self, byRole }: { self: string; byRole: string }): Promise<number> {
        const targets = (await gateway.listParticipants(room))
            .filter((p) => p.identity !== self && !isServiceParticipant(p))
            .filter((p) => byRole === ROLES.HOST || !isModerator(roleOf(p)))
            .map((p) => p.identity);
        return forEachPresent(targets, (identity) => gateway.removeParticipant(room, identity));
    }

    return { mute, turnOffCamera, muteAll, turnOffAllCameras, lowerHand, remove, removeEveryone };
}

export type ParticipantControls = ReturnType<typeof createParticipantControls>;
