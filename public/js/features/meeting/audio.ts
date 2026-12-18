// SPDX-License-Identifier: AGPL-3.0-only
// Everyone else's sound (microphones, screen share audio) plays through hidden <audio> elements in #audio-sink.
// Browsers may block it until the page is clicked: the "Start audio" button then shows.
// Also pauses meeting audio and mutes the mic when another call interrupts the OS audio session, so the two
// voices don't mix.
import {
    isAudioTrack,
    isMicrophoneOn,
    localMicrophoneTrack,
    setMicrophone,
    startRoomAudio,
} from '../../infrastructure/livekit/index.ts';
import type { Room, Track } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { state } from '../../core/state.ts';
import { fireAndForget } from '../../common/utils.ts';

// The <audio> each track plays in. LiveKit detaches a track before reporting it unsubscribed, so by then
// track.detach() no longer returns its element to remove.
const elements = new Map<Track, HTMLMediaElement>();
const watchedMics = new WeakSet<MediaStreamTrack>();

let audioHeld = false;
let internalPause = false;
let audioCtx: AudioContext | null = null;
let audioCtxState: string = '';

function updateAudioButton(): void {
    const room = state.room;
    if (audioHeld && room) {
        setI18n(els.startAudio, 'room:resumeAudio');
        els.startAudio.hidden = false;
        return;
    }
    setI18n(els.startAudio, 'room:startAudio');
    els.startAudio.hidden = room ? room.canPlaybackAudio : true;
}

function pauseElements(paused: boolean): void {
    internalPause = true;
    try {
        for (const el of elements.values()) {
            el.muted = paused;
            if (paused) el.pause();
            else void el.play().catch(() => {});
        }
    } finally {
        internalPause = false;
    }
}

// Holds incoming meeting audio and mutes outgoing mic so a phone/VoIP call and the meeting don't mix.
export function holdAudioForCall(): void {
    const room = state.room;
    if (!room || audioHeld) return;
    audioHeld = true;
    pauseElements(true);
    if (isMicrophoneOn(room)) {
        void setMicrophone(room, false).catch(() => {});
    }
    updateAudioButton();
    toast(t('room:callPausedAudio'), 'info', 6000);
}

export async function resumeMeetingAudio({ silent = false } = {}): Promise<void> {
    const room = state.room;
    if (!room) return;
    audioHeld = false;
    pauseElements(false);
    try {
        await startRoomAudio(room);
    } finally {
        updateAudioButton();
    }
    if (!silent) toast(t('room:callEndedAudio'), 'info', 3500);
}

export const isMeetingAudioHeld = (): boolean => audioHeld;

export function watchLocalMicForCall(room: Room | null | undefined): void {
    const mst = localMicrophoneTrack(room)?.mediaStreamTrack;
    if (!mst || watchedMics.has(mst)) return;
    watchedMics.add(mst);
    const onInterrupt = () => {
        if (state.room !== room || audioHeld || !isMicrophoneOn(room)) return;
        if (mst.muted || mst.readyState === 'ended') holdAudioForCall();
    };
    mst.addEventListener('mute', onInterrupt);
    mst.addEventListener('ended', onInterrupt);
}

export function startCallAudioGuard(): void {
    if (audioCtx || typeof AudioContext === 'undefined') return;
    try {
        const ctx = new AudioContext();
        audioCtx = ctx;
        audioCtxState = ctx.state;
        void ctx.resume().catch(() => {});
        ctx.addEventListener('statechange', () => {
            if (audioCtx !== ctx) return;
            const prev = audioCtxState;
            audioCtxState = ctx.state;
            // iOS Safari sets state === 'interrupted' on incoming phone calls and restores 'running' afterwards.
            if (audioCtxState === 'interrupted') {
                holdAudioForCall();
            } else if (prev === 'interrupted' && audioCtxState === 'running' && audioHeld) {
                void resumeMeetingAudio();
            }
        });
    } catch {
        /* AudioContext unavailable */
    }
}

export function playRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    const el = track.attach();
    if (audioHeld) {
        internalPause = true;
        try {
            el.muted = true;
            el.pause();
        } finally {
            internalPause = false;
        }
    }
    el.addEventListener('pause', () => {
        if (internalPause || audioHeld || !state.room || !el.isConnected || !el.srcObject || el.ended) return;
        holdAudioForCall();
    });
    elements.get(track)?.remove();
    elements.set(track, el);
    els.audioSink.append(el);
}

export function stopRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    internalPause = true;
    try {
        track.detach();
        elements.get(track)?.remove();
        elements.delete(track);
    } finally {
        internalPause = false;
    }
}

export function syncAudioPlayback(room: Room): void {
    if (audioHeld) return;
    els.startAudio.hidden = room.canPlaybackAudio;
}

export function clearRemoteAudio(): void {
    audioHeld = false;
    internalPause = true;
    try {
        elements.clear();
        els.audioSink.replaceChildren();
    } finally {
        internalPause = false;
    }
    if (audioCtx) {
        const ctx = audioCtx;
        audioCtx = null;
        audioCtxState = '';
        void ctx.close().catch(() => {});
    }
    setI18n(els.startAudio, 'room:startAudio');
    els.startAudio.hidden = true;
}

export function initRoomAudio(): void {
    els.startAudio.addEventListener(
        'click',
        fireAndForget(async () => {
            if (audioHeld) {
                await resumeMeetingAudio();
                return;
            }
            try {
                if (state.room) await startRoomAudio(state.room);
            } finally {
                updateAudioButton();
            }
        }),
    );
}
