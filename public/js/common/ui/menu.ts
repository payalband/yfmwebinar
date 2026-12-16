// SPDX-License-Identifier: AGPL-3.0-only
// What the popup menus share (tile, People, More, reactions, emoji picker).
import { targetElement } from '../dom.ts';

// Closes a menu; with `focus`, focus goes back to the button that opened it.
export type CloseMenu = (options?: { focus?: boolean }) => void;

// Keyboard handling for a popup menu: Esc closes it (and returns focus to its button), arrows move between visible
// items, Tab closes it.
export function onMenuKeydown(e: KeyboardEvent, menu: HTMLElement, close: CloseMenu): void {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
    const i = items.findIndex((item) => item === document.activeElement);
    if (e.key === 'Escape') {
        // Only the menu closes, not the panel.
        e.preventDefault();
        e.stopPropagation();
        close({ focus: true });
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        items[(i + step + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') {
        close();
    }
}

// Closes a popup while `isOpen()` when a click lands outside every element `parts()` returns (the popup and the
// button that opens it, which can change, e.g. the row whose menu is open).
export function closeOnClickOutside(
    parts: () => (Element | null | undefined)[],
    isOpen: () => boolean,
    close: () => void,
): void {
    document.addEventListener('click', (e) => {
        if (isOpen() && !parts().some((el) => el?.contains(targetElement(e)))) close();
    });
}

// Esc anywhere closes the popup while `isOpen()` and gives focus back to its `button`.
export function closeOnEscape(isOpen: () => boolean, close: () => void, button: HTMLElement): void {
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !isOpen()) return;
        close();
        button.focus();
    });
}

// The space between a menu and the button it opens from.
export const MENU_GAP = 4;

// Where a menu `height` tall opens next to its button's rect `anchor`: below it if it ends above `bottom`,
// otherwise above it.
export const menuTop = (anchor: DOMRect, height: number, bottom: number): number =>
    anchor.bottom + MENU_GAP + height <= bottom ? anchor.bottom + MENU_GAP : anchor.top - height - MENU_GAP;
