// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendingPaused, trackMetrics } from '../public/js/infrastructure/livekit/rtp-stats.ts';
import type { RtpStat } from '../public/js/infrastructure/livekit/rtp-stats.ts';

const video = {
    type: 'inbound-rtp',
    id: 'v',
    timestamp: 1000,
    packetsReceived: 10,
    packetsLost: 2,
    bytesReceived: 1000,
    codecId: 'codec',
    frameWidth: 640,
    frameHeight: 360,
};
const codec = { type: 'codec', id: 'codec', timestamp: 1000, mimeType: 'video/VP8' };
function report(...entries: RtpStat[]) {
    return new Map(entries.map((entry) => [entry.id, entry]));
}

test('incoming track uses its negotiated codec and received frames, and requires two samples for interval metrics', () => {
    const first = report(video, codec);
    assert.deepEqual(trackMetrics(first, undefined, false), { codec: 'video/VP8', dimensions: '640 × 360' });
    const next = { ...video, timestamp: 3000, bytesReceived: 26000, packetsReceived: 108, packetsLost: 4 };
    assert.deepEqual(trackMetrics(report(next, codec), first, false), {
        kbps: 100,
        lossPercent: 2,
        codec: 'video/VP8',
        dimensions: '640 × 360',
    });
    assert.equal(trackMetrics(report({ ...next, packetsLost: 2 }, codec), first, false).lossPercent, 0);
    const idle = trackMetrics(report({ ...video, timestamp: 3000 }, codec), first, false);
    assert.equal(idle.kbps, 0);
    assert.equal(idle.lossPercent, undefined);
});

test('missing counters, a replaced stream, a reset or a repeated timestamp cannot become a measured zero', () => {
    const previous = report(video, codec);
    for (const stream of [
        video,
        { ...video, timestamp: 4000, bytesReceived: 10 },
        { ...video, id: 'new' },
        { ...video, timestamp: 4000, bytesReceived: undefined },
    ]) {
        assert.equal(trackMetrics(report(stream), previous, false).kbps, undefined);
    }
    assert.deepEqual(trackMetrics(report(), previous, true), {});
    assert.equal(trackMetrics(report({ ...video, frameHeight: undefined }), previous, false).dimensions, undefined);
});

test('outgoing simulcast sums rates and weights matched RTCP feedback, ignoring disabled layers', () => {
    const low = {
        ...video,
        type: 'outbound-rtp',
        id: 'low',
        bytesSent: 10,
        packetsSent: 10,
        remoteId: 'feedback',
        frameWidth: 320,
        frameHeight: 180,
    };
    const high = { ...low, id: 'high', remoteId: undefined, frameWidth: 640, frameHeight: 360 };
    const feedback = { id: 'feedback', type: 'remote-inbound-rtp', timestamp: 2000, fractionLost: 0.25 };
    const old = report(low, high);
    const current = report(
        { ...low, timestamp: 2000, bytesSent: 1010, packetsSent: 20 },
        { ...high, timestamp: 2000, bytesSent: 3010, packetsSent: 50 },
        feedback,
        { ...feedback, id: 'other', localId: 'high', fractionLost: 0 },
        { ...high, id: 'disabled', active: false, frameWidth: 1920 },
        codec,
        video,
    );
    assert.deepEqual(trackMetrics(current, old, true), {
        kbps: 32,
        codec: 'video/VP8',
        dimensions: '640 × 360',
        lossPercent: 5,
    });
    assert.equal(trackMetrics(report(low), old, true).lossPercent, undefined);
});

test('a stopped encoding and a separate retransmission stream do not supply the current video dimensions', () => {
    const stopped = { ...video, id: 'old', frameWidth: 1920, frameHeight: 1080 };
    const rtx = { ...video, id: 'repair', codecId: 'rtx', frameWidth: 3840, frameHeight: 2160 };
    const later = { timestamp: 3000, bytesReceived: 26000 };
    const first = report(video, stopped, rtx);
    const next = report(
        { ...video, ...later },
        { ...stopped, timestamp: 3000 },
        { ...rtx, ...later },
        { ...codec, id: 'rtx', mimeType: 'video/rtx' },
        codec,
    );
    const metrics = trackMetrics(next, first, false);
    assert.equal(metrics.dimensions, '640 × 360');
    assert.equal(metrics.kbps, 100);
    assert.equal(metrics.codec, 'video/VP8');
});

test('sending counts as paused only when every outgoing layer is switched off', () => {
    const layer = { id: 'low', type: 'outbound-rtp', timestamp: 1000, active: false };
    assert.equal(sendingPaused(report(layer, { ...layer, id: 'high' })), true);
    assert.equal(sendingPaused(report(layer, { ...layer, id: 'high', active: true })), false);
    assert.equal(sendingPaused(report({ ...layer, active: undefined })), false);
    assert.equal(sendingPaused(report(video)), false);
});
