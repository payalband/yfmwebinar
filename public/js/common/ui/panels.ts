// SPDX-License-Identifier: AGPL-3.0-only
// Side panels (chat, people) share the same slot, so only one is open at a time.
export interface Panel {
    isOpen(): boolean;
    close(): void;
}

const panels = new Map<string, Panel>();

export function registerPanel(name: string, { isOpen, close }: Panel): void {
    panels.set(name, { isOpen, close });
}

export function closeOtherPanels(name: string): void {
    panels.forEach((panel, key) => {
        if (key !== name && panel.isOpen()) panel.close();
    });
}

export function initPanels(): void {
    document.addEventListener('keydown', (e) => {
        // Not when something else handled this Esc (e.g. the confirm dialog, which has already closed by now).
        if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
        panels.forEach((panel) => panel.isOpen() && panel.close());
    });
}
