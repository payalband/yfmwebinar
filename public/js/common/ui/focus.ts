// SPDX-License-Identifier: AGPL-3.0-only
// Focus handling for modal dialogs and side panels, so keyboard and screen-reader users keep their place.

// An element that can take focus (HTML and SVG elements can).
export type Focusable = Element & HTMLOrSVGElement;

// Whether `el` can take focus right now: in the page, rendered, enabled and not behind a modal.
export function canFocus(el: Element | null | undefined): el is Focusable {
    if (!el?.isConnected || el === el.ownerDocument.body) return false;
    if ('disabled' in el && el.disabled) return false;
    return Boolean(el.getClientRects().length) && 'focus' in el && !el.closest('[inert]');
}

// Focuses the first of `candidates` that can take focus; returns it (or null).
export function focusFirst(...candidates: (Element | null | undefined)[]): Focusable | null {
    const el = candidates.find(canFocus) || null;
    el?.focus();
    return el;
}

// The button that opens the menu `el` sits in (its aria-controls), for when `el` was hidden with the menu.
function popupOwner(el: Element | null | undefined): Element | null {
    for (let node = el?.parentElement; node; node = node.parentElement) {
        const owner = node.id && document.querySelector(`[aria-controls="${CSS.escape(node.id)}"]`);
        if (owner) return owner;
    }
    return null;
}

// Opens a modal <dialog> with focus on `focus` (by default the browser's pick: its first focusable element).
// On close, focus goes back to whatever opened it; if that's gone (e.g. an item of a menu that has closed since),
// to the menu's button or `returnFocus`.
export function openModal(
    dialog: HTMLDialogElement,
    { focus, returnFocus }: { focus?: HTMLElement; returnFocus?: HTMLElement } = {},
): void {
    if (dialog.open) {
        focus?.focus();
        return;
    }
    const opener = document.activeElement;
    dialog.showModal();
    focus?.focus();
    dialog.addEventListener(
        'close',
        () => {
            // The browser usually restores focus itself; only step in when it couldn't.
            const active = document.activeElement;
            if (active && active !== document.body && !dialog.contains(active)) return;
            focusFirst(opener, popupOwner(opener), returnFocus);
        },
        { once: true },
    );
}

// Call before a side panel hides: if focus is in it, it moves to the first available of `targets`
// (the panel's toggle button), so it isn't lost with the panel.
export function returnFocusFrom(panel: HTMLElement, ...targets: (Element | null | undefined)[]): void {
    if (panel.contains(panel.ownerDocument.activeElement)) focusFirst(...targets);
}

// Moves focus into a panel that just opened, unless something in it already has focus.
export function focusPanel(panel: HTMLElement): void {
    if (!panel.contains(panel.ownerDocument.activeElement)) panel.focus({ preventScroll: true });
}
