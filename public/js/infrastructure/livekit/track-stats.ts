// SPDX-License-Identifier: AGPL-3.0-only
import { cameraOf, microphoneOf } from './tracks.ts';
import { Track } from './sdk.ts';
import type { Participant, TrackPublication } from './sdk.ts';
import { sendingPaused, trackMetrics } from './rtp-stats.ts';
import type { TrackMetrics } from './rtp-stats.ts';

export type TrackReading = 'off' | 'paused' | 'unavailable' | TrackMetrics;

// A fresh sampler per open panel/connection keeps interval counters out of later sessions.
export function createTrackSampler() {
    const previous = new WeakMap<Track, RTCStatsReport>();
    async function read(pub: TrackPublication | undefined): Promise<TrackReading> {
        const track = pub?.track;
        if (!pub || pub.isMuted || track?.isMuted) {
            if (track) previous.delete(track);
            return 'off';
        }
        if (!track) return 'unavailable';
        if (
            !pub.isSubscribed ||
            !pub.isEnabled ||
            track.streamState === Track.StreamState.Paused ||
            track.mediaStreamTrack.readyState === 'ended' ||
            ('isUpstreamPaused' in track && track.isUpstreamPaused)
        ) {
            previous.delete(track);
            return 'unavailable';
        }
        try {
            const report = await track.getRTCStatsReport();
            if (report && pub.isLocal && sendingPaused(report)) {
                // Rates across the pause would average in the idle time once sending resumes.
                previous.delete(track);
                return 'paused';
            }
            if (report) {
                const metrics = trackMetrics(report, previous.get(track), pub.isLocal);
                previous.set(track, report);
                return metrics;
            }
        } catch {
            // The sender or receiver can disappear while getStats is in flight.
        }
        previous.delete(track);
        return 'unavailable';
    }
    return async (p: Participant) => {
        const [microphone, camera] = await Promise.all([read(microphoneOf(p)), read(cameraOf(p))]);
        return { microphone, camera };
    };
}
