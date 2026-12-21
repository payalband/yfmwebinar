// SPDX-License-Identifier: AGPL-3.0-only
// Downloading the attendance report (who joined and left, and when) as a CSV file. Hosts and co-hosts can, from the
// People panel's "More actions" menu during the meeting, and from the lobby once they've left it.
import type { AttendanceReport } from '../../../../shared/api.ts';
import { getAttendance } from '../../infrastructure/api.ts';
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, guarded } from '../../common/utils.ts';
import { onStateChange, state } from '../../core/state.ts';
import { attendanceCsv, csvSeparator, pad } from './report.ts';

// A meeting's report is asked for with its token, which stays valid after leaving.
interface Meeting {
    room: string;
    token: string;
}

// The meeting you're in, and the last one you left as its host or co-host.
let current: Meeting | null = null;
let left: Meeting | null = null;

// "2026-01-31-1405", in local time like the report.
const fileStamp = (d: Date): string =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

function save({ room, attendees }: AttendanceReport): void {
    // The byte order mark tells spreadsheet apps it's UTF-8, so names in any script show as they are.
    const blob = new Blob(['\uFEFF', attendanceCsv(attendees, t, csvSeparator(navigator.language))], {
        type: 'text/csv;charset=utf-8',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `attendance-${room}-${fileStamp(new Date())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
}

function download(meeting: Meeting | null): Promise<void> {
    return guarded('attendance', async () => {
        if (!meeting) return;
        try {
            const report = await getAttendance(meeting.token);
            if (!report.attendees.length) return toast(t('room:attendance.empty'));
            save(report);
        } catch (err) {
            toast(errorMessage(err), 'error');
        }
    });
}

export const downloadAttendance = (): Promise<void> => (state.isModerator ? download(current) : Promise.resolve());

function syncAttendanceButton(): void {
    els.btnAttendance.hidden = !(current && state.isModerator);
}

// On joining (when the server keeps attendance).
export function startAttendance(room: string): void {
    current = state.capabilities.attendance ? { room, token: state.token } : null;
    syncAttendanceButton();
}

// On leaving, before your role is reset: the lobby offers the report of a meeting you were a host or co-host of.
export function offerAttendance(): void {
    if (current) left = state.isModerator ? current : null;
    current = null;
    syncAttendanceButton();
    els.lobbyAttendance.hidden = !left;
}

export function initAttendance(): void {
    onStateChange(['role'], syncAttendanceButton);
    els.lobbyAttendance.addEventListener(
        'click',
        fireAndForget(() => download(left)),
    );
}
