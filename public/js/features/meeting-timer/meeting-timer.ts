// SPDX-License-Identifier: AGPL-3.0-only
// The meeting timer in the header: time since the meeting started (the same for everyone, from the room metadata).
// With a time limit (MAX_MEETING_MINUTES) it counts down in the last minutes and warns before the meeting ends;
// the server ends the meeting for everyone when time is up.
import { meetingTimesOf, parseRoomMeta } from '../../../../shared/room-meta.ts';
import { els } from '../../common/dom.ts';
import { locale, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import {
    announcesTimeLimit,
    dueWarnings,
    endedAtTimeLimit,
    formatDuration,
    formatTime,
    meetingClock,
} from '../../common/utils.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';

let timer: ReturnType<typeof setInterval> | null = null;
let times = { startedAt: 0, endsAt: 0 };
const warned = new Set<number>();

function readTimes(room: Room | null | undefined) {
    const next = meetingTimesOf(parseRoomMeta(room?.metadata));
    // A meeting started before the start time was kept counts from when you joined.
    times = { startedAt: next.startedAt || times.startedAt || Date.now(), endsAt: next.endsAt };
}

function warn(left: number) {
    const due = dueWarnings(left, warned);
    if (!due.length) return;
    due.forEach((minutes) => warned.add(minutes));
    if (left > 0) toast(t('room:timer.warning', { count: Math.ceil(left / 60_000) }), 'error', 10_000);
}

function tick() {
    const now = Date.now();
    const { ending, ms } = meetingClock(times, now);
    const time = formatDuration(ms, locale());
    els.roomTimer.textContent = ending ? t('room:timer.left', { time }) : time;
    els.roomTimer.classList.toggle('ending', ending);
    if (times.endsAt) els.roomTimer.title = t('room:timer.endsAt', { time: formatTime(times.endsAt, locale()) });
    else els.roomTimer.removeAttribute('title');
    if (times.endsAt) warn(Math.max(0, times.endsAt - now));
}

export function startMeetingTimer(room: Room): void {
    stopMeetingTimer();
    readTimes(room);
    // People who join after the warnings were due are told how long is left instead.
    if (announcesTimeLimit(times.endsAt, Date.now())) {
        toast(t('room:timer.limit', { time: formatTime(times.endsAt, locale()) }), 'info', 6000);
    }
    tick();
    timer = setInterval(tick, 1000);
}

// The room metadata changed (e.g. a signed-in host took over the meeting).
export function syncMeetingTimer(room: Room): void {
    if (!timer) return;
    readTimes(room);
    tick();
}

// Whether the meeting is over because of its time limit (call before stopMeetingTimer).
export function endedByTimeLimit(): boolean {
    return endedAtTimeLimit(times.endsAt, Date.now());
}

export function stopMeetingTimer(): void {
    clearInterval(timer ?? undefined);
    timer = null;
    times = { startedAt: 0, endsAt: 0 };
    warned.clear();
    els.roomTimer.classList.remove('ending');
    els.roomTimer.removeAttribute('title');
}
