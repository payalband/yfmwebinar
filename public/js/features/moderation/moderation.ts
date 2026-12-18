// SPDX-License-Identifier: AGPL-3.0-only
// Moderation settings (see MODERATION_KEYS): the host's dialog (People panel ⋯ → Moderation) and what they
// allow everyone else to do. Hosts and co-hosts are never restricted.
import {
    MODERATION_KEYS,
    NO_MEDIA_PERMS,
    effectiveMedia,
    moderationOf,
    parseMediaPerms,
    storedModeration,
} from '../../../../shared/room-meta.ts';
import type { MediaPerms, Moderation, ModerationKey } from '../../../../shared/room-meta.ts';
import { PERMS_ATTRIBUTE, isOneOf } from '../../../../shared/constants.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { child, els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { onStateChange, setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { openModal } from '../../common/ui/focus.ts';
import { toast } from '../../common/ui/toast.ts';
import { createEmitter, errorMessage, guarded } from '../../common/utils.ts';
import { initMediaRequests, resetMediaRequests } from './requests.ts';

// Settings that change what participants can do right now -> message keys (room:moderation.*) for [on, off].
const ANNOUNCED: Partial<Record<ModerationKey, [string, string]>> = {
    micHostsOnly: ['micOff', 'micOn'],
    cameraHostsOnly: ['cameraOff', 'cameraOn'],
    screenShareHostsOnly: ['screenShareOff', 'screenShareOn'],
    chatOff: ['chatOff', 'chatOn'],
    privateChatOff: ['privateChatOff', 'privateChatOn'],
    annotateHostsOnly: ['annotateOff', 'annotateOn'],
    whiteboardHostsOnly: ['whiteboardOff', 'whiteboardOn'],
};

const switches = () => [...els.moderationForm.querySelectorAll<HTMLInputElement>('input[data-moderation]')];
const switchFor = (key: ModerationKey) =>
    child<HTMLInputElement>(els.moderationForm, `input[data-moderation="${key}"]`);

// The setting a switch is for (its data-moderation).
const keyOf = (input: HTMLInputElement): ModerationKey | null => {
    const key = input.dataset.moderation;
    return isOneOf(MODERATION_KEYS, key) ? key : null;
};

// Switches marked data-allow are phrased as what participants may do, so they're on while the setting is off.
function renderDialog() {
    for (const input of switches()) {
        const key = keyOf(input);
        if (!key) continue;
        const on = state.moderation[key];
        input.checked = input.hasAttribute('data-allow') ? !on : on;
    }
    // Without chat there are no private messages either.
    const privateChat = switchFor('privateChatOff');
    privateChat.disabled = state.moderation.chatOff;
    if (state.moderation.chatOff) privateChat.checked = false;
}

// What you may do depends on the settings and your role. The features that change with them (screen sharing,
// chat, annotations, the whiteboard) register here, so this module doesn't depend on them.
const moderationChanged = createEmitter('moderation');

export const onModerationChanged: (fn: () => unknown) => () => void = moderationChanged.on;

// Your role (host, co-host, webinar attendee) or the settings changed: update what you're allowed to do.
function syncModeration() {
    moderationChanged.emit();
    if (!els.moderationDialog.open) return;
    if (state.isModerator) renderDialog();
    else els.moderationDialog.close();
}
onStateChange(['role', 'attendee', 'moderation'], syncModeration);

// The room's settings, on joining and whenever they change. With `announce`, participants are told about changes
// that affect them.
export function setModeration(settings: Moderation, { announce = false } = {}): void {
    const previous = state.moderation;
    if (announce && !state.isModerator) {
        for (const key of MODERATION_KEYS) {
            const messages = ANNOUNCED[key];
            if (!messages) continue;
            const [on, off] = messages;
            if (previous[key] === settings[key] || (key === 'privateChatOff' && settings.chatOff)) continue;
            toast(t(`room:moderation.${settings[key] ? on : off}`), 'info', 5000);
        }
    }
    setState({ moderation: settings });
}

function save(input: HTMLInputElement) {
    const key = keyOf(input);
    if (!key) return;
    const on = input.hasAttribute('data-allow') ? !input.checked : input.checked;
    return guarded(`moderation:${key}`, async () => {
        input.disabled = true;
        try {
            const { moderation } = await hostAction(state.token, 'moderation', { [key]: on });
            // Remembered for the next meeting you start, like the waiting room.
            storage.setModeration(storedModeration(moderation));
            setModeration(moderation);
        } catch (err) {
            toast(errorMessage(err), 'error');
        } finally {
            input.disabled = false;
            renderDialog();
        }
    });
}

export function openModerationDialog(): void {
    if (!state.isModerator) return;
    renderDialog();
    openModal(els.moderationDialog);
}

export const localMediaPerms = (): MediaPerms =>
    parseMediaPerms(state.room?.localParticipant?.attributes?.[PERMS_ATTRIBUTE]);

export const localEffectiveMedia = (): MediaPerms =>
    effectiveMedia(state.moderation, state.role, localMediaPerms(), state.attendee);

let lastPerms: MediaPerms = NO_MEDIA_PERMS;

// Called when our `perms` attribute changes: announces per-participant grants/revocations and re-evaluates UI.
export function notifyPermsChanged(raw: string | undefined): void {
    const next = parseMediaPerms(raw);
    if (!state.isModerator && !state.attendee) {
        const s = state.moderation;
        const changes: [boolean, boolean, boolean, string, string][] = [
            [lastPerms.mic, next.mic, s.micHostsOnly, 'micGranted', 'micRevoked'],
            [lastPerms.camera, next.camera, s.cameraHostsOnly, 'cameraGranted', 'cameraRevoked'],
            [lastPerms.screen, next.screen, s.screenShareHostsOnly, 'screenGranted', 'screenRevoked'],
        ];
        for (const [was, isNow, restricted, grantedKey, revokedKey] of changes) {
            if (!restricted || was === isNow) continue;
            toast(t(`room:moderation.${isNow ? grantedKey : revokedKey}`), 'info', 5000);
        }
    }
    lastPerms = next;
    moderationChanged.emit();
}

export function resetModeration(): void {
    if (els.moderationDialog.open) els.moderationDialog.close();
    lastPerms = NO_MEDIA_PERMS;
    resetMediaRequests();
    setModeration(moderationOf(null));
}

export function initModeration(): void {
    initMediaRequests();
    els.moderationClose.addEventListener('click', () => els.moderationDialog.close());
    els.moderationForm.addEventListener('submit', (e) => e.preventDefault());
    for (const input of switches()) input.addEventListener('change', () => void save(input));
}
