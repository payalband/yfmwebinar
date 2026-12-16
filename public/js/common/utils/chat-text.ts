// SPDX-License-Identifier: AGPL-3.0-only
// The chat's text and files: links, big emojis, safe file names, the private chats order and "Download chat".
import { formatBytes, formatDateTime, formatTime } from './format.ts';
import type { Translate } from './format.ts';

export interface TextPart {
    value: string;
    isLink: boolean;
}

// A line of the chat transcript: a message (`to` marks a private one) or someone coming or going.
export type TranscriptEntry =
    | { ts: number; from: string; to?: string; text?: string; file?: { name: string; size: number }; event?: undefined }
    | { ts: number; name: string; event: 'joined' | 'left' };

// Splits text into plain and http(s) URL segments, e.g. for safe DOM linkification.
export function splitLinks(text: string): TextPart[] {
    return text
        .split(/(https?:\/\/[^\s<>"']+)/g)
        .map((value, i) => ({ value, isLink: i % 2 === 1 }))
        .filter((part) => part.value);
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|\s)+$/u;

// 1-3 emojis and nothing else ("😃", "👍🏽", "👨‍👩‍👧"), shown bigger in the chat.
export function isEmojiOnly(text: string, max = 3): boolean {
    if (!text || !EMOJI_ONLY.test(text) || !/\p{Extended_Pictographic}/u.test(text)) return false;
    const graphemes = [...new Intl.Segmenter().segment(text.replace(/\s+/g, ''))];
    return graphemes.length <= max;
}

// Private chat list: conversations with messages first (latest on top), then everyone else by name.
export function sortConversations<T extends { lastTs?: number; name: string }>(
    items: readonly T[],
    locale = 'en',
): T[] {
    return [...items].sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0) || a.name.localeCompare(b.name, locale));
}

// A received file name is shown and used for the download, so path separators and control characters go.
export function safeFileName(name: unknown): string {
    const clean = String(name ?? '')
        .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_')
        .trim()
        .replace(/^\.+/, '');
    return clean.slice(-120) || 'file';
}

// Image types that are safe to show inline. Anything else (SVG, HTML...) is only offered as a download.
const PREVIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
export const isPreviewableImage = (mimeType: unknown): boolean => PREVIEW_TYPES.has(String(mimeType).toLowerCase());

// Plain-text chat transcript for "Download chat". Entries: { ts, from, to?, text?, file?: { name, size } }
// for messages (`to` marks a private one) and { ts, name, event: 'joined' | 'left' } for people coming and going.
export function formatChatTranscript(
    entries: readonly TranscriptEntry[],
    {
        room,
        exportedAt = Date.now(),
        t,
        locale = 'en',
    }: { room: string; exportedAt?: number; t: Translate; locale?: string },
): string {
    const time = (ts: number) => formatTime(ts, locale);
    const lines = entries.map((e) => {
        if (e.event) return `[${time(e.ts)}] ${t(`chat:transcript.${e.event}`, { name: e.name })}`;
        const who = e.to ? t('chat:transcript.private', { from: e.from, to: e.to }) : e.from;
        const body = e.file ? `📎 ${e.file.name} (${formatBytes(e.file.size, locale)})` : e.text;
        return `[${time(e.ts)}] ${who}: ${body}`;
    });
    return [t('chat:transcript.title', { room, date: formatDateTime(exportedAt, locale) }), '', ...lines, ''].join(
        '\n',
    );
}
