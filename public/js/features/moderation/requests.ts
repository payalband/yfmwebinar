// SPDX-License-Identifier: AGPL-3.0-only
// Participant-side media restriction notice: tells guests when mic, camera, or screen share is restricted to hosts and
// co-hosts (no permission request is sent to hosts/co-hosts).
import type { MediaRequestKind } from '../../../../shared/constants.ts';
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { state } from '../../core/state.ts';

const RESTRICTED_KEYS: Record<MediaRequestKind, string> = {
    mic: 'micHostsOnly',
    camera: 'cameraHostsOnly',
    screen: 'screenShareHostsOnly',
};

export function requestMediaPermission(kind: MediaRequestKind): Promise<void> {
    if (!state.room || state.attendee || state.isModerator) return Promise.resolve();
    toast(t(`room:moderation.${RESTRICTED_KEYS[kind]}`), 'info', 4500);
    return Promise.resolve();
}

export function resetMediaRequests(): void {}

export function initMediaRequests(): void {}
