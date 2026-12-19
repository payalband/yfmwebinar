// SPDX-License-Identifier: AGPL-3.0-only
// Everyone else's sound (microphones, screen share audio) plays through hidden <audio> elements in #audio-sink.
// Browsers may block it until the page is clicked: the "Start audio" button then shows.
// Also pauses meeting audio and mutes the mic when another call genuinely steals the OS microphone cleanly,
// without interfering with normal mobile audio routing or autoplay.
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

const CALL_MUTE_CONFIRM_MS = 1500;
let audioHeld = false;
let micHoldTimer: ReturnType<typeof setTimeout> | null = null;

function clearMicHoldTimer(): void {
    if (!micHoldTimer) return;
    clearTimeout(micHoldTimer);
    micHoldTimer = null;
}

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
    for (const el of elements.values()) {
        el.muted = paused;
        if (paused) el.pause();
        else void el.play().catch(() => {});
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
    clearMicHoldTimer();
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

    mst.addEventListener('mute', () => {
        if (state.room !== room || audioHeld || !isMicrophoneOn(room)) return;
        clearMicHoldTimer();
        // Wait briefly so normal Android/iOS audio-route switches don't trigger a false call hold.
        micHoldTimer = setTimeout(() => {
            micHoldTimer = null;
            if (state.room === room && !audioHeld && isMicrophoneOn(room) && mst.muted) {
                holdAudioForCall();
            }
        }, CALL_MUTE_CONFIRM_MS);
    });

    mst.addEventListener('unmute', () => {
        clearMicHoldTimer();
        if (state.room === room && audioHeld) void resumeMeetingAudio();
    });

    mst.addEventListener('ended', () => {
        clearMicHoldTimer();
    });
}

export function playRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    const el = track.attach();
    if (audioHeld) {
        el.muted = true;
        el.pause();
    } else {
        el.muted = false;
    }
    elements.get(track)?.remove();
    elements.set(track, el);
    els.audioSink.append(el);
    if (!audioHeld) void el.play().catch(() => {});
    if (state.room) syncAudioPlayback(state.room);
}

export function stopRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    track.detach();
    elements.get(track)?.remove();
    elements.delete(track);
}

export function syncAudioPlayback(room: Room): void {
    if (audioHeld) return;
    els.startAudio.hidden = room.canPlaybackAudio;
}

export function clearRemoteAudio(): void {
    clearMicHoldTimer();
    audioHeld = false;
    elements.clear();
    els.audioSink.replaceChildren();
    setI18n(els.startAudio, 'room:startAudio');
    els.startAudio.hidden = true;
}

export function initRoomAudio(): void {
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && audioHeld && state.room) {
            void resumeMeetingAudio({ silent: true });
        }
    });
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
