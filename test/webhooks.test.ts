// SPDX-License-Identifier: AGPL-3.0-only
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { configureLogger } from '../src/logger.ts';
import { createWebhooks, signWebhook } from '../src/services/webhooks.ts';
import type { AppEvent } from '../src/services/webhooks.ts';
import { at, config, fakeRoomService, isRecord, roomMeta, sendLivekitEvent, withApp } from './helpers.ts';
import type { Config } from '../src/config/load.ts';
import type { IncomingHttpHeaders, Server } from 'node:http';

// A webhook the sink received; `json` is its body parsed.
interface Delivery {
    headers: IncomingHttpHeaders;
    body: string;
    json: Record<string, unknown>;
}

interface Sink {
    server: Server;
    received: Delivery[];
    statuses: number[];
    waiters: (() => void)[];
    url: string;
}

// Collects forwarded webhooks; `statuses` are answered in order (then 200).
let sink: Sink;
before(async () => {
    const received: Delivery[] = [];
    const statuses: number[] = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
            const json: unknown = JSON.parse(body);
            received.push({ headers: req.headers, body, json: isRecord(json) ? json : {} });
            res.writeHead(statuses.shift() ?? 200).end();
            sink.waiters.splice(0).forEach((resolve) => resolve());
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert(address && typeof address !== 'string');
    sink = { server, received, statuses, waiters: [], url: `http://127.0.0.1:${address.port}/hook` };
});

after(() => new Promise<void>((resolve) => sink.server.close(() => resolve())));

const waitForDeliveries = async (count: number) => {
    while (sink.received.length < count) await new Promise<void>((resolve) => sink.waiters.push(resolve));
};

const SECRET = 'whsec-test-0123456789';
const webhookConfig = (overrides: Partial<Config> = {}): Config => {
    // retryDelaysMs: retries without waiting (the webhook service takes it from its settings).
    const webhooks = {
        urls: [sink.url],
        secret: SECRET,
        events: ['room.started', 'room.ended', 'recording.finished'],
        retryDelaysMs: [1, 1],
    };
    return { ...config, webhooks, ...overrides };
};

const room = { sid: 'RM_abc', name: 'team-sync', creationTime: '1767225600' }; // 2026-01-01T00:00:00Z

test('room and recording events are forwarded, signed', async () => {
    sink.received.length = 0;
    await withApp(webhookConfig(), {}, async (_post, { base }) => {
        const started = await sendLivekitEvent(base, {
            event: 'room_started',
            id: 'EV_1',
            createdAt: '1767225600',
            room,
        });
        assert.equal(started.status, 200);
        await waitForDeliveries(1);
        const [{ headers, body, json }] = sink.received;
        assert.deepEqual(json, {
            id: 'EV_1',
            event: 'room.started',
            timestamp: '2026-01-01T00:00:00.000Z',
            room: { name: 'team-sync', sid: 'RM_abc', startedAt: '2026-01-01T00:00:00.000Z' },
        });
        assert.equal(headers['content-type'], 'application/json');
        assert.equal(headers['x-mirotalk-event'], 'room.started');
        assert.equal(headers['x-mirotalk-delivery'], 'EV_1');
        assert.equal(
            headers['x-mirotalk-signature'],
            signWebhook(SECRET, String(headers['x-mirotalk-timestamp']), body),
        );

        await sendLivekitEvent(base, {
            event: 'egress_ended',
            id: 'EV_2',
            createdAt: '1767226500',
            egressInfo: {
                egressId: 'EG_1',
                roomId: 'RM_abc',
                roomName: 'team-sync',
                status: 'EGRESS_COMPLETE',
                startedAt: '1767225660000000000',
                endedAt: '1767226500000000000',
                fileResults: [
                    {
                        filename: '/out/team-sync-2026-01-01T000100.mp4',
                        location: '/out/team-sync-2026-01-01T000100.mp4',
                        size: '1048576',
                        duration: '840000000000',
                    },
                ],
            },
        });
        await waitForDeliveries(2);
        assert.deepEqual(sink.received[1]?.json, {
            id: 'EV_2',
            event: 'recording.finished',
            timestamp: '2026-01-01T00:15:00.000Z',
            room: { name: 'team-sync', sid: 'RM_abc' },
            recording: {
                id: 'EG_1',
                method: 'server',
                status: 'complete',
                error: null,
                startedAt: '2026-01-01T00:01:00.000Z',
                endedAt: '2026-01-01T00:15:00.000Z',
                duration: 840,
                files: [
                    {
                        filename: '/out/team-sync-2026-01-01T000100.mp4',
                        location: '/out/team-sync-2026-01-01T000100.mp4',
                        size: 1048576,
                        duration: 840,
                    },
                ],
            },
        });

        await sendLivekitEvent(base, { event: 'room_finished', id: 'EV_3', createdAt: '1767227400', room });
        await waitForDeliveries(3);
        assert.deepEqual(sink.received[2]?.json.room, {
            name: 'team-sync',
            sid: 'RM_abc',
            startedAt: '2026-01-01T00:00:00.000Z',
            endedAt: '2026-01-01T00:30:00.000Z',
            duration: 1800,
        });
        assert.equal(sink.received[2]?.json.event, 'room.ended');
    });
});

test('failed recordings are reported with their status and error', async () => {
    sink.received.length = 0;
    await withApp(webhookConfig(), {}, async (_post, { base }) => {
        await sendLivekitEvent(base, {
            event: 'egress_ended',
            id: 'EV_F',
            egressInfo: {
                egressId: 'EG_2',
                roomName: 'team-sync',
                status: 'EGRESS_LIMIT_REACHED',
                error: 'max duration reached',
            },
        });
        await waitForDeliveries(1);
        const recording = sink.received[0]?.json.recording;
        assert.equal(at(recording, 'status'), 'limit_reached');
        assert.equal(at(recording, 'error'), 'max duration reached');
        assert.deepEqual(at(recording, 'files'), []);
    });
});

test('ended live streams are forwarded without their URLs and no longer show as LIVE', async () => {
    sink.received.length = 0;
    const roomService = fakeRoomService();
    await roomService.createRoom({
        name: 'team-sync',
        metadata: JSON.stringify({ live: { id: 'EG_L', at: 1 }, srec: { id: 'EG_R', at: 1 } }),
    });
    roomService.join('team-sync', 'host-1', [], { role: 'host' });
    roomService.join('team-sync', 'guest-1');
    const streamUrl = 'rtmp://a.rtmp.youtube.com/live2/{abc...xyz}';
    const cfg = webhookConfig();
    cfg.webhooks.events = ['recording.finished', 'stream.finished'];
    await withApp(cfg, { roomService }, async (_post, { base }) => {
        await sendLivekitEvent(base, {
            event: 'egress_ended',
            id: 'EV_L',
            createdAt: '1767226500',
            egressInfo: {
                egressId: 'EG_L',
                roomId: 'RM_abc',
                roomName: 'team-sync',
                status: 'EGRESS_FAILED',
                error: `${streamUrl}: connection refused`,
                startedAt: '1767225660000000000',
                endedAt: '1767226500000000000',
                roomComposite: { streamOutputs: [{ protocol: 'RTMP', urls: [streamUrl] }] },
                streamResults: [{ url: streamUrl, status: 'FAILED' }],
            },
        });
        await waitForDeliveries(1);
        assert.doesNotMatch(sink.received[0]?.body ?? '', /rtmp:/);
        assert.deepEqual(sink.received[0]?.json, {
            id: 'EV_L',
            event: 'stream.finished',
            timestamp: '2026-01-01T00:15:00.000Z',
            room: { name: 'team-sync', sid: 'RM_abc' },
            stream: {
                id: 'EG_L',
                status: 'failed',
                error: '<url>: connection refused',
                startedAt: '2026-01-01T00:01:00.000Z',
                endedAt: '2026-01-01T00:15:00.000Z',
                duration: 840,
            },
        });
        // Only the stream that ended: the recording is still noted. Only hosts are told why it failed.
        const metadata = () => roomMeta(roomService, 'team-sync');
        const told = () => roomService.calls.filter(([type]) => type === 'data');
        while (metadata().live || !told().length) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(metadata().srec, { id: 'EG_R', at: 1 });
        assert.deepEqual(told(), [
            ['data', 'team-sync', 'host-1', '{"type":"stream-failed","error":"<url>: connection refused"}'],
        ]);
    });
});

test('unsigned or forged LiveKit webhooks are rejected and not forwarded', async () => {
    sink.received.length = 0;
    await withApp(webhookConfig(), {}, async (_post, { base }) => {
        const event = { event: 'room_started', id: 'EV_X', room };
        const forged = await sendLivekitEvent(base, event, { apiSecret: 'not-the-livekit-secret-0123456789' });
        assert.equal(forged.status, 401);
        const unsigned = await fetch(`${base}/api/webhooks/livekit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/webhook+json' },
            body: JSON.stringify(event),
        });
        assert.equal(unsigned.status, 401);
        assert.deepEqual(await unsigned.json(), { error: 'Invalid webhook signature' });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(sink.received.length, 0);
    });
});

test('participant events are forwarded when asked for, without recorders or agents', async () => {
    sink.received.length = 0;
    const cfg = webhookConfig();
    cfg.webhooks.events = ['participant.joined', 'participant.left'];
    const alice = { sid: 'PA_1', identity: 'alice-1', name: 'Alice', joinedAtMs: '1767225660000' };
    await withApp(cfg, {}, async (_post, { base }) => {
        await sendLivekitEvent(base, {
            event: 'participant_joined',
            id: 'EV_P1',
            createdAt: '1767225660',
            room,
            participant: alice,
        });
        await sendLivekitEvent(base, {
            event: 'participant_joined',
            id: 'EV_P2',
            room,
            participant: { sid: 'PA_2', identity: 'captions', kind: 'AGENT' },
        });
        await sendLivekitEvent(base, {
            event: 'participant_left',
            id: 'EV_P3',
            createdAt: '1767226260',
            room,
            participant: { ...alice, attributes: { role: 'cohost' } },
        });
        await waitForDeliveries(2);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepEqual(
            sink.received.map((r) => [r.json.event, r.json.participant]),
            [
                [
                    'participant.joined',
                    {
                        sid: 'PA_1',
                        identity: 'alice-1',
                        name: 'Alice',
                        role: null,
                        joinedAt: '2026-01-01T00:01:00.000Z',
                    },
                ],
                [
                    'participant.left',
                    {
                        sid: 'PA_1',
                        identity: 'alice-1',
                        name: 'Alice',
                        role: 'cohost',
                        joinedAt: '2026-01-01T00:01:00.000Z',
                        leftAt: '2026-01-01T00:11:00.000Z',
                        duration: 600,
                    },
                ],
            ],
        );
    });
});

test('only the selected WEBHOOK_EVENTS are forwarded; other LiveKit events are ignored', async () => {
    sink.received.length = 0;
    const cfg = webhookConfig();
    cfg.webhooks.events = ['room.ended'];
    await withApp(cfg, {}, async (_post, { base }) => {
        assert.equal((await sendLivekitEvent(base, { event: 'room_started', id: 'EV_A', room })).status, 200);
        assert.equal((await sendLivekitEvent(base, { event: 'participant_joined', id: 'EV_B', room })).status, 200);
        await sendLivekitEvent(base, { event: 'room_finished', id: 'EV_C', room });
        await waitForDeliveries(1);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepEqual(
            sink.received.map((r) => r.json.id),
            ['EV_C'],
        );
    });
});

test('deliveries are retried on server errors but not on other client errors', async () => {
    sink.received.length = 0;
    sink.statuses.push(503, 500);
    await withApp(webhookConfig(), {}, async (_post, { base }) => {
        await sendLivekitEvent(base, { event: 'room_started', id: 'EV_R', room });
        await waitForDeliveries(3);
        assert.deepEqual(
            sink.received.map((r) => r.json.id),
            ['EV_R', 'EV_R', 'EV_R'],
        );

        sink.received.length = 0;
        sink.statuses.push(400);
        await sendLivekitEvent(base, { event: 'room_finished', id: 'EV_N', room });
        await waitForDeliveries(1);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(sink.received.length, 1);
    });
});

test('without WEBHOOK_URLS, LiveKit webhooks are accepted and dropped', async () => {
    sink.received.length = 0;
    await withApp(config, {}, async (_post, { base }) => {
        assert.equal((await sendLivekitEvent(base, { event: 'room_started', id: 'EV_D', room })).status, 200);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(sink.received.length, 0);
    });
});

test('webhook logs show only the receiver origin, never a secret in its path or query', async (t) => {
    const lines: string[] = [];
    t.mock.method(console, 'log', (line: string) => lines.push(line));
    t.mock.method(console, 'error', (line: string) => lines.push(line));
    configureLogger({ level: 'info', format: 'json' });
    t.after(() => configureLogger({ level: 'silent' }));
    sink.statuses.push(400);
    const hooks = createWebhooks({ urls: [`${sink.url}/t0ken-secret?key=s3cret`], events: ['room.started'] });
    const payload: AppEvent = { id: 'evt', event: 'room.started', timestamp: null, room: { name: 'demo', sid: null } };
    assert.deepEqual(await hooks.send(payload), [false]);
    assert.deepEqual(await hooks.send(payload), [true]);
    assert.equal(lines.length, 2);
    for (const line of lines) {
        assert.equal(at(JSON.parse(line), 'url'), new URL(sink.url).origin);
        assert.doesNotMatch(line, /t0ken-secret|s3cret/);
    }
});
