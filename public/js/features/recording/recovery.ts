// SPDX-License-Identifier: AGPL-3.0-only
// Recordings an earlier visit left in this browser's storage (the tab closed while recording, or before the file
// was saved). No DOM access, so it can be unit tested in Node.

// Restores them one by one with `restore(store, { onChange })`: one that can't be read doesn't keep the others from
// being offered. Ones already uploaded are safe on the server, so they're only removed. Returns the restored
// items (marked `recovered`) and how many couldn't be restored.
export async function restoreLeftovers<
    S extends { info?: { uploaded?: boolean }; remove(): Promise<unknown> },
    T extends { recovered?: boolean },
>({
    stored,
    restore,
    onChange,
}: {
    stored: readonly S[];
    restore(store: S, options: { onChange(): void }): Promise<T>;
    onChange(): void;
}): Promise<{ restored: T[]; failed: number }> {
    const restored: T[] = [];
    let failed = 0;
    for (const store of stored) {
        if (store.info?.uploaded) {
            await store.remove().catch((err: unknown) => console.warn('Could not remove an uploaded recording', err));
            continue;
        }
        try {
            const item = await restore(store, { onChange });
            item.recovered = true;
            restored.push(item);
        } catch (err) {
            failed += 1;
            console.warn('Could not restore a recording from an earlier visit', err);
        }
    }
    return { restored, failed };
}
