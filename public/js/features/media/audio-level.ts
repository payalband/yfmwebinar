// SPDX-License-Identifier: AGPL-3.0-only
// Listens to a microphone track in the page (nothing is sent anywhere) to tell how loud it is.
import { rmsLevel } from '../../common/utils.ts';

export interface AudioLevel {
    // The current RMS level, 0 for silence (see rmsLevel).
    read(): number;
    close(): void;
}

const RESUME_EVENTS = ['pointerdown', 'keydown'] as const;

// The caller keeps owning the track: closing stops listening, not the track.
export function watchAudioLevel(track: MediaStreamTrack): AudioLevel {
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser);
    // Before you've clicked or typed in the page, the browser may keep its audio suspended (it would read silence).
    const resume = () => {
        ctx.resume().catch(() => {});
    };
    resume();
    for (const type of RESUME_EVENTS) document.addEventListener(type, resume, { once: true });
    const samples = new Float32Array(analyser.fftSize);
    return {
        read() {
            analyser.getFloatTimeDomainData(samples);
            return rmsLevel(samples);
        },
        close() {
            for (const type of RESUME_EVENTS) document.removeEventListener(type, resume);
            ctx.close().catch(() => {});
        },
    };
}
