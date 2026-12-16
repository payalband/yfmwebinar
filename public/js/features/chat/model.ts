// SPDX-License-Identifier: AGPL-3.0-only
// The chat's rules, without the DOM (chat.ts shows them): which messages share a header, unread counts, what the
// message box lets you do, who is in the private chats list and who a message was from / to in the transcript.
// Unit tested in Node.
import { truncate } from '../../common/utils.ts';

// The key of the conversation with everyone; private ones are keyed by the other person's identity.
export const PUBLIC = '';

// Consecutive messages from the same sender within this window share one header.
export const GROUP_WINDOW_MS = 3 * 60_000;

// Someone in a private chat.
export interface ChatParty {
    identity: string;
    name: string;
}

// A message (or file) in the chat: `partner` is the other person of a private one, null for everyone. `name` is
// the sender's ('' for you).
export interface ChatMessage {
    identity: string;
    name: string;
    ts: number;
    mine: boolean;
    partner: ChatParty | null;
}

// The latest message of a private chat, as the private chats list shows it.
export interface MessagePreview {
    mine: boolean;
    text: string;
    isFile: boolean;
}

// What the rules here keep of a conversation (`key` is PUBLIC or the other person's identity).
export interface ConversationState {
    key: string;
    unread: number;
    lastTs: number;
    preview: MessagePreview | null;
}

// A conversation's latest item: a group of messages from one sender, or a join / leave row.
export type LastItem = { type: 'msg'; identity: string; ts: number } | { type: 'event' };

// What the message box is for (see composerTarget).
export type ComposerTarget = 'everyone' | 'private' | 'off' | 'privateOff' | 'left';

// A row of the private chats list (`here`: they're in the meeting).
export interface PrivateChatItem {
    identity: string;
    name: string;
    here: boolean;
    lastTs: number;
}

// Whether `msg` joins the group `last` (the conversation's latest item) instead of starting one.
export const continuesGroup = (
    last: LastItem | null,
    { identity, ts }: Pick<ChatMessage, 'identity' | 'ts'>,
): boolean => last?.type === 'msg' && last.identity === identity && ts - last.ts < GROUP_WINDOW_MS;

// Unread messages with everyone and in private chats, from the conversations ({ key, unread }).
export function unreadCounts(conversations: Iterable<ConversationState>): {
    publicUnread: number;
    privateUnread: number;
    total: number;
} {
    let privateUnread = 0;
    let publicUnread = 0;
    for (const conv of conversations) {
        if (conv.key === PUBLIC) publicUnread += conv.unread;
        else privateUnread += conv.unread;
    }
    return { publicUnread, privateUnread, total: publicUnread + privateUnread };
}

// Notes a message in its conversation: the private chats list shows the latest (`preview`) and when (`lastTs`), and
// one from someone else counts as unread unless that conversation is on screen (`visibleKey`).
export function noteMessage(
    conv: ConversationState,
    msg: Pick<ChatMessage, 'ts' | 'mine'>,
    previewText: string,
    { isFile = false, visibleKey }: { isFile?: boolean; visibleKey: string | null },
): void {
    conv.lastTs = Math.max(conv.lastTs, msg.ts);
    conv.preview = { mine: msg.mine, text: truncate(previewText.replace(/\s+/g, ' '), 80), isFile };
    if (!msg.mine && conv.key !== visibleKey) conv.unread += 1;
}

// What the message box is for (chat:placeholder.*): 'everyone' or 'private' when you may write, otherwise 'off'
// (the host turned chat off for you), 'privateOff' (private messages to them are off) or 'left' (they're gone).
// `to` is the private chat's person ({ present, allowed }), or null for the chat with everyone.
export function composerTarget({
    canWrite,
    to,
}: {
    canWrite: boolean;
    to: { present: boolean; allowed: boolean } | null;
}): ComposerTarget {
    if (!to) return canWrite ? 'everyone' : 'off';
    if (!to.present) return 'left';
    if (to.allowed) return 'private';
    return canWrite ? 'privateOff' : 'off';
}

export const canSendFrom = (target: ComposerTarget): boolean => target === 'everyone' || target === 'private';

// The private chats list: everyone you may write to privately (`people`: { identity, name, allowed }), plus whoever
// you already have a private chat with (`chats`: { identity, name, present, lastTs }), newest chat first by the
// caller's sort.
export function privateChatItems(
    people: readonly (ChatParty & { allowed: boolean })[],
    chats: readonly (ChatParty & { present: boolean; lastTs: number })[],
): PrivateChatItem[] {
    const items = new Map<string, Omit<PrivateChatItem, 'lastTs'>>();
    for (const p of people) {
        if (p.allowed) items.set(p.identity, { identity: p.identity, name: p.name, here: true });
    }
    for (const chat of chats) {
        if (chat.lastTs) items.set(chat.identity, { identity: chat.identity, name: chat.name, here: chat.present });
    }
    const lastTs = new Map(chats.map((chat) => [chat.identity, chat.lastTs || 0]));
    return [...items.values()].map((item) => ({ ...item, lastTs: lastTs.get(item.identity) || 0 }));
}

// For the transcript: who sent a message and, if private, who it went to (null for you).
export const historyParties = ({
    name,
    mine,
    partner,
}: Pick<ChatMessage, 'name' | 'mine' | 'partner'>): { from: string | null; to: string | null | undefined } => ({
    from: mine ? null : name,
    to: partner ? (mine ? partner.name : null) : undefined,
});
