// SPDX-License-Identifier: AGPL-3.0-only
// Sharing your screen, from the lobby (lobby-screen.ts) or in the meeting (controls.ts).
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf } from '../../common/utils.ts';
import type { ScreenShareCaptureOptions } from '../../infrastructure/livekit/index.ts';

export const SCREEN_SHARE_OPTIONS = {
    audio: true,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    systemAudio: 'include',
    contentHint: 'detail',
} as const satisfies ScreenShareCaptureOptions;

export function screenShareFailed(err: unknown): void {
    // The user cancelling the browser picker is not an error.
    const name = fieldOf(err, 'name');
    if (name === 'NotAllowedError' || name === 'AbortError') return;
    toast(t('room:screenShareFailed', { message: fieldOf(err, 'message') || String(err) }), 'error');
}
