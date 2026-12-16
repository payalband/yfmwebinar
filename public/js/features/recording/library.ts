// SPDX-License-Identifier: AGPL-3.0-only
// Recordings kept in this browser: downloading or deleting them, and the ones an earlier visit didn't save.
import { listStoredRecordings } from './store.ts';
import { restoreBrowserRecording } from './browser-recording.ts';
import { restoreLeftovers } from './recovery.ts';
import { locale, t } from '../../common/i18n.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, formatBytes, guarded } from '../../common/utils.ts';
import { renderDialog } from './dialog.ts';
import { local } from './session.ts';
import type { Item } from './session.ts';

function saveFile(blob: Blob, name: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    // The browser reads the file in the background; give it time before letting go of it.
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export function download(item: Item): Promise<void> {
    return guarded(`recording-download:${item.id}`, async () => {
        try {
            await item.download(saveFile);
        } catch (err) {
            toast(t('room:recording.downloadFailed', { error: errorMessage(err) }), 'error', 8000);
        }
    });
}

export async function removeItem(item: Item, { ask = true }: { ask?: boolean } = {}): Promise<void> {
    const saved = item.info.downloaded || item.uploader?.status === 'done';
    if (ask && !saved) {
        const ok = await confirmDialog({
            title: t('room:recording.deleteTitle'),
            message: t('room:recording.deleteMessage'),
            confirmText: t('room:recording.delete'),
            danger: true,
        });
        if (!ok) return;
    }
    await item.remove();
    if (local.items.includes(item)) local.items.splice(local.items.indexOf(item), 1);
    renderDialog();
}

// Recordings an earlier visit didn't save (the tab closed while recording, or before the file was saved).
export async function recoverLeftovers(onChange: () => void): Promise<void> {
    const { restored, failed } = await restoreLeftovers({
        stored: await listStoredRecordings(),
        restore: restoreBrowserRecording,
        onChange,
    });
    local.items.push(...restored);
    if (failed) toast(t('room:recording.recoverFailed'), 'error', 8000);
    for (const item of local.items.filter((i) => i.recovered && !i.info.downloaded)) {
        const choice = await confirmDialog({
            title: t('room:recording.recoverTitle'),
            message: t('room:recording.recoverMessage', { name: item.name, size: formatBytes(item.size, locale()) }),
            confirmText: t('room:recording.download'),
            altText: t('room:recording.delete'),
            cancelText: t('room:recording.later'),
        });
        if (choice === true) await download(item);
        else if (choice === 'alt') await removeItem(item, { ask: false });
    }
}
