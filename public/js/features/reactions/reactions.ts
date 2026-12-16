// SPDX-License-Identifier: AGPL-3.0-only
// Emoji reactions: a picker above the controls; reactions float up over the stage with the sender's name.
// Sent as LiveKit data on REACTION_TOPIC; only the emojis in REACTIONS are ever shown.
import { REACTION_TOPIC, REACTIONS, isOneOf } from '../../../../shared/constants.ts';
import type { Reaction } from '../../../../shared/constants.ts';
import { decodeReaction, encodeReaction } from '../../../../shared/protocol.ts';
import { els, setPressed } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { closeOnClickOutside, closeOnEscape } from '../../common/ui/menu.ts';
import { createRateLimiter, displayName } from '../../common/utils.ts';
import { onDataMessage } from '../../core/messages.ts';
import type { DataMessageArgs } from '../../core/messages.ts';
import { publishData } from '../../infrastructure/livekit/index.ts';

// Emoji -> name (room:reactions.*). The emoji itself is what's sent, whatever the language.
const LABELS: Record<Reaction, string> = {
    '👍': 'thumbsUp',
    '❤️': 'heart',
    '😂': 'laughing',
    '😮': 'surprised',
    '😢': 'sad',
    '👏': 'clapping',
    '🎉': 'celebrate',
    '🤔': 'thinking',
};
const SHOW_MS = 4000;
const MAX_SHOWN = 30;
const SEND_GAP_MS = 150;
// At most RATE_MAX reactions per sender are shown per RATE_WINDOW_MS, so nobody can flood the screen.
const RATE_MAX = 10;
const RATE_WINDOW_MS = 5000;

const rate = createRateLimiter(RATE_MAX, RATE_WINDOW_MS);
let lastSent = 0;

function showReaction(emoji: string, name: string) {
    const el = document.createElement('div');
    el.className = 'reaction';
    el.style.setProperty('--x', `${4 + Math.random() * 82}%`);
    const emojiEl = document.createElement('span');
    emojiEl.className = 'reaction-emoji';
    emojiEl.textContent = emoji;
    const nameEl = document.createElement('span');
    nameEl.className = 'reaction-name';
    nameEl.textContent = name;
    el.append(emojiEl, nameEl);
    el.addEventListener('animationend', () => el.remove());
    setTimeout(() => el.remove(), SHOW_MS + 500);
    els.reactions.append(el);
    while (els.reactions.children.length > MAX_SHOWN) els.reactions.firstElementChild?.remove();
}

export async function sendReaction(emoji: string): Promise<void> {
    const room = state.room;
    const now = Date.now();
    if (!room || !isOneOf(REACTIONS, emoji) || now - lastSent < SEND_GAP_MS) return;
    lastSent = now;
    showReaction(emoji, t('common:you'));
    try {
        await publishData(room, encodeReaction(emoji), { reliable: true, topic: REACTION_TOPIC });
    } catch {
        // Best effort, like a nod: a lost reaction isn't worth an error.
    }
}

function onReactionMessage(...[payload, participant, _kind, topic]: DataMessageArgs) {
    if (topic !== REACTION_TOPIC || !participant) return;
    const emoji = decodeReaction(payload);
    if (emoji && rate.allow(participant.identity)) showReaction(emoji, displayName(participant));
}

export function setReactionsOpen(open: boolean): void {
    els.reactionPicker.hidden = !open;
    setPressed(els.btnReactions, open, 'active');
    els.btnReactions.setAttribute('aria-expanded', String(open));
}

export function resetReactions(): void {
    setReactionsOpen(false);
    els.reactions.replaceChildren();
    rate.clear();
}

export function initReactions(): void {
    onDataMessage(REACTION_TOPIC, onReactionMessage);
    for (const emoji of REACTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = emoji;
        if (LABELS[emoji]) {
            const key = `room:reactions.${LABELS[emoji]}`;
            setI18n(btn, `[title]${key};[aria-label]${key}`);
        } else {
            btn.title = emoji;
            btn.setAttribute('aria-label', emoji);
        }
        btn.addEventListener('click', () => void sendReaction(emoji));
        els.reactionPicker.append(btn);
    }
    els.btnReactions.addEventListener('click', () => setReactionsOpen(Boolean(els.reactionPicker.hidden)));
    const isOpen = () => !els.reactionPicker.hidden;
    const close = () => setReactionsOpen(false);
    closeOnClickOutside(() => [els.reactionPicker, els.btnReactions], isOpen, close);
    closeOnEscape(isOpen, close, els.btnReactions);
}
