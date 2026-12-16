// SPDX-License-Identifier: AGPL-3.0-only
import { els } from '../../common/dom.ts';
import { focusPanel, returnFocusFrom } from '../../common/ui/focus.ts';
import { closeOtherPanels, registerPanel } from '../../common/ui/panels.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { displayName, remotePeople } from '../../common/utils.ts';
import { state } from '../../core/state.ts';
import { createTrackSampler } from '../../infrastructure/livekit/index.ts';
import { renderStats } from './view.ts';

let reconnecting = false;
let timer: number | undefined;
let generation = 0;

function stopSampling() {
    generation++;
    window.clearTimeout(timer);
    renderStats([]);
}

function startSampling() {
    const room = state.room;
    if (!room || reconnecting || els.statsPanel.hidden) return;
    const session = generation;
    const sample = createTrackSampler();
    const refresh = async () => {
        const people = [room.localParticipant, ...remotePeople(room)];
        const readings = await Promise.all(
            people.map(async (p) => ({
                identity: p.identity,
                name: displayName(p),
                sending: p.isLocal,
                ...(await sample(p)),
            })),
        );
        if (generation !== session || state.room !== room) return;
        renderStats(readings);
        timer = window.setTimeout(() => void refresh(), 2000);
    };
    void refresh();
}

export function setStatsReconnecting(value: boolean) {
    reconnecting = value;
    els.statsReconnecting.hidden = !value;
    stopSampling();
    startSampling();
}

function setOpen(open: boolean) {
    if (!open) returnFocusFrom(els.statsPanel, els.btnMore);
    els.statsPanel.hidden = !open;
    els.btnStats.setAttribute('aria-expanded', String(open));
    els.btnStats.classList.toggle('active', open);
    if (open) {
        closeOtherPanels('stats');
        focusPanel(els.statsPanel);
        startSampling();
    } else stopSampling();
    requestLayout();
}

export function resetStats() {
    setOpen(false);
    reconnecting = false;
    els.statsReconnecting.hidden = true;
}

export function initStats() {
    els.btnStats.addEventListener('click', () => setOpen(Boolean(els.statsPanel.hidden)));
    els.statsClose.addEventListener('click', () => setOpen(false));
    registerPanel('stats', { isOpen: () => !els.statsPanel.hidden, close: () => setOpen(false) });
}
