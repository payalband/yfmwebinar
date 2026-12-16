// SPDX-License-Identifier: AGPL-3.0-only
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRecordingUploads } from '../src/services/recording-uploads.ts';
import { createMemoryKv, createSharedState } from '../src/services/shared-state.ts';
import {
    at,
    config,
    fakeEgressClient,
    fakeRoomService,
    recordingConfig,
    roomMeta,
    roomOf,
    withApp,
} from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';
import type { Config } from '../src/config/load.ts';
import type { Kv } from '../src/services/shared-state.ts';
import type { SavedRecording } from '../src/services/recording-uploads.ts';
import type { RecordingUpload } from '../shared/api.ts';

const tmpDirs: string[] = [];
const tmpDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirotalk-rec-'));
    tmpDirs.push(dir);
    return dir;
};
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const clientConfig = ({
    uploads = true,
    maxBytes = 1024 * 1024,
    base = config,
}: { uploads?: boolean; maxBytes?: number; base?: Config } = {}): Config => ({
    ...base,
    // No upload limits, as when they're left out.
    clientRecording: {
        ...base.clientRecording,
        enabled: true,
        uploads,
        dir: tmpDir(),
        maxBytes,
        maxUploads: Infinity,
        minFreeBytes: 0,
    },
});

const WEBM = 'video/webm;codecs=vp8,opus';

// Joins `room` as host (the first to join) and then as guests; returns their /api/token responses.
async function joinAll(post: TestServer['post'], svc: FakeRoomService, room: string, names: string[]) {
    const people = [];
    for (const name of names) {
        const joined = await (await post('/api/token', { name, room })).json();
        svc.connect(joined);
        people.push(joined);
    }
    return people;
}

function uploadApi(server: TestServer, upload: RecordingUpload) {
    const auth = { Authorization: `Bearer ${upload.token}` };
    return {
        put: (index: number, body: BodyInit, token = upload.token) =>
            fetch(`${server.base}/api/recordings/${upload.id}/chunks/${index}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}` },
                body,
            }),
        finish: (chunks: number) =>
            fetch(`${server.base}/api/recordings/${upload.id}/finish`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...auth },
                body: JSON.stringify({ chunks }),
            }),
        abort: () => fetch(`${server.base}/api/recordings/${upload.id}`, { method: 'DELETE', headers: auth }),
    };
}

test('in-browser recording is offered even when server recording is off; uploads can be turned off', async () => {
    const svc = fakeRoomService();
    await withApp(clientConfig({ uploads: false }), { roomService: svc }, async (post) => {
        const [host] = await joinAll(post, svc, 'cr-caps', ['Host']);
        assert.equal(host.recording, false);
        assert.equal(host.clientRecording, true);
        assert.equal(host.recordingUploads, false);

        const stream = await post('/api/host/recording/client/start', { mode: 'stream', mimeType: WEBM }, host.token);
        assert.equal(stream.status, 503);
        assert.match((await stream.json()).error, /Uploading recordings is not enabled/);
        assert.equal((await post('/api/recordings/x/finish', { chunks: 0 })).status, 404);
        // Keeping the file on the host's device needs nothing from the server.
        const local = await post('/api/host/recording/client/start', { mode: 'local', mimeType: WEBM }, host.token);
        const { id, ...rest } = await local.json();
        assert.deepEqual(rest, { ok: true, mode: 'local' });
        assert.match(id, /^[a-f0-9]{16}$/);
    });
    await withApp(config, { roomService: svc }, async (post) => {
        const [host] = await joinAll(post, svc, 'cr-off', ['Host']);
        assert.equal(host.clientRecording, false);
        const res = await post('/api/host/recording/client/start', { mode: 'local', mimeType: WEBM }, host.token);
        assert.equal(res.status, 503);
    });
});

test('only hosts start in-browser recordings; everyone is told through the room metadata', async () => {
    const svc = fakeRoomService();
    await withApp(clientConfig(), { roomService: svc }, async (post) => {
        const [host, guest, cohost] = await joinAll(post, svc, 'cr-room', ['Host', 'Guest', 'Co']);
        assert.equal(
            (await post('/api/host/cohost', { identity: cohost.identity, enabled: true }, host.token)).status,
            200,
        );
        const start = (token: string, body: Record<string, unknown> = { mode: 'local', mimeType: WEBM }) =>
            post('/api/host/recording/client/start', body, token);
        const stop = (token: string) => post('/api/host/recording/client/stop', {}, token);

        assert.equal((await start(guest.token)).status, 403);
        assert.equal((await start(host.token, { mode: 'cloud', mimeType: WEBM })).status, 400);
        const badFormat = await start(host.token, { mode: 'local', mimeType: 'video/x-matroska' });
        assert.equal(badFormat.status, 400);
        assert.match((await badFormat.json()).error, /format is not supported/);
        assert.equal((await stop(host.token)).status, 409);

        const first = await (await start(host.token)).json();
        assert.equal(at(roomMeta(svc, 'cr-room'), 'rec', 'by'), host.identity);
        assert.equal(at(roomMeta(svc, 'cr-room'), 'rec', 'id'), first.id);
        // One recording at a time, even for the person recording.
        assert.equal((await start(cohost.token)).status, 409);
        assert.equal((await start(host.token)).status, 409);
        // A stop meant for another recording (e.g. sent late) doesn't end this one.
        const stale = await post('/api/host/recording/client/stop', { id: 'old-recording' }, host.token);
        assert.equal(stale.status, 409);
        assert.equal(at(roomMeta(svc, 'cr-room'), 'rec', 'id'), first.id);

        // Participants can't stop someone else's recording; a co-host can, and the host's browser is told to stop.
        assert.equal((await stop(guest.token)).status, 403);
        svc.calls.length = 0;
        const stopped = await stop(cohost.token);
        assert.deepEqual(await stopped.json(), { ok: true, by: host.identity });
        assert.equal(roomMeta(svc, 'cr-room').rec, undefined);
        assert.deepEqual(svc.calls, [['data', 'cr-room', host.identity, '{"type":"stop-recording"}']]);

        // Someone who left without stopping doesn't block the next recording.
        assert.equal((await start(host.token)).status, 200);
        roomOf(svc, 'cr-room').participants.delete(host.identity);
        assert.equal((await start(cohost.token)).status, 200);
        assert.equal(at(roomMeta(svc, 'cr-room'), 'rec', 'by'), cohost.identity);
    });
});

test('the recording owner can stop after losing their role', async () => {
    const svc = fakeRoomService();
    await withApp(clientConfig(), { roomService: svc }, async (post) => {
        const [host, cohost] = await joinAll(post, svc, 'cr-role', ['Host', 'Co']);
        await post('/api/host/cohost', { identity: cohost.identity, enabled: true }, host.token);
        assert.equal(
            (await post('/api/host/recording/client/start', { mode: 'local', mimeType: WEBM }, cohost.token)).status,
            200,
        );
        await post('/api/host/cohost', { identity: cohost.identity, enabled: false }, host.token);
        const res = await post('/api/host/recording/client/stop', {}, cohost.token);
        assert.equal(res.status, 200);
        assert.equal(roomMeta(svc, 'cr-role').rec, undefined);
    });
});

test('server and in-browser recordings exclude each other', async () => {
    const svc = fakeRoomService();
    const egress = fakeEgressClient();
    const cfg = clientConfig({ base: recordingConfig() });
    await withApp(cfg, { roomService: svc, egressClient: egress }, async (post) => {
        const [host] = await joinAll(post, svc, 'cr-both', ['Host']);
        assert.equal(host.recording, true);
        assert.equal(host.clientRecording, true);

        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 200);
        const client = await post('/api/host/recording/client/start', { mimeType: WEBM }, host.token);
        assert.equal(client.status, 409);
        assert.equal((await post('/api/host/recording/stop', {}, host.token)).status, 200);

        assert.equal((await post('/api/host/recording/client/start', { mimeType: WEBM }, host.token)).status, 200);
        assert.equal((await post('/api/host/recording/start', {}, host.token)).status, 409);
        assert.equal(egress.egresses.length, 1);
    });
});

test('uploads while recording: pieces in order, retries, ownership and finish', async () => {
    const svc = fakeRoomService();
    const cfg = clientConfig();
    await withApp(cfg, { roomService: svc }, async (post, server) => {
        const [host, guest] = await joinAll(post, svc, 'cr-up', ['Host', 'Guest']);
        const started = await post('/api/host/recording/client/start', { mode: 'stream', mimeType: WEBM }, host.token);
        assert.equal(started.headers.get('cache-control'), 'no-store');
        const { upload } = await started.json();
        assert.match(upload.id, /^[a-f0-9]{32}$/);
        assert.ok(upload.token.length >= 32);
        assert.equal(upload.maxBytes, 1024 * 1024);
        const api = uploadApi(server, upload);

        // Only the token of this upload works – not a LiveKit token, nor no token at all.
        assert.equal((await api.put(0, 'x', guest.token)).status, 403);
        assert.equal((await api.put(0, 'x', '')).status, 401);
        assert.equal((await uploadApi(server, { ...upload, id: 'f'.repeat(32) }).put(0, 'x')).status, 404);

        assert.equal((await api.put(0, 'aaa')).status, 200);
        // A piece sent again (its answer got lost) isn't written twice.
        assert.deepEqual(await (await api.put(0, 'aaa')).json(), { ok: true, next: 1, bytes: 3 });
        // One that skips ahead is refused with where to continue.
        const skipped = await api.put(2, 'ccc');
        assert.equal(skipped.status, 409);
        assert.equal((await skipped.json()).next, 1);
        assert.equal((await api.put(1, 'bbb')).status, 200);

        // Finishing with a piece still missing is refused.
        const early = await api.finish(3);
        assert.equal(early.status, 409);
        assert.equal((await early.json()).next, 2);
        const done = await api.finish(2);
        assert.equal(done.status, 200);
        const result = await done.json();
        // Finishing again (the first answer got lost) gives the same answer; cancelling is too late.
        assert.deepEqual(await (await api.finish(2)).json(), result);
        assert.equal((await api.abort()).status, 409);
        assert.equal(result.storage, 'local');
        assert.equal(result.size, 6);
        assert.match(result.file, /^cr-up-\d{4}-\d\d-\d\dT\d{6}-[a-f0-9]{6}\.webm$/);
        const saved = path.join(cfg.clientRecording.dir, result.file);
        assert.equal(fs.readFileSync(saved, 'utf8'), 'aaabbb');
        assert.deepEqual(fs.readdirSync(cfg.clientRecording.dir), [result.file]);

        // A finished upload can't be added to.
        assert.equal((await api.put(2, 'ddd')).status, 404);
    });
});

test('uploads are limited in size and can be cancelled', async () => {
    const svc = fakeRoomService();
    const cfg = clientConfig({ maxBytes: 1024 * 1024 });
    const piece = Buffer.alloc(600 * 1024, 1);
    await withApp(cfg, { roomService: svc }, async (post, server) => {
        const [host] = await joinAll(post, svc, 'cr-limit', ['Host']);
        const { upload } = await (
            await post('/api/host/recording/client/start', { mode: 'after', mimeType: 'video/mp4' }, host.token)
        ).json();
        const api = uploadApi(server, upload);
        assert.equal((await api.put(0, piece)).status, 200);
        const tooLarge = await api.put(1, piece);
        assert.equal(tooLarge.status, 413);
        assert.match((await tooLarge.json()).error, /larger than the 1 MB/);
        assert.equal((await api.abort()).status, 200);
        assert.deepEqual(fs.readdirSync(cfg.clientRecording.dir), []);
        assert.equal((await api.finish(1)).status, 404);
    });
});

test('finished uploads move to S3 when configured, and are kept on disk if that fails', async () => {
    const svc = fakeRoomService();
    const stored: { key: string; contentType: string; body: string }[] = [];
    let failS3 = false;
    const storeInS3 = async (filePath: string, key: string, contentType: string) => {
        if (failS3) throw new Error('S3 is down');
        stored.push({ key, contentType, body: fs.readFileSync(filePath, 'utf8') });
        return `s3://meetings/${key}`;
    };
    const s3 = { bucket: 'meetings', region: '', endpoint: '', accessKey: 'AK', secret: 'SK', forcePathStyle: false };
    const cfg = clientConfig({ base: { ...config, recording: { ...config.recording, enabled: false, s3 } } });
    await withApp(cfg, { roomService: svc, storeInS3 }, async (post, server) => {
        const [host] = await joinAll(post, svc, 'cr-s3', ['Host']);
        const record = async () => {
            const res = await post('/api/host/recording/client/start', { mode: 'stream', mimeType: WEBM }, host.token);
            const api = uploadApi(server, (await res.json()).upload);
            await api.put(0, 'video');
            await post('/api/host/recording/client/stop', {}, host.token);
            return (await api.finish(1)).json();
        };

        const first = await record();
        assert.equal(first.storage, 's3');
        assert.equal(first.location, `s3://meetings/${first.file}`);
        assert.deepEqual(stored, [{ key: first.file, contentType: 'video/webm', body: 'video' }]);
        assert.deepEqual(fs.readdirSync(cfg.clientRecording.dir), []);

        failS3 = true;
        const second = await record();
        assert.equal(second.storage, 'local');
        assert.deepEqual(fs.readdirSync(cfg.clientRecording.dir), [second.file]);
    });
});

test('abandoned uploads keep what arrived; interrupted ones are recovered after a restart', async () => {
    const dir = tmpDir();
    let now = Date.parse('2026-01-01T09:30:00Z');
    const saved: SavedRecording[] = [];
    const uploads = createRecordingUploads({
        dir,
        maxBytes: 1024,
        sweepMs: 0,
        now: () => now,
        onSaved: (info) => saved.push(info),
    });
    const stream = await uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: WEBM });
    const empty = await uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: WEBM });
    const after = await uploads.create({ room: 'r', identity: 'h', mode: 'after', mimeType: WEBM });
    await uploads.append(stream.id, stream.token, 0, Buffer.from('partial'));

    now += 11 * 60_000;
    await uploads.sweep();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].complete, false);
    assert.equal(saved[0].file, `r-2026-01-01T093000-${stream.id.slice(0, 6)}.webm`);
    assert.equal(fs.readFileSync(path.join(dir, saved[0].file), 'utf8'), 'partial');
    // The empty one is dropped; the one waiting for the recording to stop is kept.
    await assert.rejects(uploads.append(empty.id, empty.token, 0, Buffer.from('x')), { status: 404 });
    await uploads.append(after.id, after.token, 0, Buffer.from('later'));

    // A restart leaves `.part` files behind: they are kept as recordings.
    const restarted = createRecordingUploads({ dir, maxBytes: 1024, sweepMs: 0 });
    await restarted.recoverInterrupted();
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.part')).length, 0);
    assert.equal(fs.readdirSync(dir).length, 2);
});

test('uploads pause while the disk is almost full, and only so many run at once', async () => {
    let free = 10_000;
    const uploads = createRecordingUploads({
        dir: tmpDir(),
        maxBytes: 1024,
        maxUploads: 2,
        minFreeBytes: 5_000,
        freeBytes: async () => free,
        sweepMs: 0,
    });
    const start = () => uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: WEBM });
    const first = await start();
    await start();
    await assert.rejects(start(), { status: 503, key: 'recordingUploadsBusy' });

    free = 5_010;
    await assert.rejects(uploads.append(first.id, first.token, 0, Buffer.alloc(20)), {
        status: 507,
        key: 'recordingStorageFull',
    });
    // Nothing was written, so the browser sends the same piece again once there's room.
    free = 10_000;
    assert.deepEqual(await uploads.append(first.id, first.token, 0, Buffer.alloc(20)), { next: 1, bytes: 20 });

    await uploads.abort(first.id, first.token);
    free = 1_000;
    await assert.rejects(start(), { status: 507 });
});

test('concurrent uploads never exceed the limit', async () => {
    const uploads = createRecordingUploads({ dir: tmpDir(), maxBytes: 1024, maxUploads: 1, sweepMs: 0 });
    const starts = await Promise.allSettled(
        [1, 2, 3].map(() => uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: WEBM })),
    );
    // Which one wins depends on timing; only one may.
    assert.deepEqual(starts.map((s) => s.status).sort(), ['fulfilled', 'rejected', 'rejected']);
    assert.ok(starts.every((s) => s.status === 'fulfilled' || s.reason.status === 503));
});

test('a store failure while saving leaves the upload as it was, so finishing again works', async () => {
    const dir = tmpDir();
    const kv = createMemoryKv({ pruneMs: 0 });
    let failing: string | null = null;
    const flakyKv: Kv = {
        ...kv,
        set: async (key, ...rest) => {
            if (failing && key.startsWith(failing)) {
                failing = null;
                throw new Error('Redis is down');
            }
            return kv.set(key, ...rest);
        },
    };
    const saved: SavedRecording[] = [];
    const uploads = createRecordingUploads({
        dir,
        maxBytes: 1024,
        state: createSharedState({ kv: flakyKv }),
        storeInS3: async (filePath, key) => `s3://meetings/${key}:${fs.readFileSync(filePath, 'utf8')}`,
        onSaved: (info) => saved.push(info),
        sweepMs: 0,
    });
    const upload = await uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: 'video/mp4' });
    await uploads.append(upload.id, upload.token, 0, Buffer.from('aaa'));
    // The second piece reaches the disk but is never noted: it isn't part of the recording.
    failing = `upload:${upload.id}`;
    await assert.rejects(uploads.append(upload.id, upload.token, 1, Buffer.from('bbb')), /Redis is down/);

    failing = 'upload:done:';
    await assert.rejects(uploads.finish(upload.id, upload.token, 1), /Redis is down/);
    assert.deepEqual(saved, []);
    const result = await uploads.finish(upload.id, upload.token, 1);
    assert.match(result.location, /:aaa$/);
    assert.equal(saved.length, 1);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(await uploads.finish(upload.id, upload.token, 1), result);
});
