// SPDX-License-Identifier: AGPL-3.0-only
// The chat's DOM: message groups and bubbles, shared files, join / leave rows and rows of the private chats list.
// Nothing here keeps state; chat.ts decides what goes where.
import { setBadge } from '../../common/dom.ts';
import { locale, setI18n, t } from '../../common/i18n.ts';
import { colorFor, formatBytes, formatNumber, formatTime, splitLinks, summarizeNames } from '../../common/utils.ts';
import { renderAvatar } from '../../common/ui/avatar.ts';
import type { ChatMessage, ConversationState, PrivateChatItem } from './model.ts';

export type PresenceKind = 'joined' | 'left';

// A join / leave row: who (`names`, by identity) and the time of the latest.
export interface PresenceRow {
    type: 'event';
    kind: PresenceKind;
    li: HTMLLIElement;
    text: HTMLSpanElement;
    time: HTMLTimeElement;
    names: Map<string, string>;
    ts: number;
}

// Shows how sending a file goes.
export interface FileSending {
    progress(fraction: number): void;
    done(): void;
    failed(): void;
}

const EVENT_ICONS: Record<PresenceKind, string> = {
    joined: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>',
    left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
};
const FILE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm4 18H6V4h7v5h5v11Z"/></svg>';
export const ATTACH_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.5 6v11.5a4 4 0 0 1-8 0V5a2.5 2.5 0 0 1 5 0v10.5a1 1 0 0 1-2 0V6H10v9.5a2.5 2.5 0 0 0 5 0V5a4 4 0 0 0-8 0v12.5a5.5 5.5 0 0 0 11 0V6h-1.5Z"/></svg>';
export const MESSAGE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm-2 12H6v-2h12v2Zm0-3H6V9h12v2Zm0-3H6V6h12v2Z"/></svg>';
const DM_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm0 14H5.2L4 17.2V4h16v12Z"/></svg>';

// `picture`: theirs, if they're a signed-in host (see pictureOf).
function avatarEl(identity: string, name: string, picture: string): HTMLSpanElement {
    const avatar = document.createElement('span');
    avatar.className = 'msg-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.style.setProperty('--avatar-bg', colorFor(identity));
    renderAvatar(avatar, name, picture);
    return avatar;
}

export function timeEl(ts: number): HTMLTimeElement {
    const time = document.createElement('time');
    time.dateTime = new Date(ts).toISOString();
    time.textContent = formatTime(ts, locale());
    return time;
}

// Message text, with links (http/https only, see splitLinks) that open in a new tab.
export function linkify(container: HTMLElement, text: string): void {
    for (const { value, isLink } of splitLinks(text)) {
        if (!isLink) {
            container.append(document.createTextNode(value));
            continue;
        }
        const a = document.createElement('a');
        a.href = value;
        a.textContent = value;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        container.append(a);
    }
}

// The "Message privately" button of someone's messages (hidden when you may not write to them privately).
export function updateDmButton(btn: HTMLButtonElement, name: string, allowed: boolean): void {
    btn.hidden = !allowed;
    if (name) setI18n(btn, '[title]chat:replyPrivately;[aria-label]chat:replyPrivately', { name });
}

// A group of consecutive messages from one sender. In a private chat only the time is shown: who's who is clear
// from the header and the side. `dm` ({ allowed, open }) is the "Message privately" button of others' public
// messages; `picture` is the sender's (see pictureOf). Returns the group and where its bubbles go.
export function createMessageGroup(
    { identity, name, ts, mine, partner }: ChatMessage,
    dm: { allowed: boolean; open(): void },
    picture = '',
): { li: HTMLLIElement; bubbles: HTMLDivElement } {
    const li = document.createElement('li');
    li.className = `msg-group${mine ? ' mine' : ''}${partner ? ' private' : ''}`;

    const content = document.createElement('div');
    content.className = 'msg-content';
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    if (!mine && !partner) {
        li.append(avatarEl(identity, name, picture));
        const author = document.createElement('span');
        author.className = 'msg-author';
        author.textContent = name;
        meta.append(author);
    }
    meta.append(timeEl(ts));
    if (!mine && !partner) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ghost-btn msg-dm';
        btn.dataset.identity = identity;
        btn.innerHTML = DM_ICON;
        updateDmButton(btn, name, dm.allowed);
        btn.addEventListener('click', dm.open);
        meta.append(btn);
    }
    const bubbles = document.createElement('div');
    bubbles.className = 'msg-bubbles';
    content.append(meta, bubbles);
    li.append(content);
    return { li, bubbles };
}

// A bubble's title is its time; `data-ts` lets it follow language changes.
export function createBubble(className: string, ts: number): HTMLDivElement {
    const bubble = document.createElement('div');
    bubble.className = className;
    bubble.dir = 'auto';
    bubble.dataset.ts = String(ts);
    bubble.title = formatTime(ts, locale());
    return bubble;
}

// A file's size; `data-bytes` lets it follow language changes.
export function showFileSize(el: HTMLElement, bytes: number): void {
    el.removeAttribute('data-i18n');
    el.removeAttribute('data-i18n-options');
    el.dataset.bytes = String(bytes);
    el.textContent = formatBytes(bytes, locale());
}

// A file bubble with a download link to `url` (and a preview for images, `preview`; `onImageLoad` runs once it's
// shown). Returns the bubble and a handle to show sending progress.
export function createFileBubble({
    file,
    url,
    ts,
    preview,
    onImageLoad,
}: {
    file: { name: string; size: number };
    url: string;
    ts: number;
    preview: boolean;
    onImageLoad(): void;
}): { bubble: HTMLDivElement; sending: FileSending } {
    const bubble = createBubble('msg-text msg-file', ts);
    if (preview) {
        const a = document.createElement('a');
        a.className = 'msg-file-preview';
        a.href = url;
        a.download = file.name;
        const img = document.createElement('img');
        img.src = url;
        img.alt = file.name;
        img.addEventListener('load', onImageLoad, { once: true });
        a.append(img);
        bubble.append(a);
    }
    const link = document.createElement('a');
    link.className = 'msg-file-link';
    link.href = url;
    link.download = file.name;
    setI18n(link, '[title]chat:file.download', { name: file.name });
    link.innerHTML = FILE_ICON;
    const label = document.createElement('span');
    label.className = 'msg-file-label';
    const fileName = document.createElement('span');
    fileName.className = 'msg-file-name';
    fileName.textContent = file.name;
    const size = document.createElement('small');
    size.className = 'msg-file-size';
    showFileSize(size, file.size);
    label.append(fileName, size);
    link.append(label);
    bubble.append(link);

    const sending: FileSending = {
        progress(fraction) {
            bubble.classList.add('sending');
            const percent = formatNumber(Math.floor(fraction * 100) / 100, locale(), { style: 'percent' });
            setI18n(size, 'chat:file.sending', { percent });
        },
        done() {
            bubble.classList.remove('sending');
            showFileSize(size, file.size);
        },
        failed() {
            bubble.classList.remove('sending');
            bubble.classList.add('failed');
            setI18n(size, 'chat:file.notSent');
        },
    };
    return { bubble, sending };
}

// A join / leave row; renderPresence fills in who.
export function createPresenceRow(kind: PresenceKind, ts: number): PresenceRow {
    const li = document.createElement('li');
    li.className = `chat-event ${kind}`;
    const icon = document.createElement('span');
    icon.className = 'chat-event-icon';
    icon.innerHTML = EVENT_ICONS[kind] || '';
    const text = document.createElement('span');
    text.className = 'chat-event-text';
    const time = timeEl(ts);
    li.append(icon, text, time);
    return { type: 'event', kind, li, text, time, names: new Map(), ts };
}

// `entry` (createPresenceRow) with its `names` and `ts`.
export function renderPresence(entry: PresenceRow): void {
    const names = [...entry.names.values()];
    const key = `chat:presence.${entry.kind}`;
    entry.text.replaceChildren(t(key, { names: summarizeNames(names, t) }));
    entry.li.title = t(key, { names: t('common:names.list', { names }) });
    entry.time.dateTime = new Date(entry.ts).toISOString();
    entry.time.textContent = formatTime(entry.ts, locale());
}

function dmPreview(conv: ConversationState | undefined): string {
    if (!conv?.preview) return '';
    const { mine, text } = conv.preview;
    return mine ? t('chat:dm.you', { text }) : text;
}

// A row of the private chats list: `item` ({ identity, name, here }), its conversation `conv`, if any, and the
// person's `picture` (see pictureOf).
export function createDmRow(item: PrivateChatItem, conv: ConversationState | undefined, picture = ''): HTMLLIElement {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chat-dm-item';
    btn.dataset.identity = item.identity;
    btn.classList.toggle('unread', Boolean(conv?.unread));
    btn.classList.toggle('gone', !item.here);

    const text = document.createElement('span');
    text.className = 'chat-dm-text';
    const name = document.createElement('span');
    name.className = 'chat-dm-item-name';
    name.dir = 'auto';
    name.textContent = item.name;
    const preview = document.createElement('span');
    preview.className = 'chat-dm-preview';
    preview.dir = 'auto';
    preview.textContent = item.here ? dmPreview(conv) : t('chat:dm.left');
    if (item.here && conv?.preview?.isFile) preview.insertAdjacentHTML('afterbegin', ATTACH_ICON);
    text.append(name, preview);

    const side = document.createElement('span');
    side.className = 'chat-dm-side';
    if (conv?.lastTs) side.append(timeEl(conv.lastTs));
    if (conv?.unread) {
        const badge = document.createElement('span');
        badge.className = 'badge chat-dm-badge';
        setBadge(badge, conv.unread);
        side.append(badge);
    }
    btn.append(avatarEl(item.identity, item.name, picture), text, side);
    li.append(btn);
    return li;
}
