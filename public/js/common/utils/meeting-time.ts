// SPDX-License-Identifier: AGPL-3.0-only
// The meeting time limit (MAX_MEETING_MINUTES): what the meeting timer shows and when everyone is warned.

// Minutes before the end at which everyone is warned. The countdown starts with the first warning.
export const TIMER_WARN_MINUTES: readonly number[] = Object.freeze([5, 1]);
const COUNTDOWN_MS = (TIMER_WARN_MINUTES[0] ?? 0) * 60_000;
// The server checks every few seconds and clocks differ a bit, so a meeting that ends this close to its end
// time ended because of its time limit.
const END_SLACK_MS = 30_000;

// What the meeting timer shows at `now` for `times` ({ startedAt, endsAt } in ms; endsAt 0 = no limit): the time
// since the meeting started, or in its last minutes the time left (`ending`).
export function meetingClock(
    { startedAt, endsAt }: { startedAt: number; endsAt: number },
    now: number,
): { ending: boolean; ms: number } {
    const left = endsAt ? Math.max(0, endsAt - now) : Infinity;
    if (left <= COUNTDOWN_MS) return { ending: true, ms: left };
    return { ending: false, ms: Math.max(0, now - startedAt) };
}

// The warnings (in minutes before the end) that are due with `left` ms to go and not in `warned` yet.
export const dueWarnings = (left: number, warned: ReadonlySet<number>): number[] =>
    TIMER_WARN_MINUTES.filter((m) => left <= m * 60_000 && !warned.has(m));

// Whether someone joining at `now` is told when the meeting ends (later, the countdown warnings tell them).
export const announcesTimeLimit = (endsAt: number, now: number): boolean => endsAt > 0 && endsAt - now > COUNTDOWN_MS;

// Whether a meeting that ended at `now` ended because of its time limit.
export const endedAtTimeLimit = (endsAt: number, now: number): boolean => endsAt > 0 && now >= endsAt - END_SLACK_MS;
