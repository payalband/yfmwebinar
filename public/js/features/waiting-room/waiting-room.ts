// SPDX-License-Identifier: AGPL-3.0-only
// Waiting room: the host's switch (Room access dialog), the "asking to join" card and the
// "Waiting to join" list in the People panel. Guests' side of it is in lobby.ts.
import { HOST_MESSAGES } from '../../../../shared/constants.ts';
import { hostAction, hostGet } from '../../infrastructure/api.ts';
import { child, cloneTemplate, els, setPressed } from '../../common/dom.ts';
import { locale, localize, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import { onStateChange, setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { playSound } from '../sounds/index.ts';
import { toast } from '../../common/ui/toast.ts';
import {
    colorFor,
    errorMessage,
    fieldOf,
    formatNumber,
    guarded,
    initials,
    summarizeNames,
} from '../../common/utils.ts';
import { onHostMessage } from '../../core/messages.ts';
import type { HostMessageOf } from '../../core/messages.ts';
import type { WaitingGuest } from '../../../../shared/protocol.ts';
import { onPeopleToggled } from '../people/index.ts';

// In the order people asked to join.
let waiting: WaitingGuest[] = [];
// Requests already announced with a chime
let announced = new Set<string>();
// id -> <li>, reused across renders so focus survives updates
const rows = new Map<string, HTMLElement>();

// The Room access button shows as active while the room is locked, has a waiting room or is a webinar.
function updateAccessButton() {
    setPressed(els.btnLock, state.locked || state.waitingRoom || state.webinar, 'active');
}
onStateChange(['locked', 'waitingRoom', 'webinar'], updateAccessButton);

export function setWaitingRoomOn(on: boolean): void {
    els.roomWaiting.hidden = !on;
    els.waitingRoomToggle.checked = on;
    setState({ waitingRoom: on });
}

function decide(action: 'admit' | 'deny', id: string, btn: HTMLButtonElement) {
    return guarded(`${action}:${id}`, async () => {
        btn.disabled = true;
        try {
            await hostAction(state.token, action, { id });
            setWaitingList(waiting.filter((w) => w.id !== id));
        } catch (err) {
            toast(errorMessage(err), 'error');
            if (fieldOf(err, 'status') === 404) void refreshWaiting();
        } finally {
            btn.disabled = false;
        }
    });
}

const admit = (id: string, btn: HTMLButtonElement) => decide('admit', id, btn);
const deny = (id: string, btn: HTMLButtonElement) => decide('deny', id, btn);

function admitAll(btn: HTMLButtonElement) {
    return guarded('admit-all', async () => {
        btn.disabled = true;
        try {
            const { admitted } = await hostAction(state.token, 'admit-all', {});
            if (admitted) toast(t('people:waiting.admitted', { count: admitted }));
            setWaitingList([]);
        } catch (err) {
            toast(errorMessage(err), 'error');
        } finally {
            btn.disabled = false;
        }
    });
}

function createRow({ id, name }: WaitingGuest): HTMLElement {
    const li = cloneTemplate(els.waitingTemplate);
    localize(li);
    const avatar = child(li, '.person-avatar');
    avatar.style.setProperty('--avatar-bg', colorFor(name));
    avatar.textContent = initials(name);
    const label = child(li, '.person-label');
    label.textContent = name;
    label.title = name;
    const admitBtn = child<HTMLButtonElement>(li, '.waiting-admit');
    const denyBtn = child<HTMLButtonElement>(li, '.waiting-deny');
    setI18n(admitBtn, 'people:knock.admit;[aria-label]people:waiting.admitName', { name });
    setI18n(denyBtn, 'people:knock.deny;[aria-label]people:waiting.denyName', { name });
    admitBtn.addEventListener('click', () => void admit(id, admitBtn));
    denyBtn.addEventListener('click', () => void deny(id, denyBtn));
    return li;
}

function renderList() {
    els.waitingSection.hidden = !waiting.length;
    els.waitingCount.textContent = waiting.length ? formatNumber(waiting.length, locale()) : '';
    els.waitingAdmitAll.hidden = waiting.length < 2;
    const present = new Set(waiting.map((w) => w.id));
    rows.forEach((li, id) => {
        if (present.has(id)) return;
        li.remove();
        rows.delete(id);
    });
    waiting.forEach((w, i) => {
        let li = rows.get(w.id);
        if (!li) rows.set(w.id, (li = createRow(w)));
        if (els.waitingList.children[i] !== li) els.waitingList.insertBefore(li, els.waitingList.children[i] || null);
    });
}

// Hidden while the People panel (which lists everyone waiting) is open.
export function updateKnockCard(): void {
    const n = waiting.length;
    els.knockCard.hidden = !n || !els.peoplePanel.hidden;
    if (!n) return;
    const single = n === 1;
    if (single) setI18n(els.knockCardTitle, 'people:knock.title', { name: waiting[0]?.name });
    else setI18n(els.knockCardTitle, 'people:knock.titleMany', { count: n });
    els.knockCardNames.textContent = single
        ? t('people:knock.question')
        : summarizeNames(
              waiting.map((w) => w.name),
              t,
          );
    els.knockCardView.hidden = single;
    els.knockCardDeny.hidden = !single;
    setI18n(els.knockCardAdmit, single ? 'people:knock.admit' : 'people:knock.admitAll');
}

function setWaitingList(list: WaitingGuest[]) {
    waiting = list;
    const fresh = waiting.filter((w) => !announced.has(w.id));
    announced = new Set(waiting.map((w) => w.id));
    if (fresh.length) void playSound('knock');
    renderList();
    updateKnockCard();
}

// From the server (HOST_TOPIC), so only hosts and co-hosts receive it.
function onWaitingMessage(msg: HostMessageOf<typeof HOST_MESSAGES.WAITING>) {
    if (!state.isModerator || !Array.isArray(msg.waiting)) return;
    setWaitingList(msg.waiting.filter((w) => typeof w?.id === 'string' && typeof w?.name === 'string'));
}

export function refreshWaiting(): Promise<void> | undefined {
    if (!state.isModerator || !state.token) return;
    return guarded('waiting-list', async () => {
        try {
            const token = state.token;
            const { waiting: list } = await hostGet(token, 'waiting');
            if (state.token === token) setWaitingList(list);
        } catch {
            /* the next change notification brings the list */
        }
    });
}

function setWaitingRoom(enabled: boolean) {
    return guarded('waiting-room', async () => {
        els.waitingRoomToggle.disabled = true;
        try {
            const { admitted } = await hostAction(state.token, 'waiting-room', { enabled });
            storage.setWaitingRoom(enabled);
            setWaitingRoomOn(enabled);
            if (enabled) toast(t('people:waiting.on'));
            else if (admitted) toast(t('people:waiting.offJoined', { count: admitted }));
            else toast(t('people:waiting.off'));
        } catch (err) {
            els.waitingRoomToggle.checked = state.waitingRoom;
            toast(errorMessage(err), 'error');
        } finally {
            els.waitingRoomToggle.disabled = false;
        }
    });
}

// When you stop being a host or co-host. The waiting room itself stays as it is.
export function clearWaitingList(): void {
    if (waiting.length) setWaitingList([]);
}

export function resetWaitingRoom(): void {
    setWaitingRoomOn(false);
    waiting = [];
    announced = new Set();
    rows.clear();
    els.waitingList.replaceChildren();
    renderList();
    updateKnockCard();
}

export function initWaitingRoom(): void {
    // The knock card shows while the People panel (which lists who's waiting) is closed.
    onPeopleToggled(updateKnockCard);
    onHostMessage(HOST_MESSAGES.WAITING, onWaitingMessage);
    onLanguageChanged(() => {
        renderList();
        updateKnockCard();
    });
    els.waitingRoomToggle.addEventListener('change', () => void setWaitingRoom(els.waitingRoomToggle.checked));
    els.waitingAdmitAll.addEventListener('click', () => void admitAll(els.waitingAdmitAll));
    els.knockCardAdmit.addEventListener('click', () => {
        if (waiting.length === 1) void admit(waiting[0].id, els.knockCardAdmit);
        else void admitAll(els.knockCardAdmit);
    });
    els.knockCardDeny.addEventListener('click', () => {
        if (waiting.length === 1) void deny(waiting[0].id, els.knockCardDeny);
    });
    els.knockCardView.addEventListener('click', () => {
        if (els.peoplePanel.hidden) els.btnPeople.click();
    });
}
