// SPDX-License-Identifier: AGPL-3.0-only
// What hosts and co-hosts do to the people in the meeting: one person (mute, camera off, lower hand, spotlight,
// remove, co-host, stage, make host) or everyone (mute all, stop all video, remove all). Each runs from a button,
// disabled while it does.
import { PERMS_ATTRIBUTE, isModerator } from '../../../../shared/constants.ts';
import { parseMediaPerms } from '../../../../shared/room-meta.ts';
import type { MediaPerms, SpotlightType } from '../../../../shared/room-meta.ts';
import type { HostActionBody, HostActionName, HostActionResult } from '../../../../shared/api.ts';
import { hostAction } from '../../infrastructure/api.ts';
import type { RemoteParticipant } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { displayName, isAttendee, remotePeople, roleOf } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import { runButtonAction } from './actions.ts';
import { canRemoveRole, rejoinAfterRemoval } from './policy.ts';

// Co-hosts can't remove the host or each other (the server enforces this too).
export const canRemove = (p: ParticipantLike): boolean => canRemoveRole(state.role, roleOf(p));

function participantName(identity: string): string {
    const p = state.room?.getParticipantByIdentity(identity);
    return p ? displayName(p) : t('common:participant');
}

// A host action about one participant (`body.identity`), from the button `btn` (disabled while it runs).
const runHostAction = <A extends HostActionName>(
    btn: HTMLButtonElement,
    action: A,
    body: HostActionBody<A> & { identity: string | null },
    onSuccess: (result: HostActionResult<A>) => void,
): Promise<void> =>
    runButtonAction(btn, `${action}:${body.identity}`, () => hostAction(state.token, action, body), onSuccess);

export function muteParticipant(identity: string, btn: HTMLButtonElement): Promise<void> {
    return runHostAction(btn, 'mute', { identity }, () =>
        toast(t('people:actions.muted', { name: participantName(identity) })),
    );
}

export function unmuteParticipant(identity: string, btn: HTMLButtonElement): Promise<void> {
    return runHostAction(btn, 'unmute', { identity }, () =>
        toast(t('people:actions.unmuteAsked', { name: participantName(identity) })),
    );
}

export function stopParticipantVideo(identity: string, btn: HTMLButtonElement): Promise<void> {
    return runHostAction(btn, 'camera-off', { identity }, () =>
        toast(t('people:actions.cameraOff', { name: participantName(identity) })),
    );
}

export function startParticipantVideo(identity: string, btn: HTMLButtonElement): Promise<void> {
    return runHostAction(btn, 'camera-on', { identity }, () =>
        toast(t('people:actions.cameraOnAsked', { name: participantName(identity) })),
    );
}

export function lowerParticipantHand(identity: string, btn: HTMLButtonElement): Promise<void> {
    return runHostAction(btn, 'lower-hand', { identity }, () => {});
}

export function setParticipantPermissions(
    identity: string,
    perms: Partial<MediaPerms>,
    btn: HTMLButtonElement,
): Promise<void> {
    return runHostAction(btn, 'permissions', { identity, ...perms }, () => {});
}

// Puts `identity`'s camera or screen share (`type`) in everyone's spotlight, or clears it (`identity` null).
// Everyone, you included, follows the room metadata (see syncRoomSpotlight in tiles.ts).
export function spotlightForEveryone(
    identity: string | null,
    type: SpotlightType,
    btn: HTMLButtonElement,
): Promise<void> {
    return runHostAction(btn, 'spotlight', { identity, type }, () => {});
}

export async function kickParticipant(identity: string, btn: HTMLButtonElement): Promise<void> {
    const name = participantName(identity);
    const rejoin = rejoinAfterRemoval(state);
    const ok = await confirmDialog({
        title: t('people:actions.removeTitle'),
        message: t('people:actions.removeMessage', { name, context: rejoin }),
        confirmText: t('people:actions.remove'),
        danger: true,
    });
    if (!ok || !state.room?.getParticipantByIdentity(identity)) return;
    return runHostAction(btn, 'kick', { identity }, () =>
        toast(t('people:actions.removed', { name, context: rejoin === 'open' ? 'open' : '' })),
    );
}

export function setCohost(identity: string, enabled: boolean, btn: HTMLButtonElement): Promise<void> {
    const name = participantName(identity);
    return runHostAction(
        btn,
        'cohost',
        { identity, enabled },
        () => !enabled && toast(t('people:roles.noLongerCohost', { name })),
    );
}

// Webinar mode: brings an attendee on stage (they can then turn on their microphone and camera), or moves someone
// back to the audience.
export function setStage(identity: string, onStage: boolean, btn: HTMLButtonElement): Promise<void> {
    const name = participantName(identity);
    return runHostAction(btn, 'stage', { identity, onStage }, () =>
        toast(t(onStage ? 'people:stage.invited' : 'people:stage.movedToAudience', { name })),
    );
}

export async function transferHost(identity: string, btn: HTMLButtonElement): Promise<void> {
    const name = participantName(identity);
    const ok = await confirmDialog({
        title: t('people:actions.makeHostTitle', { name }),
        message: t('people:actions.makeHostMessage', { name }),
        confirmText: t('people:actions.makeHost'),
    });
    if (!ok || !state.room?.getParticipantByIdentity(identity)) return;
    return runHostAction(btn, 'transfer', { identity }, () => {});
}

// Mute all or Stop all video: its button, server action, who still has it on or allowed, and the people:actions.* keys.
interface BulkMedia<A extends 'mute-all' | 'camera-off-all'> {
    button: () => HTMLButtonElement;
    action: A;
    permKey: 'mic' | 'camera';
    isRestricted: () => boolean;
    isOn: (p: RemoteParticipant) => boolean;
    allOff: string;
    confirm: string;
    count: (result: HostActionResult<A>) => [number, string];
}

// Mute all and Stop all video: after confirming, the server turns off and revokes everyone's microphone / camera
// except hosts and co-hosts.
const BULK_MEDIA: { mute: BulkMedia<'mute-all'>; camera: BulkMedia<'camera-off-all'> } = {
    mute: {
        button: () => els.btnMuteAll,
        action: 'mute-all',
        permKey: 'mic',
        isRestricted: () => state.moderation.micHostsOnly,
        isOn: (p) => p.isMicrophoneEnabled,
        allOff: 'allMuted',
        confirm: 'muteAll',
        count: ({ muted }) => [muted, 'mutedCount'],
    },
    camera: {
        button: () => els.btnCameraOffAll,
        action: 'camera-off-all',
        permKey: 'camera',
        isRestricted: () => state.moderation.cameraHostsOnly,
        isOn: (p) => p.isCameraEnabled,
        allOff: 'allCamerasOff',
        confirm: 'cameraOffAll',
        count: ({ stopped }) => [stopped, 'camerasOffCount'],
    },
};

async function turnOffForAll<A extends 'mute-all' | 'camera-off-all'>({
    button,
    action,
    permKey,
    isRestricted,
    isOn,
    allOff,
    confirm,
    count,
}: BulkMedia<A>): Promise<void> {
    const others = remotePeople(state.room);
    if (!others.length) return toast(t('people:actions.noOneElse'));
    const targets = others.filter((p) => !isModerator(roleOf(p)));
    const hasGrant = targets.some((p) => parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE])[permKey]);
    if (!targets.length || (!targets.some(isOn) && isRestricted() && !hasGrant)) {
        return toast(t(`people:actions.${allOff}`));
    }

    const ok = await confirmDialog({
        title: t(`people:actions.${confirm}Title`),
        message: t(`people:actions.${confirm}Message`),
        confirmText: t(`people:actions.${confirm}`),
    });
    if (!ok || !state.room) return;

    return runButtonAction(
        button(),
        action,
        () => hostAction(state.token, action, {}),
        (result) => {
            const [n, key] = count(result);
            toast(n ? t(`people:actions.${key}`, { count: n }) : t(`people:actions.${allOff}`));
        },
    );
}

export const muteAll = (): Promise<void> => turnOffForAll(BULK_MEDIA.mute);
export const cameraOffAll = (): Promise<void> => turnOffForAll(BULK_MEDIA.camera);

interface BulkMediaOn<A extends 'unmute-all' | 'camera-on-all'> {
    button: () => HTMLButtonElement;
    action: A;
    isRestricted: () => boolean;
    isOff: (p: RemoteParticipant) => boolean;
    allOn: string;
    confirm: string;
    askedCount: string;
}

// Unmute all and Start all video: after confirming, the server lifts any room-wide restriction and asks everyone
// (except webinar attendees) whose microphone / camera is off to turn it on.
const BULK_MEDIA_ON: { unmute: BulkMediaOn<'unmute-all'>; camera: BulkMediaOn<'camera-on-all'> } = {
    unmute: {
        button: () => els.btnUnmuteAll,
        action: 'unmute-all',
        isRestricted: () => state.moderation.micHostsOnly,
        isOff: (p) => !p.isMicrophoneEnabled,
        allOn: 'allUnmuted',
        confirm: 'unmuteAll',
        askedCount: 'unmuteAskedCount',
    },
    camera: {
        button: () => els.btnCameraOnAll,
        action: 'camera-on-all',
        isRestricted: () => state.moderation.cameraHostsOnly,
        isOff: (p) => !p.isCameraEnabled,
        allOn: 'allCamerasOn',
        confirm: 'cameraOnAll',
        askedCount: 'cameraOnAskedCount',
    },
};

async function askOnForAll<A extends 'unmute-all' | 'camera-on-all'>({
    button,
    action,
    isRestricted,
    isOff,
    allOn,
    confirm,
    askedCount,
}: BulkMediaOn<A>): Promise<void> {
    const others = remotePeople(state.room);
    if (!others.length) return toast(t('people:actions.noOneElse'));
    const targets = others.filter((p) => !isAttendee(p));
    if (!targets.length || (!targets.some(isOff) && !isRestricted())) {
        return toast(t(`people:actions.${allOn}`));
    }

    const ok = await confirmDialog({
        title: t(`people:actions.${confirm}Title`),
        message: t(`people:actions.${confirm}Message`),
        confirmText: t(`people:actions.${confirm}`),
    });
    if (!ok || !state.room) return;

    return runButtonAction(
        button(),
        action,
        () => hostAction(state.token, action, {}),
        ({ asked }) =>
            toast(asked ? t(`people:actions.${askedCount}`, { count: asked }) : t(`people:actions.${allOn}`)),
    );
}

export const unmuteAll = (): Promise<void> => askOnForAll(BULK_MEDIA_ON.unmute);
export const cameraOnAll = (): Promise<void> => askOnForAll(BULK_MEDIA_ON.camera);

// People the server's kick-all removes for you: co-hosts can't remove the host or other co-hosts.
const removablePeople = (): RemoteParticipant[] => remotePeople(state.room).filter(canRemove);

export async function kickAll(): Promise<void> {
    const others = remotePeople(state.room).length;
    if (!others) return toast(t('people:actions.noOneElse'));
    const count = removablePeople().length;
    if (!count) return toast(t('people:actions.cohostCannotRemove'));

    const message = [t('people:actions.removeAllMessage', { count })];
    if (count < others) message.push(t('people:actions.hostsStay'));
    if (!state.locked)
        message.push(t(state.waitingRoom ? 'people:actions.rejoinWaitingRoom' : 'people:actions.rejoinOpen'));
    const ok = await confirmDialog({
        title: t('people:actions.removeAllTitle'),
        message: message.join(' '),
        confirmText: t('people:actions.removeAll'),
        danger: true,
    });
    if (!ok || !state.room) return;

    return runButtonAction(
        els.btnKickAll,
        'kick-all',
        () => hostAction(state.token, 'kick-all', {}),
        ({ removed }) =>
            toast(removed ? t('people:actions.removedCount', { count: removed }) : t('people:actions.noneRemoved')),
    );
}
