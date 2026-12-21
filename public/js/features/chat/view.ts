// SPDX-License-Identifier: AGPL-3.0-only
// The chat panel's views: the Everyone and Private tabs, the list of private chats, one private chat, the unread
// badges and the message box (who you write to, and whether you may).
import { canChat } from '../../../../shared/room-meta.ts';
import { PUBLIC, canSendFrom, composerTarget, privateChatItems, unreadCounts } from './model.ts';
import type { ChatParty } from './model.ts';
import { createDmRow, updateDmButton } from './render.ts';
import { els, setBadge, setPressed } from '../../common/dom.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import { setEmojiPickerOpen } from './emoji-picker.ts';
import { locale, setI18n } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { focusFirst, returnFocusFrom } from '../../common/ui/focus.ts';
import { closeOtherPanels } from '../../common/ui/panels.ts';
import { renderAvatar } from '../../common/ui/avatar.ts';
import { displayName, fold, colorFor, remotePeople, roleOf, sortConversations } from '../../common/utils.ts';
import { conversation, isPresent, nameOf, pictureFor, renderEmpty, scrollToBottom, session } from './conversations.ts';
import type { Conversation } from './conversations.ts';

export type Tab = 'public' | 'private';

// Which view is showing: the 'public' tab, or the 'private' tab with either the list of private chats
// (thread === null) or the chat with one person (thread = their identity, kept when switching tabs).
interface ChatView {
    open: boolean;
    tab: Tab;
    thread: string | null;
    // Folded text of the private chats search.
    dmQuery: string;
    dmListQueued: boolean;
}

const view: ChatView = { open: false, tab: 'public', thread: null, dmQuery: '', dmListQueued: false };

export const isChatOpen = (): boolean => view.open;

// The conversation on screen, or null (chat closed, or the list of private chats).
export function visibleKey(): string | null {
    if (!view.open) return null;
    if (view.tab === 'public') return PUBLIC;
    return view.thread;
}

function visibleConversation(): Conversation | undefined {
    const key = visibleKey();
    return key === null ? undefined : session.conversations.get(key);
}

export function updateBadge(): void {
    const { publicUnread, privateUnread, total: unread } = unreadCounts(session.conversations.values());
    setBadge(els.chatPublicBadge, publicUnread);
    setBadge(els.chatPrivateBadge, privateUnread);
    setBadge(els.chatBadge, unread);
    // The badge is hidden from screen readers: the button's name says how many messages are unread instead.
    if (unread) setI18n(els.btnChat, '[data-tooltip]chat:title;[aria-label]chat:titleUnread', { count: unread });
    else {
        setI18n(els.btnChat, '[data-tooltip]chat:title');
        els.btnChat.removeAttribute('aria-label');
    }
}

// The conversation on screen has been seen.
function markSeen(): void {
    const conv = visibleConversation();
    if (!conv?.unread) return;
    conv.unread = 0;
    updateBadge();
}

// ---------- Views: Everyone / Private (list of chats, or one chat) ----------

function renderThreadHeader(identity: string): void {
    const name = nameOf(identity);
    els.chatDmAvatar.style.setProperty('--avatar-bg', colorFor(identity));
    renderAvatar(els.chatDmAvatar, name, pictureFor(identity));
    els.chatDmName.textContent = name;
    const gone = !isPresent(identity);
    els.chatDmStatus.hidden = !gone;
    if (gone) setI18n(els.chatDmStatus, 'chat:dm.left');
}

export function renderView(): void {
    const isPrivate = view.tab === 'private';
    const tabs: [HTMLButtonElement, boolean][] = [
        [els.chatTabPublic, !isPrivate],
        [els.chatTabPrivate, isPrivate],
    ];
    for (const [btn, selected] of tabs) {
        btn.setAttribute('aria-selected', String(selected));
        btn.tabIndex = selected ? 0 : -1;
    }
    els.chatPublic.hidden = isPrivate;
    els.chatPrivate.hidden = !isPrivate;
    els.chatDmHome.hidden = Boolean(view.thread);
    els.chatDmThread.hidden = !view.thread;
    els.chatForm.hidden = isPrivate && !view.thread;
    els.chatExport.hidden = !state.isModerator;
    if (view.thread) {
        const conv = conversation(view.thread, nameOf(view.thread));
        if (els.chatDmMessages.firstChild !== conv.list) els.chatDmMessages.replaceChildren(conv.list);
        renderThreadHeader(view.thread);
    }
    if (isPrivate && !view.thread) renderDmList();
    setEmojiPickerOpen(false);
    updateComposer();
    markSeen();
    const conv = visibleConversation();
    if (conv) scrollToBottom(conv.list);
}

export function showTab(name: Tab, { focus = false }: { focus?: boolean } = {}): void {
    view.tab = name;
    renderView();
    if (focus) (name === 'public' ? els.chatTabPublic : els.chatTabPrivate).focus();
}

export function focusComposer(): void {
    focusFirst(els.chatInput, els.chatDmBack, els.chatDmSearch, els.chatTabPublic);
}

export function openThread(identity: string): void {
    view.tab = 'private';
    view.thread = identity;
    // Back in the list, everyone shows again.
    if (view.dmQuery) setDmQuery('');
    conversation(identity, nameOf(identity));
    renderView();
    focusComposer();
}

export function closeThread(): void {
    const identity = view.thread;
    view.thread = null;
    renderView();
    focusFirst(els.chatDmList.querySelector(`[data-identity="${CSS.escape(identity ?? '')}"]`), els.chatDmSearch);
}

// ---------- Private chats list ----------

// Everyone you may write to privately, plus whoever you already have a private chat with.
function dmItems(): ReturnType<typeof privateChatItems> {
    const people = remotePeople(state.room).map((p) => ({
        identity: p.identity,
        name: displayName(p),
        allowed: canMessagePrivately(p),
    }));
    const chats = [...session.conversations.values()]
        .filter((conv) => conv.key !== PUBLIC)
        .map((conv) => ({
            identity: conv.key,
            name: nameOf(conv.key),
            present: isPresent(conv.key),
            lastTs: conv.lastTs,
        }));
    return sortConversations(privateChatItems(people, chats), locale());
}

export function renderDmList(): void {
    if (!view.open || view.tab !== 'private' || view.thread) return;
    const focused = document.activeElement?.closest<HTMLElement>('.chat-dm-item')?.dataset.identity;
    const all = dmItems();
    const shown = view.dmQuery ? all.filter((item) => fold(item.name).includes(view.dmQuery)) : all;
    els.chatDmList.replaceChildren(
        ...shown.map((item) => createDmRow(item, session.conversations.get(item.identity), pictureFor(item.identity))),
    );
    if (focused) els.chatDmList.querySelector<HTMLElement>(`[data-identity="${CSS.escape(focused)}"]`)?.focus();
    els.chatDmEmpty.hidden = shown.length > 0;
    if (shown.length) els.chatDmEmpty.textContent = '';
    else if (view.dmQuery) setI18n(els.chatDmEmpty, 'people:noMatch', { query: els.chatDmSearch.value.trim() });
    else if (remotePeople(state.room).length) {
        setI18n(els.chatDmEmpty, canWrite() ? 'chat:placeholder.privateOff' : 'chat:placeholder.off');
    } else setI18n(els.chatDmEmpty, 'chat:dm.nobody');
}

// Coalesces bursts of messages / room events into one render.
export function queueDmList(): void {
    if (view.dmListQueued) return;
    view.dmListQueued = true;
    queueMicrotask(() => {
        view.dmListQueued = false;
        renderDmList();
    });
}

export function setDmQuery(value: string): void {
    els.chatDmSearch.value = value;
    view.dmQuery = fold(value.trim());
    renderDmList();
}

// ---------- Panel ----------

export function setChatOpen(open: boolean): void {
    view.open = open;
    if (!open) {
        setEmojiPickerOpen(false);
        returnFocusFrom(els.chatPanel, els.btnChat);
    }
    els.chatPanel.hidden = !open;
    setPressed(els.btnChat, open, 'active');
    if (open) {
        closeOtherPanels('chat');
        renderView();
        focusComposer();
    }
    requestLayout();
}

export function renderChatEmpty(): void {
    renderEmpty(conversation(PUBLIC));
}

// ---------- Composer ----------

// The host's moderation settings decide who may write (hosts and co-hosts always can). Everyone's client applies
// them to what it receives, so a message that isn't allowed reaches nobody even if its sender ignores them.
const canWrite = (): boolean => canChat(state.moderation, state.role);
export const canMessagePrivately = (p: ParticipantLike): boolean => canChat(state.moderation, state.role, roleOf(p));

// The person of a private chat, or null for everyone.
export function recipient(): ChatParty | null {
    return view.tab === 'private' && view.thread ? { identity: view.thread, name: nameOf(view.thread) } : null;
}

function updateComposer(): void {
    const to = recipient();
    const p = to && state.room?.remoteParticipants.get(to.identity);
    const target = composerTarget({
        canWrite: canWrite(),
        to: to && { present: Boolean(p), allowed: p ? canMessagePrivately(p) : false },
    });
    const allowed = canSendFrom(target);
    els.chatForm.classList.toggle('private', Boolean(to));
    for (const el of [els.chatInput, els.chatAttach, els.chatEmoji, els.chatSend]) el.disabled = !allowed;
    if (!allowed) setEmojiPickerOpen(false);
    const values = to ? { name: to.name } : undefined;
    setI18n(els.chatInput, `[placeholder]chat:placeholder.${target};[aria-label]chat:message`, values);
    const attach = to ? 'private' : 'everyone';
    setI18n(els.chatAttach, `[title]chat:attach.${attach};[aria-label]chat:attach.${attach}`, values);
}

// Keeps the private chats, the "Message privately" buttons and the message box in step with who's in the
// meeting, their names, your role and the moderation settings. If the person you're writing to leaves,
// their chat stays readable but you can't write to them anymore.
export function updateChatRecipients(): void {
    const room = state.room;
    els.chatExport.hidden = !state.isModerator;
    session.conversations.forEach((conv) => {
        const p = conv.key !== PUBLIC && room?.remoteParticipants.get(conv.key);
        if (p) conversation(conv.key, displayName(p));
    });
    els.chatMessages.querySelectorAll<HTMLButtonElement>('.msg-dm').forEach((btn) => {
        const p = room?.remoteParticipants.get(btn.dataset.identity ?? '');
        updateDmButton(btn, p ? displayName(p) : '', p ? canMessagePrivately(p) : false);
    });
    if (view.thread) renderThreadHeader(view.thread);
    updateComposer();
    queueDmList();
}

// "Send private message" from the People panel, or a message's "Message privately" button.
export function openPrivateChat(identity: string): void {
    if (!view.open) setChatOpen(true);
    openThread(identity);
}

// Back to the Everyone tab, with no private chat open.
export function resetView(): void {
    view.tab = 'public';
    view.thread = null;
}

// Tabs: arrow keys move between them (and switch), like other tab lists.
const TAB_KEYS: Partial<Record<string, number | 'first' | 'last'>> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    Home: 'first',
    End: 'last',
};

export function onTabKeydown(e: KeyboardEvent): void {
    const key = TAB_KEYS[e.key];
    if (key === undefined) return;
    e.preventDefault();
    const tabs: Tab[] = ['public', 'private'];
    const rtl = getComputedStyle(els.chatPanel).direction === 'rtl';
    const step = typeof key === 'number' ? key * (rtl ? -1 : 1) : 0;
    let i = tabs.indexOf(view.tab);
    if (key === 'first') i = 0;
    else if (key === 'last') i = tabs.length - 1;
    else i = (i + step + tabs.length) % tabs.length;
    showTab(tabs[i], { focus: true });
}
