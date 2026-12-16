// SPDX-License-Identifier: AGPL-3.0-only
// The recording dialog's view of recordings made in this browser: status lines, upload progress and the list of
// saved recordings. The recordings themselves are browser-recording.ts items; recording.ts owns them.
import { locale, t } from '../../common/i18n.ts';
import { formatBytes, formatDuration, formatNumber } from '../../common/utils.ts';
import { UPLOAD_BACKLOG } from './browser-recording.ts';
import type { RecordingItem } from './browser-recording.ts';
import type { Uploader } from './uploader.ts';
import { child, cloneTemplate } from '../../common/dom.ts';

const percent = (uploader: Uploader): number => {
    const { done, total } = uploader.progress;
    return total ? done / total : 0;
};

// Upload progress, or null when nothing is being uploaded.
export function uploadText(item: RecordingItem): string | null {
    const uploader = item.uploader;
    if (!uploader || uploader.status === 'cancelled') return null;
    const status = uploader.status;
    if (status === 'done') return t('room:recording.status.uploaded', { file: uploader.result?.file ?? '' });
    if (status === 'failed') return t('room:recording.status.uploadFailed', { error: uploader.error });
    if (status === 'retrying') return t('room:recording.status.retrying');
    if (!uploader.progress.total) return item.mode === 'after' ? t('room:recording.status.uploadsWhenStopped') : null;
    const value = formatNumber(percent(uploader), locale(), { style: 'percent' });
    return t('room:recording.status.uploading', { percent: value });
}

function statusText(item: RecordingItem): string {
    const parts: string[] = [];
    if (item.duration !== null) parts.push(formatDuration(item.duration, locale()));
    parts.push(formatBytes(item.size, locale()));
    if (item.state === 'stopping') parts.push(t('room:recording.status.saving'));
    else if (item.error === UPLOAD_BACKLOG) parts.push(t('room:recording.status.uploadBacklog'));
    else if (item.error) parts.push(t('room:recording.status.error', { error: item.error }));
    else {
        const upload = uploadText(item);
        if (upload) parts.push(upload);
        else if (item.info.downloaded) parts.push(t('room:recording.status.downloaded'));
        else if (item.recovered) parts.push(t('room:recording.status.recovered'));
        else parts.push(t('room:recording.status.ready'));
    }
    return parts.join(' · ');
}

// Shows `item`'s upload progress in the <progress> element while it uploads.
export function renderProgress(progress: HTMLProgressElement, item: RecordingItem): void {
    const uploader = item.uploader;
    const active =
        Boolean(uploader?.progress.total) &&
        ['idle', 'uploading', 'retrying'].includes(uploader?.status ?? 'cancelled');
    progress.hidden = !active;
    if (active && uploader) progress.value = percent(uploader);
}

// The list (`list`, rows cloned from `template`) of saved recordings, with their Download, Retry upload and
// Remove buttons (`onDownload` / `onRemove(item)`).
export function createSavedList<T extends RecordingItem>({
    list,
    template,
    onDownload,
    onRemove,
}: {
    list: HTMLElement;
    template: HTMLTemplateElement;
    onDownload(item: T): void;
    onRemove(item: T): void;
}): (visible: readonly T[]) => void {
    const rows = new Map<T, HTMLElement>(); // item -> its <li>

    function renderRow(item: T): HTMLElement {
        let li = rows.get(item);
        if (!li) {
            li = cloneTemplate(template);
            child(li, '[data-action="download"]').addEventListener('click', () => onDownload(item));
            child(li, '[data-action="retry"]').addEventListener('click', () => item.uploader?.retryNow());
            child(li, '[data-action="remove"]').addEventListener('click', () => onRemove(item));
            rows.set(item, li);
        }
        const stopped = item.state === 'stopped';
        child(li, '.recording-item-name').textContent = item.name;
        child(li, '.recording-item-status').textContent = statusText(item);
        renderProgress(child<HTMLProgressElement>(li, '.recording-progress'), item);
        child(li, '[data-action="download"]').hidden = !(stopped && item.hasLocalCopy);
        child(li, '[data-action="retry"]').hidden = item.uploader?.status !== 'retrying';
        child(li, '[data-action="remove"]').hidden = !stopped;
        return li;
    }

    // Shows `visible` (newest first). Rows only move when the order changed, so keyboard focus stays where it is.
    return function render(visible) {
        for (const [item, li] of rows) {
            if (visible.includes(item)) continue;
            li.remove();
            rows.delete(item);
        }
        let previous: Element | null = null;
        for (const item of visible) {
            const li = renderRow(item);
            const expected: Element | null = previous ? previous.nextElementSibling : list.firstElementChild;
            if (li !== expected) {
                if (previous) previous.after(li);
                else list.prepend(li);
            }
            previous = li;
        }
    };
}
