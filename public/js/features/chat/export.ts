// SPDX-License-Identifier: AGPL-3.0-only
// "Download chat": the meeting's chat as a text file (see formatChatTranscript).
import { locale, t } from '../../common/i18n.ts';
import { formatChatTranscript } from '../../common/utils.ts';
import type { TranscriptEntry } from '../../common/utils.ts';

// What was shown in the chat (see formatChatTranscript): a message or file, `from` / `to` null for you, or a join /
// leave event.
export type HistoryEntry =
    | {
          ts: number;
          from: string | null;
          to?: string | null;
          text?: string;
          file?: { name: string; size: number };
          event?: undefined;
      }
    | { ts: number; name: string; event: 'joined' | 'left' };

const pad = (n: number): string => String(n).padStart(2, '0');

// `history`: what was shown in the chat, oldest first. Returns false if there's nothing to download.
export function downloadChatTranscript(history: readonly HistoryEntry[], room: string): boolean {
    if (!history.length) return false;
    const now = new Date();
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const you = t('common:you');
    const entries = history.map((e): TranscriptEntry =>
        e.event ? e : { ...e, from: e.from ?? you, to: e.to === null ? you : e.to },
    );
    const transcript = formatChatTranscript(entries, { room, exportedAt: now.getTime(), t, locale: locale() });
    const blob = new Blob([transcript], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chat-${room}-${stamp}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
    return true;
}
