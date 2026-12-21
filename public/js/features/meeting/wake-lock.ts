// SPDX-License-Identifier: AGPL-3.0-only
// Keeps the device screen awake during a meeting so mobile phones don't auto-lock and suspend the tab.
// Browsers release the lock automatically when a tab goes to the background, so visibilitychange re-acquires it.
import { state } from '../../core/state.ts';

let sentinel: WakeLockSentinel | null = null;
let pending: Promise<void> | null = null;
let wanted = false;
let initialized = false;

export async function acquireWakeLock(): Promise<void> {
    wanted = true;
    if (sentinel || pending || document.hidden || !('wakeLock' in navigator)) return;
    const request = navigator.wakeLock
        .request('screen')
        .then((next) => {
            if (!wanted || document.hidden) {
                void next.release().catch(() => {});
                return;
            }
            sentinel = next;
            next.addEventListener(
                'release',
                () => {
                    if (sentinel === next) sentinel = null;
                },
                { once: true },
            );
        })
        .catch(() => {
            // Unsupported, denied, or blocked by battery-saver mode; meeting continues normally.
        })
        .finally(() => {
            if (pending === request) pending = null;
        });
    pending = request;
    await request;
}

export async function releaseWakeLock(): Promise<void> {
    wanted = false;
    const current = sentinel;
    sentinel = null;
    if (current) await current.release().catch(() => {});
}

export function initWakeLock(): void {
    if (initialized) return;
    initialized = true;
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && wanted && state.room) void acquireWakeLock();
    });
}
