// SPDX-License-Identifier: AGPL-3.0-only
// The meeting's conversations (with everyone, and one per person you chat with privately) and what Download chat
// saves. They're held in one session object, which leaving the meeting replaces as a whole.
import { PUBLIC } from './model.ts';
import type { ChatMessage, ConversationState } from './model.ts';
import type { HistoryEntry } from './export.ts';
import type { PresenceRow } from './render.ts';
import { els } from '../../common/dom.ts';
import { setI18n } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { displayName, pictureOf } from '../../common/utils.ts';

// A group of consecutive messages from one sender (see continuesGroup).
export interface MessageGroup {
    type: 'msg';
    identity: string;
    ts: number;
    bubbles: HTMLElement;
}

// The chat with everyone or with one person. `last` is the most recent item in `list`, used to merge follow-up
// messages / presence events into it; `preview` is the latest message for the private chat list.
export interface Conversation extends ConversationState {
    name: string;
    list: HTMLElement;
    last: MessageGroup | PresenceRow | null;
}

// A message as the chat shows it.
export type TextMessage = ChatMessage & { text: string };
export type FileMessage = ChatMessage & { file: { name: string; size: number; type: string } };

// What the chat keeps for one meeting.
interface ChatSession {
    // By key: PUBLIC, or the other person's identity.
    conversations: Map<string, Conversation>;
    // Everything shown in the chat, for "Download chat" (see formatChatTranscript). `from` / `to` are null for you.
    history: HistoryEntry[];
    // Join / leave rows, re-rendered when the language changes.
    presenceRows: PresenceRow[];
    // Object URLs of shared files, revoked when the meeting ends.
    fileUrls: Set<string>;
}

const newSession = (): ChatSession => ({
    conversations: new Map(),
    history: [],
    presenceRows: [],
    fileUrls: new Set(),
});

export let session = newSession();

// Leaving the meeting: everything of it goes (its files' URLs too).
export function resetSession(): void {
    session.fileUrls.forEach((url) => URL.revokeObjectURL(url));
    session = newSession();
}

export const isPresent = (identity: string): boolean => Boolean(state.room?.remoteParticipants.get(identity));

export const nameOf = (identity: string): string => {
    const p = state.room?.remoteParticipants.get(identity);
    return p ? displayName(p) : session.conversations.get(identity)?.name || identity;
};

// Their picture while they're in the meeting (see pictureOf).
export const pictureFor = (identity: string): string => pictureOf(state.room?.remoteParticipants.get(identity));

export function renderEmpty(conv: Conversation): void {
    if (conv.list.children.length) return;
    const li = document.createElement('li');
    li.className = 'chat-empty';
    if (conv.key === PUBLIC) setI18n(li, 'chat:empty');
    else setI18n(li, 'chat:dm.empty', { name: conv.name });
    conv.list.append(li);
}

export function conversation(key: string, name?: string): Conversation {
    let conv = session.conversations.get(key);
    if (!conv) {
        let list = els.chatMessages;
        if (key !== PUBLIC) {
            list = document.createElement('ol');
            list.className = 'chat-messages';
            list.setAttribute('aria-live', 'polite');
        }
        conv = { key, name: name || '', list, last: null, unread: 0, lastTs: 0, preview: null };
        session.conversations.set(key, conv);
        renderEmpty(conv);
    } else if (name && name !== conv.name) {
        conv.name = name;
        const empty = conv.list.querySelector('.chat-empty');
        if (empty && key !== PUBLIC) setI18n(empty, 'chat:dm.empty', { name });
    }
    return conv;
}

export function scrollToBottom(list: HTMLElement): void {
    list.scrollTop = list.scrollHeight;
}

// Applies a DOM change, keeping the list pinned to the bottom if the user was already there.
export function updateChat(conv: Conversation, mutate: (list: HTMLElement) => void): void {
    const list = conv.list;
    list.querySelector('.chat-empty')?.remove();
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    mutate(list);
    if (nearBottom) scrollToBottom(list);
}

export function fileUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    session.fileUrls.add(url);
    return url;
}
