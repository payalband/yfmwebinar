// SPDX-License-Identifier: AGPL-3.0-only
// A track-scoped getStats() report can contain several simulcast layers, codec entries and RTCP feedback.
// Browsers omit fields they cannot measure. Keep them absent all the way to the UI.
export interface RtpStat {
    id: string;
    type: string;
    timestamp: number;
    codecId?: string;
    mimeType?: string;
    remoteId?: string;
    localId?: string;
    active?: boolean;
    bytesReceived?: number;
    bytesSent?: number;
    packetsReceived?: number;
    packetsSent?: number;
    packetsLost?: number;
    fractionLost?: number;
    frameWidth?: number;
    frameHeight?: number;
}
type Report = ReadonlyMap<string, RtpStat>;

export interface TrackMetrics {
    kbps?: number;
    codec?: string;
    lossPercent?: number;
    dimensions?: string;
}

function delta(current?: number, previous?: number): number | undefined {
    if (current !== undefined && previous !== undefined && current >= previous) return current - previous;
    return undefined;
}

// Sending loss comes from the far end's RTCP feedback; incoming loss comes from this receiver's counters.
function packetLoss(
    stream: RtpStat,
    last: RtpStat | undefined,
    report: Report,
    sending: boolean,
    singleStream: boolean,
) {
    if (sending) {
        const feedback = stream.remoteId
            ? report.get(stream.remoteId)
            : [...report.values()].find((s) => s.type === 'remote-inbound-rtp' && s.localId === stream.id);
        const fraction = feedback?.fractionLost;
        // A single stream reports its fraction directly. Combine simulcast fractions by packet count.
        const count = singleStream ? 1 : delta(stream.packetsSent, last?.packetsSent);
        if (count === 0) return { lost: 0, count };
        if (count !== undefined && fraction !== undefined && fraction >= 0 && fraction <= 1) {
            return { lost: fraction * count, count };
        }
    } else if (last && stream.timestamp > last.timestamp) {
        const received = delta(stream.packetsReceived, last.packetsReceived);
        const missing = delta(stream.packetsLost, last.packetsLost);
        if (received !== undefined && missing !== undefined) return { lost: missing, count: received + missing };
    }
    return undefined;
}

// Dynacast switches every layer off while nobody is subscribed, so the browser sends nothing to measure.
export function sendingPaused(report: Report) {
    const streams = [...report.values()].filter((s) => s.type === 'outbound-rtp');
    return streams.length > 0 && streams.every((s) => s.active === false);
}

export function trackMetrics(report: Report, previous: Report | undefined, sending: boolean): TrackMetrics {
    const streams = [...report.values()].filter((s) => {
        if (s.type !== (sending ? 'outbound-rtp' : 'inbound-rtp') || s.active === false) return false;
        const mime = s.codecId && report.get(s.codecId)?.mimeType;
        return !mime || !/\/(?:rtx|ulpfec|flexfec-03)$/i.test(mime);
    });
    let rate: number | undefined = streams.length ? 0 : undefined;
    let lost: number | undefined = 0;
    let packets = 0;
    let largest = -1;
    let hasTraffic = false;
    const metrics: TrackMetrics = {};
    for (const stream of streams) {
        const last = previous?.get(stream.id);
        const bytes = sending ? 'bytesSent' : 'bytesReceived';
        const elapsed = stream.timestamp - (last?.timestamp ?? NaN);
        const transferred = delta(stream[bytes], last?.[bytes]);
        if (rate !== undefined && transferred !== undefined && elapsed > 0) rate += (8 * transferred) / elapsed;
        else rate = undefined;

        // A stopped simulcast layer can retain its old frame size. Prefer the largest layer carrying media now.
        const moving = transferred !== undefined && transferred > 0;
        const area = (stream.frameWidth ?? 0) * (stream.frameHeight ?? 0);
        if ((moving && !hasTraffic) || (moving === hasTraffic && area > largest)) {
            largest = area;
            hasTraffic = moving;
            metrics.codec = stream.codecId ? report.get(stream.codecId)?.mimeType : undefined;
            metrics.dimensions = area > 0 ? `${stream.frameWidth} × ${stream.frameHeight}` : undefined;
        }
        const loss = packetLoss(stream, last, report, sending, streams.length === 1);
        if (loss && lost !== undefined) {
            lost += loss.lost;
            packets += loss.count;
        } else lost = undefined;
    }
    if (rate !== undefined) metrics.kbps = rate;
    if (lost !== undefined && packets > 0) metrics.lossPercent = (100 * lost) / packets;
    return metrics;
}
