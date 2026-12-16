// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { configureLogger, createLogger } from '../src/logger.ts';
import { config, fakeRoomService, isRecord, startServer } from './helpers.ts';
import {
    flushErrorReporting,
    initErrorReporting,
    scrubBreadcrumb,
    scrubEvent,
} from '../src/services/error-reporting.ts';

configureLogger({ level: 'silent' });

// The value at `path` in parsed JSON (undefined where there's nothing).
const at = (value: unknown, ...path: (string | number)[]): unknown =>
    path.reduce<unknown>((v, key) => (isRecord(v) || Array.isArray(v) ? Reflect.get(v, key) : undefined), value);

// A stand-in for Sentry / Better Stack ingest: collects the events of every envelope it receives.
async function fakeIngest() {
    const events: unknown[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            let body = Buffer.concat(chunks);
            if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
            const lines = body
                .toString()
                .split('\n')
                .filter(Boolean)
                .map((l): unknown => JSON.parse(l));
            for (let i = 1; i < lines.length; i += 2) if (at(lines[i], 'type') === 'event') events.push(lines[i + 1]);
            res.end('{}');
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert(address && typeof address !== 'string');
    return {
        events,
        port: address.port,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

test('error logs are reported to a Sentry-compatible DSN, whatever the log level', async () => {
    const ingest = await fakeIngest();
    try {
        const enabled = await initErrorReporting({
            dsn: `http://publickey@127.0.0.1:${ingest.port}/1`,
            environment: 'test',
            release: 'mirotalk-lk@test',
            sampleRate: 1,
        });
        assert.equal(enabled, true);

        createLogger('recording').error('Recording failed', { egressId: 'EG_1', error: new Error('boom') });
        createLogger('captions').error('No captions agent joined the room', { room: 'r1' });
        createLogger('recording').warn('Just a warning', { error: new Error('not reported') });
        createLogger('http').error('GET /api/x', { status: 500 });
        await flushErrorReporting();

        assert.equal(ingest.events.length, 2);
        // Envelopes are sent concurrently, so their arrival order isn't guaranteed.
        const exception = ingest.events.find((e) => at(e, 'tags', 'scope') === 'recording');
        const message = ingest.events.find((e) => at(e, 'tags', 'scope') === 'captions');
        assert.equal(at(exception, 'exception', 'values', 0, 'value'), 'boom');
        assert.equal(at(exception, 'tags', 'scope'), 'recording');
        assert.equal(at(exception, 'extra', 'egressId'), 'EG_1');
        assert.equal(at(exception, 'environment'), 'test');
        assert.equal(at(exception, 'release'), 'mirotalk-lk@test');
        assert.equal(at(message, 'message'), 'No captions agent joined the room');
        assert.equal(at(message, 'level'), 'error');
        assert.equal(at(message, 'extra', 'room'), 'r1');
    } finally {
        await ingest.close();
    }
});

test('error reporting stays off without a DSN', async () => {
    assert.equal(await initErrorReporting({ dsn: '' }), false);
});

test('scrubEvent drops cookies, bodies, query strings, IPs and private headers', () => {
    const event = scrubEvent({
        type: undefined,
        request: {
            url: 'https://meet.example.com/api/host/room?token=secret#x',
            query_string: 'token=secret',
            cookies: { host_session: 'secret' },
            data: '{"password":"secret"}',
            headers: { Authorization: 'Bearer secret', Cookie: 'a=b', 'User-Agent': 'Firefox' },
        },
        user: { ip_address: '203.0.113.1' },
    });
    assert.deepEqual(event.request, {
        url: 'https://meet.example.com/api/host/room',
        headers: { 'User-Agent': 'Firefox' },
    });
    assert.deepEqual(event.user, {});
});

test('scrubBreadcrumb keeps only the origin of outgoing request URLs', () => {
    const crumb = scrubBreadcrumb({
        category: 'http',
        data: {
            url: 'https://hooks.example.com/T000/B000/secret?x=1',
            'http.query': 'x=1',
            'url.query': 'x=[Filtered]',
            status_code: 200,
        },
    });
    assert.deepEqual(crumb.data, { url: 'https://hooks.example.com', status_code: 200 });
});

test('API answers carry a request id, kept from a proxy when valid, and server errors include it', async () => {
    // A bug in the app (not a LiveKit failure) answers 500.
    const broken = {
        ...fakeRoomService(),
        listRooms: async () => {
            throw new ReferenceError('a bug');
        },
    };
    const server = await startServer(config, { roomService: broken });
    const get = (headers: Record<string, string> = {}) => fetch(`${server.base}/api/rooms/demo`, { headers });
    try {
        const res = await get();
        assert.equal(res.status, 500);
        const id = res.headers.get('x-request-id');
        assert.match(id ?? '', /^[0-9a-f-]{36}$/);
        assert.equal((await res.json()).requestId, id);

        const fromProxy = await get({ 'X-Request-Id': 'proxy-req-12345' });
        assert.equal(fromProxy.headers.get('x-request-id'), 'proxy-req-12345');
        assert.equal((await fromProxy.json()).requestId, 'proxy-req-12345');

        const invalid = await get({ 'X-Request-Id': 'bad id <script>' });
        assert.match(invalid.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
    } finally {
        await server.close();
    }
});
