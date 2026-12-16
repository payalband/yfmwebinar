// SPDX-License-Identifier: AGPL-3.0-only
// Making MediaRecorder's WebM seekable (shared/webm.ts), on a file shaped like the ones browsers write:
// a Segment and Clusters of unknown size, no duration, no SeekHead, no Cues.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seekableFile } from '../public/js/features/recording/browser-recording.ts';
import { describeWebm, planSeekableWebm } from '../shared/webm.ts';
import { makeWebmSeekable } from '../src/services/webm.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirotalk-webm-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
// What an element is made of: text, bytes, or other elements.
type Part = string | readonly number[] | Uint8Array;
const bytes = (...parts: Part[]) => Buffer.concat(parts.map((p) => Buffer.from(p)));
const id = (hex: string) => Buffer.from(hex, 'hex');
const size = (n: number) => (n < 127 ? [0x80 | n] : [0x40 | (n >> 8), n & 0xff]);
const el = (hex: string, ...data: Part[]) => {
    const body = bytes(...data);
    return bytes(id(hex), size(body.length), body);
};
const uint = (n: number, width = 1) =>
    Buffer.from(Array.from({ length: width }, (_, i) => (n >> (8 * (width - 1 - i))) & 0xff));

// A SimpleBlock: track, time relative to its cluster, keyframe flag and a recognizable payload.
const block = (track: number, time: number, key: boolean, payload: string) =>
    el('a3', [0x80 | track], uint(time & 0xffff, 2), [key ? 0x80 : 0], payload);
const cluster = (timecode: number, ...blocks: Buffer[]) =>
    bytes(id('1f43b675'), UNKNOWN, el('e7', uint(timecode, 2)), ...blocks);

function mediaRecorderWebm({ cutShort = false } = {}) {
    const header = el('1a45dfa3', el('4282', 'webm'));
    const info = el('1549a966', el('2ad7b1', uint(1_000_000, 3)), el('4d80', 'Chrome'));
    const tracks = el('1654ae6b', el('ae', el('d7', [1]), el('83', [1])), el('ae', el('d7', [2]), el('83', [2])));
    const clusters = [
        cluster(0, block(1, 0, true, 'V0'), block(2, 0, false, 'A0'), block(1, 33, false, 'V1')),
        cluster(1000, block(2, 0, false, 'A1'), block(1, 500, true, 'V2'), block(1, 1033, false, 'V3')),
        cluster(3000, block(1, 0, false, 'V4'), block(2, 20, false, 'A2')),
    ];
    const file = bytes(header, id('18538067'), UNKNOWN, info, tracks, ...clusters);
    // The browser closed in the middle of a block.
    return cutShort ? bytes(file, block(1, 60, false, 'LOST').subarray(0, 4)) : file;
}

async function remux(file: Buffer) {
    const plan = await planSeekableWebm({ size: file.length, read: async (o, n) => file.subarray(o, o + n) });
    const out = Buffer.concat(plan.parts.map((p) => (p instanceof Uint8Array ? p : file.subarray(p.start, p.end))));
    assert.equal(out.length, plan.size);
    return { out, plan };
}

const payloads = (file: Buffer) => [...file.toString('latin1').matchAll(/[AV]\d|LOST/g)].map((m) => m[0]);

test('the duration, a SeekHead and Cues at every video keyframe are added; the blocks are copied unchanged', async () => {
    const file = mediaRecorderWebm();
    assert.equal(describeWebm(file), null);
    const { out, plan } = await remux(file);
    assert.equal(plan.duration, 3020);
    assert.deepEqual(describeWebm(out), { duration: 3020, cues: 2, seekHead: true });
    assert.deepEqual(payloads(out), payloads(file));
    // Making it seekable again changes nothing.
    assert.deepEqual((await remux(out)).out, out);
});

test('a recording cut short ends at its last complete block', async () => {
    const { out } = await remux(mediaRecorderWebm({ cutShort: true }));
    assert.deepEqual(describeWebm(out), { duration: 3020, cues: 2, seekHead: true });
    assert.ok(!payloads(out).includes('LOST'));
});

test('other files are refused, or left as they are', async () => {
    const mp4 = Buffer.from('....ftypisom');
    await assert.rejects(planSeekableWebm({ size: mp4.length, read: async (o, n) => mp4.subarray(o, o + n) }));
    const blob = new Blob([mp4], { type: 'video/mp4' });
    assert.equal(await seekableFile(blob), blob);
    const file = path.join(tmp, 'safari.mp4');
    fs.writeFileSync(file, mp4);
    assert.equal(await makeWebmSeekable(file), null);
    assert.deepEqual(fs.readFileSync(file), mp4);
});

test('downloads from the browser and files on the server are made seekable', async () => {
    const file = mediaRecorderWebm();
    const blob = await seekableFile(new Blob([file], { type: 'video/webm' }));
    assert.equal(blob.type, 'video/webm');
    const downloaded = Buffer.from(await blob.arrayBuffer());
    assert.equal(describeWebm(downloaded)?.cues, 2);

    const onDisk = path.join(tmp, 'room.webm');
    fs.writeFileSync(onDisk, file);
    assert.equal(await makeWebmSeekable(onDisk), downloaded.length);
    assert.deepEqual(fs.readFileSync(onDisk), downloaded);
    assert.deepEqual(fs.readdirSync(tmp).sort(), ['room.webm', 'safari.mp4']);
});
