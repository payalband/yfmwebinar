// SPDX-License-Identifier: AGPL-3.0-only
// Scheduled meetings created by the signed-in admin: stored in shared state (kv) and optionally persisted to a
// JSON file so schedules survive server restarts in standalone deployments.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '../logger.ts';
import type { Logger } from '../logger.ts';
import { createMemoryKv } from './shared-state.ts';
import { createKeyedLock } from './rooms.ts';
import type { KeyedLock } from './rooms.ts';
import type { Kv } from './shared-state.ts';
import type { CreateScheduledMeetingRequest, ScheduledMeeting } from '../../shared/api.ts';

const STORE_KEY = 'scheduled-meetings:list';
const LOCK_KEY = 'all';

function isScheduledMeeting(value: unknown): value is ScheduledMeeting {
    if (typeof value !== 'object' || value === null) return false;
    const m = value as Record<string, unknown>;
    return (
        typeof m.id === 'string' &&
        typeof m.room === 'string' &&
        typeof m.title === 'string' &&
        typeof m.startAt === 'number' &&
        typeof m.durationMinutes === 'number' &&
        typeof m.timeZone === 'string' &&
        typeof m.locked === 'boolean' &&
        typeof m.createdAt === 'number' &&
        (m.endedAt === undefined || typeof m.endedAt === 'number')
    );
}

function parseList(raw: string | null): ScheduledMeeting[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(isScheduledMeeting) : [];
    } catch {
        return [];
    }
}

export function createScheduledMeetings({
    kv = createMemoryKv(),
    lock = createKeyedLock(),
    filePath = '',
    now = Date.now,
    logger: log = createLogger('scheduled-meetings'),
}: {
    kv?: Pick<Kv, 'get' | 'set'>;
    lock?: KeyedLock;
    filePath?: string;
    now?: () => number;
    logger?: Logger;
} = {}) {
    async function load(): Promise<ScheduledMeeting[]> {
        const stored = await kv.get(STORE_KEY);
        if (stored !== null) return parseList(stored);
        if (!filePath) return [];
        try {
            const disk = await fs.readFile(filePath, 'utf8');
            const list = parseList(disk);
            await kv.set(STORE_KEY, JSON.stringify(list));
            return list;
        } catch {
            return [];
        }
    }

    async function save(list: ScheduledMeeting[]): Promise<void> {
        const json = JSON.stringify(list, null, 2);
        await kv.set(STORE_KEY, json);
        if (!filePath) return;
        try {
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, json, 'utf8');
        } catch (err) {
            // Read-only or unprivileged containers keep the schedule in shared state instead of failing with 500.
            log.warn('Could not persist scheduled meetings to disk', { filePath, error: err });
        }
    }

    return {
        async list(): Promise<ScheduledMeeting[]> {
            const meetings = await lock(LOCK_KEY, load);
            return [...meetings].sort((a, b) => a.startAt - b.startAt);
        },

        async findByRoom(room: string): Promise<ScheduledMeeting | null> {
            const meetings = await lock(LOCK_KEY, load);
            const matches = meetings.filter((m) => m.room === room);
            if (!matches.length) return null;
            return matches.reduce((latest, m) => (m.createdAt >= latest.createdAt ? m : latest));
        },

        async create(input: CreateScheduledMeetingRequest): Promise<ScheduledMeeting> {
            return lock(LOCK_KEY, async () => {
                const list = await load();
                const meeting: ScheduledMeeting = {
                    id: randomUUID(),
                    room: input.room,
                    title: input.title,
                    startAt: input.startAt,
                    durationMinutes: input.durationMinutes,
                    timeZone: input.timeZone,
                    locked: Boolean(input.locked),
                    createdAt: now(),
                };
                list.push(meeting);
                await save(list);
                return meeting;
            });
        },

        async markEnded(room: string): Promise<void> {
            await lock(LOCK_KEY, async () => {
                const list = await load();
                const endedAt = now();
                let changed = false;
                const next = list.map((m) => {
                    if (m.room !== room || m.endedAt !== undefined) return m;
                    changed = true;
                    return { ...m, endedAt };
                });
                if (changed) await save(next);
            });
        },

        async remove(id: string): Promise<boolean> {
            return lock(LOCK_KEY, async () => {
                const list = await load();
                const next = list.filter((m) => m.id !== id);
                if (next.length === list.length) return false;
                await save(next);
                return true;
            });
        },
    };
}

export type ScheduledMeetings = ReturnType<typeof createScheduledMeetings>;
