// SPDX-License-Identifier: AGPL-3.0-only
import { HAND_ATTRIBUTE } from '../../../../shared/constants.ts';
import { setHand } from '../../infrastructure/api.ts';
import { child, els, setPressed } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { extendTiles } from '../tiles/index.ts';
import { playSound } from '../sounds/index.ts';
import { toast } from '../../common/ui/toast.ts';
import { displayName, errorMessage, fireAndForget, guarded, handRaisedAt } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import { extendPeople } from '../people/index.ts';

export const HAND_SHORTCUT = 'Ctrl+Alt+H';

export { handRaisedAt };
export const isHandRaised = (p: ParticipantLike | null | undefined): boolean => handRaisedAt(p) > 0;

export function updateHandButton(): void {
    const raised = isHandRaised(state.room?.localParticipant);
    setPressed(els.btnHand, raised, 'active');
    setI18n(els.handLabel, raised ? 'room:controls.lowerHand' : 'room:controls.raiseHand');
    setI18n(els.btnHand, `[data-tooltip]room:controls.${raised ? 'lower' : 'raise'}HandTooltip`, {
        shortcut: HAND_SHORTCUT,
    });
}

// The button follows the participant attribute LiveKit sends back, not the request.
export function setHandRaised(raised: boolean): Promise<void> {
    return guarded('hand', async () => {
        if (!state.room) return;
        els.btnHand.disabled = true;
        try {
            await setHand(state.token, raised);
        } catch (err) {
            toast(errorMessage(err), 'error');
        } finally {
            els.btnHand.disabled = false;
        }
    });
}

export const toggleHand = (): Promise<void> => setHandRaised(!isHandRaised(state.room?.localParticipant));

export function onHandAttributeChanged(changed: Record<string, string>, p: ParticipantLike): void {
    if (!(HAND_ATTRIBUTE in changed)) return;
    if (p.isLocal) {
        updateHandButton();
        return;
    }
    if (!changed[HAND_ATTRIBUTE]) return;
    // In a webinar only hosts and co-hosts, who bring people on stage, are told.
    if (state.webinar && !state.isModerator) return;
    toast(t('room:hand.raised', { name: displayName(p) }));
    if (state.isModerator) void playSound('hand');
}

export function initHand(): void {
    // In the People panel, the "Hand raised" tag on your own row lowers your hand.
    extendPeople('hand', {
        onRowCreated: (row, identity) =>
            child(row, '.hand-tag').addEventListener('click', () => {
                if (identity === state.room?.localParticipant.identity) void setHandRaised(false);
            }),
    });
    els.btnHand.addEventListener('click', fireAndForget(toggleHand));
    updateHandButton();
    // A raised hand shows on the person's camera tile.
    extendTiles('hand', {
        onTileRendered: (tile, p) => {
            child(tile.el, '.hand-tag').hidden = tile.type === 'screen' || !isHandRaised(p);
        },
    });
}
