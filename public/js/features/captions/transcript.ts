// SPDX-License-Identifier: AGPL-3.0-only
import { displayName } from '../../common/utils/participants.ts';
import type { ParticipantLike } from '../../common/utils/participants.ts';
import type { Caption } from '../../common/utils/messages.ts';

// Map insertion order is the order in which this participant received the finished utterances.
export function appendFinalCaption(
    lines: Map<string, string>,
    agentSid: string,
    caption: Caption,
    speaker: ParticipantLike,
): boolean {
    if (!caption.final) return false;
    const key = JSON.stringify([agentSid, caption.identity, caption.id]);
    if (lines.has(key)) return false;
    lines.set(key, `${displayName(speaker)}: ${caption.text}`);
    return true;
}

export function downloadCaptionTranscript(lines: ReadonlyMap<string, string>, room: string): void {
    if (!lines.size) return;
    const blob = new Blob([[...lines.values()].join('\n'), '\n'], { type: 'text/plain;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replaceAll(':', '-');
    link.download = `captions-${room}-${stamp}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
}
