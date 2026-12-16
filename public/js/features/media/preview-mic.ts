// SPDX-License-Identifier: AGPL-3.0-only
// The lobby's microphone check: while the microphone is on, its icon fills up green with your voice, so you
// know it hears you before you join. It listens in the page only; joining stops it before the meeting's own microphone.
import { watchAudioLevel } from './audio-level.ts';
import type { AudioLevel } from './audio-level.ts';
import { deviceOption, stopStream } from './devices.ts';
import { els, setPressed } from '../../common/dom.ts';
import { meterLevel } from '../../common/utils.ts';
import { setState, state } from '../../core/state.ts';

const SAMPLE_MS = 100;

let meter: { stream: MediaStream; level: AudioLevel; timer: number } | null = null;
let meterSeq = 0;

function showLevel(value: number) {
    els.previewMic.style.setProperty('--mic-level', value.toFixed(2));
}

const inLobby = () => state.micOn && els.room.hidden;

// Like the camera preview: a microphone that can't be opened (blocked, missing, busy) shows as off, so you
// don't join believing you'll be heard. Clicking it asks again.
function micUnavailable(err: unknown) {
    console.warn('Microphone unavailable', err);
    setState({ micOn: false });
    setPressed(els.previewMic, false);
}

export async function startPreviewMic(): Promise<void> {
    stopPreviewMic();
    const seq = meterSeq;
    if (!inLobby() || !navigator.mediaDevices?.getUserMedia) return;
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: await deviceOption('audioinput') });
    } catch (err) {
        if (seq === meterSeq && inLobby()) micUnavailable(err);
        return;
    }
    const [track] = stream.getAudioTracks();
    if (seq !== meterSeq || !inLobby() || !track) {
        stopStream(stream);
        return;
    }
    try {
        const level = watchAudioLevel(track);
        const timer = setInterval(() => showLevel(meterLevel(level.read())), SAMPLE_MS);
        meter = { stream, level, timer };
    } catch (err) {
        // The microphone works, only the level meter failed: the check just doesn't show.
        console.warn('Microphone check failed', err);
        stopStream(stream);
    }
}

export function stopPreviewMic(): void {
    meterSeq++;
    if (!meter) return;
    clearInterval(meter.timer);
    meter.level.close();
    stopStream(meter.stream);
    meter = null;
    showLevel(0);
}
