// SPDX-License-Identifier: AGPL-3.0-only
// Your role in the meeting (host, co-host or none) and what the server tells you about host actions on you. The
// actions themselves are in participant-actions.ts, their buttons in controls.ts and the lock dialog in lock.ts.
import { HOST_MESSAGES, ROLE_ATTRIBUTE, ROLES, isModerator } from '../../../../shared/constants.ts';
import { isRoomLocked, isWaitingRoomOn, moderationOf, parseRoomMeta } from '../../../../shared/room-meta.ts';
import type { Moderation } from '../../../../shared/room-meta.ts';
import type { HostMessageType } from '../../../../shared/constants.ts';
import { hostAction } from '../../infrastructure/api.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { displayName, fireAndForget, guarded, roleOf } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import { setCameraOn, setMicrophoneOn } from '../controls/index.ts';
import { otherRoleChange, ownRoleChange } from './policy.ts';
import { clearWaitingList, refreshWaiting, resetWaitingRoom } from '../waiting-room/index.ts';
import { onHostMessage } from '../../core/messages.ts';
import { closePeopleMoreMenu, initHostControls } from './controls.ts';
import { closeLockDialog, initLock, setLocked } from './lock.ts';
import { cameraOffAll, cameraOnAll, muteAll, unmuteAll } from './participant-actions.ts';
import { clearPermissionRequests, initPermissionRequests, syncPermissionRequests } from './requests.ts';

export { setLocked };

export const roomLocked = (room: Room | null | undefined): boolean => isRoomLocked(parseRoomMeta(room?.metadata));
export const roomWaitingRoom = (room: Room | null | undefined): boolean =>
    isWaitingRoomOn(parseRoomMeta(room?.metadata));
export const roomModeration = (room: Room | null | undefined): Moderation =>
    moderationOf(parseRoomMeta(room?.metadata));

// Shows or hides the host controls for your role. Recording, live streaming, captions and moderation follow it
// (onStateChange).
export function setRole(role: string): void {
    const moderator = isModerator(role);
    const host = role === ROLES.HOST;
    els.room.classList.toggle('is-host', moderator);
    els.hostBadge.hidden = !moderator;
    setI18n(
        els.hostBadge,
        host ? 'common:host;[title]room:header.youAreHost' : 'common:cohost;[title]room:header.youAreCohost',
    );
    els.hostBadge.classList.toggle('cohost', !host);
    els.btnMuteAll.hidden = !moderator;
    els.btnUnmuteAll.hidden = !moderator;
    els.btnCameraOffAll.hidden = !moderator;
    els.btnCameraOnAll.hidden = !moderator;
    els.btnPeopleMore.hidden = !moderator;
    els.btnLock.hidden = !moderator;
    // Any other role attribute is no role in the app.
    setState({ role: isModerator(role) ? role : '' });
    if (!moderator) {
        closePeopleMoreMenu();
        clearWaitingList();
        clearPermissionRequests();
        closeLockDialog();
    } else {
        syncPermissionRequests();
    }
}

// Someone made host during the meeting gets a host key too, so they're still host after a page refresh.
function saveHostKey(): Promise<void> {
    const room = state.room;
    return guarded('host-key', async () => {
        try {
            const { hostKey } = await hostAction(state.token, 'host-key', {});
            if (room && state.room === room) storage.setHostKey(room.name, hostKey);
        } catch {
            /* still host for this session */
        }
    });
}

// The host made someone co-host (or took it back) or handed the host role over.
export function onRoleAttributeChanged(changed: Record<string, string>, p: ParticipantLike): void {
    if (!(ROLE_ATTRIBUTE in changed)) return;
    const role = roleOf(p);
    if (!p.isLocal) {
        const key = otherRoleChange(role);
        if (key) toast(t(`people:roles.${key}`, { name: displayName(p) }), 'info', 5000);
        return;
    }
    const was = state.role;
    if (role === was) return;
    setRole(role);
    const told = ownRoleChange(was, role);
    if (told) toast(t(`people:roles.${told.key}`), 'info', told.ms);
    if (role === ROLES.HOST) void saveHostKey();
    // The old key was replaced when the host role was handed over.
    if (was === ROLES.HOST && state.room) storage.setHostKey(state.room.name, '');
    if (state.isModerator && !isModerator(was)) void refreshWaiting();
}

export function resetHost(): void {
    setRole('');
    setLocked(false);
    resetWaitingRoom();
    clearPermissionRequests();
    closeLockDialog();
}

// What the server tells you about host actions on you (core/messages.ts routes them here by type).
const HOST_ACTION_TOASTS: Partial<Record<HostMessageType, string>> = {
    [HOST_MESSAGES.MUTED]: 'room:hostActions.muted',
    [HOST_MESSAGES.CAMERA_OFF]: 'room:hostActions.cameraOff',
    [HOST_MESSAGES.HAND_LOWERED]: 'room:hostActions.handLowered',
};

async function promptHostMediaOn(kind: 'mic' | 'camera'): Promise<void> {
    const room = state.room;
    if (!room || state.attendee) return;
    const isMic = kind === 'mic';
    const alreadyOn = isMic ? room.localParticipant.isMicrophoneEnabled : room.localParticipant.isCameraEnabled;
    if (alreadyOn) return;
    const key = isMic ? 'unmute' : 'cameraOn';
    const ok = await confirmDialog({
        title: t(`room:hostActions.${key}Title`),
        message: t(`room:hostActions.${key}Message`),
        confirmText: t(`room:hostActions.${key}Confirm`),
        cancelText: t('room:hostActions.keepOff'),
    });
    if (!ok || state.room !== room) return;
    if (isMic) await setMicrophoneOn(true);
    else await setCameraOn(true);
}

export function initHostUi(): void {
    for (const type of Object.values(HOST_MESSAGES)) {
        const key = HOST_ACTION_TOASTS[type];
        if (key) onHostMessage(type, () => toast(t(key), 'info', 5000));
    }
    onHostMessage(HOST_MESSAGES.UNMUTE_REQUEST, () => void promptHostMediaOn('mic'));
    onHostMessage(HOST_MESSAGES.CAMERA_ON_REQUEST, () => void promptHostMediaOn('camera'));
    initHostControls();
    initPermissionRequests();
    initLock();
    els.btnMuteAll.addEventListener('click', fireAndForget(muteAll));
    els.btnUnmuteAll.addEventListener('click', fireAndForget(unmuteAll));
    els.btnCameraOffAll.addEventListener('click', fireAndForget(cameraOffAll));
    els.btnCameraOnAll.addEventListener('click', fireAndForget(cameraOnAll));
}
