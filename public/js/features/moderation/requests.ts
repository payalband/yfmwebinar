// SPDX-License-Identifier: AGPL-3.0-only
// Participant-side media permission requests: lets guests ask hosts and co-hosts for mic, camera, or screen access.
import { PERMISSION_REQUEST_TOPIC, isModerator } from '../../../../shared/constants.ts';
import type { MediaRequestKind } from '../../../../shared/constants.ts';
import { decodeMediaRequest, encodeMediaRequest } from '../../../../shared/protocol.ts';
import { publishData } from '../../infrastructure/livekit/index.ts';
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, remotePeople, roleOf } from '../../common/utils.ts';
import { onDataMessage } from '../../core/messages.ts';
import { state } from '../../core/state.ts';

const REQUEST_COOLDOWN_MS = 5000;
const lastSentAt = new Map<MediaRequestKind, number>();

const RESTRICTED_KEYS: Record<MediaRequestKind, string> = {
    mic: 'micHostsOnly',
    camera: 'cameraHostsOnly',
    screen: 'screenShareHostsOnly',
};

export async function requestMediaPermission(kind: MediaRequestKind): Promise<void> {
    const room = state.room;
    if (!room || state.attendee || state.isModerator) return;
    const moderators = remotePeople(room)
        .filter((p) => isModerator(roleOf(p)))
        .map((p) => p.identity);
    if (!moderators.length) {
        toast(t(`room:moderation.${RESTRICTED_KEYS[kind]}`));
        return;
    }
    const now = Date.now();
    const prev = lastSentAt.get(kind) ?? 0;
    if (now - prev < REQUEST_COOLDOWN_MS) {
        toast(t(`room:moderation.requestSent.${kind}`));
        return;
    }
    lastSentAt.set(kind, now);
    try {
        await publishData(room, encodeMediaRequest('request', kind), {
            reliable: true,
            topic: PERMISSION_REQUEST_TOPIC,
            destinationIdentities: moderators,
        });
        toast(t(`room:moderation.requestSent.${kind}`), 'info', 4500);
    } catch (err) {
        lastSentAt.delete(kind);
        toast(errorMessage(err), 'error');
    }
}

export function resetMediaRequests(): void {
    lastSentAt.clear();
}

export function initMediaRequests(): void {
    onDataMessage(PERMISSION_REQUEST_TOPIC, (payload, participant) => {
        if (!participant || participant.isLocal || !isModerator(roleOf(participant))) return;
        const msg = decodeMediaRequest(payload);
        if (msg?.action !== 'deny') return;
        lastSentAt.delete(msg.kind);
        toast(t(`room:moderation.requestDenied.${msg.kind}`), 'info', 5000);
    });
}
