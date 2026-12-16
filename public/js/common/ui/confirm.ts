// SPDX-License-Identifier: AGPL-3.0-only
import { els } from '../dom.ts';
import { t } from '../i18n.ts';
import { openModal } from './focus.ts';

// What a confirm dialog resolves with: true (confirmed), false (cancelled) or 'alt' (the third button).
export type ConfirmResult = boolean | 'alt';

export interface ConfirmOptions {
    title: string;
    message?: string;
    confirmText?: string;
    cancelText?: string;
    altText?: string;
    danger?: boolean;
}

let pendingResolve: ((result: ConfirmResult) => void) | null = null;

const RESULTS: Record<string, ConfirmResult> = { confirm: true, alt: 'alt' };

const dialogEl = (): HTMLDialogElement => els.confirmDialog;

function settle(result: ConfirmResult) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve?.(result);
}

// Promise-based replacement for window.confirm(). Resolves true only when the user confirms.
// With `altText` a third button is shown, which resolves 'alt'. Texts are already translated.
export function confirmDialog({
    title,
    message = '',
    confirmText = t('common:confirm'),
    cancelText = t('common:cancel'),
    altText = '',
    danger = false,
}: ConfirmOptions): Promise<ConfirmResult> {
    settle(false);
    const dialog = dialogEl();
    els.confirmTitle.textContent = title;
    els.confirmMessage.textContent = message;
    els.confirmMessage.hidden = !message;
    els.confirmOk.textContent = confirmText;
    els.confirmCancel.textContent = cancelText;
    els.confirmAlt.textContent = altText;
    els.confirmAlt.hidden = !altText;
    dialog.classList.toggle('has-alt', Boolean(altText));
    dialog.classList.toggle('danger', danger);
    dialog.returnValue = '';
    openModal(dialog, { focus: els.confirmCancel });
    return new Promise((resolve) => {
        pendingResolve = resolve;
    });
}

export function closeConfirm(): void {
    finish('cancel');
}

function finish(value: string) {
    settle(RESULTS[value] ?? false);
    if (dialogEl().open) dialogEl().close(value);
}

export function initConfirm(): void {
    const dialog = dialogEl();
    const buttons: HTMLButtonElement[] = [els.confirmOk, els.confirmAlt, els.confirmCancel];
    for (const btn of buttons) {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            finish(btn.value);
        });
    }
    dialog.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        finish('cancel');
    });
    // Clicks landing on the dialog element itself are on the backdrop
    dialog.addEventListener('click', (e) => {
        if (e.target === dialog) finish('cancel');
    });
    // Fallback for closes we don't initiate. The close event is async, so ignore it if a new prompt already opened.
    dialog.addEventListener('close', () => {
        if (!dialog.open) settle(RESULTS[dialog.returnValue] ?? false);
    });
}
