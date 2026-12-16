// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, TokenVerifier, WebhookEvent } from 'livekit-server-sdk';
import {
    assessCheck,
    formatBitrate,
    formatDiagnosticReport,
    mediaPath,
    readSample,
    summarizeSamples,
} from '../public/js/features/network-check/report.ts';
import type { CheckResult, CheckStats, StatsEntry } from '../public/js/features/network-check/report.ts';
import { isValidRoomName } from '../shared/constants.ts';
import { createLivekitProbe } from '../src/services/metrics.ts';
import { toAppEvent } from '../src/services/webhooks.ts';
import { clientT, config, fakeRoomService, roomOf, withApp } from './helpers.ts';

// An RTCStatsReport-like Map from stats objects.
const report = (...stats: StatsEntry[]) => new Map(stats.map((s) => [s.id, s]));

// What Chrome reports: the transport names the selected pair.
const chromeStats = (
    local: Omit<StatsEntry, 'id' | 'type'>,
    remote: Omit<StatsEntry, 'id' | 'type'>,
    extra: StatsEntry[] = [],
) =>
    report(
        { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
        { id: 'CP0', type: 'candidate-pair', localCandidateId: 'L0', remoteCandidateId: 'R1' },
        {
            id: 'CP1',
            type: 'candidate-pair',
            localCandidateId: 'L1',
            remoteCandidateId: 'R1',
            currentRoundTripTime: 0.042,
            availableOutgoingBitrate: 2_100_000,
        },
        { id: 'L0', type: 'local-candidate', candidateType: 'host', protocol: 'udp' },
        { id: 'L1', type: 'local-candidate', ...local },
        { id: 'R1', type: 'remote-candidate', candidateType: 'host', ...remote },
        ...extra,
    );

test('POST /api/connection-check issues a publish-only token for a throwaway room', async () => {
    const roomService = fakeRoomService();
    await withApp(config, { roomService }, async (post) => {
        const res = await post('/api/connection-check');
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const { url, token } = await res.json();
        assert.equal(url, config.livekit.url);

        const claims = await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(token);
        const room = claims.video?.room ?? '';
        assert.match(room, /^netcheck\.[0-9a-f]{16}$/);
        // Never a meeting's name, so a check can't end up in a meeting.
        assert.equal(isValidRoomName(room), false);
        // The room exists before the check joins (LiveKit may not create rooms on join), and closes soon after.
        assert.deepEqual(roomOf(roomService, room).timeouts, { emptyTimeout: 30, departureTimeout: 5 });
        assert.equal(claims.video?.canSubscribe, false);
        assert.equal(claims.video?.canPublishData, false);
        assert.deepEqual(claims.video?.canPublishSources, ['camera']);
        assert.equal(claims.roomConfig?.departureTimeout, 5);

        const other = await (await post('/api/connection-check')).json();
        const otherClaims = await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(
            other.token,
        );
        assert.notEqual(otherClaims.video?.room, claims.video?.room);
    });
});

test('POST /api/connection-check gives no token when LiveKit cannot create the room', async () => {
    const roomService = Object.assign(fakeRoomService(), {
        createRoom: () => Promise.reject(new Error('connect ECONNREFUSED')),
    });
    await withApp(config, { roomService }, async (post) => {
        const res = await post('/api/connection-check');
        assert.equal(res.status, 503);
        assert.equal((await res.json()).token, undefined);
    });
});

test('network check rooms are left out of webhooks and metrics', async () => {
    const checkRoom = new Room({ sid: 'RM_x', name: 'netcheck.0123456789abcdef', creationTime: 1767225600n });
    assert.equal(toAppEvent(new WebhookEvent({ event: 'room_started', id: 'EV_1', room: checkRoom })), null);
    assert.equal(toAppEvent(new WebhookEvent({ event: 'room_finished', id: 'EV_2', room: checkRoom })), null);

    const roomService = {
        listRooms: async () => [
            new Room({ name: 'team-sync', numParticipants: 3 }),
            new Room({ name: checkRoom.name, numParticipants: 1 }),
        ],
    };
    const snapshot = await createLivekitProbe({ roomService, cacheMs: 0 })();
    assert(snapshot.up);
    assert.equal(snapshot.rooms, 1);
    assert.equal(snapshot.participants, 3);
});

test('mediaPath tells direct UDP, TCP and TURN relays apart', () => {
    assert.deepEqual(mediaPath(chromeStats({ candidateType: 'srflx', protocol: 'udp' }, { protocol: 'udp' })), {
        via: 'udp',
    });
    assert.deepEqual(mediaPath(chromeStats({ candidateType: 'host', protocol: 'tcp' }, { protocol: 'tcp' })), {
        via: 'tcp',
    });
    assert.deepEqual(
        mediaPath(chromeStats({ candidateType: 'relay', protocol: 'udp', relayProtocol: 'tls' }, { protocol: 'udp' })),
        { via: 'relay', relayProtocol: 'tls' },
    );
    // Firefox marks the selected pair and has no relayProtocol, only the TURN server's URL.
    const firefox = report(
        { id: 'CP1', type: 'candidate-pair', selected: true, localCandidateId: 'L1', remoteCandidateId: 'R1' },
        { id: 'L1', type: 'local-candidate', candidateType: 'relay', url: 'turns:turn.example.com:443?transport=tcp' },
        { id: 'R1', type: 'remote-candidate', protocol: 'udp' },
    );
    assert.deepEqual(mediaPath(firefox), { via: 'relay', relayProtocol: 'tls' });
    assert.equal(mediaPath(report({ id: 'T1', type: 'transport' })), null);
});

test('summarizeSamples measures upload, round trip and packet loss', () => {
    const outbound = (bytesSent: number, packetsSent: number): StatsEntry => ({
        id: 'O',
        type: 'outbound-rtp',
        kind: 'video',
        bytesSent,
        packetsSent,
    });
    const remote = (packetsLost: number): StatsEntry => ({
        id: 'RI',
        type: 'remote-inbound-rtp',
        kind: 'video',
        packetsLost,
        roundTripTime: 0.05,
    });
    const at = (s: number) => s * 1000;
    // 250 kB/s = 2000 kbps sent over the second half; the bandwidth estimate (2100 kbps) is higher.
    const samples = [
        readSample(chromeStats({ protocol: 'udp' }, {}, [outbound(0, 0), remote(0)]), at(0)),
        readSample(chromeStats({ protocol: 'udp' }, {}, [outbound(100_000, 100), remote(0)]), at(1)),
        readSample(chromeStats({ protocol: 'udp' }, {}, [outbound(200_000, 200), remote(1)]), at(2)),
        readSample(chromeStats({ protocol: 'udp' }, {}, [outbound(450_000, 450), remote(2)]), at(3)),
    ];
    const stats = summarizeSamples(samples);
    assert(stats);
    assert.equal(stats.uploadKbps, 2100);
    assert.equal(stats.rttMs, 42);
    assert(stats.lossPct !== null);
    assert.ok(Math.abs(stats.lossPct - (2 / 452) * 100) < 1e-9);
    // Without a bandwidth estimate (Firefox), what was sent counts.
    for (const s of samples) s.available = null;
    assert.equal(summarizeSamples(samples)?.uploadKbps, Math.round((350_000 * 8) / 1000 / 2));
    assert.equal(summarizeSamples(samples.slice(0, 1)), null);
});

test('a report keeps absent counters and relay transport distinct from measured zero and UDP', () => {
    const candidate = { candidateType: 'relay' };
    const outbound = { id: 'out', type: 'outbound-rtp', kind: 'video', packetsSent: 20 };
    const remote = { id: 'in', type: 'remote-inbound-rtp', kind: 'video' };
    for (const packetsLost of [undefined, 0]) {
        const raw = chromeStats(candidate, {}, [outbound, { ...remote, packetsLost }]);
        const stats = summarizeSamples([readSample(raw, 0), readSample(raw, 1000)]);
        const result: CheckResult = { server: 'ok', media: 'ok', path: mediaPath(raw), stats };
        const text = formatDiagnosticReport({ result, verdict: 'good' }, clientT(), 'en');
        assert.match(text, /TURN, protocol unknown/);
        assert.ok(text.includes(packetsLost === undefined ? 'packet loss Unavailable' : 'packet loss 0%'));
    }
    const empty = report(outbound);
    assert.equal(summarizeSamples([readSample(empty, 0), readSample(empty, 1000)])?.uploadKbps, null);
});

test('assessCheck explains blocked UDP / TURN and weak connections', () => {
    const good: CheckStats = { uploadKbps: 2400, rttMs: 30, lossPct: 0 };
    const ok: CheckResult = { server: 'ok', media: 'ok' };
    assert.deepEqual(assessCheck({ server: 'failed' }), { verdict: 'failed', hints: ['server'] });
    assert.deepEqual(assessCheck({ ...ok, path: { via: 'udp' }, stats: good }), { verdict: 'good', hints: [] });
    assert.deepEqual(assessCheck({ ...ok, path: { via: 'tcp' }, stats: good }), { verdict: 'fair', hints: ['tcp'] });
    assert.deepEqual(assessCheck({ ...ok, path: { via: 'relay', relayProtocol: 'tls' }, stats: good }), {
        verdict: 'good',
        hints: ['relay'],
    });
    // Media blocked: whether a TURN relay could get around it.
    assert.deepEqual(assessCheck({ server: 'ok', media: 'failed', turn: 'unavailable' }), {
        verdict: 'failed',
        hints: ['noTurn'],
    });
    assert.deepEqual(assessCheck({ server: 'ok', media: 'failed', turn: 'failed' }), {
        verdict: 'failed',
        hints: ['blocked'],
    });
    assert.deepEqual(assessCheck({ ...ok, path: { via: 'udp' }, stats: { uploadKbps: 900, rttMs: 200, lossPct: 3 } }), {
        verdict: 'fair',
        hints: ['upload', 'latency', 'loss'],
    });
    assert.equal(assessCheck({ ...ok, path: { via: 'udp' }, stats: { ...good, uploadKbps: 300 } }).verdict, 'poor');
});

test('formatBitrate', () => {
    assert.equal(formatBitrate(850), '850 kb/s');
    assert.equal(formatBitrate(2450), '2.5 Mb/s');
    assert.equal(formatBitrate(2450, 'de'), '2,5 Mb/s');
});

test('the diagnostic report uses the displayed labels and measurements in the current language', () => {
    const result: CheckResult = {
        server: 'ok',
        media: 'ok',
        path: { via: 'relay', relayProtocol: 'tls' },
        stats: { uploadKbps: 2450, rttMs: 42, lossPct: 0 },
    };
    assert.equal(
        formatDiagnosticReport({ result, verdict: assessCheck(result).verdict }, clientT('de'), 'de'),
        [
            'Verbindungstest',
            'Meeting-Server: Erreichbar',
            'Audio- und Videoverbindung: Über den Relay-Server (TURN über TLS)',
            'Verbindungsqualität: Upload 2,5 Mb/s · Verzögerung 42 ms · Paketverlust 0\u00a0%',
            'Relay-Server (TURN): Wird verwendet',
            'Alles bereit für deine Meetings.',
        ].join('\n'),
    );
    for (const [relayProtocol, label] of [
        ['udp', 'UDP'],
        ['tcp', 'TCP'],
    ]) {
        const relayed: CheckResult = { ...result, path: { via: 'relay', relayProtocol } };
        assert.ok(
            formatDiagnosticReport({ result: relayed, verdict: 'good' }, clientT(), 'en').includes(
                `TURN over ${label}`,
            ),
        );
    }
});

test('with a direct connection, the relay test result is reported without changing the verdict', () => {
    const direct: CheckResult = {
        server: 'ok',
        media: 'ok',
        path: { via: 'udp' },
        stats: { uploadKbps: 2450, rttMs: 42, lossPct: 0 },
    };
    for (const [turn, text] of [
        ['ok', 'Works'],
        ['failed', 'Blocked, but not needed on this network'],
        ['unavailable', 'Not needed'],
    ] as const) {
        const result: CheckResult = { ...direct, turn };
        assert.deepEqual(assessCheck(result), { verdict: 'good', hints: [] });
        assert.ok(
            formatDiagnosticReport({ result, verdict: 'good' }, clientT(), 'en').includes(
                `Relay server (TURN): ${text}\n`,
            ),
        );
    }
});

test('the diagnostic report marks checks skipped after a server failure', () => {
    const result: CheckResult = { server: 'failed' };
    assert.equal(
        formatDiagnosticReport({ result, verdict: assessCheck(result).verdict }, clientT(), 'en'),
        [
            'Connection test',
            "Meeting server: Can't be reached",
            'Audio and video connection: Not tested',
            'Connection quality: Not tested',
            'Relay server (TURN): Not tested',
            "You can't join meetings from this network right now.",
        ].join('\n'),
    );
});

test('the diagnostic report excludes sensitive inputs and marks unknown values', () => {
    const ip = '192.0.2.19';
    const url = `turns:${ip}`;
    const rawStats = chromeStats({ candidateType: 'relay', relayProtocol: `${url}\nprivate-log` }, {});
    const result = {
        server: 'ok',
        media: 'ok',
        path: mediaPath(rawStats),
        stats: { uploadKbps: Number.NaN, rttMs: null, lossPct: Number.POSITIVE_INFINITY },
        url,
        ip,
        token: 'private-token',
        apiKey: 'private-key',
        room: 'private-room',
        error: new Error('private-error'),
        logs: ['private-log'],
        rawStats,
    } satisfies CheckResult & Record<string, unknown>;

    const diagnostic = formatDiagnosticReport({ result, verdict: 'error' }, clientT(), 'en');
    assert.equal(
        diagnostic,
        [
            'Connection test',
            'Meeting server: Reachable',
            'Audio and video connection: Through the relay server (TURN, protocol unknown)',
            'Connection quality: Upload Unavailable · delay Unavailable · packet loss Unavailable',
            'Relay server (TURN): In use',
            "The test couldn't run.",
        ].join('\n'),
    );
});

test('the diagnostic report marks a connected but unknown media path and unavailable measurements', () => {
    const result: CheckResult = {
        server: 'ok',
        media: 'ok',
        path: mediaPath(chromeStats({ protocol: 'unexpected' }, {})),
        stats: null,
    };
    assert.equal(
        formatDiagnosticReport({ result, verdict: assessCheck(result).verdict }, clientT(), 'en'),
        [
            'Connection test',
            'Meeting server: Reachable',
            'Audio and video connection: Connected (transport unknown)',
            'Connection quality: Unavailable',
            'Relay server (TURN): Not tested',
            "You're all set for meetings.",
        ].join('\n'),
    );
});
