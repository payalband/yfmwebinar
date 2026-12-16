// SPDX-License-Identifier: AGPL-3.0-only
// Read and present the results of the lobby's network check without depending on the DOM or LiveKit.
import { formatNumber } from '../../common/utils/format.ts';
import type { Translate } from '../../common/utils/format.ts';

// Upload for HD video (the camera sends up to ~1.7 Mbps at 720p) and the least for video to be usable, in kbps.
export const UPLOAD_GOOD_KBPS = 1500;
export const UPLOAD_MIN_KBPS = 500;
// Round trip to the server in ms and packets lost in %: fine up to the first value, a problem above the second.
const RTT_MS: [fine: number, bad: number] = [150, 400];
const LOSS_PCT: [fine: number, bad: number] = [2, 8];

// The fields of an RTCStats entry read here (each type of entry has some of them).
export interface StatsEntry {
    id: string;
    type: string;
    // transport
    selectedCandidatePairId?: string;
    // candidate-pair
    selected?: boolean;
    localCandidateId?: string;
    remoteCandidateId?: string;
    currentRoundTripTime?: number;
    availableOutgoingBitrate?: number;
    // local-candidate, remote-candidate
    candidateType?: string;
    relayProtocol?: string;
    url?: string;
    protocol?: string;
    // outbound-rtp, remote-inbound-rtp
    kind?: string;
    mediaType?: string;
    bytesSent?: number;
    packetsSent?: number;
    packetsLost?: number;
    roundTripTime?: number;
    jitter?: number;
}

// What is read from an RTCStatsReport (a real one is one of these).
export interface StatsReport {
    forEach(fn: (entry: StatsEntry) => void): void;
    get(id: string): StatsEntry | undefined;
}

// How media reaches the server: direct over UDP or TCP, or through a TURN relay.
export type MediaPath = { via: 'udp' | 'tcp' } | { via: 'relay'; relayProtocol: string };

export interface Sample {
    at: number;
    bytesSent: number | null;
    packetsSent: number | null;
    packetsLost: number | null;
    rtt: number | null;
    jitter: number | null;
    available: number | null;
}

// Upload (kbps), round trip (ms, null if unknown) and packet loss (%).
export interface CheckStats {
    uploadKbps: number | null;
    rttMs: number | null;
    lossPct: number | null;
}

export type Rating = 'good' | 'fair' | 'poor';
export type Verdict = Rating | 'failed';
export type Hint = 'server' | 'noTurn' | 'relay' | 'blocked' | 'tcp' | 'upload' | 'latency' | 'loss';

// What a check run found (see assessCheck).
export interface CheckResult {
    server?: 'ok' | 'failed';
    media?: 'ok' | 'failed';
    path?: MediaPath | null;
    // undefined: not tested; 'unavailable': there's no TURN server. Tested whenever media doesn't go through it.
    turn?: 'ok' | 'failed' | 'unavailable';
    stats?: CheckStats | null;
}

export interface Assessment {
    verdict: Verdict;
    hints: Hint[];
}

const finite = (value: number | null | undefined): value is number => Number.isFinite(value);

const relayProtocolOf = (candidate: StatsEntry): string => {
    if (candidate.relayProtocol) return candidate.relayProtocol;
    const url = String(candidate.url || '');
    if (url.startsWith('turns:')) return 'tls';
    if (!url.startsWith('turn:')) return 'unknown';
    const query = new URLSearchParams(url.split('?')[1]);
    return query.get('transport')?.toLowerCase() ?? 'udp';
};

function selectedPair(report: StatsReport): StatsEntry | null {
    const pairs = new Map<string, StatsEntry>();
    let selectedId = '';
    let selected: StatsEntry | null = null;
    report.forEach((s) => {
        if (s.type === 'transport' && s.selectedCandidatePairId) selectedId = s.selectedCandidatePairId;
        else if (s.type === 'candidate-pair') {
            pairs.set(s.id, s);
            // Firefox marks the pair instead of naming it on the transport.
            if (s.selected) selected = s;
        }
    });
    return pairs.get(selectedId) || selected;
}

// How media reaches the server, from a peer connection's (or sender's) RTCStatsReport: `{ via: 'udp' | 'tcp' }`
// for a direct connection, `{ via: 'relay', relayProtocol: 'udp' | 'tcp' | 'tls' }` through TURN, or null.
export function mediaPath(report: StatsReport): MediaPath | null {
    const pair = selectedPair(report);
    if (!pair) return null;
    const local = report.get(pair.localCandidateId ?? '');
    const remote = report.get(pair.remoteCandidateId ?? '');
    if (local?.candidateType === 'relay') return { via: 'relay', relayProtocol: relayProtocolOf(local) };
    const protocol = remote?.protocol || local?.protocol;
    return protocol === 'udp' || protocol === 'tcp' ? { via: protocol } : null;
}

// One reading of the test video's sender stats.
export function readSample(report: StatsReport, at = Date.now()): Sample {
    const sample: Sample = {
        at,
        bytesSent: null,
        packetsSent: null,
        packetsLost: null,
        rtt: null,
        jitter: null,
        available: null,
    };
    report.forEach((s) => {
        if (s.type === 'outbound-rtp' && (s.kind ?? s.mediaType) === 'video') {
            if (finite(s.bytesSent)) sample.bytesSent = (sample.bytesSent ?? 0) + s.bytesSent;
            if (finite(s.packetsSent)) sample.packetsSent = (sample.packetsSent ?? 0) + s.packetsSent;
        } else if (s.type === 'remote-inbound-rtp' && (s.kind ?? s.mediaType) === 'video') {
            if (finite(s.packetsLost)) sample.packetsLost = (sample.packetsLost ?? 0) + Math.max(0, s.packetsLost);
            if (finite(s.roundTripTime)) sample.rtt ??= s.roundTripTime * 1000;
            if (finite(s.jitter)) sample.jitter = s.jitter * 1000;
        }
    });
    const pair = selectedPair(report);
    if (finite(pair?.currentRoundTripTime)) sample.rtt = pair.currentRoundTripTime * 1000;
    if (finite(pair?.availableOutgoingBitrate)) sample.available = pair.availableOutgoingBitrate / 1000;
    return sample;
}

const median = (values: number[]): number | null => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Upload (kbps), round trip (ms) and packet loss (%) from samples taken about once a second. Upload is the
// browser's bandwidth estimate at the end or, if higher (or unknown, as in Firefox), what was actually sent
// over the second half of the test, once the sending rate has ramped up.
export function summarizeSamples(samples: Sample[]): CheckStats | null {
    if (samples.length < 2) return null;
    const last = samples[samples.length - 1];
    const from = samples[Math.floor((samples.length - 1) / 2)];
    const seconds = (last.at - from.at) / 1000;
    const sent =
        seconds > 0 && last.bytesSent !== null && from.bytesSent !== null
            ? ((last.bytesSent - from.bytesSent) * 8) / 1000 / seconds
            : null;
    const upload = sent === null ? last.available : Math.max(sent, last.available ?? 0);
    const totalPackets =
        last.packetsSent !== null && last.packetsLost !== null ? last.packetsSent + last.packetsLost : 0;
    return {
        uploadKbps: upload === null ? null : Math.round(upload),
        rttMs: median(samples.map((s) => s.rtt).filter((v): v is number => v !== null)),
        lossPct: totalPackets > 0 && last.packetsLost !== null ? (last.packetsLost / totalPackets) * 100 : null,
    };
}

// 'good' | 'fair' | 'poor' for a summary from summarizeSamples().
export function rateConnection({ uploadKbps, rttMs, lossPct }: CheckStats): Rating {
    const level = (value: number | null, [fine, bad]: [number, number]): number =>
        value === null || value <= fine ? 0 : value <= bad ? 1 : 2;
    const upload = uploadKbps === null || uploadKbps >= UPLOAD_GOOD_KBPS ? 0 : uploadKbps >= UPLOAD_MIN_KBPS ? 1 : 2;
    return (['good', 'fair', 'poor'] as const)[Math.max(upload, level(rttMs, RTT_MS), level(lossPct, LOSS_PCT))];
}

// The outcome of a check run, as { verdict, hints }: `verdict` is 'good' | 'fair' | 'poor' | 'failed' and `hints`
// are lobby:netcheck.hint.* keys explaining what's wrong and what to try.
export function assessCheck({ server, media, path, turn, stats }: CheckResult): Assessment {
    if (server !== 'ok') return { verdict: 'failed', hints: ['server'] };
    if (media !== 'ok') {
        const hint = turn === 'unavailable' ? 'noTurn' : turn === 'ok' ? 'relay' : 'blocked';
        return { verdict: turn === 'ok' ? 'fair' : 'failed', hints: [hint] };
    }
    const hints: Hint[] = [];
    if (path?.via === 'tcp') hints.push('tcp');
    else if (path?.via === 'relay') hints.push('relay');
    if (!stats) return { verdict: hints.length ? 'fair' : 'good', hints };
    if (stats.uploadKbps !== null && stats.uploadKbps < UPLOAD_GOOD_KBPS) hints.push('upload');
    if (stats.rttMs !== null && stats.rttMs > RTT_MS[0]) hints.push('latency');
    if (stats.lossPct !== null && stats.lossPct > LOSS_PCT[0]) hints.push('loss');
    const verdict = rateConnection(stats);
    return { verdict: verdict === 'good' && path?.via === 'tcp' ? 'fair' : verdict, hints };
}

// "850 kbps" / "2.4 Mbps" in the locale's way of writing it.
export function formatBitrate(kbps: number, locale = 'en'): string {
    const mega = kbps >= 1000;
    return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: mega ? 'megabit-per-second' : 'kilobit-per-second',
        maximumFractionDigits: mega && kbps < 10_000 ? 1 : 0,
    }).format(mega ? kbps / 1000 : kbps);
}

// Only these protocol names may be shown or copied, even if a browser returns a different relayProtocol value.
export function mediaDetail(path: MediaPath): [key: string, options?: { protocol: string }] {
    if (path.via !== 'relay') return [`lobby:netcheck.media.${path.via}`];
    switch (path.relayProtocol) {
        case 'udp':
            return ['lobby:netcheck.media.relay', { protocol: 'UDP' }];
        case 'tcp':
            return ['lobby:netcheck.media.relay', { protocol: 'TCP' }];
        case 'tls':
            return ['lobby:netcheck.media.relay', { protocol: 'TLS' }];
        default:
            return ['lobby:netcheck.media.relayUnknown'];
    }
}

// With media through, the relay is tested anyway but only needed when media goes through it.
export function turnDetail({ media, path, turn }: CheckResult): string {
    if (media !== 'ok') return turn ? `lobby:netcheck.turn.${turn}` : 'lobby:netcheck.report.skipped';
    if (path?.via === 'relay') return 'lobby:netcheck.turn.inUse';
    if (turn === 'ok') return 'lobby:netcheck.turn.ok';
    if (turn === 'failed') return 'lobby:netcheck.turn.blockedNotNeeded';
    return turn || path ? 'lobby:netcheck.turn.notNeeded' : 'lobby:netcheck.report.skipped';
}

// Use the same values in the dialog and the clipboard report, including when a measurement is missing.
export function qualityValues({ uploadKbps, rttMs, lossPct }: CheckStats, t: Translate, locale: string) {
    const missing = t('lobby:netcheck.report.missing');
    return {
        upload: finite(uploadKbps) ? formatBitrate(uploadKbps, locale) : missing,
        rtt:
            rttMs !== null && finite(rttMs)
                ? formatNumber(rttMs, locale, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 })
                : missing,
        loss: finite(lossPct)
            ? formatNumber(lossPct / 100, locale, { style: 'percent', maximumFractionDigits: 1 })
            : missing,
    };
}

export interface DiagnosticReport {
    result: CheckResult;
    verdict: Verdict | 'error';
}

export function formatDiagnosticReport({ result, verdict }: DiagnosticReport, t: Translate, locale: string): string {
    const { server, media, path, stats } = result;
    const skipped = t('lobby:netcheck.report.skipped');
    const serverText = server ? t(`lobby:netcheck.server.${server}`) : skipped;
    const mediaText =
        media === 'ok' && path ? t(...mediaDetail(path)) : media ? t(`lobby:netcheck.media.${media}`) : skipped;
    let quality = skipped;
    if (media === 'ok') {
        quality = stats
            ? t('lobby:netcheck.quality.detail', qualityValues(stats, t, locale))
            : t('lobby:netcheck.report.missing');
    }
    return [
        t('lobby:netcheck.title'),
        `${t('lobby:netcheck.server.title')}: ${serverText}`,
        `${t('lobby:netcheck.media.title')}: ${mediaText}`,
        `${t('lobby:netcheck.quality.title')}: ${quality}`,
        `${t('lobby:netcheck.turn.title')}: ${t(turnDetail(result))}`,
        t(`lobby:netcheck.verdict.${verdict}`),
    ].join('\n');
}
