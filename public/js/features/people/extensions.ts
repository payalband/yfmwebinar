// SPDX-License-Identifier: AGPL-3.0-only
// What other features add to the People panel, so it doesn't import them (like extendTiles for the tiles): the host
// controls and the raised hand wire up each person's row, and features add items to a person's "More options" menu.
import { setI18n } from '../../common/i18n.ts';
import type { TranslateOptions } from '../../common/i18n.ts';
import { createEmitter } from '../../common/utils.ts';
import { createLifecycle } from '../../core/lifecycle.ts';
import type { FeatureHooks } from '../../core/lifecycle.ts';
import type { Participant } from '../../infrastructure/livekit/index.ts';

export interface PersonRowHooks {
    // A row was made for `identity` (rows are reused while the person stays): add listeners to its buttons.
    onRowCreated(row: HTMLElement, identity: string): void;
    // The row shows `p` again (their role, media or hand changed).
    onRowUpdated(row: HTMLElement, p: Participant): void;
}

const rowExtensions = createLifecycle<PersonRowHooks>();

export const extendPeople = (name: string, hooks: FeatureHooks<PersonRowHooks>): (() => void) =>
    rowExtensions.register({ name, ...hooks });

export const runRowHook = rowExtensions.run;

// An item of a person's "More options" menu (a button[data-action] in #person-menu, in index.html).
export interface PersonMenuItem {
    action: string;
    // Whether it's offered for `p` (someone else).
    isVisible(p: Participant): boolean;
    // Its label for `p`, when that changes (a translation key).
    label?(p: Participant): string;
    // `btn`: the row's "More options" button, busy while the action runs.
    run(p: Participant, btn: HTMLButtonElement): unknown;
}

const menuItems = new Map<string, PersonMenuItem>();

export function addPersonMenuItem(item: PersonMenuItem): void {
    menuItems.set(item.action, item);
}

export const personMenuItems = (): Iterable<PersonMenuItem> => menuItems.values();
export const personMenuItem = (action: string | undefined): PersonMenuItem | undefined =>
    action ? menuItems.get(action) : undefined;

// The People panel opened or closed (`open`).
const toggled = createEmitter<[open: boolean]>('people panel');
export const onPeopleToggled = toggled.on;
export const peopleToggled = toggled.emit;

// `key` labels a row's button (title and aria-label), with interpolation `values`.
export const setPersonLabel = (el: Element, key: string, values?: TranslateOptions): void =>
    setI18n(el, `[title]${key};[aria-label]${key}`, values);

// Shows a row's action button when `available`. Unavailable ones keep their grid slot so every row's icons line up.
export function setPersonAction(btn: HTMLElement, available: boolean, key: string, values?: TranslateOptions): void {
    btn.hidden = !available;
    setPersonLabel(btn, key, values);
}
