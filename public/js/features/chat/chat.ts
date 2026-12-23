// SPDX-License-Identifier: AGPL-3.0-only
// The chat: messages and files to everyone or in private, join / leave rows and Download chat. The rules are in
// model.ts, the LiveKit side in transport.ts, the conversations in conversations.ts, the panel in view.ts and the
// DOM pieces in render.ts.
import { FILE_MAX_BYTES, isModerator } from '../../../../shared/constants.ts';
import {
    createChatReceiver,
    registerChatStreams,
    sendChatFile,
    sendChatText,
    unregisterChatStreams,
} from './transport.ts';
import type { ReceivedFile, ReceivedMessage } from './transport.ts';
import { downloadChatTranscript } from './export.ts';
import { PUBLIC, continuesGroup, historyParties, noteMessage } from './model.ts';
import type { ChatMessage, ChatParty } from './model.ts';
import {
    ATTACH_ICON,
    MESSAGE_ICON,
    createBubble,
    createFileBubble,
    createMessageGroup,
    createPresenceRow,
    linkify,
    renderPresence,
} from './render.ts';
import type { FileSending, PresenceKind } from './render.ts';
import { els, targetElement } from '../../common/dom.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';
import { initEmojiPicker, setEmojiPickerOpen } from './emoji-picker.ts';
import { locale, localize, onLanguageChanged, t } from '../../common/i18n.ts';
import { onModerationChanged } from '../moderation/index.ts';
import { onStateChange, state } from '../../core/state.ts';
import { playSound } from '../sounds/index.ts';
import { registerPanel } from '../../common/ui/panels.ts';
import { toast } from '../../common/ui/toast.ts';
import {
    fireAndForget,
    formatBytes,
    formatTime,
    isEmojiOnly,
    isPreviewableImage,
    roleOf,
    safeFileName,
    truncate,
} from '../../common/utils.ts';
import { addPersonMenuItem } from '../people/index.ts';
import { conversation, fileUrl, pictureFor, renderEmpty, resetSession, session, updateChat } from './conversations.ts';
import type { Conversation, FileMessage, TextMessage } from './conversations.ts';
import {
    canMessagePrivately,
    closeThread,
    isChatOpen,
    onTabKeydown,
    openPrivateChat,
    openThread,
    queueDmList,
    recipient,
    renderDmList,
    renderView,
    resetView,
    setChatOpen,
    setDmQuery,
    showTab,
    updateBadge,
    updateChatRecipients,
    visibleKey,
} from './view.ts';

export { canMessagePrivately, openPrivateChat, setChatOpen, updateChatRecipients };

export function renderChatEmpty(): void {
    renderEmpty(conversation(PUBLIC));
}

// The "Message privately" button of someone's public messages.
function privateMessageButton(identity: string): { allowed: boolean; open(): void } {
    const p = state.room?.remoteParticipants.get(identity);
    return { allowed: p ? canMessagePrivately(p) : false, open: () => openPrivateChat(identity) };
}

function appendBubble(conv: Conversation, bubble: HTMLElement, msg: ChatMessage): void {
    const { identity, ts } = msg;
    updateChat(conv, (list) => {
        let group = conv.last?.type === 'msg' && continuesGroup(conv.last, msg) ? conv.last : null;
        if (!group) {
            const created = createMessageGroup(msg, privateMessageButton(msg.identity), pictureFor(msg.identity));
            list.append(created.li);
            group = { type: 'msg', identity, bubbles: created.bubbles, ts };
            conv.last = group;
        }
        group.bubbles.append(bubble);
        group.ts = ts;
    });
}

// Records a message in its conversation: the private chat list shows the latest, unread counts the unseen.
function track(conv: Conversation, msg: ChatMessage, previewText: string, isFile = false): void {
    noteMessage(conv, msg, previewText, { isFile, visibleKey: visibleKey() });
    updateBadge();
    if (conv.key !== PUBLIC) queueDmList();
}

const conversationOf = (msg: ChatMessage): Conversation =>
    msg.partner ? conversation(msg.partner.identity, msg.partner.name) : conversation(PUBLIC);

function addChatMessage(msg: TextMessage, { recordHistory = true }: { recordHistory?: boolean } = {}): HTMLDivElement {
    const conv = conversationOf(msg);
    const bubble = createBubble(`msg-text${isEmojiOnly(msg.text) ? ' msg-emoji' : ''}`, msg.ts);
    linkify(bubble, msg.text);
    appendBubble(conv, bubble, msg);
    track(conv, msg, msg.text);
    if (recordHistory) session.history.push({ ...historyParties(msg), ts: msg.ts, text: msg.text });
    return bubble;
}

// A file bubble with a download link (and a preview for images). Returns a handle to show sending progress.
function addFileMessage(msg: FileMessage, blob: Blob): FileSending {
    const { file } = msg;
    const conv = conversationOf(msg);
    const { bubble, sending } = createFileBubble({
        file,
        url: fileUrl(blob),
        ts: msg.ts,
        preview: isPreviewableImage(file.type),
        onImageLoad: () => updateChat(conv, () => {}),
    });
    appendBubble(conv, bubble, msg);
    track(conv, msg, file.name, true);
    session.history.push({ ...historyParties(msg), ts: msg.ts, file: { name: file.name, size: file.size } });
    return sending;
}

// Times, sizes, join / leave rows and private chats (also those not on screen) follow the language.
function relocalizeChat(): void {
    session.conversations.forEach(({ list }) => {
        if (!list.isConnected) localize(list);
        list.querySelectorAll('time').forEach((time) => {
            time.textContent = formatTime(new Date(time.dateTime), locale());
        });
        list.querySelectorAll<HTMLElement>('[data-ts]').forEach((el) => {
            el.title = formatTime(Number(el.dataset.ts), locale());
        });
        list.querySelectorAll<HTMLElement>('[data-bytes]').forEach((el) => {
            el.textContent = formatBytes(Number(el.dataset.bytes), locale());
        });
    });
    session.presenceRows.forEach(renderPresence);
    renderDmList();
}

// Someone joining or leaving.
interface PresenceEvent {
    identity: string;
    name: string;
    kind: PresenceKind;
}

function addPresenceRow(conv: Conversation, { identity, name, kind, ts }: PresenceEvent & { ts: number }): void {
    updateChat(conv, (list) => {
        let row = conv.last?.type === 'event' && conv.last.kind === kind ? conv.last : null;
        if (!row) {
            row = createPresenceRow(kind, ts);
            list.append(row.li);
            session.presenceRows.push(row);
            conv.last = row;
        }
        row.names.set(identity, name);
        row.ts = ts;
        renderPresence(row);
    });
}

// Join/leave activity: consecutive events of the same kind collapse into a single row. A private chat with
// the person also shows it, so you know why you can't write to them anymore.
export function addPresenceEvent({ identity, name, kind }: PresenceEvent): void {
    if (!state.isModerator) return;
    const ts = Date.now();
    session.history.push({ ts, name, event: kind });
    addPresenceRow(conversation(PUBLIC), { identity, name, kind, ts });
    const dm = session.conversations.get(identity);
    if (dm?.lastTs) addPresenceRow(dm, { identity, name, kind, ts });
}

// ---------- Receiving ----------

// Non-moderators still receive messages and files sent by hosts and co-hosts; moderators receive everything.
const canSeeIncoming = (identity: string): boolean =>
    state.isModerator || isModerator(roleOf(state.room?.getParticipantByIdentity(identity)));

function notify(summary: string, key: string, icon: string): void {
    const seen = key === visibleKey();
    if (!seen) toast(summary, 'info', undefined, icon);
    // Like Meet: chime only when the message could otherwise be missed.
    if (!seen || document.hidden) void playSound('chat');
}

const partnerIf = (isPrivate: boolean, from: ChatParty): ChatParty | null =>
    isPrivate ? { identity: from.identity, name: from.name } : null;

function onMessage({ identity, name, text, ts, isPrivate }: ReceivedMessage): void {
    if (!canSeeIncoming(identity)) return;
    addChatMessage({ identity, name, text, ts, mine: false, partner: partnerIf(isPrivate, { identity, name }) });
    const context = isPrivate ? 'private' : '';
    notify(
        t('chat:notify.message', { name, text: truncate(text, 60), context }),
        isPrivate ? identity : PUBLIC,
        MESSAGE_ICON,
    );
}

function onFile({ identity, name, file, blob, ts, isPrivate }: ReceivedFile): void {
    if (!canSeeIncoming(identity)) return;
    addFileMessage({ identity, name, file, ts, mine: false, partner: partnerIf(isPrivate, { identity, name }) }, blob);
    const context = isPrivate ? 'private' : '';
    notify(
        t('chat:notify.file', { name, file: truncate(file.name, 60), context }),
        isPrivate ? identity : PUBLIC,
        ATTACH_ICON,
    );
}

const streamHandlers = createChatReceiver({ session: state, onMessage, onFile });

// ---------- Sending ----------

async function sendChat(e: Event): Promise<void> {
    e.preventDefault();
    const text = els.chatInput.value.trim();
    const room = state.room;
    if (!text || !room || els.chatInput.disabled) return;
    const to = recipient();
    const msg: TextMessage = {
        identity: room.localParticipant.identity,
        name: '',
        text,
        ts: Date.now(),
        mine: true,
        partner: to,
    };
    const history = session.history;
    els.chatInput.value = '';
    setEmojiPickerOpen(false);
    // Show the message immediately instead of waiting for the network (matches sendFile).
    const bubble = addChatMessage(msg, { recordHistory: false });
    try {
        await sendChatText(room, text, to?.identity);
        history.push({ ...historyParties(msg), ts: msg.ts, text: msg.text });
    } catch (err) {
        bubble.classList.add('failed');
        if (state.room === room) {
            toast(t('chat:notSent', { message: (err instanceof Error && err.message) || String(err) }), 'error');
        }
    }
}

async function sendFile(file: File | undefined): Promise<void> {
    const room = state.room;
    if (!room || !file || els.chatAttach.disabled) return;
    if (file.size > FILE_MAX_BYTES) {
        return toast(t('chat:file.tooLarge', { size: formatBytes(FILE_MAX_BYTES, locale()) }), 'error');
    }
    if (!file.size) return toast(t('chat:file.empty'), 'error');
    const to = recipient();
    const type = isPreviewableImage(file.type) ? file.type : '';
    const item = addFileMessage(
        {
            identity: room.localParticipant.identity,
            name: '',
            file: { name: safeFileName(file.name), size: file.size, type },
            ts: Date.now(),
            mine: true,
            partner: to,
        },
        file,
    );
    item.progress(0);
    try {
        await sendChatFile(room, file, to?.identity, (fraction) => item.progress(fraction));
        item.done();
    } catch (err) {
        item.failed();
        if (state.room === room) {
            toast(t('chat:file.failed', { message: (err instanceof Error && err.message) || String(err) }), 'error');
        }
    }
}

// ---------- Download chat ----------

function exportChat(): void {
    if (!state.isModerator) return;
    if (!downloadChatTranscript(session.history, state.room?.name || els.roomName.textContent || '')) {
        toast(t('chat:nothingToDownload'));
    }
}

// ---------- Lifecycle ----------

export function registerChat(room: Room): void {
    registerChatStreams(room, streamHandlers);
    renderChatEmpty();
}

export function unregisterChat(room: Room): void {
    unregisterChatStreams(room, streamHandlers);
}

export function resetChat(): void {
    setChatOpen(false);
    els.chatMessages.replaceChildren();
    els.chatDmMessages.replaceChildren();
    els.chatDmList.replaceChildren();
    resetSession();
    resetView();
    setDmQuery('');
    updateBadge();
    renderView();
}

export function initChat(): void {
    addPersonMenuItem({
        action: 'message',
        isVisible: canMessagePrivately,
        run: (p) => openPrivateChat(p.identity),
    });
    onLanguageChanged(relocalizeChat);
    onModerationChanged(updateChatRecipients);
    onStateChange(['role'], () => {
        els.chatExport.hidden = !state.isModerator;
    });
    els.btnChat.addEventListener('click', () => setChatOpen(!isChatOpen()));
    els.chatClose.addEventListener('click', () => setChatOpen(false));
    els.chatExport.addEventListener('click', exportChat);
    els.chatForm.addEventListener('submit', fireAndForget(sendChat));
    els.chatAttach.addEventListener('click', () => els.chatFile.click());
    els.chatFile.addEventListener('change', () => {
        const file = els.chatFile.files?.[0];
        els.chatFile.value = '';
        void sendFile(file);
    });
    els.chatTabPublic.addEventListener('click', () => showTab('public'));
    els.chatTabPrivate.addEventListener('click', () => showTab('private'));
    els.chatTabPublic.addEventListener('keydown', onTabKeydown);
    els.chatTabPrivate.addEventListener('keydown', onTabKeydown);
    els.chatDmBack.addEventListener('click', closeThread);
    els.chatDmList.addEventListener('click', (e) => {
        const item = targetElement(e)?.closest<HTMLElement>('.chat-dm-item');
        if (item) openThread(item.dataset.identity ?? '');
    });
    els.chatDmSearch.addEventListener('input', () => setDmQuery(els.chatDmSearch.value));
    // Esc clears the search first; a second Esc closes the panel.
    els.chatDmSearch.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !els.chatDmSearch.value) return;
        e.preventDefault();
        e.stopPropagation();
        setDmQuery('');
    });
    // Enter in the search opens the first match.
    els.chatDmSearch.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const first = els.chatDmList.querySelector<HTMLElement>('.chat-dm-item');
        if (first) openThread(first.dataset.identity ?? '');
    });
    initEmojiPicker({ picker: els.chatEmojiPicker, button: els.chatEmoji, input: els.chatInput });
    renderView();
    registerPanel('chat', { isOpen: isChatOpen, close: () => setChatOpen(false) });
}
