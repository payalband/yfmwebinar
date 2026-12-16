// SPDX-License-Identifier: AGPL-3.0-only
// The attendance report: who joined and left each meeting, and when, from LiveKit's participant_joined /
// participant_left webhooks. Kept in the shared state (so any app instance has it) for a day after the meeting's
// last change, for its hosts and co-hosts to download, also once it has ended.
import { isModerator } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import { fieldsOf } from '../util.ts';
import { NOT_HOST } from './room-access.ts';
import { toAppEvent } from './webhooks.ts';
import type { AttendanceEntry, AttendanceReport } from '../../shared/api.ts';
import type { WebhookEvent } from './livekit/sdk.ts';
import type { Kv } from './shared-state.ts';
import type { WebhookParticipant } from './webhooks.ts';

const KEEP_MS = 24 * 60 * 60_000;

// One participant_joined or participant_left, as kept. A meeting is one LiveKit room session (`room.sid`): the same
// room name used again later is another meeting, with a report of its own.
type Presence = Pick<WebhookParticipant, 'sid' | 'identity' | 'name' | 'role' | 'joinedAt'> & {
    // LiveKit's event id: an event it sends again is kept once.
    id: string;
    leftAt: string | null;
};

const visitsKey = (room: string, meeting: string) => `attendance:${room}:${meeting}`;
// The last meeting in `room` someone was in: the one their report is about.
const lastMeetingKey = (room: string, identity: string) => `attendance-last:${room}:${identity}`;

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function parsePresence(value: string): Presence | null {
    let p: Record<string, unknown>;
    try {
        p = fieldsOf(JSON.parse(value));
    } catch {
        return null;
    }
    const sid = text(p.sid);
    const identity = text(p.identity);
    if (!sid || !identity) return null;
    return {
        id: text(p.id) ?? '',
        sid,
        identity,
        name: text(p.name) ?? identity,
        role: text(p.role),
        joinedAt: text(p.joinedAt),
        leftAt: text(p.leftAt),
    };
}

const seconds = (from: string, to: string): number =>
    Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));

// One visit per participant session: its join and leave (whichever of them came), the name and role as they left.
function toVisits(presences: readonly Presence[]): AttendanceEntry[] {
    const visits = new Map<string, Presence>();
    for (const p of presences) {
        const seen = visits.get(p.sid);
        if (!seen || (!seen.leftAt && p.leftAt)) visits.set(p.sid, { ...p, joinedAt: seen?.joinedAt || p.joinedAt });
        else if (!seen.joinedAt) visits.set(p.sid, { ...seen, joinedAt: p.joinedAt });
    }
    return [...visits.values()]
        .filter((v): v is Presence & { joinedAt: string } => Boolean(v.joinedAt))
        .sort((a, b) => Date.parse(a.joinedAt) - Date.parse(b.joinedAt))
        .map((v) => ({
            identity: v.identity,
            name: v.name,
            role: v.role || '',
            joinedAt: v.joinedAt,
            leftAt: v.leftAt,
            duration: v.leftAt ? seconds(v.joinedAt, v.leftAt) : null,
        }));
}

export function createAttendance({ kv }: { kv: Pick<Kv, 'get' | 'set' | 'sadd' | 'pexpire' | 'smembers'> }) {
    return {
        // A LiveKit webhook: people joining or leaving are noted, other events ignored.
        async record(event: WebhookEvent): Promise<void> {
            const appEvent = toAppEvent(event);
            if (appEvent?.event !== 'participant.joined' && appEvent?.event !== 'participant.left') return;
            const { room, participant } = appEvent;
            if (!room.sid) return;
            const presence: Presence = {
                id: appEvent.id,
                sid: participant.sid,
                identity: participant.identity,
                name: participant.name,
                role: participant.role,
                joinedAt: participant.joinedAt,
                leftAt: participant.leftAt ?? null,
            };
            const key = visitsKey(room.name, room.sid);
            await kv.sadd(key, JSON.stringify(presence));
            await kv.pexpire(key, KEEP_MS);
            await kv.set(lastMeetingKey(room.name, participant.identity), room.sid, { px: KEEP_MS });
        },

        // The report on the last meeting in `room` that `identity` was in, if they were its host or co-host: as they
        // left it or, while they're still in it, now (`currentRole`).
        async report(room: string, identity: string, currentRole: () => Promise<string>): Promise<AttendanceReport> {
            const meeting = await kv.get(lastMeetingKey(room, identity));
            if (!meeting) throw new HttpError(404, 'attendanceNotFound');
            const presences = (await kv.smembers(visitsKey(room, meeting)))
                .map(parsePresence)
                .filter((p): p is Presence => p !== null);
            const own = toVisits(presences.filter((p) => p.identity === identity)).at(-1);
            const role = own && !own.leftAt ? await currentRole().catch(() => '') : own?.role;
            if (!isModerator(role)) throw new HttpError(403, NOT_HOST);
            return { room, attendees: toVisits(presences) };
        },
    };
}

export type Attendance = ReturnType<typeof createAttendance>;
