// SPDX-License-Identifier: AGPL-3.0-only
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { EgressStatus, EncodingOptionsPreset, StreamOutput, StreamProtocol } from './livekit/sdk.ts';
import { HttpError } from '../errors.ts';
import { createKeyedLock } from './rooms.ts';
import { FINISHED, createEgressJobs, egressError, failureReason, isStreamEgress } from './livekit/egress.ts';
import type { KeyedLock } from './rooms.ts';
import type { Config } from '../config.ts';
import type { EgressService } from './livekit/clients.ts';

// STREAMING_* settings, plus timings tests shorten.
export type StreamingSettings = Pick<Config['streaming'], 'layout' | 'quality' | 'allowedHosts'> & {
    startTimeoutMs?: number;
    pollMs?: number;
};

// Resolves a host name to its addresses (node:dns's lookup with `all: true`).
export type HostLookup = (host: string, options: { all: true }) => Promise<{ address: string }[]>;

// STREAMING_QUALITY -> egress encoding.
const QUALITY: Record<string, EncodingOptionsPreset> = {
    '720p': EncodingOptionsPreset.H264_720P_30,
    '1080p': EncodingOptionsPreset.H264_1080P_30,
};

// Where a live stream may not go unless STREAMING_ALLOWED_HOSTS lists it: this server, private networks, and
// special-purpose ranges (shared, test, benchmarking, multicast, reserved). IPv6 ranges that embed an IPv4 address
// (NAT64, 6to4, Teredo) are refused too, as they could reach a private one. The IPv4 rules cover IPv4-mapped IPv6
// addresses (::ffff:127.0.0.1) too.
const privateAddresses = new BlockList();
const IPV4_PRIVATE: [string, number][] = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
];
for (const [net, bits] of IPV4_PRIVATE) {
    privateAddresses.addSubnet(net, bits, 'ipv4');
}
const IPV6_PRIVATE: [string, number][] = [
    ['::', 127],
    ['64:ff9b::', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
];
for (const [net, bits] of IPV6_PRIVATE) {
    privateAddresses.addSubnet(net, bits, 'ipv6');
}

const isPrivateAddress = (address: string): boolean =>
    privateAddresses.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

// "live.twitch.tv" matches itself; "*.contribute.live-video.net" any host under that domain.
const hostMatches = (host: string, pattern: string): boolean =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;

// Live streams of the whole meeting (a room composite, like server recording) to an RTMP(S) server: YouTube,
// Twitch, Facebook or any other. The stream URL carries the stream key, so it's never logged or kept here;
// LiveKit only reports it redacted.
// `lookup` resolves host names (node:dns by default).
export function createStreamer({
    egressClient,
    streaming,
    lookup = dnsLookup,
    lock = createKeyedLock(),
}: {
    egressClient: EgressService;
    streaming: StreamingSettings;
    lookup?: HostLookup;
    lock?: KeyedLock;
}) {
    const withRoomLock = lock;
    const allowedHosts = streaming.allowedHosts || [];
    const startTimeoutMs = streaming.startTimeoutMs ?? 30_000;
    const encodingOptions = QUALITY[streaming.quality] ?? QUALITY['720p'];
    const jobs = createEgressJobs({
        egressClient,
        isMine: isStreamEgress,
        unavailable: 'streamingUnavailable',
        pollMs: streaming.pollMs,
    });

    return {
        // Throws unless a live stream may go to `host`: with STREAMING_ALLOWED_HOSTS, only to those hosts; otherwise
        // to any public one, so nobody can make egress connect to services on this server's network. Egress looks
        // the host up again when it connects, so a name whose DNS answer changes in between can still get through:
        // STREAMING_ALLOWED_HOSTS closes that gap (see configWarnings).
        async checkHost(host: string): Promise<void> {
            if (allowedHosts.length) {
                if (!allowedHosts.some((pattern) => hostMatches(host, pattern))) {
                    throw new HttpError(403, 'streamHostNotAllowed', { values: { host } });
                }
                return;
            }
            let addresses = [host];
            if (host === 'localhost' || host.endsWith('.localhost')) addresses = ['127.0.0.1'];
            else if (!isIP(host)) {
                try {
                    addresses = (await lookup(host, { all: true })).map((a) => a.address);
                } catch {
                    throw new HttpError(400, 'streamHostNotFound', { values: { host } });
                }
            }
            if (!addresses.length || addresses.some(isPrivateAddress)) {
                throw new HttpError(403, 'streamHostNotAllowed', { values: { host } });
            }
        },

        // Whether the room is being streamed.
        active: async (room: string): Promise<boolean> => (await jobs.running(room)).length > 0,

        // Resolves once egress is streaming (status ACTIVE) or still starting after the timeout. A stream the
        // platform refuses (e.g. a wrong stream key) fails here, or later with LiveKit's egress_ended webhook.
        start: (room: string, url: string): Promise<{ egressId: string; active: boolean }> =>
            withRoomLock(room, async () => {
                if ((await jobs.running(room)).length) throw new HttpError(409, 'alreadyStreaming');
                let started;
                try {
                    started = await egressClient.startRoomCompositeEgress(
                        room,
                        { stream: new StreamOutput({ protocol: StreamProtocol.RTMP, urls: [url] }) },
                        { layout: streaming.layout, encodingOptions },
                    );
                } catch (err) {
                    throw egressError(err, 'streamingUnavailable');
                }
                const info = await jobs.waitFor(
                    started.egressId,
                    (e) => e.status !== EgressStatus.EGRESS_STARTING,
                    startTimeoutMs,
                );
                if (info && FINISHED.has(info.status)) {
                    throw new HttpError(502, 'streamStartFailed', { values: failureReason(info, 'live stream') });
                }
                return { egressId: started.egressId, active: info?.status === EgressStatus.EGRESS_ACTIVE };
            }),

        // Stops the room's live streams (nothing to finalize, so it doesn't wait). Returns how many were stopped.
        stop: (room: string): Promise<number> =>
            withRoomLock(room, async () => {
                const active = await jobs.running(room);
                try {
                    await Promise.all(active.map((e) => egressClient.stopEgress(e.egressId)));
                } catch (err) {
                    throw egressError(err, 'streamingUnavailable');
                }
                return active.length;
            }),
    };
}

export type Streamer = ReturnType<typeof createStreamer>;
