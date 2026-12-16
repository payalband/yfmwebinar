// SPDX-License-Identifier: AGPL-3.0-only
// The People panel: who is in the meeting and their raised hands. What can be done to someone comes from other
// features (see extensions.ts): host controls, private messages, lowering a hand.
import { ROLES, isModerator } from '../../../../shared/constants.ts';
import { child, cloneTemplate, els, setBadge, setPressed, targetElement } from '../../common/dom.ts';
import { locale, localize, onLanguageChanged, setI18n } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import type { Participant } from '../../infrastructure/livekit/index.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { focusPanel, returnFocusFrom } from '../../common/ui/focus.ts';
import { MENU_GAP, closeOnClickOutside, menuTop, onMenuKeydown } from '../../common/ui/menu.ts';
import { closeOtherPanels, registerPanel } from '../../common/ui/panels.ts';
import { renderAvatar } from '../../common/ui/avatar.ts';
import {
    colorFor,
    compareParticipants,
    displayName,
    fold,
    formatNumber,
    handRaisedAt,
    isAttendee,
    pictureOf,
    remotePeople,
    roleOf,
} from '../../common/utils.ts';
import {
    peopleToggled,
    personMenuItem,
    personMenuItems,
    runRowHook,
    setPersonAction,
    setPersonLabel,
} from './extensions.ts';

let open = false;
let renderQueued = false;
// identity -> <li>, reused across renders so focus and in-flight button state survive updates
const rows = new Map<string, HTMLElement>();
let speaking = new Set<string>();
let query = '';
// The row whose "More options" menu is open.
let menuFor: { identity: string; btn: HTMLButtonElement } | null = null;

const matchesQuery = (p: Participant): boolean => !query || fold(displayName(p)).includes(query);

function createRow(identity: string): HTMLElement {
    const li = cloneTemplate(els.personTemplate);
    localize(li);
    li.dataset.identity = identity;
    child(li, '.person-avatar').style.setProperty('--avatar-bg', colorFor(identity));
    const more = child<HTMLButtonElement>(li, '.person-more');
    more.addEventListener('click', () => toggleMenu(identity, more));
    runRowHook('onRowCreated', li, identity);
    return li;
}

function setStatus(el: Element, on: boolean, key: string): void {
    el.classList.toggle('on', on);
    setPersonLabel(el, key);
}

// The "Hand raised" tag doubles as a "Lower hand" button for the host and for your own hand (the hand and host
// features handle the click).
function updateHandTag(tag: HTMLButtonElement, p: Participant, name: string): void {
    tag.hidden = !handRaisedAt(p);
    const canLower = p.isLocal || state.isModerator;
    tag.disabled = !canLower;
    const key = !canLower ? 'handRaised' : p.isLocal ? 'lowerYourHand' : 'lowerHand';
    setPersonLabel(tag, `people:row.${key}`, { name });
}

// Whether the menu has anything for `p`.
const hasMenuFor = (p: Participant): boolean => !p.isLocal && [...personMenuItems()].some((item) => item.isVisible(p));

function updateRow(li: HTMLElement, p: Participant): void {
    const name = displayName(p);
    const micOn = p.isMicrophoneEnabled;
    const camOn = p.isCameraEnabled;
    const role = roleOf(p);

    li.classList.toggle('speaking', speaking.has(p.identity));
    renderAvatar(child(li, '.person-avatar'), name, pictureOf(p));
    const label = child(li, '.person-label');
    label.textContent = name;
    label.title = name;
    child(li, '.you-tag').hidden = !p.isLocal;
    const roleTag = child(li, '.host-tag');
    roleTag.hidden = !isModerator(role);
    const roleKey = role === ROLES.HOST ? 'common:host' : 'common:cohost';
    setI18n(roleTag, `${roleKey};[title]${roleKey}`);
    roleTag.classList.toggle('cohost', role === ROLES.COHOST);
    // Webinar attendees can't publish, so their microphone and camera aren't shown.
    const attendee = isAttendee(p);
    li.classList.toggle('attendee', attendee);
    child(li, '.attendee-tag').hidden = !attendee;
    updateHandTag(child<HTMLButtonElement>(li, '.hand-tag'), p, name);
    setStatus(child(li, '.person-mic'), micOn, micOn ? 'people:row.micOn' : 'people:row.micOff');
    setStatus(child(li, '.person-cam'), camOn, camOn ? 'people:row.camOn' : 'people:row.camOff');
    runRowHook('onRowUpdated', li, p);
    setPersonAction(child(li, '.person-more'), hasMenuFor(p), 'people:row.more', { name });
}

// ---------- "More options" menu: the items other features add (see extensions.ts) ----------

function renderMenu(p: Participant): void {
    for (const btn of els.personMenu.querySelectorAll<HTMLElement>('button[data-action]')) {
        const item = personMenuItem(btn.dataset.action);
        btn.hidden = !item?.isVisible(p);
        const label = item?.label?.(p);
        if (label) setI18n(child(btn, 'span'), label);
    }
    // The divider goes before the last items (removing someone), when any of them shows.
    const divider = child(els.personMenu, '.menu-divider');
    let after = divider.nextElementSibling;
    while (after?.hasAttribute('hidden')) after = after.nextElementSibling;
    divider.hidden = !after;
}

function closeMenu({ focus = false }: { focus?: boolean } = {}): void {
    if (!menuFor) return;
    els.personMenu.hidden = true;
    menuFor.btn.setAttribute('aria-expanded', 'false');
    if (focus) menuFor.btn.focus();
    menuFor = null;
}

// Opens below the button, or above it when the panel has no room left below.
function toggleMenu(identity: string, btn: HTMLButtonElement): void {
    const reopen = menuFor?.btn !== btn;
    closeMenu();
    const p = state.room?.remoteParticipants.get(identity);
    if (!reopen || !p) return;
    menuFor = { identity, btn };
    renderMenu(p);
    btn.setAttribute('aria-expanded', 'true');
    const menu = els.personMenu;
    menu.hidden = false;
    const panel = els.peoplePanel.getBoundingClientRect();
    const anchor = btn.getBoundingClientRect();
    const top = menuTop(anchor, menu.offsetHeight, panel.bottom);
    menu.style.top = `${Math.max(top - panel.top, MENU_GAP)}px`;
    menu.style.right = `${panel.right - anchor.right}px`;
    child(menu, 'button:not([hidden])').focus();
}

function onMenuAction(e: MouseEvent): void {
    const item = targetElement(e)?.closest<HTMLElement>('button[data-action]');
    if (!item || !menuFor) return;
    const { identity, btn } = menuFor;
    // Focus goes back to the row's button, so it's not lost with the menu (and dialogs return it there).
    closeMenu({ focus: true });
    const p = state.room?.remoteParticipants.get(identity);
    if (p) void personMenuItem(item.dataset.action)?.run(p, btn);
}

// The hands badge is hidden from screen readers: the button's name includes the count instead.
function labelPeopleButton(hands: number): void {
    if (hands) {
        const key = 'room:controls.participantsHands';
        setI18n(els.btnPeople, `[data-tooltip]${key};[aria-label]${key}`, { count: hands });
    } else {
        setI18n(els.btnPeople, '[data-tooltip]room:controls.participants');
        els.btnPeople.removeAttribute('aria-label');
    }
}

function render(): void {
    const room = state.room;
    const participants: Participant[] = room ? [room.localParticipant, ...remotePeople(room)] : [];
    els.peopleCount.textContent = participants.length ? formatNumber(participants.length, locale()) : '';
    const hands = participants.filter(handRaisedAt).length;
    setBadge(els.peopleHands, hands);
    labelPeopleButton(hands);
    if (!open) return;

    const present = new Set<string>();
    let shown = 0;
    participants.sort(compareParticipants).forEach((p, i) => {
        present.add(p.identity);
        let li = rows.get(p.identity);
        if (!li) {
            li = createRow(p.identity);
            rows.set(p.identity, li);
        }
        updateRow(li, p);
        li.hidden = !matchesQuery(p);
        if (!li.hidden) shown++;
        // Only move nodes that are out of place, so a focused button isn't detached.
        if (els.peopleList.children[i] !== li) els.peopleList.insertBefore(li, els.peopleList.children[i] || null);
    });
    rows.forEach((li, identity) => {
        if (present.has(identity)) return;
        li.remove();
        rows.delete(identity);
    });
    if (menuFor) {
        const p = room?.remoteParticipants.get(menuFor.identity);
        if (p) renderMenu(p);
        else closeMenu();
    }
    els.peopleEmpty.hidden = shown > 0;
    if (shown) els.peopleEmpty.textContent = '';
    else setI18n(els.peopleEmpty, 'people:noMatch', { query: els.peopleSearch.value.trim() });
}

function setQuery(value: string): void {
    els.peopleSearch.value = value;
    query = fold(value.trim());
    render();
}

// Coalesces bursts of room events (e.g. several track updates) into one render.
export function refreshPeople(): void {
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
        renderQueued = false;
        render();
    });
}

export function setPeopleSpeaking(speakers: readonly Participant[]): void {
    speaking = new Set(speakers.map((s) => s.identity));
    rows.forEach((li, identity) => li.classList.toggle('speaking', speaking.has(identity)));
}

export function setPeopleOpen(value: boolean): void {
    open = value;
    if (!open) returnFocusFrom(els.peoplePanel, els.btnPeople);
    els.peoplePanel.hidden = !open;
    setPressed(els.btnPeople, open, 'active');
    if (open) {
        closeOtherPanels('people');
        render();
        focusPanel(els.peoplePanel);
    } else {
        closeMenu();
        setQuery('');
    }
    peopleToggled(open);
    requestLayout();
}

export function resetPeople(): void {
    closeMenu();
    setPeopleOpen(false);
    rows.clear();
    speaking = new Set();
    els.peopleList.replaceChildren();
    els.peopleCount.textContent = '';
    setBadge(els.peopleHands, 0);
    labelPeopleButton(0);
}

export function initPeople(): void {
    // Counts and badges use the language's digits.
    onLanguageChanged(render);
    els.btnPeople.addEventListener('click', () => setPeopleOpen(!open));
    els.peopleClose.addEventListener('click', () => setPeopleOpen(false));
    els.peopleSearch.addEventListener('input', () => setQuery(els.peopleSearch.value));
    // Esc clears the search first; a second Esc closes the panel.
    els.peopleSearch.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !els.peopleSearch.value) return;
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
    });
    els.personMenu.addEventListener('click', onMenuAction);
    els.personMenu.addEventListener('keydown', (e) => onMenuKeydown(e, els.personMenu, closeMenu));
    els.peopleList.addEventListener('scroll', () => closeMenu(), { passive: true });
    closeOnClickOutside(
        () => [els.personMenu, menuFor?.btn],
        () => Boolean(menuFor),
        () => closeMenu(),
    );
    registerPanel('people', { isOpen: () => open, close: () => setPeopleOpen(false) });
}
