// SPDX-License-Identifier: AGPL-3.0-only
// Host and co-host queue for participant requests to turn on their microphone, camera, or screen share.
import { PERMISSION_REQUEST_TOPIC, PERMS_ATTRIBUTE, isModerator } from '../../../../shared/constants.ts';
import type { MediaRequestKind } from '../../../../shared/constants.ts';
import { decodeMediaRequest, encodeMediaRequest } from '../../../../shared/protocol.ts';
import { effectiveMedia, parseMediaPerms } from '../../../../shared/room-meta.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { publishData } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { displayName, errorMessage, guarded, roleOf } from '../../common/utils.ts';
import { onDataMessage } from '../../core/messages.ts';
import { state } from '../../core/state.ts';
import { onModerationChanged } from '../moderation/index.ts';
import { playSound } from '../sounds/index.ts';

interface PendingRequest {
    identity: string;
    name: string;
    kinds: Set<MediaRequestKind>;
}

let queue: PendingRequest[] = [];

function canAcceptKind(identity: string, kind: MediaRequestKind): boolean {
    const p = state.room?.getParticipantByIdentity(identity);
    if (!p || p.isLocal || isModerator(roleOf(p))) return false;
    const allowed = effectiveMedia(state.moderation, roleOf(p), parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]));
    return !allowed[kind];
}

function pruneQueue(): void {
    if (!state.isModerator || !state.room) {
        queue = [];
        return;
    }
    const next: PendingRequest[] = [];
    for (const item of queue) {
        const p = state.room.getParticipantByIdentity(item.identity);
        if (!p || isModerator(roleOf(p))) continue;
        item.name = displayName(p);
        for (const kind of [...item.kinds]) {
            if (!canAcceptKind(item.identity, kind)) item.kinds.delete(kind);
        }
        if (item.kinds.size) next.push(item);
    }
    queue = next;
}

function renderCard(): void {
    pruneQueue();
    if (!state.isModerator || !queue.length) {
        els.permRequestCard.hidden = true;
        return;
    }
    const current = queue[0];
    const kindLabels = [...current.kinds].map((k) => t(`people:permRequest.kinds.${k}`));
    if (queue.length === 1) {
        setI18n(els.permRequestTitle, 'people:permRequest.title', { name: current.name });
    } else {
        setI18n(els.permRequestTitle, 'people:permRequest.titleMany', {
            name: current.name,
            count: queue.length - 1,
        });
    }
    els.permRequestBody.textContent = t('people:permRequest.body', {
        items: t('common:names.list', { names: kindLabels }),
    });
    els.permRequestCard.hidden = false;
}

function removeRequest(identity: string): void {
    queue = queue.filter((item) => item.identity !== identity);
    renderCard();
}

async function allowCurrent(): Promise<void> {
    const current = queue[0];
    if (!current || !state.isModerator) return;
    const patch = {
        ...(current.kinds.has('mic') ? { mic: true } : {}),
        ...(current.kinds.has('camera') ? { camera: true } : {}),
        ...(current.kinds.has('screen') ? { screen: true } : {}),
    };
    els.permRequestAllow.disabled = true;
    els.permRequestDeny.disabled = true;
    try {
        await guarded(`perm-request:${current.identity}`, () =>
            hostAction(state.token, 'permissions', { identity: current.identity, ...patch }),
        );
        removeRequest(current.identity);
    } catch (err) {
        toast(errorMessage(err), 'error');
        renderCard();
    } finally {
        els.permRequestAllow.disabled = false;
        els.permRequestDeny.disabled = false;
    }
}

async function denyCurrent(): Promise<void> {
    const current = queue[0];
    const room = state.room;
    if (!current || !room || !state.isModerator) return;
    const kinds = [...current.kinds];
    removeRequest(current.identity);
    if (!room.getParticipantByIdentity(current.identity)) return;
    for (const kind of kinds) {
        await publishData(room, encodeMediaRequest('deny', kind), {
            reliable: true,
            topic: PERMISSION_REQUEST_TOPIC,
            destinationIdentities: [current.identity],
        }).catch(() => {});
    }
}

export function clearPermissionRequests(): void {
    queue = [];
    els.permRequestCard.hidden = true;
}

export function syncPermissionRequests(): void {
    renderCard();
}

export function initPermissionRequests(): void {
    onDataMessage(PERMISSION_REQUEST_TOPIC, (payload, participant) => {
        if (!state.isModerator || !state.room || !participant || participant.isLocal) return;
        const msg = decodeMediaRequest(payload);
        if (msg?.action !== 'request') return;
        if (!canAcceptKind(participant.identity, msg.kind)) return;

        const existing = queue.find((item) => item.identity === participant.identity);
        const isFresh = !existing || !existing.kinds.has(msg.kind);
        if (existing) {
            existing.name = displayName(participant);
            existing.kinds.add(msg.kind);
        } else {
            queue.push({ identity: participant.identity, name: displayName(participant), kinds: new Set([msg.kind]) });
        }
        renderCard();
        if (isFresh) void playSound('hand');
    });

    onModerationChanged(syncPermissionRequests);
    els.permRequestAllow.addEventListener('click', () => void allowCurrent());
    els.permRequestDeny.addEventListener('click', () => void denyCurrent());
}
