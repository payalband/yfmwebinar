// SPDX-License-Identifier: AGPL-3.0-only
// The ⋯ menu of a narrow tile, where its buttons fold so they don't crowd the video (see room.css). Each item
// stands in for one of the tile's buttons: it shows the button's icon, label and on / off state, and clicking it
// clicks the button. The menu is a popover inside the tile, so it isn't clipped by the tile, and it follows the
// tile into fullscreen and the picture-in-picture window.
import { state } from '../../core/state.ts';
import { MENU_GAP, menuTop, onMenuKeydown } from '../../common/ui/menu.ts';
import { child, targetElement, windowOf } from '../../common/dom.ts';

interface OpenMenu {
    menu: HTMLElement;
    more: HTMLElement;
    cleanup: () => void;
}

const ITEMS = [
    '.annotate-btn',
    '.host-mute',
    '.host-camera-off',
    '.spotlight-btn',
    '.pin-btn',
    '.fullscreen-btn',
    '.host-kick',
];

// The menu that's open, if any: { menu, more, cleanup }.
let current: OpenMenu | null = null;

function isAvailable(btn: HTMLElement | null): btn is HTMLElement {
    if (!btn || btn.hidden) return false;
    // Host controls show only for hosts and co-hosts (.room.is-host).
    if (btn.matches('.spotlight-btn, .host-actions button')) return state.isModerator;
    if (btn.matches('.fullscreen-btn')) {
        const doc = btn.ownerDocument;
        return doc.fullscreenEnabled && !doc.body.classList.contains('pip');
    }
    return true;
}

function renderItems(tile: HTMLElement, menu: HTMLElement, more: HTMLElement) {
    const doc = tile.ownerDocument;
    const items: HTMLElement[] = ITEMS.map((selector) => tile.querySelector<HTMLElement>(selector))
        .filter(isAvailable)
        .map((source) => {
            const item = doc.createElement('button');
            item.type = 'button';
            const pressed = source.getAttribute('aria-pressed');
            item.setAttribute('role', pressed ? 'menuitemcheckbox' : 'menuitem');
            if (pressed) item.setAttribute('aria-checked', pressed);
            if (source.matches('.host-kick')) item.className = 'danger';
            const label = doc.createElement('span');
            label.textContent = source.getAttribute('aria-label');
            item.append(child<SVGElement>(source, 'svg').cloneNode(true), label);
            item.addEventListener('click', () => {
                // Focus goes back to ⋯, so it isn't lost with the menu (and dialogs return it there).
                closeTileMenu({ focus: true });
                source.click();
            });
            return item;
        });
    const kick = items.findIndex((item) => item.classList.contains('danger'));
    if (kick > 0) {
        const divider = doc.createElement('div');
        divider.className = 'menu-divider';
        divider.setAttribute('role', 'separator');
        items.splice(kick, 0, divider);
    }
    menu.replaceChildren(...items);
    more.setAttribute('aria-expanded', 'true');
}

// Below ⋯ and lined up with its end, or above it when there's no room below; always inside the window.
function place(menu: HTMLElement, more: HTMLElement) {
    const view = windowOf(more);
    const anchor = more.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = menu;
    const rtl = view.getComputedStyle(more).direction === 'rtl';
    const top = menuTop(anchor, h, view.innerHeight - MENU_GAP);
    const left = rtl ? anchor.left : anchor.right - w;
    const clamp = (value: number, max: number) => Math.max(MENU_GAP, Math.min(value, max - MENU_GAP));
    menu.style.top = `${clamp(top, view.innerHeight - h)}px`;
    menu.style.left = `${clamp(left, view.innerWidth - w)}px`;
}

export function closeTileMenu({ focus = false } = {}): void {
    if (!current) return;
    const { menu, more, cleanup } = current;
    current = null;
    cleanup();
    if (menu.matches(':popover-open')) menu.hidePopover();
    more.setAttribute('aria-expanded', 'false');
    if (focus) more.focus();
}

function openTileMenu(tile: HTMLElement, menu: HTMLElement, more: HTMLElement) {
    closeTileMenu();
    renderItems(tile, menu, more);
    if (!menu.children.length) {
        more.setAttribute('aria-expanded', 'false');
        return;
    }
    menu.showPopover();
    place(menu, more);
    const doc = tile.ownerDocument;
    const view = windowOf(tile);
    // Like the other menus: a click elsewhere, scrolling the tiles or resizing the window closes it.
    const onPointerDown = (e: Event) => {
        const target = targetElement(e);
        if (!menu.contains(target) && !more.contains(target)) closeTileMenu();
    };
    const onScroll = (e: Event) => {
        if (!menu.contains(targetElement(e))) closeTileMenu();
    };
    const close = () => closeTileMenu();
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('scroll', onScroll, true);
    view.addEventListener('resize', close);
    view.addEventListener('blur', close);
    current = {
        menu,
        more,
        cleanup: () => {
            doc.removeEventListener('pointerdown', onPointerDown, true);
            doc.removeEventListener('scroll', onScroll, true);
            view.removeEventListener('resize', close);
            view.removeEventListener('blur', close);
        },
    };
    menu.querySelector<HTMLButtonElement>('button')?.focus();
}

export function wireTileMenu(tile: HTMLElement): void {
    const menu = child(tile, '.tile-menu');
    const more = child(tile, '.tile-more');
    more.addEventListener('click', () => {
        if (current?.menu === menu) closeTileMenu();
        else openTileMenu(tile, menu, more);
    });
    menu.addEventListener('keydown', (e) => onMenuKeydown(e, menu, closeTileMenu));
    // The browser hides it when the tile leaves the page (or moves within it).
    menu.addEventListener('toggle', (e) => {
        if (e.newState === 'closed' && current?.menu === menu) closeTileMenu();
    });
    // Double-clicking a tile toggles fullscreen, but not inside its menu.
    menu.addEventListener('dblclick', (e) => e.stopPropagation());
}
