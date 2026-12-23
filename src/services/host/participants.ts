// SPDX-License-Identifier: AGPL-3.0-only
import { HAND_ATTRIBUTE, HOST_MESSAGES, PERMS_ATTRIBUTE, ROLES, isModerator } from '../../../shared/constants.ts';
import {
    effectiveMedia,
    formatMediaPerms,
    moderationOf,
    parseMediaPerms,
    storedModeration,
} from '../../../shared/room-meta.ts';
import type { MediaPerms } from '../../../shared/room-meta.ts';
import { HttpError } from '../../errors.ts';
import { hasLiveTrack, isServiceParticipant } from '../livekit/gateway.ts';
import { forEachPresent, ignoreNotFound, isAttendee, notifier, roleOf } from './helpers.ts';
import type { PlainHostMessageType } from './helpers.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomAccess } from '../room-access.ts';
import type { RoomSettings } from '../room-settings.ts';

// Microphones, cameras and hands of the people in a meeting, and removing them from it.
export function createParticipantControls({
    gateway,
    roomAccess,
    roomSettings,
}: {
    gateway: RoomGateway;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
    roomSettings: Pick<RoomSettings, 'getModeration' | 'setModeration'>;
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

    // Grants `kind` if room moderation restricts it, then asks the participant to turn it on (browsers don't let
    // the server silently unmute someone's microphone or camera hardware).
    async function requestMediaOn(
        room: string,
        identity: string,
        kind: 'mic' | 'camera',
        message: PlainHostMessageType,
    ): Promise<void> {
        const participant = await gateway.getParticipant(room, identity);
        if (!isModerator(roleOf(participant)) && !isAttendee(participant)) {
            const settings = await roomSettings.getModeration(room);
            const restricted = kind === 'mic' ? settings.micHostsOnly : settings.cameraHostsOnly;
            const current = parseMediaPerms(participant.attributes?.[PERMS_ATTRIBUTE]);
            if (restricted && !current[kind]) {
                await setPermissions(room, identity, { [kind]: true });
            }
        }
        await notify(room, identity, message);
    }

    const requestUnmute = (room: string, identity: string): Promise<void> =>
        requestMediaOn(room, identity, 'mic', HOST_MESSAGES.UNMUTE_REQUEST);

    const requestCameraOn = (room: string, identity: string): Promise<void> =>
        requestMediaOn(room, identity, 'camera', HOST_MESSAGES.CAMERA_ON_REQUEST);

    // Restricts `kind` room-wide and revokes individual `kind` grants from every non-moderator (hosts and co-hosts
    // stay unrestricted). LiveKit immediately stops any participant from publishing `kind` again until a host allows it.
    async function revokeForAll(room: string, kind: 'mic' | 'camera'): Promise<void> {
        const modKey = kind === 'mic' ? 'micHostsOnly' : 'cameraHostsOnly';
        const { settings } = await roomSettings.setModeration(room, { [modKey]: true });
        const mod = moderationOf({ mod: storedModeration(settings) });
        const targets = (await gateway.listParticipants(room)).filter(
            (p) => !isServiceParticipant(p) && !isModerator(roleOf(p)),
        );
        await Promise.all(
            targets.map((p) => {
                const current = parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]);
                const next: MediaPerms = { ...current, [kind]: false };
                const attrs = current[kind] ? { [PERMS_ATTRIBUTE]: formatMediaPerms(next) } : undefined;
                if (isAttendee(p)) {
                    return attrs
                        ? gateway.setParticipantAttributes(room, p.identity, attrs).catch(ignoreNotFound)
                        : Promise.resolve();
                }
                const media = effectiveMedia(mod, '', next);
                return gateway.setMediaPermissions(room, p.identity, media, attrs).catch(ignoreNotFound);
            }),
        );
    }

    // Everyone except `except` and hosts/co-hosts. Also revokes mic/camera permission so they can't turn it back on.
    async function muteAll(room: string, except: string): Promise<number> {
        const muted = await gateway.muteAllMicrophones(room, except);
        await revokeForAll(room, 'mic');
        await notifyAll(room, muted, HOST_MESSAGES.MUTED);
        return muted.length;
    }

    async function turnOffAllCameras(room: string, except: string): Promise<number> {
        const stopped = await gateway.muteAllCameras(room, except);
        await revokeForAll(room, 'camera');
        await notifyAll(room, stopped, HOST_MESSAGES.CAMERA_OFF);
        return stopped.length;
    }

    // Lifts a room-wide restriction on `kind`, syncs non-moderator publish rights, and asks every other active
    // participant (excluding service participants and webinar attendees) whose `kind` is off to turn it on.
    // Browsers don't let the server silently unmute someone's microphone or camera hardware.
    async function requestMediaOnAll(
        room: string,
        except: string,
        kind: 'mic' | 'camera',
        message: PlainHostMessageType,
    ): Promise<number> {
        const modKey = kind === 'mic' ? 'micHostsOnly' : 'cameraHostsOnly';
        const { previous, settings } = await roomSettings.setModeration(room, { [modKey]: false });
        const people = (await gateway.listParticipants(room)).filter((p) => !isServiceParticipant(p) && !isAttendee(p));
        if (previous[modKey]) {
            const mod = moderationOf({ mod: storedModeration(settings) });
            await Promise.all(
                people
                    .filter((p) => !isModerator(roleOf(p)))
                    .map((p) => {
                        const media = effectiveMedia(mod, '', parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]));
                        return gateway.setMediaPermissions(room, p.identity, media).catch(ignoreNotFound);
                    }),
            );
        }
        const targets = people.filter((p) => p.identity !== except && !hasLiveTrack(p, kind)).map((p) => p.identity);
        await notifyAll(room, targets, message);
        return targets.length;
    }

    const requestUnmuteAll = (room: string, except: string): Promise<number> =>
        requestMediaOnAll(room, except, 'mic', HOST_MESSAGES.UNMUTE_REQUEST);

    const requestCameraOnAll = (room: string, except: string): Promise<number> =>
        requestMediaOnAll(room, except, 'camera', HOST_MESSAGES.CAMERA_ON_REQUEST);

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

    // Updates individual participant media permissions (`perms` attribute) and syncs LiveKit publish grants.
    async function setPermissions(room: string, identity: string, changes: Partial<MediaPerms>): Promise<MediaPerms> {
        const participant = await gateway.getParticipant(room, identity);
        if (isModerator(roleOf(participant))) return { mic: true, camera: true, screen: true };
        const current = parseMediaPerms(participant.attributes?.[PERMS_ATTRIBUTE]);
        const next: MediaPerms = {
            mic: changes.mic ?? current.mic,
            camera: changes.camera ?? current.camera,
            screen: changes.screen ?? current.screen,
        };
        const attrs = { [PERMS_ATTRIBUTE]: formatMediaPerms(next) };
        if (isAttendee(participant)) {
            await gateway.setParticipantAttributes(room, identity, attrs);
            return next;
        }
        const settings = await roomSettings.getModeration(room);
        const media = effectiveMedia(settings, roleOf(participant), next);
        await gateway.setMediaPermissions(room, identity, media, attrs);
        return next;
    }

    return {
        mute,
        requestUnmute,
        turnOffCamera,
        requestCameraOn,
        muteAll,
        requestUnmuteAll,
        turnOffAllCameras,
        requestCameraOnAll,
        lowerHand,
        setPermissions,
        remove,
        removeEveryone,
    };
}

export type ParticipantControls = ReturnType<typeof createParticipantControls>;
