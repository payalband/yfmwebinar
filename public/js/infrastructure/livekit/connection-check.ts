// SPDX-License-Identifier: AGPL-3.0-only
// LiveKit's connection check, in a throwaway room of its own (a token for it comes from /api/connection-check): can
// this browser reach the server, how does media get there, and how fast can it upload.
import { CheckStatus, Checker, ConnectionCheck, Track } from './sdk.ts';
import type { VideoEncoding } from './sdk.ts';
import { sleep } from '../../common/utils.ts';

// The TURN check is skipped when the server has no TURN relay.
const TURN_RESULT: Partial<Record<CheckStatus, TurnResult>> = {
    [CheckStatus?.SUCCESS]: 'ok',
    [CheckStatus?.SKIPPED]: 'unavailable',
};

export type ServerResult = 'ok' | 'failed';
export type TurnResult = 'ok' | 'unavailable' | 'failed';

export interface MediaCheckOptions {
    track: MediaStreamTrack;
    encoding: VideoEncoding;
    seconds: number;
    signal: AbortSignal;
    // Called every second with the published track's RTC stats; `publisherStats()` reads the whole connection's.
    onStats(report: RTCStatsReport | undefined, publisherStats: () => Promise<RTCStatsReport> | undefined): unknown;
}

export interface ConnectionCheckRun {
    checkServer(): Promise<ServerResult>;
    checkMedia(options: MediaCheckOptions): Promise<boolean>;
    checkTurn(): Promise<TurnResult>;
    results(): unknown[];
}

// Connects, publishes `track` with `encoding` and hands its RTC stats to `onStats(report, publisherStats)` every
// second for `seconds`. `publisherStats()` reads the whole connection's, for browsers that leave the ICE candidates
// out of a sender's stats.
function mediaCheck({ track: mediaTrack, encoding, seconds, signal, onStats }: MediaCheckOptions) {
    return class MediaCheck extends Checker {
        override get description() {
            return 'Media connection and upload bandwidth';
        }

        override async perform() {
            const room = await this.connect();
            signal.throwIfAborted();
            const { track } = await room.localParticipant.publishTrack(mediaTrack, {
                source: Track.Source.Camera,
                simulcast: false,
                degradationPreference: 'maintain-resolution',
                videoEncoding: encoding,
            });
            for (let i = 0; i <= seconds; i++) {
                if (i) await sleep(1000, signal);
                await onStats(await track?.getRTCStatsReport(), () => this.engine?.pcManager?.publisher?.getStats());
            }
        }
    };
}

export function createConnectionCheck(url: string, token: string): ConnectionCheckRun {
    const check = new ConnectionCheck(url, token);
    return {
        // 'ok' or 'failed'.
        async checkServer() {
            return (await check.checkWebsocket()).status === CheckStatus.SUCCESS ? 'ok' : 'failed';
        },
        // See mediaCheck. Resolves with whether it ran to the end (it fails e.g. if publishing doesn't work).
        async checkMedia(options) {
            const { status } = await check.createAndRunCheck(mediaCheck(options));
            return status !== CheckStatus.FAILED;
        },
        // 'ok', 'unavailable' (no TURN relay) or 'failed'.
        async checkTurn() {
            return TURN_RESULT[(await check.checkTURN()).status] || 'failed';
        },
        // Every check's details, for the console.
        results: () => check.getResults(),
    };
}
