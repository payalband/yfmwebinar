// SPDX-License-Identifier: AGPL-3.0-only
// The S3 upload of finished in-browser recordings and of the pieces of uploads in progress
// (src/services/s3-storage.ts), against local stand-ins for S3.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { configureLogger } from '../src/logger.ts';
import { createRecordingUploads } from '../src/services/recording-uploads.ts';
import { S3_STAGING_PREFIX, createS3Staging, createS3Storage } from '../src/services/s3-storage.ts';

configureLogger({ level: 'silent' });

// Starts `server` on a free local port, and returns its URL and a way to stop it.
async function listen(server: http.Server): Promise<{ endpoint: string; close(): Promise<void> }> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert(address && typeof address !== 'string');
    return {
        endpoint: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

interface S3Request {
    method: string | undefined;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
}

async function fakeS3({ status = 200 }: { status?: number } = {}) {
    const requests: S3Request[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
            requests.push({
                method: req.method,
                url: req.url ?? '',
                headers: req.headers,
                body: Buffer.concat(chunks),
            });
            res.writeHead(status, { ETag: '"etag"', 'Content-Type': 'application/xml' });
            res.end(status === 200 ? '' : '<Error><Code>AccessDenied</Code><Message>Denied</Message></Error>');
        });
    });
    return { requests, ...(await listen(server)) };
}

function recordingFile(t: TestContext): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirotalk-s3-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'meeting.webm');
    fs.writeFileSync(file, 'webm-bytes');
    return file;
}

const s3Config = (endpoint: string) => ({
    bucket: 'meetings',
    region: 'eu-west-1',
    endpoint,
    accessKey: 'AKIDEXAMPLE',
    secret: 'secret-example',
    forcePathStyle: true,
});

test('a finished recording is uploaded to the bucket with its content type', async (t) => {
    const s3 = await fakeS3();
    t.after(s3.close);
    const storeInS3 = createS3Storage(s3Config(s3.endpoint));

    const location = await storeInS3(recordingFile(t), 'room-2026-01-01T093000-abc123.webm', 'video/webm');

    assert.equal(location, 's3://meetings/room-2026-01-01T093000-abc123.webm');
    const put = s3.requests.find((r) => r.method === 'PUT');
    assert.ok(put, 'an object was uploaded');
    assert.equal(put.url.split('?')[0], '/meetings/room-2026-01-01T093000-abc123.webm');
    assert.equal(put.headers['content-type'], 'video/webm');
    assert.match(put.headers.authorization ?? '', /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    assert.match(put.body.toString(), /webm-bytes/);
});

test('an upload S3 refuses fails, so the recording is kept on disk', async (t) => {
    const s3 = await fakeS3({ status: 403 });
    t.after(s3.close);
    const storeInS3 = createS3Storage(s3Config(s3.endpoint));
    await assert.rejects(storeInS3(recordingFile(t), 'x.webm', 'video/webm'));
});

// Keeps what is put in it (path-style: /<bucket>/<key>), for the S3 upload staging.
async function statefulS3() {
    const objects = new Map<string, Buffer>();
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
            const url = req.url ?? '';
            const key = decodeURIComponent(new URL(url, 'http://s3').pathname);
            if (req.method === 'PUT') {
                objects.set(key, Buffer.concat(chunks));
                res.writeHead(200, { ETag: '"etag"' }).end();
            } else if (req.method === 'GET' && objects.has(key)) {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(objects.get(key));
            } else if (req.method === 'POST' && url.includes('delete')) {
                for (const [, k] of Buffer.concat(chunks)
                    .toString()
                    .matchAll(/<Key>([^<]+)<\/Key>/g)) {
                    objects.delete(`${key.replace(/\/$/, '')}/${k}`);
                }
                res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<DeleteResult></DeleteResult>');
            } else {
                res.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>');
            }
        });
    });
    return { objects, ...(await listen(server)) };
}

test('uploads can collect their pieces in S3, so app instances need no shared disk', async (t) => {
    const s3 = await statefulS3();
    t.after(s3.close);
    const dir = path.dirname(recordingFile(t));
    const stored: string[] = [];
    const uploads = createRecordingUploads({
        dir,
        maxBytes: 1024,
        staging: createS3Staging(s3Config(s3.endpoint)),
        storeInS3: async (filePath, key) => {
            stored.push(fs.readFileSync(filePath, 'utf8'));
            return `s3://meetings/${key}`;
        },
        sweepMs: 0,
    });
    const upload = await uploads.create({ room: 'r', identity: 'h', mode: 'stream', mimeType: 'video/mp4' });
    await uploads.append(upload.id, upload.token, 0, Buffer.from('aaa'));
    await uploads.append(upload.id, upload.token, 1, Buffer.from('bbb'));
    assert.deepEqual(await uploads.append(upload.id, upload.token, 1, Buffer.from('bbb')), { next: 2, bytes: 6 });
    assert.deepEqual(
        [...s3.objects.keys()],
        [`/meetings/${S3_STAGING_PREFIX}${upload.id}/0000000`, `/meetings/${S3_STAGING_PREFIX}${upload.id}/0000001`],
    );
    // Nothing is written to the disk until the recording is put together.
    assert.deepEqual(fs.readdirSync(dir), ['meeting.webm']);

    const result = await uploads.finish(upload.id, upload.token, 2);
    assert.equal(result.storage, 's3');
    assert.deepEqual(stored, ['aaabbb']);
    assert.deepEqual([...s3.objects.keys()], []);
    assert.deepEqual(fs.readdirSync(dir), ['meeting.webm']);
});
