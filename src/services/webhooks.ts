// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomUUID } from 'node:crypto';
import { ROLE_ATTRIBUTE } from '../../shared/constants.ts';
import { EgressStatus } from './livekit/sdk.ts';
import { createLogger } from '../logger.ts';
import { httpOrigin, sleep } from '../util.ts';
import { isCheckRoom } from './livekit/connection-check.ts';
import { isStreamEgress, withoutUrls } from './livekit/egress.ts';
import { isServiceParticipant } from './livekit/gateway.ts';
import { fieldOf } from '../util.ts';
import type { Logger } from '../logger.ts';
import type { ParticipantInfo, WebhookEvent } from './livekit/sdk.ts';
import type { SavedRecording } from './recording-uploads/types.ts';

// What the app's webhooks send (https://docs.mirotalk.com/mirotalk-lk/webhooks/).
export interface WebhookRoom {
    name: string;
    sid: string | null;
    startedAt?: string | null;
    endedAt?: string | null;
    duration?: number | null;
}

export interface WebhookFile {
    filename: string;
    location: string;
    size: number;
    duration: number | null;
}

export interface WebhookRecording {
    id: string;
    method: 'server' | 'client';
    status: string;
    error: string | null;
    startedAt: string | null;
    endedAt: string | null;
    duration: number | null;
    files: WebhookFile[];
}

export interface WebhookStream {
    id: string;
    status: string;
    error: string | null;
    startedAt: string | null;
    endedAt: string | null;
    duration: number | null;
}

// A rating someone gave after leaving a meeting (anonymous: no name or identity).
export interface WebhookFeedback {
    rating: number;
    comment: string | null;
    // How long they were in the meeting, in seconds.
    duration: number | null;
}

// Someone who joined or left a meeting. `sid` is their session (a new one each time they join), `role` 'host',
// 'cohost' or null; `leftAt` and `duration` (in seconds) only once they left.
export interface WebhookParticipant {
    sid: string;
    identity: string;
    name: string;
    role: string | null;
    joinedAt: string | null;
    leftAt?: string | null;
    duration?: number | null;
}

export type AppEvent = { id: string; timestamp: string | null; room: WebhookRoom } & (
    | { event: 'room.started' }
    | { event: 'room.ended' }
    | { event: 'participant.joined'; participant: WebhookParticipant }
    | { event: 'participant.left'; participant: WebhookParticipant }
    | { event: 'recording.finished'; recording: WebhookRecording }
    | { event: 'stream.finished'; stream: WebhookStream }
    | { event: 'meeting.feedback'; feedback: WebhookFeedback }
);

// LiveKit's numbers (protobuf int64 are bigints).
type LivekitTime = bigint | number | undefined;

const USER_AGENT = 'mirotalk-lk-webhooks/1';

// LiveKit times: Room.creationTime and WebhookEvent.createdAt are in seconds, egress times in nanoseconds.
const fromSeconds = (s: LivekitTime): Date | null => (Number(s) > 0 ? new Date(Number(s) * 1000) : null);
const fromNanos = (ns: LivekitTime): Date | null =>
    ns !== undefined && Number(ns) > 0 ? new Date(Number(BigInt(ns) / 1_000_000n)) : null;
const iso = (date: Date | null | undefined): string | null => date?.toISOString() ?? null;
const secondsBetween = (start: Date | null, end: Date | null): number | null =>
    start && end ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000)) : null;

// ParticipantInfo.joinedAtMs is newer than joinedAt (seconds); older LiveKit servers send only the latter.
const joinedAtOf = (p: ParticipantInfo): Date | null =>
    Number(p.joinedAtMs) > 0 ? new Date(Number(p.joinedAtMs)) : fromSeconds(p.joinedAt);

// EGRESS_LIMIT_REACHED -> "limit_reached"
const egressStatus = (status: EgressStatus): string =>
    (EgressStatus[status] || 'unknown').replace(/^EGRESS_/, '').toLowerCase();

// `${timestamp}.${body}` is signed, so a captured request can't be replayed later with a new timestamp.
export function signWebhook(secret: string, timestamp: string, body: string): string {
    return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

// Maps a LiveKit webhook event to the app's event payload, or null for events that aren't forwarded.
export function toAppEvent(event: WebhookEvent): AppEvent | null {
    const at = fromSeconds(event.createdAt) || new Date();
    const base = <E extends AppEvent['event']>(type: E, room: WebhookRoom) => ({
        id: event.id || randomUUID(),
        event: type,
        timestamp: iso(at),
        room,
    });
    const room = event.room;
    if (isCheckRoom(room?.name)) return null;

    switch (event.event) {
        case 'room_started':
            if (!room?.name) return null;
            return base('room.started', {
                name: room.name,
                sid: room.sid,
                startedAt: iso(fromSeconds(room.creationTime) || at),
            });
        case 'room_finished': {
            if (!room?.name) return null;
            const startedAt = fromSeconds(room.creationTime);
            return base('room.ended', {
                name: room.name,
                sid: room.sid,
                startedAt: iso(startedAt),
                endedAt: iso(at),
                duration: secondsBetween(startedAt, at),
            });
        }
        case 'participant_joined':
        case 'participant_left': {
            const p = event.participant;
            // Recorders and agents (live captions) aren't people.
            if (!room?.name || !p?.identity || isServiceParticipant(p)) return null;
            const joinedAt = joinedAtOf(p);
            const participant: WebhookParticipant = {
                sid: p.sid,
                identity: p.identity,
                name: p.name || p.identity,
                role: p.attributes?.[ROLE_ATTRIBUTE] || null,
                joinedAt: iso(joinedAt),
            };
            if (event.event === 'participant_joined') {
                return { ...base('participant.joined', { name: room.name, sid: room.sid }), participant };
            }
            return {
                ...base('participant.left', { name: room.name, sid: room.sid }),
                participant: { ...participant, leftAt: iso(at), duration: secondsBetween(joinedAt, at) },
            };
        }
        case 'egress_ended': {
            const info = event.egressInfo;
            if (!info?.roomName) return null;
            const startedAt = fromNanos(info.startedAt);
            const endedAt = fromNanos(info.endedAt) || at;
            if (isStreamEgress(info)) {
                return {
                    ...base('stream.finished', { name: info.roomName, sid: info.roomId }),
                    stream: {
                        id: info.egressId,
                        status: egressStatus(info.status),
                        error: info.error ? withoutUrls(info.error) : null,
                        startedAt: iso(startedAt),
                        endedAt: iso(endedAt),
                        duration: secondsBetween(startedAt, endedAt),
                    },
                };
            }
            return {
                ...base('recording.finished', { name: info.roomName, sid: info.roomId }),
                recording: {
                    id: info.egressId,
                    method: 'server' as const,
                    status: egressStatus(info.status),
                    error: info.error || null,
                    startedAt: iso(startedAt),
                    endedAt: iso(endedAt),
                    duration: secondsBetween(startedAt, endedAt),
                    files: (info.fileResults || []).map((f) => ({
                        filename: f.filename,
                        location: f.location || f.filename,
                        size: Number(f.size) || 0,
                        duration: Math.round(Number(f.duration || 0) / 1e9),
                    })),
                },
            };
        }
        default:
            return null;
    }
}

// A recording made in the host's browser and uploaded to this server (see recording-uploads.ts). One cut short
// (the browser stopped sending) is "partial".
export function clientRecordingEvent(saved: SavedRecording): AppEvent {
    const endedAt = saved.endedAt || new Date();
    return {
        id: randomUUID(),
        event: 'recording.finished' as const,
        timestamp: iso(endedAt),
        room: { name: saved.room, sid: null },
        recording: {
            id: saved.id,
            method: 'client' as const,
            status: saved.complete ? 'complete' : 'partial',
            error: null,
            startedAt: iso(saved.startedAt),
            endedAt: iso(endedAt),
            duration: secondsBetween(saved.startedAt, endedAt),
            files: [{ filename: saved.file, location: saved.location, size: saved.size, duration: null }],
        },
    };
}

// Someone rated the meeting they left (see services/feedback.ts).
export function feedbackEvent(room: string, feedback: WebhookFeedback): AppEvent {
    return {
        id: randomUUID(),
        event: 'meeting.feedback' as const,
        timestamp: iso(new Date()),
        room: { name: room, sid: null },
        feedback,
    };
}

// Network errors, timeouts, 408, 429 and 5xx are worth another try; other answers won't change.
const retryable = (status: number): boolean => status === 408 || status === 429 || status >= 500;

// Forwards room, participant, recording, live stream and feedback events to WEBHOOK_URLS. Delivery is best effort: each URL gets
// a few attempts with backoff, failures are only logged. Receivers should dedupe by `id` (LiveKit may resend an
// event).
export interface WebhooksOptions {
    urls?: string[];
    secret?: string;
    events?: readonly string[];
    retryDelaysMs?: number[];
    timeoutMs?: number;
    logger?: Logger;
}

export function createWebhooks({
    urls = [],
    secret = '',
    events = [],
    retryDelaysMs,
    timeoutMs = 10_000,
    logger: log = createLogger('webhooks'),
}: WebhooksOptions = {}) {
    const delays = retryDelaysMs ?? [1_000, 5_000, 30_000];
    const wanted = new Set(events);

    async function deliver(url: string, payload: AppEvent): Promise<boolean> {
        const body = JSON.stringify(payload);
        // Only the origin is logged: the path or query may carry a secret (e.g. a chat app's webhook token).
        const origin = httpOrigin(url) ?? '';
        for (let attempt = 0; ; attempt++) {
            const timestamp = String(Math.floor(Date.now() / 1000));
            let status = 0;
            let error = '';
            try {
                const res = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'User-Agent': USER_AGENT,
                        'X-MiroTalk-Event': payload.event,
                        'X-MiroTalk-Delivery': payload.id,
                        'X-MiroTalk-Timestamp': timestamp,
                        ...(secret ? { 'X-MiroTalk-Signature': signWebhook(secret, timestamp, body) } : {}),
                    },
                    body,
                    redirect: 'manual',
                    signal: AbortSignal.timeout(timeoutMs),
                });
                status = res.status;
                await res.body?.cancel();
                if (res.ok) {
                    log.info('Webhook delivered', {
                        event: payload.event,
                        room: payload.room.name,
                        url: origin,
                        status,
                    });
                    return true;
                }
            } catch (err) {
                error = String(fieldOf(fieldOf(err, 'cause'), 'message') || fieldOf(err, 'message') || String(err));
            }
            if ((status && !retryable(status)) || attempt >= delays.length) {
                log.warn('Webhook delivery failed', {
                    event: payload.event,
                    room: payload.room.name,
                    url: origin,
                    attempts: attempt + 1,
                    ...(status ? { status } : { error }),
                });
                return false;
            }
            await sleep(delays[attempt]);
        }
    }

    return {
        enabled: urls.length > 0,

        // Resolves once every URL has been tried (the LiveKit webhook route doesn't wait for it).
        async dispatch(livekitEvent: WebhookEvent): Promise<boolean[]> {
            return this.send(toAppEvent(livekitEvent));
        },

        // Forwards an app event (e.g. clientRecordingEvent) that didn't come from LiveKit.
        async send(payload: AppEvent | null): Promise<boolean[]> {
            if (!urls.length || !payload || !wanted.has(payload.event)) return [];
            return Promise.all(urls.map((url) => deliver(url, payload)));
        },
    };
}

export type Webhooks = ReturnType<typeof createWebhooks>;
