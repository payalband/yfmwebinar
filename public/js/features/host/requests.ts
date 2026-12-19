// SPDX-License-Identifier: AGPL-3.0-only
// Participant-to-host media permission requests are disabled; keep the exported hooks so host lifecycle stays intact.
import { els } from '../../common/dom.ts';

export function clearPermissionRequests(): void {
    els.permRequestCard.hidden = true;
}

export function syncPermissionRequests(): void {
    els.permRequestCard.hidden = true;
}

export function initPermissionRequests(): void {
    clearPermissionRequests();
}
