// SPDX-License-Identifier: AGPL-3.0-only
// Admin's scheduled meetings list in the lobby: shows created links and lets admin copy, start, or delete them.
import { deleteScheduledMeeting, getScheduledMeetings } from '../../infrastructure/api.ts';
import { els } from '../../common/dom.ts';
import { locale, onLanguageChanged, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget } from '../../common/utils.ts';
import { auth, onAuthChanged } from '../auth/index.ts';
import {
    copyInvite,
    formatMeetingTime,
    formatMinutes,
    formatStartTime,
    inviteUrl,
    onMeetingScheduled,
} from '../invite/index.ts';
import type { ScheduledMeeting } from '../../../../shared/api.ts';

let meetings: ScheduledMeeting[] = [];
let onStartMeeting: ((room: string) => void) | null = null;

function formatDetails(m: ScheduledMeeting): string {
    const loc = locale();
    if (m.durationMinutes <= 0) {
        return `${formatStartTime(m.startAt, m.timeZone, loc)} · ${t('lobby:scheduled.unlimited')}`;
    }
    const when = formatMeetingTime(
        {
            title: m.title,
            start: m.startAt,
            end: m.startAt + m.durationMinutes * 60_000,
            timeZone: m.timeZone,
            url: inviteUrl(m.room),
            locked: m.locked,
            uid: m.id,
        },
        loc,
    );
    return `${when} · ${formatMinutes(m.durationMinutes, loc)}`;
}

function renderItem(m: ScheduledMeeting): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'scheduled-item';

    const info = document.createElement('div');
    info.className = 'scheduled-info';

    const titleRow = document.createElement('div');
    titleRow.className = 'scheduled-title-row';
    const title = document.createElement('span');
    title.textContent = m.title;
    titleRow.append(title);
    if (m.locked) {
        const lock = document.createElement('span');
        lock.textContent = '🔒';
        lock.title = t('lobby:scheduled.locked');
        lock.setAttribute('aria-label', t('lobby:scheduled.locked'));
        titleRow.append(lock);
    }

    const meta = document.createElement('span');
    meta.className = 'scheduled-meta';
    meta.textContent = formatDetails(m);

    const url = inviteUrl(m.room);
    const link = document.createElement('span');
    link.className = 'scheduled-link';
    link.textContent = url.replace(/^https?:\/\//, '');
    link.title = url;

    info.append(titleRow, meta, link);

    const actions = document.createElement('div');
    actions.className = 'scheduled-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ghost-btn';
    copyBtn.textContent = t('lobby:scheduled.copyLink');
    copyBtn.addEventListener(
        'click',
        fireAndForget(async () => {
            await copyInvite(url, m.locked);
        }),
    );

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'primary-btn';
    startBtn.textContent = t('lobby:scheduled.start');
    startBtn.addEventListener('click', () => onStartMeeting?.(m.room));

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'ghost-btn scheduled-btn-delete';
    deleteBtn.textContent = t('lobby:scheduled.delete');
    deleteBtn.addEventListener(
        'click',
        fireAndForget(async () => {
            deleteBtn.disabled = true;
            try {
                await deleteScheduledMeeting(m.id);
                meetings = meetings.filter((item) => item.id !== m.id);
                render();
                toast(t('lobby:scheduled.deleted'));
            } catch (err) {
                deleteBtn.disabled = false;
                toast(errorMessage(err), 'error');
            }
        }),
    );

    actions.append(copyBtn, startBtn, deleteBtn);
    li.append(info, actions);
    return li;
}

function render(): void {
    const visible = auth.enabled && Boolean(auth.user);
    els.scheduledMeetings.hidden = !visible;
    if (!visible) {
        els.scheduledList.replaceChildren();
        return;
    }
    els.scheduledEmpty.hidden = meetings.length > 0;
    els.scheduledList.replaceChildren(...meetings.map(renderItem));
}

export async function refreshScheduledMeetings(): Promise<void> {
    if (!auth.enabled || !auth.user) {
        meetings = [];
        render();
        return;
    }
    try {
        ({ meetings } = await getScheduledMeetings());
    } catch (err) {
        console.warn('Unable to load scheduled meetings', err);
    }
    render();
}

export function initScheduledMeetings({ onStart }: { onStart: (room: string) => void }): void {
    onStartMeeting = onStart;
    onMeetingScheduled((created) => {
        meetings = [...meetings.filter((m) => m.id !== created.id), created].sort((a, b) => a.startAt - b.startAt);
        render();
    });
    onAuthChanged(() => {
        void refreshScheduledMeetings();
    });
    onLanguageChanged(render);
}
