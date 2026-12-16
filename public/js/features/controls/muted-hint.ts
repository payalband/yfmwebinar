// SPDX-License-Identifier: AGPL-3.0-only
// "You're muted" reminder. While the microphone is muted, its level is watched locally on a clone of the
// muted capture track (no new device access, nothing is sent) and a hint pops up when you seem to talk.
import { microphoneOf } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { watchAudioLevel } from '../media/index.ts';
import type { AudioLevel } from '../media/index.ts';
import { state } from '../../core/state.ts';

const SAMPLE_MS = 100;
// Talking = at least SPEAKING_SAMPLES loud samples within the last WINDOW samples (about 0.8 s in 2 s),
// so short noises like a cough or typing don't count.
const WINDOW = 20;
const SPEAKING_SAMPLES = 8;
const LEVEL = 0.03; // RMS, about -30 dBFS
const HINT_MS = 6000;
const COOLDOWN_MS = 30_000;

// Listening to the muted microphone.
interface Detector {
    source: MediaStreamTrack;
    clone: MediaStreamTrack;
    level: AudioLevel;
    timer: number;
}

let detector: Detector | null = null;
let hideTimer = 0;
let lastShown = 0;

function hideHint() {
    clearTimeout(hideTimer);
    els.mutedHint.hidden = true;
}

function showHint() {
    const now = Date.now();
    if (now - lastShown < COOLDOWN_MS) return;
    lastShown = now;
    els.mutedHint.hidden = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideHint, HINT_MS);
}

function start(source: MediaStreamTrack) {
    // Muting disables the published track; an enabled clone of it still hears the microphone.
    const clone = source.clone();
    clone.enabled = true;
    const level = watchAudioLevel(clone);
    const history: boolean[] = [];
    const timer = setInterval(() => {
        history.push(level.read() > LEVEL);
        if (history.length > WINDOW) history.shift();
        if (history.filter(Boolean).length < SPEAKING_SAMPLES) return;
        history.length = 0;
        showHint();
    }, SAMPLE_MS);
    detector = { source, clone, level, timer };
}

function stop() {
    if (!detector) return;
    clearInterval(detector.timer);
    detector.level.close();
    detector.clone.stop();
    detector = null;
}

// The muted microphone's capture track. `mediaStream` holds the raw track, not a noise-suppression
// processor's output (which is silent while muted).
function mutedMicTrack(): MediaStreamTrack | null {
    const pub = state.room && microphoneOf(state.room.localParticipant);
    if (!pub?.isMuted || !pub.track) return null;
    const track = pub.track.mediaStream?.getAudioTracks()[0];
    return track?.readyState === 'live' ? track : null;
}

// Called whenever the local microphone changes (see updateControls).
export function syncMutedHint(): void {
    const source = mutedMicTrack();
    if (!source) hideHint();
    if (detector?.source === source) return;
    stop();
    if (source) start(source);
}

export function resetMutedHint(): void {
    stop();
    hideHint();
    lastShown = 0;
}

export function initMutedHint(unmute: () => unknown): void {
    els.mutedHintUnmute.addEventListener('click', () => {
        hideHint();
        unmute();
    });
    els.mutedHintClose.addEventListener('click', hideHint);
}
