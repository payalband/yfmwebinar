// SPDX-License-Identifier: AGPL-3.0-only
import { canSelectSpeaker, getSelectedDevice } from '../media/index.ts';
import * as storage from '../../infrastructure/storage.ts';

const RATE = 44100;
// Minimum gap between plays of the same sound so a burst of events doesn't turn into noise.
const SOUND_GAP_MS = 1500;

// Two-note chimes: chat is higher-pitched, join rises and leave falls (like Meet); a raised hand is a bright rise;
// someone asking to join (host only) is a doorbell-like fall. [first note's Hz, second note's Hz, gain].
const SOUNDS = {
    chat: [784, 1175, 0.18],
    joined: [523, 784, 0.16],
    left: [784, 523, 0.16],
    hand: [880, 1319, 0.14],
    knock: [988, 740, 0.18],
} satisfies Record<string, [number, number, number]>;

export type SoundName = keyof typeof SOUNDS;

let toneUrl = '';
const soundUrls: Partial<Record<SoundName, string>> = {};
const lastPlayed: Partial<Record<SoundName, number>> = {};

// Renders a mono 16-bit WAV blob URL from `sample(t)` (returns -1..1) over `duration` seconds.
function renderWav(duration: number, sample: (t: number) => number): string {
    const n = Math.floor(RATE * duration);
    const view = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o: number, s: string) => Array.from(s).forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF');
    view.setUint32(4, 36 + n * 2, true);
    str(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, RATE, true);
    view.setUint32(28, RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    str(36, 'data');
    view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
        const s = Math.max(-1, Math.min(1, sample(i / RATE)));
        view.setInt16(44 + i * 2, s * 32767, true);
    }
    return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }));
}

// Builds (once) a short two-note WAV used to test the selected speaker.
export function getToneUrl(): string {
    if (toneUrl) return toneUrl;
    const note = 0.3;
    toneUrl = renderWav(note * 2, (t) => {
        const local = t % note;
        const env = Math.min(1, local * 80) * (1 - local / note);
        const freq = t < note ? 660 : 880;
        return Math.sin(2 * Math.PI * freq * t) * env * 0.35;
    });
    return toneUrl;
}

// A soft bell note starting at `start` seconds, with a quick attack and exponential decay.
function bell(t: number, start: number, freq: number): number {
    const local = t - start;
    if (local < 0) return 0;
    const env = Math.min(1, local * 200) * Math.exp(-local * 9);
    return (Math.sin(2 * Math.PI * freq * local) + 0.25 * Math.sin(4 * Math.PI * freq * local)) * env;
}

function getSoundUrl(name: SoundName): string {
    let url = soundUrls[name];
    if (!url) {
        const [first, second, gain] = SOUNDS[name];
        url = renderWav(0.6, (t) => (bell(t, 0, first) + bell(t, 0.11, second)) * gain);
        soundUrls[name] = url;
    }
    return url;
}

// Notification sounds (everything played via playSound) can be muted from Settings.
export const soundsEnabled = (): boolean => storage.getSoundsOn();
export const setSoundsEnabled = (on: boolean): void => storage.setSoundsOn(on);

export async function playSound(name: SoundName): Promise<void> {
    if (!SOUNDS[name] || !soundsEnabled()) return;
    const now = Date.now();
    if (now - (lastPlayed[name] || 0) < SOUND_GAP_MS) return;
    lastPlayed[name] = now;
    const audio = new Audio(getSoundUrl(name));
    try {
        const sinkId = getSelectedDevice('audiooutput');
        if (canSelectSpeaker && sinkId && audio.setSinkId) await audio.setSinkId(sinkId);
        await audio.play();
    } catch {
        // Autoplay restrictions or a missing device: a notification sound isn't worth surfacing an error.
    }
}
